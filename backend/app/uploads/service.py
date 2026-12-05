"""Store upload session state in PostgreSQL and file bytes in MinIO."""
import hashlib
import logging
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4
from xml.etree.ElementTree import ParseError

import anyio
from fastapi import HTTPException
from minio.datatypes import Part
from minio.error import MinioException, S3Error
from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, Integer, String, UniqueConstraint, Uuid, and_, delete, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Mapped, mapped_column
from urllib3.exceptions import HTTPError

from app.db import Base

PART_SIZE = 5 * 1024**2
MAX_SIZE = 512 * 1024**2
MAX_PARTS = (MAX_SIZE + PART_SIZE - 1) // PART_SIZE
UPLOAD_TTL = timedelta(hours=24)
CHAT_FILE_PREFIX = "chat-generated/"
PERSONAL_UPLOAD_PREFIX = "personal-uploads/"
AUTOMATION_FILE_PREFIX = "automation-generated/"
logger = logging.getLogger(__name__)


class Upload(Base):
    __tablename__ = "uploads"
    __table_args__ = (
        UniqueConstraint("tenant_id", "user_id", "request_id"),
        Index("ix_uploads_status_expiry", "status", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(128))
    user_id: Mapped[str] = mapped_column(String(128))
    request_id: Mapped[UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(255))
    size: Mapped[int] = mapped_column(BigInteger)
    content_type: Mapped[str] = mapped_column(String(128))
    status: Mapped[str] = mapped_column(String(16))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    object_key: Mapped[str] = mapped_column(String(160))
    multipart_id: Mapped[str | None] = mapped_column(String(512))
    etag: Mapped[str | None] = mapped_column(String(128))

    @property
    def part_count(self):
        return (self.size + PART_SIZE - 1) // PART_SIZE

    def part_size(self, number):
        if not 1 <= number <= self.part_count:
            raise HTTPException(422, "分片编号超出范围")
        return min(PART_SIZE, self.size - (number - 1) * PART_SIZE)


class UploadPart(Base):
    __tablename__ = "upload_parts"

    upload_id: Mapped[UUID] = mapped_column(ForeignKey("uploads.id", ondelete="CASCADE"), primary_key=True)
    number: Mapped[int] = mapped_column(Integer, primary_key=True)
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    etag: Mapped[str] = mapped_column(String(128))


def now():
    return datetime.now(timezone.utc)


@contextmanager
def object_storage_errors():
    try:
        yield
    except (MinioException, HTTPError, ParseError, OSError) as error:
        logger.warning("Multipart operation failed (%s)", type(error).__name__)
        raise HTTPException(502, "对象存储暂时不可用，可重试") from error


class MultipartStore:
    """Keep MinIO SDK multipart primitives behind one adapter."""

    def __init__(self, store):
        self.client = store._client
        self.bucket = store.bucket

    def pending(self, upload):
        # Recover a multipart initiation if the SDK response or DB commit was lost.
        result = self.client._list_multipart_uploads(self.bucket, prefix=upload.object_key)
        return [item.upload_id for item in result.uploads if item.object_name == upload.object_key]

    def start(self, upload):
        pending = self.pending(upload)
        if pending:
            return pending[0]
        return self.client._create_multipart_upload(
            self.bucket, upload.object_key, {"Content-Type": upload.content_type},
        )

    def put(self, upload, number, data):
        return self.client._upload_part(
            self.bucket, upload.object_key, data, None, upload.multipart_id, number,
        )

    def stat(self, upload):
        try:
            result = self.client.stat_object(self.bucket, upload.object_key)
        except S3Error as error:
            if error.code == "NoSuchKey":
                return None
            raise
        if result.size != upload.size:
            raise HTTPException(502, "对象存储中的文件大小与上传记录不一致")
        return result.etag

    def complete(self, upload, parts):
        return self.client._complete_multipart_upload(
            self.bucket, upload.object_key, upload.multipart_id, parts,
        ).etag

    def abort(self, upload):
        for upload_id in self.pending(upload):
            try:
                self.client._abort_multipart_upload(self.bucket, upload.object_key, upload_id)
            except S3Error as error:
                if error.code != "NoSuchUpload":
                    raise


def owned_upload(session, upload_id, principal, *, lock=False, shared_only=False):
    query = select(Upload).where(
        Upload.id == upload_id,
        Upload.tenant_id == str(principal.tenant_id),
        Upload.user_id == str(principal.user_id),
        ~Upload.object_key.startswith(CHAT_FILE_PREFIX),
        ~Upload.object_key.startswith(AUTOMATION_FILE_PREFIX),
    )
    if shared_only:
        query = query.where(~Upload.object_key.startswith(PERSONAL_UPLOAD_PREFIX))
    upload = session.scalar(query.with_for_update() if lock else query)
    if upload is None:
        raise HTTPException(404, "上传不存在")
    return upload


def require_active(upload):
    if upload.status == "expired" or (upload.status == "active" and upload.expires_at <= now()):
        raise HTTPException(410, "上传已过期")
    if upload.status != "active":
        raise HTTPException(409, "上传已结束")


def start_upload(database, store, principal, payload):
    tenant_id = str(principal.tenant_id)
    user_id = str(principal.user_id)
    tenant_segment = hashlib.sha256(tenant_id.encode()).hexdigest()
    upload_id = uuid4()
    prefix = PERSONAL_UPLOAD_PREFIX if payload.personal else "uploads/"
    with database.session() as session, session.begin():
        # Persist the intent first so the sweeper knows the key even if a worker
        # exits while initiating the multipart upload.
        session.execute(insert(Upload).values(
            id=upload_id, request_id=payload.request_id, tenant_id=tenant_id, user_id=user_id,
            name=payload.name, size=payload.size, content_type=payload.content_type, status="active",
            object_key=f"{prefix}{tenant_segment}/{upload_id}", expires_at=now() + UPLOAD_TTL,
        ).on_conflict_do_nothing(index_elements=["tenant_id", "user_id", "request_id"]))
        upload_id = session.scalar(select(Upload.id).where(
            Upload.tenant_id == tenant_id, Upload.user_id == user_id, Upload.request_id == payload.request_id,
        ))

    with database.session() as session, session.begin(), object_storage_errors():
        upload = owned_upload(session, upload_id, principal, lock=True)
        if ((upload.name, upload.size, upload.content_type) != (payload.name, payload.size, payload.content_type)
                or not upload.object_key.startswith(prefix)):
            raise HTTPException(409, "上传请求标识已用于其他文件")
        if upload.status == "active" and upload.expires_at > now() and upload.multipart_id is None:
            upload.multipart_id = MultipartStore(store).start(upload)
        return describe(session, upload, store.bucket)


def describe(session, upload, bucket):
    status = upload.status
    if status == "active" and upload.expires_at <= now():
        status = "expired"
    parts = []
    if status == "active":
        parts = session.scalars(select(UploadPart).where(
            UploadPart.upload_id == upload.id,
        ).order_by(UploadPart.number))
    return {
        "id": upload.id, "name": upload.name, "size": upload.size, "content_type": upload.content_type,
        "part_size": PART_SIZE, "part_count": upload.part_count, "status": status, "expires_at": upload.expires_at,
        "parts": [{"number": part.number, "size": part.size, "sha256": part.sha256} for part in parts],
        "bucket": bucket if status == "completed" else None,
        "object_key": upload.object_key if status == "completed" else None,
        "etag": upload.etag if status == "completed" else None,
    }


def expected_part_size(database, principal, upload_id, number):
    with database.session() as session:
        upload = owned_upload(session, upload_id, principal)
        require_active(upload)
        return upload.part_size(number)


def save_part(database, store, principal, upload_id, number, data, checksum):
    with database.session() as session, session.begin(), object_storage_errors():
        upload = owned_upload(session, upload_id, principal, lock=True)
        require_active(upload)
        if len(data) != upload.part_size(number):
            raise HTTPException(422, "分片大小与上传记录不一致")
        existing = session.get(UploadPart, (upload.id, number))
        if existing:
            if existing.sha256 != checksum:
                raise HTTPException(409, "该分片已使用不同的内容上传")
        else:
            objects = MultipartStore(store)
            if upload.multipart_id is None:
                upload.multipart_id = objects.start(upload)
            etag = objects.put(upload, number, data)
            session.add(UploadPart(upload_id=upload.id, number=number, size=len(data), sha256=checksum, etag=etag))
        return {"number": number, "size": len(data), "sha256": checksum}


def close_upload(session, upload, status, etag=None):
    upload.status = status
    upload.etag = etag
    upload.multipart_id = None
    session.execute(delete(UploadPart).where(UploadPart.upload_id == upload.id))


def finalize_upload(database, store, principal, upload_id):
    with database.session() as session, session.begin(), object_storage_errors():
        upload = owned_upload(session, upload_id, principal, lock=True)
        if upload.status == "completed":
            return describe(session, upload, store.bucket)
        if upload.status != "active":
            require_active(upload)
        objects = MultipartStore(store)
        # A previous attempt can commit the object and lose the response or DB
        # commit. The unique key lets us recover without another completion.
        etag = objects.stat(upload) if upload.multipart_id else None
        if etag is None:
            require_active(upload)
            rows = list(session.scalars(select(UploadPart).where(
                UploadPart.upload_id == upload.id,
            ).order_by(UploadPart.number)))
            if len(rows) != upload.part_count or upload.multipart_id is None:
                raise HTTPException(409, "仍有分片未上传")
            etag = objects.complete(upload, [Part(row.number, row.etag) for row in rows])
        close_upload(session, upload, "completed", etag)
        return describe(session, upload, store.bucket)


def discard_upload(session, objects, upload, status):
    etag = objects.stat(upload) if upload.multipart_id else None
    if etag is not None:
        close_upload(session, upload, "completed", etag)
    else:
        objects.abort(upload)
        close_upload(session, upload, status)


def abort_upload(database, store, principal, upload_id):
    with database.session() as session, session.begin(), object_storage_errors():
        upload = owned_upload(session, upload_id, principal, lock=True)
        if upload.status == "active":
            status = "expired" if upload.expires_at <= now() else "aborted"
            discard_upload(session, MultipartStore(store), upload, status)
        result = describe(session, upload, store.bucket)
    if result["status"] == "completed":
        raise HTTPException(409, "已完成的上传不能取消")
    return result


def expire_batch(database, store):
    if not database.available or not store.available:
        return 0
    from app.knowledge.models import LibraryDocument
    from app.personal_files.entries import Entry

    with database.session() as session, session.begin():
        kept = select(Entry.id).where(Entry.upload_id == Upload.id, Entry.deleted_at.is_(None)).exists()
        unfiled = and_(Upload.status == "completed", Upload.object_key.startswith(PERSONAL_UPLOAD_PREFIX), ~kept)
        uploads = list(session.scalars(select(Upload).where(
            or_(Upload.status.in_(("active", "saving", "deleting")), unfiled), Upload.expires_at <= now(),
        ).order_by(Upload.expires_at).limit(25).with_for_update(skip_locked=True)))
        cleaned = 0
        objects = MultipartStore(store)
        for upload in uploads:
            try:
                with session.begin_nested(), object_storage_errors():
                    if upload.status == "completed" and session.scalar(select(Entry.id).where(
                        Entry.upload_id == upload.id, Entry.deleted_at.is_(None),
                    ).limit(1)) is not None:
                        continue
                    if upload.status == "deleting" and session.scalar(select(LibraryDocument.id).where(
                        LibraryDocument.object_key == upload.object_key,
                    ).limit(1)) is not None:
                        upload.expires_at = now() + timedelta(hours=1)
                        continue
                    if upload.status in ("saving", "deleting", "completed"):
                        store._client.remove_object(store.bucket, upload.object_key)
                        upload.status = "expired"
                    else:
                        discard_upload(session, objects, upload, "expired")
                cleaned += 1
            except HTTPException:
                logger.warning("Upload cleanup will retry for %s", upload.id)
        return cleaned


@asynccontextmanager
async def sweep_expired_uploads(database, store):
    async def sweep():
        while True:
            try:
                await anyio.to_thread.run_sync(expire_batch, database, store, abandon_on_cancel=True)
            except Exception:
                logger.exception("Upload cleanup failed")
            await anyio.sleep(60)

    async with anyio.create_task_group() as tasks:
        tasks.start_soon(sweep)
        try:
            yield
        finally:
            tasks.cancel_scope.cancel()
