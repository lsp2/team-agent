"""Owner-scoped filesystem metadata. File bytes remain in the upload store."""
from datetime import datetime, timedelta, timezone
from hashlib import blake2b
from pathlib import PurePath
import re
from unicodedata import normalize
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import DateTime, Index, String, Text, UniqueConstraint, Uuid, case, or_, select, text, update
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.uploads.service import AUTOMATION_FILE_PREFIX, CHAT_FILE_PREFIX, PERSONAL_UPLOAD_PREFIX, Upload, now
PRIVATE_PREFIXES = (PERSONAL_UPLOAD_PREFIX, CHAT_FILE_PREFIX, AUTOMATION_FILE_PREFIX)
INVALID = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]')
RESERVED = re.compile(r"^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)", re.I)
PAGE_SIZE = 200


class Entry(Base):
    __tablename__ = "personal_file_entries"
    __table_args__ = (
        UniqueConstraint("tenant_id", "owner_id", "parent_id", "name_key"),
        UniqueConstraint("tenant_id", "owner_id", "origin_key"),
        Index("ix_personal_file_children", "tenant_id", "owner_id", "parent_id", "deleted_at"),
        Index("ix_personal_file_upload", "upload_id", "deleted_at"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(128))
    owner_id: Mapped[str] = mapped_column(String(128))
    parent_id: Mapped[str] = mapped_column(String(32))
    name: Mapped[str] = mapped_column(String(255))
    name_key: Mapped[str] = mapped_column(Text)
    upload_id: Mapped[UUID | None] = mapped_column(Uuid)
    origin_key: Mapped[str | None] = mapped_column(String(140))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


def lock_tree(db, actor):
    """Use one transaction lock per account so concurrent folder moves cannot create a cycle."""
    if db.get_bind().dialect.name == "postgresql":
        scope = (actor.tenant_id + "\x00" + actor.user_id).encode()
        key = int.from_bytes(blake2b(scope, digest_size=8, person=b"personal-files").digest(), "big", signed=True)
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})


def name_key(name):
    return normalize("NFC", name).casefold()


def validate_name(name):
    if (not name or len(name) > 255 or name in {".", ".."} or name != name.strip()
            or name.endswith(".") or INVALID.search(name) or RESERVED.match(name)):
        raise HTTPException(422, "文件或目录名称无效")
    return name


def safe_name(name):
    name = INVALID.sub("_", name).strip().rstrip(". ")
    if not name:
        return "未命名"
    if RESERVED.match(name):
        name = "_" + name
    return name[:255].rstrip(". ").strip() or "未命名"


def owned(actor):
    return Entry.tenant_id == actor.tenant_id, Entry.owner_id == actor.user_id


def visible(actor):
    return (*owned(actor), Entry.deleted_at.is_(None))


def get_entry(db, actor, id_, *, directory=False):
    row = db.scalar(select(Entry).where(*visible(actor), Entry.id == id_))
    if row is None or (directory and row.upload_id is not None):
        raise HTTPException(404, "文件或目录不存在")
    return row


def origin_entry(db, actor, origin):
    return db.scalar(select(Entry).where(*owned(actor), Entry.origin_key == origin))


def available_name(db, actor, parent, name, *, unique=False, exclude=None):
    candidate = validate_name(name)
    suffix = PurePath(name).suffix
    stem = name[:-len(suffix)] if suffix else name
    for index in range(1, 10001):
        key = name_key(candidate)
        clash = db.scalar(select(Entry.id).where(*visible(actor), Entry.parent_id == parent,
                                                  Entry.name_key == key, Entry.id != (exclude or "")))
        if clash is None:
            return candidate, key
        if not unique:
            raise HTTPException(409, "目标目录已有同名文件或目录")
        part = f" ({index + 1}){suffix}"
        if len(part) >= 255:
            suffix, stem = "", name
            part = f" ({index + 1})"
        candidate = stem[:255-len(part)] + part
    raise HTTPException(409, "同名文件过多，请换一个名称")


