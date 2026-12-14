"""Authenticated, resumable uploads of binary files."""
import hashlib
from typing import Annotated
from uuid import UUID

import anyio
from fastapi import APIRouter, Depends, Header, HTTPException, Path, Request
from pydantic import BaseModel, Field, field_validator, model_validator

from app.identity import Principal, require
from app.identity.audit import record

from .formats import supports_personal_upload
from .service import (
    MAX_PARTS,
    MAX_SIZE,
    abort_upload,
    describe,
    expected_part_size,
    finalize_upload,
    owned_upload,
    save_part,
    start_upload,
    sweep_expired_uploads,
)


__all__ = ["router", "sweep_expired_uploads"]
router = APIRouter(prefix="/uploads", tags=["uploads"])
read_uploads = Depends(require("uploads.read"))
write_uploads = Depends(require("uploads.write"))
part_buffers = anyio.CapacityLimiter(4)


class InitiateUpload(BaseModel):
    request_id: UUID
    personal: bool = False
    name: str = Field(min_length=1, max_length=255)
    size: int = Field(gt=0, le=MAX_SIZE, strict=True)
    content_type: str = Field(
        default="application/octet-stream", max_length=128,
        pattern=r"^[A-Za-z0-9!#$&^_.+-]+/[A-Za-z0-9!#$&^_.+-]+$",
    )

    @field_validator("name")
    @classmethod
    def valid_file_name(cls, value):
        if value in {".", ".."} or any(ord(char) < 32 or char in "/\\" for char in value):
            raise ValueError("文件名无效")
        return value


    @model_validator(mode="after")
    def valid_personal_type(self):
        if self.personal and not supports_personal_upload(self.name):
            raise ValueError("平台暂不支持该文件格式")
        return self


def dependencies(request):
    database, store = request.app.state.db, request.app.state.store
    if not database.available or not store.available:
        raise HTTPException(503, "上传存储暂时不可用")
    return database, store


@router.post("", status_code=201)
def initiate(request: Request, payload: InitiateUpload, principal: Principal = write_uploads):
    database, store = dependencies(request)
    result = start_upload(database, store, principal, payload)
    with database.session() as session, session.begin():
        record(session, request, action="upload.create", kind="新增", target_type="upload",
               target_id=str(result["id"]), target_name=result["name"])
    return result


@router.get("/{upload_id}")
def get_status(request: Request, upload_id: UUID, principal: Principal = read_uploads):
    database, store = dependencies(request)
    with database.session() as session:
        return describe(session, owned_upload(session, upload_id, principal), store.bucket)


@router.put("/{upload_id}/parts/{number}", openapi_extra={
    "requestBody": {"required": True, "content": {
        "application/octet-stream": {"schema": {"type": "string", "format": "binary"}},
    }},
})
async def put_part(
    request: Request,
    upload_id: UUID,
    number: Annotated[int, Path(ge=1, le=MAX_PARTS)],
    checksum: Annotated[str, Header(alias="X-Part-SHA256", pattern=r"^[a-f0-9]{64}$")],
    principal: Principal = write_uploads,
):
    database, store = dependencies(request)
    expected = await anyio.to_thread.run_sync(expected_part_size, database, principal, upload_id, number)
    declared = request.headers.get("content-length")
    if declared is not None and declared != str(expected):
        raise HTTPException(422, "分片大小与上传记录不一致")

    async with part_buffers:
        data = bytearray()
        digest = hashlib.sha256()
        with anyio.move_on_after(60) as deadline:
            async for chunk in request.stream():
                if len(data) + len(chunk) > expected:
                    raise HTTPException(413, "分片超过声明大小")
                data.extend(chunk)
                digest.update(chunk)
        if deadline.cancel_called:
            raise HTTPException(408, "分片传输超时，可重试")
        if len(data) != expected:
            raise HTTPException(422, "分片大小与上传记录不一致")
        if digest.hexdigest() != checksum:
            raise HTTPException(422, "分片校验失败")
        return await anyio.to_thread.run_sync(
            save_part, database, store, principal, upload_id, number, bytes(data), checksum,
        )


@router.post("/{upload_id}/complete")
def complete(request: Request, upload_id: UUID, principal: Principal = write_uploads):
    database, store = dependencies(request)
    result = finalize_upload(database, store, principal, upload_id)
    with database.session() as session, session.begin():
        record(session, request, action="upload.complete", kind="新增", target_type="upload",
               target_id=str(result["id"]), target_name=result["name"])
    return result


@router.delete("/{upload_id}")
def abort(request: Request, upload_id: UUID, principal: Principal = write_uploads):
    database, store = dependencies(request)
    result = abort_upload(database, store, principal, upload_id)
    with database.session() as session, session.begin():
        record(session, request, action="upload.delete", kind="删除", target_type="upload",
               target_id=str(result["id"]), target_name=result["name"])
    return result
