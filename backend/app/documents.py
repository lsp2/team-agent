"""Tenant-scoped text documents with controlled access to legacy data."""
from datetime import datetime, timezone
import logging
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import DateTime, ForeignKey, Integer, String, select
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base, Document
from .identity import Principal, require
from .identity.audit import record
from .schemas import DocumentPayload


router = APIRouter(prefix="/documents", tags=["documents"])
reader = Annotated[Principal, Depends(require("documents.read"))]
writer = Annotated[Principal, Depends(require("documents.write"))]
logger = logging.getLogger(__name__)


class TenantDocument(Base):
    __tablename__ = "tenant_documents"

    tenant_id: Mapped[str] = mapped_column(ForeignKey("identity_tenants.id"), primary_key=True)
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(256))
    object_key: Mapped[str] = mapped_column(String(256))
    size: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )


def legacy_allowed(request: Request, principal: Principal) -> bool:
    return (
        principal.tenant_id == request.app.state.config.tenant
        and principal.allows("documents.legacy")
    )


@router.get("")
def documents(request: Request, response: Response, principal: reader):
    database = request.app.state.db
    if not database.available:
        raise HTTPException(503, "数据库未配置或不可用")

    with database.session() as session:
        rows = list(session.scalars(
            select(TenantDocument).where(TenantDocument.tenant_id == principal.tenant_id)
        ))
        if legacy_allowed(request, principal):
            rows.extend(session.scalars(select(Document)))
        rows.sort(key=lambda row: row.created_at, reverse=True)
        items = [
            {"id": row.id, "name": row.name, "size": row.size, "created_at": row.created_at.isoformat()}
            for row in rows
        ]
    response.headers["Cache-Control"] = "no-store"
    return {"items": items}


@router.post("", status_code=201)
def create_document(request: Request, payload: DocumentPayload, principal: writer):
    database, store = request.app.state.db, request.app.state.store
    if not database.available or not store.available:
        raise HTTPException(503, "文档存储未配置或不可用")

    document_id = uuid4().hex
    object_key = f"tenants/{principal.tenant_id}/documents/{document_id}.txt"
    try:
        size = store.put_text(object_key, payload.content)
    except Exception:
        raise HTTPException(502, "对象存储写入失败") from None

    try:
        with database.session() as session:
            session.add(TenantDocument(
                tenant_id=principal.tenant_id, id=document_id, name=payload.name,
                object_key=object_key, size=size,
            ))
            record(session, request, action="document.create", kind="新增", target_type="document",
                   target_id=document_id, target_name=payload.name)
            session.commit()
    except Exception:
        # After an uncertain commit, leaving the object intact avoids broken document pointers.
        logger.error("Document metadata write failed for %s", document_id)
        raise HTTPException(500, "文档元数据写入失败") from None
    return {"id": document_id}


@router.get("/{document_id}")
def read_document(request: Request, response: Response, document_id: str, principal: reader):
    database, store = request.app.state.db, request.app.state.store
    if not database.available or not store.available:
        raise HTTPException(503, "文档存储未配置或不可用")
    with database.session() as session:
        record = session.get(TenantDocument, (principal.tenant_id, document_id))
        if record is None and legacy_allowed(request, principal):
            record = session.get(Document, document_id)
        if record is None:
            raise HTTPException(404, "文档不存在")
        name, object_key = record.name, record.object_key

    try:
        content = store.get_text(object_key)
    except Exception:
        raise HTTPException(502, "对象存储读取失败") from None
    response.headers["Cache-Control"] = "no-store"
    return {"id": document_id, "name": name, "content": content}
