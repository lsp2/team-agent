"""Tenant scoped document libraries, ACLs, and streaming object access."""
from datetime import datetime, timezone
from io import BytesIO
from typing import Literal
from urllib.parse import quote
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select, update

from app.identity import Principal, require
from app.identity.audit import record
from app.identity.creator_names import usernames_by_id
from app.identity.models import User
from app.sharing import (
    DeleteMode, check_delete_mode, lock_sharing, pending_requests, permits, protect_pending_request,
    require_permission, submit, team_delete_mode, withdraw_approval_id,
)
from app.integrations import authorize
from app.personal_files.entries import lock_tree, read_file_references
from app.uploads.service import Upload, owned_upload
from .bm25 import IndexEntry, PENDING_INDEX_STATES, search_index
from .models import KnowledgeDelivery, Library, LibraryDocument, LibraryFolder, LibraryGrant

router = APIRouter(tags=["knowledge libraries"])
agent_router = APIRouter(prefix="/agent-knowledge", dependencies=[Depends(authorize)], tags=["agent knowledge"])
reader = Depends(require("knowledge.read"))
writer = Depends(require("knowledge.write"))
REVOKED_AGENT_GRANT = "revoked"


def now():
    return datetime.now(timezone.utc)


def utc(value):
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def db_for(request):
    db = request.app.state.db
    if not db.available:
        raise HTTPException(503, "知识库数据库暂时不可用")
    return db


def _grant(db, library_id, principal):
    row = db.get(LibraryGrant, (library_id, "user", str(principal.user_id)))
    expiry = utc(row.expires_at) if row else None
    if expiry and expiry <= now():
        return None
    return row


def library_read_scope(principal):
    user = str(principal.user_id)
    has_grant = select(LibraryGrant.library_id).where(
        LibraryGrant.library_id == Library.id, LibraryGrant.subject_type == "user",
        LibraryGrant.subject_id == user, or_(LibraryGrant.expires_at.is_(None), LibraryGrant.expires_at > now()),
    ).exists()
    return (Library.tenant_id == str(principal.tenant_id),
            or_(Library.created_by == user, Library.visibility == "tenant",
                (Library.visibility == "shared") & has_grant))


def access(db, library, principal, level="read"):
    if library.tenant_id != str(principal.tenant_id):
        raise HTTPException(404, "知识库不存在")
    if library.created_by == str(principal.user_id):
        return "manage"
    if library.visibility == "private":
        raise HTTPException(404, "知识库不存在")
    grant = _grant(db, library.id, principal)
    if not grant:
        if library.visibility == "tenant" and level == "read":
            return "read"
        raise HTTPException(403 if library.visibility == "tenant" else 404,
                            "知识库权限不足" if library.visibility == "tenant" else "知识库不存在")
    rank = {"read": 1, "write": 2, "manage": 3}
    if rank[grant.permission] < rank[level]:
        raise HTTPException(403, "知识库权限不足")
    return grant.permission


def _delete_mode(row, principal) -> DeleteMode | None:
    return "direct" if row.visibility == "private" else team_delete_mode(principal, "knowledge.delete_team")


def library_row(row, access_level, creator_username=None, principal=None, pending_action=None):
    manage = access_level == "manage" and principal is not None and principal.allows("knowledge.write")
    shared = row.visibility != "private"
    delete_mode = _delete_mode(row, principal) if manage and not pending_action else None
    return {"can_edit": manage and (not shared or permits(principal, "knowledge.edit_team")) and not pending_action,
            "can_delete": delete_mode is not None, "delete_mode": delete_mode,
            "can_unshare": manage and shared and permits(principal, "knowledge.unshare_team") and not pending_action,
            "pending_action": pending_action.action if pending_action else None,
            "withdraw_approval_id": withdraw_approval_id(pending_action, principal) if principal else None, "creator_username": creator_username, "id": row.id, "name": row.name, "description": row.description, "visibility": row.visibility,
            "status": row.status, "access": access_level, "created_at": row.created_at.isoformat(),
            "updated_at": row.updated_at.isoformat()}


class LibraryInput(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    description: str = Field(default="", max_length=2000)
    visibility: str = Field(default="private", pattern="^(private|shared|tenant)$")


class LibraryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)
    description: str = Field(default="", max_length=2000)


class GrantInput(BaseModel):
    subject_type: str = Field(pattern="^(user|agent)$")
    subject_id: str = Field(min_length=1, max_length=64)
    permission: str = Field(pattern="^(read|write|manage)$")
    expires_at: datetime | None = None


