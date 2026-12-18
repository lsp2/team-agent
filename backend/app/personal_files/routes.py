"""Personal file browser and transfer endpoints."""
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, StringConstraints

from app.agents_domain.routes import _db
from app.identity import Principal, require
from app.identity.audit import record
from app.uploads.formats import supports_personal_upload
from app.uploads.service import Upload, owned_upload
from .downloads import archive_manifest, download_headers, download_upload, zip_chunks
from .entries import (
    create_entry, delete_entries, entry_view, folder_tree, get_entry, list_entries, lock_tree, mention_files, move_entries, rename_entry, attach_upload,
)
from .sources import conversation_folder

router = APIRouter(prefix="/personal-files", tags=["personal files"])
Reader = Annotated[Principal, Depends(require("uploads.read"))]
Writer = Annotated[Principal, Depends(require("uploads.write"))]
NodeId = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")]
Selection = Annotated[list[NodeId], Field(min_length=1, max_length=200)]


class NewFolder(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    parent_id: NodeId | None = None


class ImportUpload(BaseModel):
    upload_id: UUID
    parent_id: NodeId | None = None


class Rename(BaseModel):
    name: str = Field(min_length=1, max_length=255)


class Choose(BaseModel):
    ids: Selection


class Move(Choose):
    parent_id: NodeId | None = None


def get_store(request):
    store = request.app.state.store
    if not store.available:
        raise HTTPException(503, "文件服务暂时不可用")
    return store


def require_reader(principal):
    if not principal.allows("uploads.read"):
        raise HTTPException(403, "没有个人网盘管理权限")


@router.get("/tree")
def tree(request: Request, principal: Reader):
    with _db(request).session() as db:
        return {"items": folder_tree(db, principal)}


@router.get("/entries")
def listing(request: Request, principal: Reader, parent_id: NodeId | None = None,
            q: Annotated[str, Query(max_length=255)] = "", sort: Literal["name", "time"] = "name",
            reverse: bool = False, offset: Annotated[int, Query(ge=0)] = 0,
            limit: Annotated[int, Query(ge=1, le=200)] = 200):
    with _db(request).session() as db:
        return list_entries(db, principal, parent_id or "", query=q.strip(), sort=sort, reverse=reverse, offset=offset, limit=limit)


@router.get("/mentions")
def mentions(request: Request, principal: Reader, q: Annotated[str, Query(max_length=255)] = ""):
    with _db(request).session() as db:
        return {"items": mention_files(db, principal, q.strip())}


@router.get("/conversations/{session_id}")
def conversation_directory(request: Request, session_id: NodeId, principal: Reader,
                           offset: Annotated[int, Query(ge=0)] = 0,
                           limit: Annotated[int, Query(ge=1, le=200)] = 200):
    from app.chat import owned_session

    if not principal.allows("agents.read"):
        raise HTTPException(403, "没有查看会话附件的权限")
    with _db(request).session() as db, db.begin():
        conversation = owned_session(db, principal, session_id)
        folder = conversation_folder(db, principal, conversation)
        if folder is None or folder.deleted_at is not None:
            return {"folder": None, "items": [], "next_offset": None}
        return {"folder": entry_view(folder), **list_entries(db, principal, folder.id, offset=offset, limit=limit)}


@router.post("/folders", status_code=201)
def new_folder(request: Request, payload: NewFolder, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db, db.begin():
        lock_tree(db, principal)
        entry = create_entry(db, principal, payload.parent_id or "", payload.name)
        record(db, request, action="file.folder", kind="新增", target_type="file",
               target_id=entry.id, target_name=entry.name, changes={"parent_id": payload.parent_id or ""})
        return entry_view(entry)


@router.post("/uploads", status_code=201)
def save_upload(request: Request, payload: ImportUpload, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db, db.begin():
        lock_tree(db, principal)
        upload = owned_upload(db, payload.upload_id, principal, lock=True)
        if upload.status != "completed":
            raise HTTPException(409, "文件上传尚未完成")
        if not supports_personal_upload(upload.name):
            raise HTTPException(422, "平台暂不支持该文件格式")
        row = attach_upload(db, principal, payload.parent_id or "", upload, f"upload/{upload.id}")
        record(db, request, action="upload.create", kind="新增", target_type="upload",
               target_id=upload.id, target_name=upload.name, changes={"entry_id": row.id})
        return entry_view(row, upload)


@router.patch("/entries/{entry_id}")
def rename(request: Request, entry_id: NodeId, payload: Rename, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db, db.begin():
        lock_tree(db, principal)
        row = get_entry(db, principal, entry_id)
        rename_entry(db, principal, row, payload.name)
        record(db, request, action="file.update", kind="变更", target_type="file",
               target_id=row.id, target_name=payload.name)
        return entry_view(row, db.get(Upload, row.upload_id) if row.upload_id else None)


@router.post("/move")
def move(request: Request, payload: Move, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db, db.begin():
        lock_tree(db, principal)
        count = move_entries(db, principal, payload.ids, payload.parent_id or "")
        record(db, request, action="file.move", kind="变更", target_type="file",
               target_id=payload.ids[0], changes={"count": count, "parent_id": payload.parent_id or ""})
        return {"count": count}


@router.post("/delete")
def delete(request: Request, payload: Choose, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db, db.begin():
        lock_tree(db, principal)
        count = delete_entries(db, principal, payload.ids)
        record(db, request, action="file.delete", kind="删除", target_type="file",
               target_id=payload.ids[0], changes={"count": count, "ids": payload.ids[:20]})
        return {"count": count}


@router.get("/entries/{entry_id}/download")
def download(request: Request, entry_id: NodeId, principal: Reader):
    store = get_store(request)
    with _db(request).session() as db:
        row = get_entry(db, principal, entry_id)
        upload = db.get(Upload, row.upload_id) if row.upload_id else None
        if (upload is None or upload.status != "completed"
                or (upload.tenant_id, upload.user_id) != (principal.tenant_id, principal.user_id)):
            raise HTTPException(404, "文件不可用")
        return download_upload(store, upload, row.name)


@router.get("/archive")
def archive(request: Request, ids: Annotated[Selection, Query()], principal: Reader):
    store = get_store(request)
    with _db(request).session() as db:
        name, manifest = archive_manifest(db, principal, ids)
    return StreamingResponse(zip_chunks(store, manifest), media_type="application/zip", headers=download_headers(name))
