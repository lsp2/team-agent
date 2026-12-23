from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .audit import record
from app.messenger.events import publish as publish_messenger
from app.messenger.membership import lock_memberships, sync_memberships
from .governance import manages_identity
from .http import DatabaseSession, Principal, require
from .models import Department, User
from .directory import MutationPrincipal, DirectoryPrincipal, UserStatusPrincipal


router = APIRouter(prefix="/governance/departments", tags=["department-directory"])


class DepartmentFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)
    code: str = Field(min_length=1, max_length=64)
    manager_user_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    parent_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")


class DepartmentEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=128)
    code: str | None = Field(default=None, min_length=1, max_length=64)
    manager_user_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    parent_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")


class DepartmentView(BaseModel):
    id: str
    name: str
    code: str
    manager_user_id: str | None
    manager_name: str | None
    manager_username: str | None
    parent_id: str | None
    parent_name: str | None
    full_name: str
    depth: int


class DepartmentList(BaseModel):
    items: list[DepartmentView]


class ManagerOption(BaseModel):
    id: str
    display_name: str
    username: str


class ManagerOptions(BaseModel):
    items: list[ManagerOption]


def rows_for(db: DatabaseSession, tenant_id: str) -> list[Department]:
    return db.scalars(select(Department).where(Department.tenant_id == tenant_id).order_by(Department.name, Department.id)).all()


def make_views(db: DatabaseSession, rows: list[Department], tenant_id: str) -> list[DepartmentView]:
    by_id = {row.id: row for row in rows}
    user_ids = {row.manager_user_id for row in rows if row.manager_user_id}
    users = {user.id: user for user in db.scalars(select(User).where(
        User.tenant_id == tenant_id, User.id.in_(user_ids),
    ))} if user_ids else {}
    views = []
    for row in rows:
        parts = [row.name]
        parent = by_id.get(row.parent_id) if row.parent_id else None
        seen = {row.id}
        while parent and parent.id not in seen:
            seen.add(parent.id)
            parts.append(parent.name)
            parent = by_id.get(parent.parent_id) if parent.parent_id else None
        parent_row = by_id.get(row.parent_id) if row.parent_id else None
        manager = users.get(row.manager_user_id)
        views.append(DepartmentView(
            id=row.id, name=row.name, code=row.code, manager_user_id=row.manager_user_id,
            manager_name=manager.display_name if manager else None,
            manager_username=manager.username if manager else None, parent_id=row.parent_id,
            parent_name=parent_row.name if parent_row else None,
            full_name="-".join(reversed(parts)), depth=max(0, len(parts) - 1),
        ))
    return sorted(views, key=lambda item: (item.full_name, item.id))


def validate_refs(db: DatabaseSession, actor: Principal, parent_id: str | None, manager_id: str | None):
    if parent_id and db.scalar(select(Department.id).where(
        Department.tenant_id == actor.tenant_id, Department.id == parent_id,
    )) is None:
        raise HTTPException(422, "上级部门不存在")
    if not manager_id or db.scalar(select(User.id).where(
        User.tenant_id == actor.tenant_id, User.id == manager_id,
        User.deleted_at.is_(None), User.enabled.is_(True),
    ).with_for_update()) is None:
        raise HTTPException(422, "部门负责人不存在或已停用")


def normalized_name(value: str) -> str:
    result = value.strip()
    if not result:
        raise HTTPException(422, "部门名称不能为空")
    return result


@router.get("", response_model=DepartmentList)
def list_departments(actor: DirectoryPrincipal, db: DatabaseSession):
    rows = rows_for(db, actor.tenant_id)
    return DepartmentList(items=make_views(db, rows, actor.tenant_id))


@router.get("/manager-options", response_model=ManagerOptions)
def manager_options(actor: DirectoryPrincipal, db: DatabaseSession,
                    query: Annotated[str, Query(max_length=128)] = ""):
    statement = select(User).where(
        User.tenant_id == actor.tenant_id, User.deleted_at.is_(None), User.enabled.is_(True),
    )
    query = query.strip()
    if query:
        statement = statement.where((User.display_name.ilike(f"%{query}%")) | (User.username.ilike(f"%{query}%")))
    users = db.scalars(statement.order_by(User.display_name, User.username).limit(100))
    return ManagerOptions(items=[ManagerOption(id=user.id, display_name=user.display_name, username=user.username)
                                 for user in users])