class FolderInput(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    parent_id: str | None = None


class AttachInput(BaseModel):
    upload_id: UUID
    folder_id: str | None = None


class ImportPersonalFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entry_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    folder_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")


class SyncInput(BaseModel):
    destination: str = Field(min_length=1, max_length=255)


def get_library(db, library_id, principal, level="read", *, lock=False):
    row = db.get(Library, library_id, with_for_update={"key_share": True} if lock else None)
    if row is None:
        raise HTTPException(404, "知识库不存在")
    permission = access(db, row, principal, level)
    return row, permission


@router.get("/libraries")
def list_libraries(request: Request, visibility: str | None = None, q: str | None = None,
                   permission: str | None = Query(default=None, pattern="^(read|write|manage)$"),
                   writable: bool = False,
                   offset: int = Query(default=0, ge=0), limit: int = Query(default=50, ge=1, le=100),
                   principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        rows = list(session.scalars(select(Library).where(*library_read_scope(principal)).order_by(Library.created_at.desc())))
        items = []
        for row in rows:
            try:
                level = access(session, row, principal)
            except HTTPException as error:
                if error.status_code in (403, 404):
                    continue
                raise
            if visibility and row.visibility != visibility:
                continue
            if permission and level != permission:
                continue
            if writable and (level == "read" or not principal.allows("knowledge.write")):
                continue
            if q and q.strip().casefold() not in f"{row.name} {row.description}".casefold():
                continue
            items.append((row, level))
        visible = items[offset:offset + limit]
        creators = usernames_by_id(session, principal.tenant_id, (row.created_by for row, _ in visible))
        actions = pending_requests(session, principal.tenant_id, "knowledge", [row.id for row, _ in visible])
        result = [library_row(row, level, creators.get(row.created_by), principal, actions.get(row.id))
                  for row, level in visible]
    return {"items": result, "total": len(items), "offset": offset, "limit": limit}


@router.post("/libraries", status_code=201)
def create_library(request: Request, payload: LibraryInput, principal: Principal = writer):
    if payload.visibility != "private":
        require_permission(principal, "knowledge.share")
    db = db_for(request)
    row = Library(id=uuid4().hex, tenant_id=str(principal.tenant_id), created_by=str(principal.user_id),
                  name=payload.name.strip(), description=payload.description.strip(), visibility=payload.visibility)
    if not row.name:
        raise HTTPException(422, "名称不能为空")
    with db.session() as session, session.begin():
        session.add(row)
        session.flush()
        record(session, request, action="knowledge.create", kind="新增", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={"visibility": row.visibility})
        result = library_row(row, "manage", principal.username or None, principal)
    return result


@router.get("/libraries/search")
def search_libraries(request: Request, q: str, library_id: str | None = None, folder_id: str | None = None,
                    document_id: str | None = None, limit: int = Query(default=10, ge=1, le=100),
                    principal: Principal = Depends(require("knowledge.read"))):
    if not q.strip():
        raise HTTPException(422, "检索词不能为空")
    if ((folder_id or document_id) and not library_id) or (folder_id and document_id):
        raise HTTPException(422, "请选择一个知识库及检索范围")
    with db_for(request).session() as session:
        if library_id:
            row, _ = get_library(session, library_id, principal)
            allowed = [row.id]
        else:
            allowed = []
            for row in session.scalars(select(Library).where(Library.tenant_id == str(principal.tenant_id))):
                try:
                    access(session, row, principal)
                except HTTPException:
                    continue
                allowed.append(row.id)
        if folder_id and session.scalar(select(LibraryFolder.id).where(
            LibraryFolder.id == folder_id, LibraryFolder.library_id == library_id,
        )) is None:
            raise HTTPException(404, "目录不存在")
        if document_id and session.scalar(select(LibraryDocument.id).where(
            LibraryDocument.id == document_id, LibraryDocument.library_id == library_id,
        )) is None:
            raise HTTPException(404, "文档不存在")
        return search_index(session, allowed, q, limit, folder_id=folder_id, document_id=document_id)


@router.get("/libraries/{library_id}")
def get_library_route(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        row, level = get_library(session, library_id, principal)
        creators = usernames_by_id(session, principal.tenant_id, [row.created_by])
        actions = pending_requests(session, principal.tenant_id, "knowledge", [row.id])
        return library_row(row, level, creators.get(row.created_by), principal, actions.get(row.id))


@router.put("/libraries/{library_id}")
def update_library(request: Request, library_id: str, payload: LibraryUpdate, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        lock_sharing(session, principal.tenant_id)
        row, _ = get_library(session, library_id, principal, "manage")
        if row.visibility != "private":
            require_permission(principal, "knowledge.edit_team")
        protect_pending_request(session, principal, "knowledge", row.id)
        row.name, row.description, row.updated_at = payload.name.strip(), payload.description.strip(), now()
        if not row.name:
            raise HTTPException(422, "名称不能为空")
        record(session, request, action="knowledge.update", kind="变更", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={"name": row.name})
        creators = usernames_by_id(session, principal.tenant_id, [row.created_by])
        return library_row(row, "manage", creators.get(row.created_by), principal)


@router.delete("/libraries/{library_id}", status_code=204, responses={202: {"description": "已提交删除申请"}})
def delete_library(request: Request, library_id: str, principal: Principal = writer,
                   expected_mode: DeleteMode | None = None):
    with db_for(request).session() as session, session.begin():
        lock_sharing(session, principal.tenant_id)
        row, _ = get_library(session, library_id, principal, "manage")
        mode = _delete_mode(row, principal)
        if mode is None:
            raise HTTPException(403, "当前角色无权删除此知识库")
        protect_pending_request(session, principal, "knowledge", row.id)
        check_delete_mode(mode, expected_mode)
        if mode == "approval":
            submit(session, principal, "knowledge", row.id, row.name, "delete")
            return Response(status_code=202)
        record(session, request, action="knowledge.delete", kind="删除", target_type="knowledge",
               target_id=row.id, target_name=row.name)
        session.delete(row)
    # Uploaded bytes remain managed by the upload object lifecycle.
    return Response(status_code=204)


@router.post("/libraries/{library_id}/unshare", status_code=202)
def unshare_library(request: Request, library_id: str, principal: Principal = writer):
    require_permission(principal, "knowledge.unshare_team")
    with db_for(request).session() as session, session.begin():
        lock_sharing(session, principal.tenant_id)
        row, _ = get_library(session, library_id, principal, "manage")
        if row.visibility == "private":
            raise HTTPException(409, "该知识库已是个人")
        submit(session, principal, "knowledge", row.id, row.name, "unshare")
        record(session, request, action="knowledge.unshare", kind="变更", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={"visibility": "private"})
    return Response(status_code=202)


def apply_library_decision(session, approval, approved):
    row = session.get(Library, approval.target_id)
    if row is None or row.tenant_id != approval.tenant_id or row.visibility == "private":
        raise HTTPException(409, "共享知识库已不存在")
    if not approved:
        return
    if approval.action == "delete":
        session.delete(row)
    else:
        row.visibility, row.updated_at = "private", now()


@router.get("/libraries/{library_id}/folders")
def list_folders(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        row, _ = get_library(session, library_id, principal)
        items = list(session.scalars(select(LibraryFolder).where(LibraryFolder.library_id == row.id).order_by(LibraryFolder.name)))
        return {"items": [{"id": item.id, "name": item.name, "parent_id": item.parent_id} for item in items]}


@router.post("/libraries/{library_id}/folders", status_code=201)
def create_folder(request: Request, library_id: str, payload: FolderInput, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "write")
        name = payload.name.strip()
        if not name or "/" in name or "\\" in name:
            raise HTTPException(422, "目录名称无效")
        if payload.parent_id and session.scalar(select(LibraryFolder.id).where(LibraryFolder.id == payload.parent_id, LibraryFolder.library_id == row.id)) is None:
            raise HTTPException(404, "父目录不存在")
        if session.scalar(select(LibraryFolder.id).where(LibraryFolder.library_id == row.id, LibraryFolder.parent_id == payload.parent_id, LibraryFolder.name == name)):
            raise HTTPException(409, "同级目录已存在")
        folder = LibraryFolder(id=uuid4().hex, library_id=row.id, parent_id=payload.parent_id, name=name)
        session.add(folder)
        session.flush()
        record(session, request, action="knowledge.folder", kind="新增", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={"folder": folder.name})
        return {"id": folder.id, "name": folder.name, "parent_id": folder.parent_id}


@router.delete("/libraries/{library_id}/folders/{folder_id}", status_code=204)
def delete_folder(request: Request, library_id: str, folder_id: str, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "write")
        folder = session.scalar(select(LibraryFolder).where(
            LibraryFolder.id == folder_id, LibraryFolder.library_id == row.id,
        ).with_for_update())
        if folder is None:
            raise HTTPException(404, "目录不存在")
        if session.scalar(select(LibraryFolder.id).where(LibraryFolder.parent_id == folder.id)) or session.scalar(select(LibraryDocument.id).where(LibraryDocument.folder_id == folder.id)):
            raise HTTPException(409, "目录非空")
        record(session, request, action="knowledge.folder", kind="删除", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={"folder": folder.name})
        session.delete(folder)
    return Response(status_code=204)


@router.get("/libraries/{library_id}/documents")
def list_documents(request: Request, library_id: str, folder_id: str | None = None, q: str | None = None,
                   principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        row, _ = get_library(session, library_id, principal)
        query = select(LibraryDocument).where(LibraryDocument.library_id == row.id)
        if folder_id is not None:
            query = query.where(LibraryDocument.folder_id == folder_id)
        if q:
            query = query.where(LibraryDocument.name.ilike("%" + q[:100] + "%"))
        rows = session.execute(query.add_columns(IndexEntry.state).outerjoin(IndexEntry)
                               .order_by(LibraryDocument.created_at.desc()))
        return {"items": [{"id": d.id, "name": d.name, "size": d.size, "content_type": d.content_type,
                           "folder_id": d.folder_id, "created_at": d.created_at.isoformat(),
                           "index_status": state or "pending"} for d, state in rows]}


def require_document_folder(session, library_id, folder_id):
    if folder_id is not None and session.scalar(select(LibraryFolder.id).where(
        LibraryFolder.id == folder_id, LibraryFolder.library_id == library_id,
    ).with_for_update()) is None:
        raise HTTPException(404, "目录不存在")


def register_document(session, library, principal, upload_id, folder_id, file):
    existing = session.scalar(select(LibraryDocument).where(LibraryDocument.upload_id == upload_id))
    if existing is not None:
        if existing.uploaded_by != principal.user_id:
            raise HTTPException(404, "上传不存在")
        if existing.library_id != library.id:
            raise HTTPException(409, "该上传文件已关联到其他知识库")
        doc = existing
    else:
        doc = LibraryDocument(id=uuid4().hex, library_id=library.id, upload_id=upload_id, folder_id=folder_id,
                              name=file["name"], content_type=file["content_type"], size=file["size"],
                              object_key=file["key"], uploaded_by=principal.user_id)
        session.add(doc)
        session.flush()
        destination = library.sync_destination or "unconfigured"
        session.add(KnowledgeDelivery(id=uuid4().hex, library_id=library.id, document_id=doc.id, destination=destination))
    return {"id": doc.id, "name": doc.name, "size": doc.size, "folder_id": doc.folder_id}


@router.post("/libraries/{library_id}/documents", status_code=201)
def attach_document(request: Request, library_id: str, payload: AttachInput, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        library, _ = get_library(session, library_id, principal, "write")
        require_document_folder(session, library.id, payload.folder_id)
        upload = owned_upload(session, payload.upload_id, principal, lock=True, shared_only=True)
        if upload.status != "completed":
            raise HTTPException(409, "上传尚未完成")
        result = register_document(session, library, principal, str(upload.id), payload.folder_id, {
            "name": upload.name, "content_type": upload.content_type, "size": upload.size, "key": upload.object_key,
        })
        record(session, request, action="knowledge.document", kind="新增", target_type="knowledge",
               target_id=library.id, target_name=library.name, changes={"document": result["name"]})
        return result


@router.post("/libraries/{library_id}/documents/from-personal-file", status_code=201)
def import_personal_file(request: Request, library_id: str, payload: ImportPersonalFile, principal: Principal = writer):
    if not principal.allows("uploads.read"):
        raise HTTPException(403, "没有读取个人文件的权限")
    with db_for(request).session() as session, session.begin():
        lock_tree(session, principal)
        library, _ = get_library(session, library_id, principal, "write", lock=True)
        require_document_folder(session, library.id, payload.folder_id)
        file = read_file_references(session, principal, [payload.entry_id])[0]
        reference = uuid5(NAMESPACE_URL, f"knowledge:{library.id}:{payload.folder_id or ''}:{payload.entry_id}")
        result = register_document(session, library, principal, str(reference), payload.folder_id, file)
        record(session, request, action="knowledge.document", kind="新增", target_type="knowledge",
               target_id=library.id, target_name=library.name, changes={"document": result["name"]})
        return result


def get_document(session, library_id, document_id, principal):
    row, _ = get_library(session, library_id, principal)
    doc = session.scalar(select(LibraryDocument).where(LibraryDocument.id == document_id, LibraryDocument.library_id == row.id))
    if doc is None:
        raise HTTPException(404, "文档不存在")
    return doc


def object_stream(store, key):
    response = store._client.get_object(store.bucket, key)
    try:
        yield from response.stream(64 * 1024)
    finally:
        response.close()
        response.release_conn()


@router.get("/libraries/{library_id}/documents/{document_id}/download")
def download_document(request: Request, library_id: str, document_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db, store = db_for(request), request.app.state.store
    if not store.available:
        raise HTTPException(503, "对象存储暂时不可用")
    with db.session() as session:
        doc = get_document(session, library_id, document_id, principal)
        name, key, media, size = doc.name, doc.object_key, doc.content_type, doc.size
    return StreamingResponse(object_stream(store, key), media_type=media, headers={
        "Content-Disposition": "attachment; filename*=UTF-8''" + quote(name, safe=""),
        "Content-Length": str(size), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    })


@router.get("/libraries/{library_id}/documents/{document_id}/preview")
def preview_document(request: Request, library_id: str, document_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db, store = db_for(request), request.app.state.store
    if not store.available:
        raise HTTPException(503, "对象存储暂时不可用")
    with db.session() as session:
        doc = get_document(session, library_id, document_id, principal)
        key, size, media = doc.object_key, doc.size, doc.content_type
    if size > 1024 * 1024 or not (media.startswith("text/") or media in {"application/json", "application/xml"}):
        return {"preview_url": f"/api/v1/libraries/{library_id}/documents/{document_id}/download", "text": None, "truncated": size > 1024 * 1024}
    response = store._client.get_object(store.bucket, key)
    try:
        text = response.read(1024 * 1024 + 1).decode("utf-8", errors="replace")
    finally:
        response.close(); response.release_conn()
    return {"text": text[:1024 * 1024], "truncated": len(text) > 1024 * 1024}


@router.delete("/libraries/{library_id}/documents/{document_id}", status_code=204)
def delete_document(request: Request, library_id: str, document_id: str, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        doc = get_document(session, library_id, document_id, principal)
        if access(session, session.get(Library, library_id), principal, "write") == "read":
            raise HTTPException(403, "知识库权限不足")
        record(session, request, action="knowledge.document", kind="删除", target_type="knowledge",
               target_id=library_id, changes={"document": doc.name})
        session.delete(doc)
    return Response(status_code=204)


def grant_subject_query(subject_type, principal):
    if subject_type == "user":
        return select(User.id, User.display_name, User.username).where(
            User.tenant_id == principal.tenant_id, User.enabled.is_(True), User.deleted_at.is_(None),
        ), User.id, User.display_name, User.username

    from app.agents_domain.models import AgentRecord
    from app.agents_domain.routes import _visible

    return select(AgentRecord.id, AgentRecord.name, AgentRecord.visibility).where(
        *_visible(principal), AgentRecord.status == "published", AgentRecord.visibility.in_(("private", "team")),
    ), AgentRecord.id, AgentRecord.name, AgentRecord.visibility


@router.get("/libraries/{library_id}/grants/subjects")
def search_grant_subjects(request: Request, library_id: str, subject_type: Literal["user", "agent"],
                          q: str = Query(default="", max_length=128), principal: Principal = writer):
    with db_for(request).session() as session:
        row, _ = get_library(session, library_id, principal, "manage")
        if row.visibility == "private":
            raise HTTPException(409, "个人知识库不能授权共享")
        query, subject_id, name, detail = grant_subject_query(subject_type, principal)
        if term := q.strip():
            filters = [name.icontains(term, autoescape=True), subject_id == term]
            if subject_type == "user":
                filters.append(detail.icontains(term, autoescape=True))
            query = query.where(or_(*filters))
        rows = session.execute(query.order_by(name, subject_id).limit(24))
        return {"items": [{"id": key, "name": label, "detail": detail} for key, label, detail in rows]}


@router.put("/libraries/{library_id}/grants")
def grant_access(request: Request, library_id: str, payload: GrantInput, principal: Principal = writer):
    db = db_for(request)
    expires_at = utc(payload.expires_at)
    if expires_at and expires_at <= now():
        raise HTTPException(422, "到期时间必须晚于当前时间")
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "manage")
        if row.visibility == "private":
            raise HTTPException(409, "个人知识库不能授权共享")
        if payload.subject_type == "user":
            subject = session.get(User, payload.subject_id)
            if subject is None or subject.tenant_id != row.tenant_id or not subject.enabled or subject.deleted_at is not None:
                raise HTTPException(404, "授权用户不存在")
        grant = session.get(LibraryGrant, (row.id, payload.subject_type, payload.subject_id))
        if grant is None:
            grant = LibraryGrant(library_id=row.id, subject_type=payload.subject_type, subject_id=payload.subject_id,
                                 permission=payload.permission, expires_at=expires_at, created_by=str(principal.user_id))
            session.add(grant)
        else:
            grant.permission, grant.expires_at = payload.permission, expires_at
        record(session, request, action="knowledge.grant", kind="变更", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={
                   "subject_type": grant.subject_type, "subject_id": grant.subject_id,
                   "permission": grant.permission})
        return {"subject_type": grant.subject_type, "subject_id": grant.subject_id, "permission": grant.permission,
                "expires_at": grant.expires_at.isoformat() if grant.expires_at else None}


@router.get("/libraries/{library_id}/grants")
def list_grants(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        row, _ = get_library(session, library_id, principal, "manage")
        grants = list(session.scalars(select(LibraryGrant).where(
            LibraryGrant.library_id == row.id, LibraryGrant.permission != REVOKED_AGENT_GRANT,
        )))
        names = {}
        for subject_type in ("user", "agent"):
            ids = {grant.subject_id for grant in grants if grant.subject_type == subject_type}
            if ids:
                query, subject_id, _, _ = grant_subject_query(subject_type, principal)
                names.update({(subject_type, key): label for key, label, _ in session.execute(query.where(subject_id.in_(ids)))})
        return {"items": [
            {"subject_type": g.subject_type, "subject_id": g.subject_id,
             "subject_name": names.get((g.subject_type, g.subject_id)), "permission": g.permission,
             "expires_at": g.expires_at.isoformat() if g.expires_at else None} for g in grants
        ]}


@router.delete("/libraries/{library_id}/grants/{subject_type}/{subject_id}", status_code=204)
def revoke_grant(request: Request, library_id: str, subject_type: str, subject_id: str, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "manage")
        grant = session.get(LibraryGrant, (row.id, subject_type, subject_id))
        if grant is None or grant.permission == REVOKED_AGENT_GRANT:
            raise HTTPException(404, "授权不存在")
        if subject_type == "agent":
            # Keep explicit revocation distinct from the absence of a separate grant for a binding.
            grant.permission, grant.expires_at = REVOKED_AGENT_GRANT, None
        else:
            session.delete(grant)
        record(session, request, action="knowledge.grant", kind="删除", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={"subject_type": subject_type, "subject_id": subject_id})
    return Response(status_code=204)


@router.get("/libraries/{library_id}/connection-check")
def connection_check(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    with db_for(request).session() as session:
        get_library(session, library_id, principal)
        counts = dict(session.execute(select(IndexEntry.state, func.count(LibraryDocument.id))
            .select_from(LibraryDocument).outerjoin(IndexEntry)
            .where(LibraryDocument.library_id == library_id).group_by(IndexEntry.state)).all())
    pending = sum(counts.get(status, 0) for status in (None, *PENDING_INDEX_STATES))
    ready = counts.get("ready", 0)
    unavailable = sum(counts.get(status, 0) for status in ("unsupported", "ocr_empty", "ocr_limited"))
    return {"configured": True, "status": "healthy", "mode": "bm25",
            "message": f"BM25 检索可用，已索引 {ready} 份，待处理 {pending} 份，无可索引内容 {unavailable} 份"}


@router.get("/libraries/{library_id}/service-status")
def service_status(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        row, _ = get_library(session, library_id, principal)
        graph = getattr(request.app.state, "knowledge_graph", None)
        sync = getattr(request.app.state, "knowledge_delivery", None)
        return {"graph_configured": callable(getattr(graph, "get_graph", None)),
                "sync_configured": callable(sync), "destination_configured": bool(row.sync_destination),
                "destination": row.sync_destination}


@router.get("/libraries/{library_id}/graph")
async def graph(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        row, _ = get_library(session, library_id, principal)
        folders = list(session.scalars(select(LibraryFolder).where(LibraryFolder.library_id == row.id)))
        docs = list(session.scalars(select(LibraryDocument).where(LibraryDocument.library_id == row.id)))
        nodes = [{"id": f.id, "type": "folder", "name": f.name} for f in folders]
        nodes += [{"id": d.id, "type": "document", "name": d.name} for d in docs]
        edges = [{"from": f.parent_id, "to": f.id, "relation": "contains"} for f in folders if f.parent_id]
        edges += [{"from": d.folder_id, "to": d.id, "relation": "contains"} for d in docs if d.folder_id]
        service = getattr(request.app.state, "knowledge_graph", None)
        get_graph = getattr(service, "get_graph", None)
        if callable(get_graph):
            result = get_graph(row.id)
            import inspect
            if inspect.isawaitable(result):
                result = await result
            return {"configured": True, **result}
        return {"configured": False, "nodes": nodes, "edges": edges}


@router.put("/libraries/{library_id}/sync-target")
def set_sync_target(request: Request, library_id: str, payload: SyncInput, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "manage")
        row.sync_destination = payload.destination
        session.query(KnowledgeDelivery).filter(KnowledgeDelivery.library_id == row.id, KnowledgeDelivery.status == "waiting", KnowledgeDelivery.destination == "unconfigured").update({KnowledgeDelivery.destination: payload.destination})
        record(session, request, action="knowledge.sync", kind="变更", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={"destination": payload.destination})
        configured = callable(getattr(request.app.state, "knowledge_delivery", None))
    return {"destination": payload.destination, "status": "configured" if configured else "adapter_unconfigured"}


@router.post("/libraries/{library_id}/documents/{document_id}/sync", status_code=201)
def sync_document(request: Request, library_id: str, document_id: str, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "write")
        doc = session.scalar(select(LibraryDocument).where(LibraryDocument.id == document_id, LibraryDocument.library_id == row.id))
        if doc is None:
            raise HTTPException(404, "文档不存在")
        job = KnowledgeDelivery(id=uuid4().hex, library_id=row.id, document_id=doc.id,
                                destination=row.sync_destination or "unconfigured", status="waiting")
        session.add(job)
        session.flush()
        record(session, request, action="knowledge.sync", kind="新增", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={"document": doc.name})
        return {"id": job.id, "document_id": job.document_id, "destination": job.destination,
                "status": job.status, "attempts": job.attempts, "last_error": job.last_error}


@router.get("/libraries/{library_id}/deliveries")
def deliveries(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        row, _ = get_library(session, library_id, principal)
        items = list(session.scalars(select(KnowledgeDelivery).where(KnowledgeDelivery.library_id == row.id).order_by(KnowledgeDelivery.created_at.desc())))
        return {"items": [{"id": x.id, "document_id": x.document_id, "destination": x.destination,
                           "status": x.status, "attempts": x.attempts, "last_error": x.last_error} for x in items]}


@router.post("/libraries/{library_id}/deliveries/{delivery_id}/retry")
def retry_delivery(request: Request, library_id: str, delivery_id: str, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "write")
        item = session.scalar(select(KnowledgeDelivery).where(KnowledgeDelivery.id == delivery_id, KnowledgeDelivery.library_id == row.id))
        if not item or item.status not in {"failed", "waiting"}:
            raise HTTPException(409, "同步任务当前不可重试")
        item.status, item.last_error = "waiting", None
        record(session, request, action="knowledge.sync", kind="变更", target_type="knowledge",
               target_id=row.id, target_name=row.name, changes={"status": item.status})
        return {"id": item.id, "status": item.status}


def process_delivery(database, store, deliver=None):
    """Atomically claim a durable delivery and stream its source to an injected connector."""
    if not database.available or deliver is None:
        return False
    with database.session() as session, session.begin():
        candidate = select(KnowledgeDelivery.id).where(
            KnowledgeDelivery.status.in_(["waiting", "failed"])
        ).order_by(KnowledgeDelivery.created_at).limit(1).scalar_subquery()
        try:
            claimed_id = session.execute(update(KnowledgeDelivery).where(
                KnowledgeDelivery.id == candidate,
                KnowledgeDelivery.status.in_(["waiting", "failed"]),
            ).values(status="sending", attempts=KnowledgeDelivery.attempts + 1).returning(KnowledgeDelivery.id)).scalar_one_or_none()
        except Exception:
            return False
        if not claimed_id:
            return False
        job = session.get(KnowledgeDelivery, claimed_id)
        job_id, dest, doc_id = job.id, job.destination, job.document_id
        doc = session.get(LibraryDocument, doc_id)
        key = doc.object_key if doc else None
        if key is None:
            job.status, job.last_error = "failed", "文档记录不存在"
            return True
    try:
        deliver(job_id, dest, doc, object_stream(store, key))
    except Exception as error:
        with database.session() as session, session.begin():
            job = session.get(KnowledgeDelivery, job_id)
            job.status, job.last_error = "failed", str(error)[:1000]
    else:
        with database.session() as session, session.begin():
            job = session.get(KnowledgeDelivery, job_id)
            job.status, job.last_error = "sent", None
    return True


def agent_grant(session, library_id, agent_id):
    return session.get(LibraryGrant, (library_id, "agent", str(agent_id)))


def active_agent_grant(grant):
    if grant is None or grant.permission not in ("read", "write", "manage"):
        return None
    expiry = utc(grant.expires_at)
    return grant.permission if expiry is None or expiry > now() else None


def agent_permission(session, library, tenant_id, actor):
    if library.tenant_id != str(tenant_id) or library.visibility == "private":
        return None
    if library.visibility == "tenant":
        return "read"
    return active_agent_grant(agent_grant(session, library.id, actor))


@agent_router.get("/libraries")
def list_agent_libraries(request: Request, visibility: str | None = None, q: str | None = None,
                         ):
    tenant_id, actor = request.state.tenant, request.state.actor
    db = db_for(request)
    with db.session() as session:
        rows = list(session.scalars(select(Library).where(Library.tenant_id == str(tenant_id)).order_by(Library.created_at.desc())))
        items = []
        for row in rows:
            permission = agent_permission(session, row, tenant_id, actor)
            if not permission or (visibility and row.visibility != visibility):
                continue
            if q and q.strip().casefold() not in f"{row.name} {row.description}".casefold():
                continue
            items.append(library_row(row, permission))
    return {"items": items[:100], "total": len(items)}


@agent_router.get("/libraries/{library_id}/documents")
def list_agent_documents(request: Request, library_id: str):
    db = db_for(request)
    with db.session() as session:
        row = session.get(Library, library_id)
        if row is None or not agent_permission(session, row, request.state.tenant, request.state.actor):
            raise HTTPException(404, "知识库不存在")
        docs = list(session.scalars(select(LibraryDocument).where(LibraryDocument.library_id == row.id).order_by(LibraryDocument.created_at.desc()).limit(100)))
        return {"items": [{"id": d.id, "name": d.name, "size": d.size, "content_type": d.content_type,
                           "folder_id": d.folder_id, "created_at": d.created_at.isoformat()} for d in docs]}


@agent_router.post("/libraries/{library_id}/folders", status_code=201)
def create_agent_folder(request: Request, library_id: str, payload: FolderInput):
    db = db_for(request)
    with db.session() as session, session.begin():
        row = session.get(Library, library_id)
        permission = agent_permission(session, row, request.state.tenant, request.state.actor) if row else None
        if not permission:
            raise HTTPException(404, "知识库不存在")
        if permission == "read":
            raise HTTPException(403, "知识库权限不足")
        name = payload.name.strip()
        if not name or "/" in name or "\\" in name:
            raise HTTPException(422, "目录名称无效")
        if payload.parent_id and session.scalar(select(LibraryFolder.id).where(LibraryFolder.id == payload.parent_id, LibraryFolder.library_id == row.id)) is None:
            raise HTTPException(404, "父目录不存在")
        if session.scalar(select(LibraryFolder.id).where(LibraryFolder.library_id == row.id, LibraryFolder.parent_id == payload.parent_id, LibraryFolder.name == name)):
            raise HTTPException(409, "同级目录已存在")
        folder = LibraryFolder(id=uuid4().hex, library_id=row.id, parent_id=payload.parent_id, name=name)
        session.add(folder)
        session.flush()
        return {"id": folder.id, "name": folder.name, "parent_id": folder.parent_id}


@agent_router.get("/search")
def search_agent_libraries(request: Request, q: str, library_id: str | None = None,
                           limit: int = Query(default=10, ge=1, le=100)):
    if not q.strip():
        raise HTTPException(422, "检索词不能为空")
    tenant_id, actor = request.state.tenant, request.state.actor
    with db_for(request).session() as session:
        candidates = select(Library).where(Library.tenant_id == str(tenant_id))
        if library_id:
            candidates = candidates.where(Library.id == library_id)
        allowed = [row.id for row in session.scalars(candidates) if agent_permission(session, row, tenant_id, actor)]
        if library_id and not allowed:
            raise HTTPException(404, "知识库不存在")
        return search_index(session, allowed, q, limit)
