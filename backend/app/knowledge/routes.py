"""Tenant scoped document libraries, ACLs, and streaming object access."""
from datetime import datetime, timezone
from io import BytesIO
from urllib.parse import quote
from uuid import UUID, uuid4

import anyio
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, update

from app.identity import Principal, require
from app.identity.creator_names import usernames_by_id
from app.identity.models import User
from app.integrations import authorize
from app.uploads.service import Upload, owned_upload
from app.schemas import Search
from .models import KnowledgeDelivery, Library, LibraryDocument, LibraryFolder, LibraryGrant

router = APIRouter(tags=["knowledge libraries"])
agent_router = APIRouter(prefix="/agent-knowledge", dependencies=[Depends(authorize)], tags=["agent knowledge"])
reader = Depends(require("knowledge.read"))
writer = Depends(require("knowledge.write"))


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


def library_row(row, access_level, creator_username=None):
    return {"creator_username": creator_username, "id": row.id, "name": row.name, "description": row.description, "visibility": row.visibility,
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


class SyncInput(BaseModel):
    destination: str = Field(min_length=1, max_length=255)


def get_library(db, library_id, principal, level="read"):
    row = db.get(Library, library_id)
    if row is None:
        raise HTTPException(404, "知识库不存在")
    permission = access(db, row, principal, level)
    return row, permission


@router.get("/libraries")
def list_libraries(request: Request, visibility: str | None = None, q: str | None = None,
                   offset: int = Query(default=0, ge=0), limit: int = Query(default=50, ge=1, le=100),
                   principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        rows = list(session.scalars(select(Library).where(Library.tenant_id == str(principal.tenant_id)).order_by(Library.created_at.desc())))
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
            if q and q.strip().casefold() not in f"{row.name} {row.description}".casefold():
                continue
            items.append((row, level))
        visible = items[offset:offset + limit]
        creators = usernames_by_id(session, principal.tenant_id, (row.created_by for row, _ in visible))
        result = [library_row(row, level, creators.get(row.created_by)) for row, level in visible]
    return {"items": result, "total": len(items), "offset": offset, "limit": limit}


@router.post("/libraries", status_code=201)
def create_library(request: Request, payload: LibraryInput, principal: Principal = writer):
    db = db_for(request)
    row = Library(id=uuid4().hex, tenant_id=str(principal.tenant_id), created_by=str(principal.user_id),
                  name=payload.name.strip(), description=payload.description.strip(), visibility=payload.visibility)
    if not row.name:
        raise HTTPException(422, "名称不能为空")
    with db.session() as session, session.begin():
        session.add(row)
        session.flush()
        result = library_row(row, "manage", principal.username or None)
    return result


@router.get("/libraries/search")
async def search_libraries(request: Request, q: str, library_id: str | None = None, limit: int = Query(default=10, ge=1, le=100),
                    principal: Principal = Depends(require("knowledge.read"))):
    if not q.strip() or not 1 <= limit <= 100:
        raise HTTPException(422, "检索条件无效")
    db, store = db_for(request), request.app.state.store
    with db.session() as session:
        rows = list(session.scalars(select(Library).where(Library.tenant_id == str(principal.tenant_id))))
        allowed = []
        for row in rows:
            try:
                access(session, row, principal)
                if library_id is None or row.id == library_id:
                    allowed.append(row.id)
            except HTTPException:
                continue
        if library_id and library_id not in allowed:
            raise HTTPException(404, "知识库不存在")
        docs = list(session.scalars(select(LibraryDocument).where(LibraryDocument.library_id.in_(allowed)))) if allowed else []
    return await search_library_content(store, getattr(request.app.state, "kb", None), q, allowed, docs, limit)


async def search_library_content(store, kb, q, allowed, docs, limit):
    if not allowed:
        return {"items": [], "partial": False}
    # Use the established adapter when an adapter implementation is present. The local streaming fallback
    # supports isolated tests and deployments without a configured upstream index.
    if kb is not None and callable(getattr(kb, "search", None)) and getattr(kb, "base", ""):
        result = await kb.search(Search(query=q.strip(), base_ids=allowed, limit=limit))
        upstream = result.get("hits", []) if isinstance(result, dict) else getattr(result, "hits", [])
        owned_docs = {doc.id: doc.library_id for doc in docs}
        hits = []
        for hit in upstream:
            if not isinstance(hit, dict):
                continue
            base_id = hit.get("base_id") or hit.get("library_id")
            doc_id = hit.get("document_id")
            if base_id not in allowed and (not doc_id or owned_docs.get(str(doc_id)) not in allowed):
                continue
            hits.append(hit)
            if len(hits) >= limit:
                break
        return {"items": hits, "partial": False}
    return await anyio.to_thread.run_sync(search_local_documents, store, q, docs, limit)


def search_local_documents(store, q, docs, limit):
    hits = []
    remaining = 8 * 1024 * 1024
    partial = False
    if store.available:
        for doc in docs[:100]:
            if not (doc.content_type.startswith("text/") or doc.content_type in {"application/json", "application/xml"}):
                continue
            if remaining <= 0:
                partial = True
                break
            obj = store._client.get_object(store.bucket, doc.object_key)
            try:
                tail = b""
                for chunk in obj.stream(64 * 1024):
                    if len(chunk) > remaining:
                        chunk = chunk[:remaining]
                        partial = True
                    remaining -= len(chunk)
                    data = tail + chunk
                    text = data.decode("utf-8", errors="ignore")
                    pos = text.casefold().find(q.strip().casefold())
                    if pos >= 0:
                        hits.append({"document_id": doc.id, "text": text[max(0, pos-100):pos+300], "score": 1.0})
                        break
                    tail = data[-512:]
                    if partial or remaining <= 0:
                        partial = True
                        break
            finally:
                obj.close(); obj.release_conn()
            if len(hits) >= limit or partial:
                break
    return {"items": hits, "partial": partial}
    hits = []
    if store.available:
        for doc in docs:
            obj = store._client.get_object(store.bucket, doc.object_key)
            try:
                tail = b""
                for chunk in obj.stream(64 * 1024):
                    data = tail + chunk
                    text = data.decode("utf-8", errors="ignore")
                    pos = text.lower().find(q.strip().lower())
                    if pos >= 0:
                        hits.append({"document_id": doc.id, "text": text[max(0, pos-100):pos+300], "score": 1.0})
                        break
                    tail = data[-512:]
            finally:
                obj.close(); obj.release_conn()
            if len(hits) >= limit:
                break
    return {"items": hits}


@router.get("/libraries/{library_id}")
def get_library_route(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        row, level = get_library(session, library_id, principal)
        creators = usernames_by_id(session, principal.tenant_id, [row.created_by])
        return library_row(row, level, creators.get(row.created_by))


@router.put("/libraries/{library_id}")
def update_library(request: Request, library_id: str, payload: LibraryUpdate, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "manage")
        row.name, row.description, row.updated_at = payload.name.strip(), payload.description.strip(), now()
        if not row.name:
            raise HTTPException(422, "名称不能为空")
        creators = usernames_by_id(session, principal.tenant_id, [row.created_by])
        return library_row(row, "manage", creators.get(row.created_by))


@router.delete("/libraries/{library_id}", status_code=204)
def delete_library(request: Request, library_id: str, principal: Principal = writer):
    db, store = db_for(request), request.app.state.store
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "manage")
        keys = list(session.scalars(select(LibraryDocument.object_key).where(LibraryDocument.library_id == row.id)))
        session.delete(row)
    # Object bytes stay owned by the upload record and are removed by its normal expiry lifecycle.
    return Response(status_code=204)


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
        return {"id": folder.id, "name": folder.name, "parent_id": folder.parent_id}


@router.delete("/libraries/{library_id}/folders/{folder_id}", status_code=204)
def delete_folder(request: Request, library_id: str, folder_id: str, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "write")
        folder = session.scalar(select(LibraryFolder).where(LibraryFolder.id == folder_id, LibraryFolder.library_id == row.id))
        if folder is None:
            raise HTTPException(404, "目录不存在")
        if session.scalar(select(LibraryFolder.id).where(LibraryFolder.parent_id == folder.id)) or session.scalar(select(LibraryDocument.id).where(LibraryDocument.folder_id == folder.id)):
            raise HTTPException(409, "目录非空")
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
        docs = list(session.scalars(query.order_by(LibraryDocument.created_at.desc())))
        return {"items": [{"id": d.id, "name": d.name, "size": d.size, "content_type": d.content_type,
                           "folder_id": d.folder_id, "created_at": d.created_at.isoformat()} for d in docs]}


@router.post("/libraries/{library_id}/documents", status_code=201)
def attach_document(request: Request, library_id: str, payload: AttachInput, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "write")
        if payload.folder_id and session.scalar(select(LibraryFolder.id).where(LibraryFolder.id == payload.folder_id, LibraryFolder.library_id == row.id)) is None:
            raise HTTPException(404, "目录不存在")
        upload = owned_upload(session, payload.upload_id, principal, lock=True)
        if upload.status != "completed":
            raise HTTPException(409, "上传尚未完成")
        existing = session.scalar(select(LibraryDocument).where(LibraryDocument.upload_id == str(payload.upload_id)))
        if existing:
            if existing.uploaded_by != str(principal.user_id):
                raise HTTPException(404, "上传不存在")
            if existing.library_id != row.id:
                raise HTTPException(409, "该上传文件已关联到其他知识库")
            return {"id": existing.id, "name": existing.name, "size": existing.size, "folder_id": existing.folder_id}
        doc = LibraryDocument(id=uuid4().hex, library_id=row.id, upload_id=str(upload.id), folder_id=payload.folder_id,
                              name=upload.name, content_type=upload.content_type, size=upload.size,
                              object_key=upload.object_key, uploaded_by=str(principal.user_id))
        session.add(doc)
        session.flush()
        destination = row.sync_destination or "unconfigured"
        session.add(KnowledgeDelivery(id=uuid4().hex, library_id=row.id, document_id=doc.id, destination=destination))
        return {"id": doc.id, "name": doc.name, "size": doc.size, "folder_id": doc.folder_id}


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
        session.delete(doc)
    return Response(status_code=204)


@router.put("/libraries/{library_id}/grants")
def grant_access(request: Request, library_id: str, payload: GrantInput, principal: Principal = writer):
    db = db_for(request)
    expires_at = utc(payload.expires_at)
    if expires_at and expires_at <= now():
        raise HTTPException(422, "到期时间必须晚于当前时间")
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "manage")
        if row.visibility == "private":
            raise HTTPException(409, "私有知识库不能授权共享")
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
        return {"subject_type": grant.subject_type, "subject_id": grant.subject_id, "permission": grant.permission,
                "expires_at": grant.expires_at.isoformat() if grant.expires_at else None}


@router.get("/libraries/{library_id}/grants")
def list_grants(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        row, _ = get_library(session, library_id, principal, "manage")
        grants = list(session.scalars(select(LibraryGrant).where(LibraryGrant.library_id == row.id)))
        return {"items": [{"subject_type": g.subject_type, "subject_id": g.subject_id, "permission": g.permission,
                           "expires_at": g.expires_at.isoformat() if g.expires_at else None} for g in grants]}


@router.delete("/libraries/{library_id}/grants/{subject_type}/{subject_id}", status_code=204)
def revoke_grant(request: Request, library_id: str, subject_type: str, subject_id: str, principal: Principal = writer):
    db = db_for(request)
    with db.session() as session, session.begin():
        row, _ = get_library(session, library_id, principal, "manage")
        grant = session.get(LibraryGrant, (row.id, subject_type, subject_id))
        if grant is None:
            raise HTTPException(404, "授权不存在")
        session.delete(grant)
    return Response(status_code=204)


@router.get("/libraries/{library_id}/connection-check")
async def connection_check(request: Request, library_id: str, principal: Principal = Depends(require("knowledge.read"))):
    db = db_for(request)
    with db.session() as session:
        get_library(session, library_id, principal)
    kb = getattr(request.app.state, "kb", None)
    if kb is None or not getattr(kb, "base", ""):
        return {"configured": False, "status": "unconfigured", "message": "知识服务地址未配置"}
    try:
        await kb.health()
    except HTTPException as error:
        return {"configured": True, "status": "unavailable", "message": str(error.detail)}
    return {"configured": True, "status": "healthy", "message": "知识服务连接正常"}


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


def agent_permission(session, library, tenant_id, actor):
    if library.tenant_id != str(tenant_id):
        return None
    if library.visibility == "tenant":
        return "read"
    grant = session.get(LibraryGrant, (library.id, "agent", str(actor)))
    expiry = utc(grant.expires_at) if grant else None
    if not grant or (expiry and expiry <= now()):
        return None
    return grant.permission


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
async def search_agent_libraries(request: Request, q: str, library_id: str | None = None,
                                 limit: int = Query(default=10, ge=1, le=100)):
    if not q.strip():
        raise HTTPException(422, "检索词不能为空")
    db, store = db_for(request), request.app.state.store
    tenant_id, actor = request.state.tenant, request.state.actor
    with db.session() as session:
        rows = list(session.scalars(select(Library).where(Library.tenant_id == str(tenant_id))))
        allowed = []
        for row in rows:
            if agent_permission(session, row, tenant_id, actor) and (library_id is None or row.id == library_id):
                allowed.append(row.id)
        if library_id and library_id not in allowed:
            raise HTTPException(404, "知识库不存在")
        docs = list(session.scalars(select(LibraryDocument).where(LibraryDocument.library_id.in_(allowed)))) if allowed else []
    if not allowed:
        return {"items": [], "partial": False}
    kb = getattr(request.app.state, "kb", None)
    if kb is not None and callable(getattr(kb, "search", None)) and getattr(kb, "base", ""):
        result = await kb.search(Search(query=q.strip(), base_ids=allowed, limit=limit))
        upstream = result.get("hits", []) if isinstance(result, dict) else getattr(result, "hits", [])
        owned_docs = {doc.id: doc.library_id for doc in docs}
        hits = []
        for hit in upstream:
            if not isinstance(hit, dict):
                continue
            base_id, doc_id = hit.get("base_id") or hit.get("library_id"), hit.get("document_id")
            if base_id not in allowed and (not doc_id or owned_docs.get(str(doc_id)) not in allowed):
                continue
            hits.append(hit)
            if len(hits) >= limit:
                break
        return {"items": hits, "partial": False}
    hits, remaining, partial = [], 8 * 1024 * 1024, False
    if store.available:
        for doc in docs[:100]:
            if not (doc.content_type.startswith("text/") or doc.content_type in {"application/json", "application/xml"}):
                continue
            if remaining <= 0:
                partial = True
                break
            obj = store._client.get_object(store.bucket, doc.object_key)
            try:
                tail = b""
                for chunk in obj.stream(64 * 1024):
                    if len(chunk) > remaining:
                        chunk, partial = chunk[:remaining], True
                    remaining -= len(chunk)
                    data = tail + chunk
                    text = data.decode("utf-8", errors="ignore")
                    pos = text.casefold().find(q.strip().casefold())
                    if pos >= 0:
                        hits.append({"document_id": doc.id, "text": text[max(0, pos - 100):pos + 300], "score": 1.0})
                        break
                    tail = data[-512:]
                    if partial or remaining <= 0:
                        partial = True
                        break
            finally:
                obj.close()
                obj.release_conn()
            if len(hits) >= limit or partial:
                break
    return {"items": hits, "partial": partial}