@router.post("", response_model=DepartmentView, status_code=201)
def create_department(payload: DepartmentFields, request: Request,
                      actor: MutationPrincipal, db: DatabaseSession):
    lock_memberships(db, actor.tenant_id)
    name = normalized_name(payload.name)
    if payload.parent_id is None:
        raise HTTPException(422, "新部门必须选择上级部门")
    validate_refs(db, actor, payload.parent_id, payload.manager_user_id)
    if db.scalar(select(Department.id).where(
        Department.tenant_id == actor.tenant_id, Department.parent_id == payload.parent_id,
        Department.name == name,
    )):
        raise HTTPException(409, "同一上级部门下已存在同名部门")
    if db.scalar(select(Department.id).where(Department.code == payload.code.strip())):
        raise HTTPException(409, "部门编号已存在")
    row = Department(id=uuid4().hex, tenant_id=actor.tenant_id, name=name,
                     code=payload.code.strip(),
                     manager_user_id=payload.manager_user_id, parent_id=payload.parent_id)
    db.add(row)
    try:
        db.flush()
        record(db, request, action="department.create", kind="新增", target_type="department",
               target_id=row.id, target_name=name,
               changes={"parent_id": row.parent_id, "code": row.code, "manager_user_id": row.manager_user_id})
        result = next(item for item in make_views(db, rows_for(db, actor.tenant_id), actor.tenant_id) if item.id == row.id)
        sync_memberships(db, actor.tenant_id, [row.manager_user_id])
        publish_messenger(db, actor.tenant_id, "membership")
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "部门编号或名称已存在") from None


@router.patch("/{department_id}", response_model=DepartmentView)
def update_department(department_id: str, payload: DepartmentEdit, request: Request,
                      actor: MutationPrincipal, db: DatabaseSession):
    lock_memberships(db, actor.tenant_id)
    row = db.scalar(select(Department).where(
        Department.tenant_id == actor.tenant_id, Department.id == department_id,
    ).with_for_update())
    if row is None:
        raise HTTPException(404, "部门不存在")
    old = {"name": row.name, "code": row.code, "parent_id": row.parent_id, "manager_user_id": row.manager_user_id}
    parent_id = payload.parent_id if "parent_id" in payload.model_fields_set else row.parent_id
    if row.parent_id is None and parent_id is not None:
        raise HTTPException(422, "默认部门不能修改上级部门")
    if parent_id is None and row.parent_id is not None:
        raise HTTPException(422, "新部门必须选择上级部门")
    manager_id = payload.manager_user_id if "manager_user_id" in payload.model_fields_set else row.manager_user_id
    validate_refs(db, actor, parent_id, manager_id)
    if parent_id == row.id:
        raise HTTPException(422, "部门不能设为自己的上级")
    if parent_id:
        children = {item.id: item.parent_id for item in rows_for(db, actor.tenant_id)}
        cursor = parent_id
        while cursor:
            if cursor == row.id:
                raise HTTPException(422, "不能将部门移动到自己的下级")
            cursor = children.get(cursor)
    name = normalized_name(payload.name) if payload.name is not None else row.name
    if db.scalar(select(Department.id).where(
        Department.tenant_id == actor.tenant_id, Department.parent_id == parent_id,
        Department.name == name, Department.id != row.id,
    )):
        raise HTTPException(409, "同一上级部门下已存在同名部门")
    code = payload.code.strip() if payload.code is not None else row.code
    if payload.code is not None and db.scalar(select(Department.id).where(
        Department.code == code, Department.id != row.id,
    )):
        raise HTTPException(409, "部门编号已存在")
    if payload.name is not None: row.name = name
    if payload.code is not None: row.code = code
    if payload.parent_id is not None: row.parent_id = payload.parent_id
    row.manager_user_id = manager_id
    record(db, request, action="department.update", kind="变更", target_type="department",
           target_id=row.id, target_name=row.name, changes={"from": old, "to": {
               "name": row.name, "code": row.code, "parent_id": row.parent_id, "manager_user_id": row.manager_user_id}})
    result = next(item for item in make_views(db, rows_for(db, actor.tenant_id), actor.tenant_id) if item.id == row.id)
    if old["parent_id"] != row.parent_id or old["manager_user_id"] != row.manager_user_id:
        sync_memberships(db, actor.tenant_id)
    publish_messenger(db, actor.tenant_id, "membership")
    db.commit()
    return result


@router.delete("/{department_id}", status_code=204)
def delete_department(department_id: str, request: Request, actor: UserStatusPrincipal,
                      db: DatabaseSession):
    lock_memberships(db, actor.tenant_id)
    row = db.scalar(select(Department).where(
        Department.tenant_id == actor.tenant_id, Department.id == department_id,
    ))
    if row is None:
        raise HTTPException(404, "部门不存在")
    if row.parent_id is None:
        raise HTTPException(409, "默认部门不能删除")
    if db.scalar(select(Department.id).where(
        Department.tenant_id == actor.tenant_id, Department.parent_id == row.id,
    ).limit(1)):
        raise HTTPException(409, "请先移动或删除下级部门")
    if db.scalar(select(User.id).where(
        User.tenant_id == actor.tenant_id, User.department_id == row.id, User.deleted_at.is_(None),
    ).limit(1)):
        raise HTTPException(409, "请先为部门成员调整部门")
    record(db, request, action="department.delete", kind="删除", target_type="department",
           target_id=row.id, target_name=row.name, changes={"parent_id": row.parent_id, "code": row.code})
    db.delete(row)
    sync_memberships(db, actor.tenant_id)
    publish_messenger(db, actor.tenant_id, "membership")
    db.commit()