def create_entry(db, actor, parent, name, *, upload_id=None, origin=None, unique=False):
    if parent:
        get_entry(db, actor, parent, directory=True)
    name, key = available_name(db, actor, parent, name, unique=unique)
    row = Entry(id=uuid4().hex, tenant_id=actor.tenant_id, owner_id=actor.user_id, parent_id=parent,
                name=name, name_key=key, upload_id=upload_id, origin_key=origin)
    db.add(row)
    db.flush()
    return row


def rename_entry(db, actor, row, name):
    row.name, row.name_key = available_name(db, actor, row.parent_id, name, exclude=row.id)
    row.updated_at = now()


def ancestry(db, actor, row):
    while row.parent_id:
        row = get_entry(db, actor, row.parent_id, directory=True)
        yield row


def roots_for(db, actor, ids):
    ids = set(ids)
    rows = list(db.scalars(select(Entry).where(*visible(actor), Entry.id.in_(ids)).order_by(Entry.name_key, Entry.id)))
    if len(rows) != len(ids):
        raise HTTPException(404, "部分选中的文件或目录已不存在")
    return [row for row in rows if not any(parent.id in ids for parent in ancestry(db, actor, row))]


def move_entries(db, actor, ids, destination):
    target = get_entry(db, actor, destination, directory=True) if destination else None
    ancestors = {target.id, *(parent.id for parent in ancestry(db, actor, target))} if target else set()
    rows = roots_for(db, actor, ids)
    if any(row.id in ancestors for row in rows):
        raise HTTPException(409, "不能将目录移动到自身或其子目录")
    moved = [row for row in rows if row.parent_id != destination]
    names = set()
    for row in moved:
        if row.name_key in names:
            raise HTTPException(409, "所选项目存在同名项，请分开移动或先重命名")
        available_name(db, actor, destination, row.name)
        names.add(row.name_key)
    for row in moved:
        row.parent_id, row.updated_at = destination, now()
    return len(moved)


def subtree_ids(actor, seed):
    tree = seed.where(*visible(actor)).cte(recursive=True)
    return tree.union(select(Entry.id).join(tree, Entry.parent_id == tree.c.id).where(*visible(actor)))


def descendants(db, actor, roots):
    tree = subtree_ids(actor, select(Entry.id).where(Entry.id.in_([row.id for row in roots])))
    return list(db.scalars(select(Entry).join(tree, tree.c.id == Entry.id)))


def delete_entries(db, actor, ids):
    rows = descendants(db, actor, roots_for(db, actor, ids))
    timestamp = now()
    uploads = {row.upload_id for row in rows if row.upload_id}
    for row in rows:
        row.deleted_at, row.name_key = timestamp, ":" + row.id
    if uploads:
        db.flush()
        active = select(Entry.upload_id).where(Entry.upload_id.in_(uploads), Entry.deleted_at.is_(None))
        private = (Upload.object_key.startswith(prefix, autoescape=True) for prefix in PRIVATE_PREFIXES)
        db.execute(update(Upload).where(
            Upload.id.in_(uploads), Upload.id.not_in(active), Upload.status == "completed",
            Upload.tenant_id == actor.tenant_id, Upload.user_id == actor.user_id, or_(*private),
        ).values(status="deleting", expires_at=timestamp + timedelta(minutes=30)))
    return len(rows)


def iso(value):
    return value.replace(tzinfo=value.tzinfo or timezone.utc).isoformat()


def entry_view(row, upload=None):
    return {
        "id": row.id, "parent_id": row.parent_id or None, "name": row.name,
        "kind": "file" if row.upload_id else "folder", "size": upload.size if upload else None,
        "content_type": upload.content_type if upload else None, "created_at": iso(row.created_at),
        "updated_at": iso(row.updated_at),
    }


def folder_tree(db, actor):
    tree = db.scalars(select(Entry).where(*visible(actor), Entry.upload_id.is_(None)).order_by(Entry.name_key, Entry.id))
    return [entry_view(row) for row in tree]


