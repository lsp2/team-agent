from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select

from app.pagination import Page

from .http import DatabaseSession, Principal, require
from .models import Tenant

router = APIRouter(prefix="/governance/tenants", tags=["tenant-directory"])
TenantReader = Annotated[Principal, Depends(require("identity.manage"))]


class TenantView(BaseModel):
    id: str
    name: str
    enabled: bool


class TenantDirectory(BaseModel):
    items: list[TenantView]
    total: int


@router.get("", response_model=TenantDirectory)
def list_tenants(actor: TenantReader, db: DatabaseSession, page: Annotated[Page, Depends()]):
    query, total = page.apply(db, select(Tenant).where(Tenant.id == actor.tenant_id))
    items = [TenantView(id=tenant.id, name=tenant.name, enabled=tenant.enabled) for tenant in db.scalars(query)]
    return TenantDirectory(items=items, total=total if total is not None else len(items))