def list_entries(db, actor, parent, *, query="", sort="name", reverse=False, offset=0, limit=PAGE_SIZE):
    if parent:
        get_entry(db, actor, parent, directory=True)
    stmt = select(Entry, Upload).outerjoin(Upload, Entry.upload_id == Upload.id).where(
        *visible(actor),
    )
    if query:
        stmt = stmt.where(Entry.name.icontains(query, autoescape=True))
        if parent:
            tree = subtree_ids(actor, select(Entry.id).where(Entry.parent_id == parent))
            stmt = stmt.where(Entry.id.in_(select(tree.c.id)))
    else:
        stmt = stmt.where(Entry.parent_id == parent)
    column = Entry.updated_at if sort == "time" else Entry.name_key
    rows = db.execute(stmt.order_by(case((Entry.upload_id.is_(None), 0), else_=1),
                                    column.desc() if reverse else column.asc(), Entry.id)
                      .offset(offset).limit(limit + 1)).all()
    return {"items": [entry_view(row, upload) for row, upload in rows[:limit]],
            "next_offset": offset + limit if len(rows) > limit else None}


def mention_files(db, actor, query):
    statement = select(Entry, Upload.content_type).join(Upload, Upload.id == Entry.upload_id).where(
        *visible(actor), Upload.tenant_id == actor.tenant_id, Upload.user_id == actor.user_id, Upload.status == "completed",
    )
    term = name_key(query)
    if term:
        statement = statement.where(Entry.name_key.contains(term, autoescape=True)).order_by(
            case((Entry.name_key.startswith(term, autoescape=True), 0), else_=1),
        )
    rows = db.execute(statement.order_by(Entry.updated_at.desc(), Entry.id).limit(10)).all()
    return [{
        "id": row.id, "name": row.name, "content_type": content_type,
        "location": " / ".join(["根目录", *(item.name for item in reversed(list(ancestry(db, actor, row))))]),
    } for row, content_type in rows]


def read_file_references(db, actor, ids):
    if not ids:
        return []
    if not actor.allows("uploads.read"):
        raise HTTPException(403, "当前账号无权引用个人文件")
    ids = list(dict.fromkeys(ids))
    rows = db.execute(select(Entry, Upload).join(Upload, Upload.id == Entry.upload_id).where(
        *visible(actor), Entry.id.in_(ids), Upload.tenant_id == actor.tenant_id,
        Upload.user_id == actor.user_id, Upload.status == "completed",
    ))
    files = {row.id: {"id": str(upload.id), "personal_entry_id": row.id, "name": row.name,
                       "size": upload.size, "key": upload.object_key, "content_type": upload.content_type}
             for row, upload in rows}
    if len(files) != len(ids):
        raise HTTPException(404, "引用的个人文件已删除或不可用")
    return [files[id_] for id_ in ids]


def source_folder(db, actor, origin, title, when=None, *, restore=False, zone_name="Asia/Shanghai"):
    row = origin_entry(db, actor, origin)
    if row is not None and (row.deleted_at is None or not restore):
        return row
    instant = (when or now()).replace(tzinfo=(when.tzinfo if when else timezone.utc) or timezone.utc)
    name = safe_name(title)[:210].rstrip(". ") + "-" + instant.astimezone(ZoneInfo(zone_name)).strftime("%Y%m%d-%H%M%S")
    if row is None:
        return create_entry(db, actor, "", name, origin=origin, unique=True)
    row.name, row.name_key = available_name(db, actor, "", name, unique=True)
    row.parent_id, row.deleted_at, row.updated_at = "", None, now()
    return row


def attach_upload(db, actor, parent, upload, origin):
    row = origin_entry(db, actor, origin)
    if row is not None:
        return row
    return create_entry(db, actor, parent, safe_name(upload.name),
                        upload_id=upload.id, origin=origin, unique=True)
