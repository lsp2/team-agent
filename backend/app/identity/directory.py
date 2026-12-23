from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .audit import record
from app.messenger.events import publish as publish_messenger
from app.messenger.membership import lock_memberships, sync_memberships
from .governance import ensure_manager, manages_identity
from .http import DatabaseSession, NewPassword, Principal, principal_in_session, require
from .models import Department, Role, Tenant, User
from .service import create_user, lock_user, normalize_username, now, replace_password, update_user


router = APIRouter(prefix="/governance/users", tags=["user-directory"])
DirectoryPrincipal = Annotated[Principal, Depends(require("identity.manage"))]
UPDATE_USER_STATUS = "identity.update_user_status"


class UserFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=1, max_length=254)
    display_name: str = Field(min_length=1, max_length=128)
    role: str = Field(min_length=1, max_length=64)
    department_id: str = Field(min_length=32, max_length=32, pattern=r"^[0-9a-f]{32}$")


class UserEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str | None = Field(default=None, min_length=1, max_length=254)
    display_name: str | None = Field(default=None, min_length=1, max_length=128)
    role: str | None = Field(default=None, min_length=1, max_length=64)
    enabled: bool | None = None
    department_id: str | None = Field(default=None, min_length=32, max_length=32, pattern=r"^[0-9a-f]{32}$")


class UserView(UserFields):
    id: str
    enabled: bool
    can_edit: bool
    can_delete: bool
    department_id: str
    department_name: str


class UserDirectory(BaseModel):
    items: list[UserView]
    next_cursor: str | None


class RoleOptions(BaseModel):
    items: list[str]


def can_delegate(actor: Principal, role: Role) -> bool:
    return all(actor.allows(permission) for permission in role.permissions)


def department_names(db: DatabaseSession, tenant_id: str) -> dict[str, str]:
    rows = db.scalars(select(Department).where(Department.tenant_id == tenant_id)).all()
    by_id = {row.id: row for row in rows}
    result: dict[str, str] = {}
    def name_for(department_id: str) -> str:
        if department_id in result:
            return result[department_id]
        row = by_id.get(department_id)
        if row is None:
            return "未分配"
        parts = [row.name]
        parent = by_id.get(row.parent_id) if row.parent_id else None
        seen = {row.id}
        while parent and parent.id not in seen:
            seen.add(parent.id)
            parts.append(parent.name)
            parent = by_id.get(parent.parent_id) if parent.parent_id else None
        result[department_id] = "-".join(reversed(parts))
        return result[department_id]
    for row in rows:
        name_for(row.id)
    return result


def view(user: User, role: Role, actor: Principal, names: dict[str, str]) -> UserView:
    can_edit = actor.allows(UPDATE_USER_STATUS) and can_delegate(actor, role)
    return UserView(
        id=user.id, username=user.username, display_name=user.display_name,
        role=role.slug, enabled=user.enabled, can_edit=can_edit,
        can_delete=user.id != actor.user_id and can_edit,
        department_id=user.department_id, department_name=names.get(user.department_id, "未分配"),
    )


def mutation_principal(request: Request, actor: DirectoryPrincipal, db: DatabaseSession) -> Principal:
    # Each tenant's mutations serialize before reading privileges, targets, or administrator availability.
    db.scalar(select(Tenant.id).where(Tenant.id == actor.tenant_id).with_for_update())
    current = principal_in_session(request, db)
    return require("identity.manage")(current)


MutationPrincipal = Annotated[Principal, Depends(mutation_principal)]


def user_status_principal(actor: MutationPrincipal) -> Principal:
    return require(UPDATE_USER_STATUS)(actor)


UserStatusPrincipal = Annotated[Principal, Depends(user_status_principal)]


def assignable_role(db: DatabaseSession, actor: Principal, slug: str) -> Role:
    role = db.get(Role, (actor.tenant_id, slug))
    if role is None:
        raise HTTPException(422, "租户角色不存在")
    if not can_delegate(actor, role):
        raise HTTPException(403, "当前账号无权管理此角色")
    return role


@router.get("", response_model=UserDirectory)
def users(
    actor: DirectoryPrincipal, db: DatabaseSession,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    after: Annotated[str | None, Query(pattern=r"^[0-9a-f]{32}$")] = None,
    role: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    enabled: bool | None = None,
    department_id: Annotated[str | None, Query(pattern=r'^[0-9a-f]{32}$')] = None,
):
    names = department_names(db, actor.tenant_id)
    query = (
        select(User, Role)
        .join(Role, (Role.tenant_id == User.tenant_id) & (Role.slug == User.role))
        .where(User.tenant_id == actor.tenant_id, User.deleted_at.is_(None))
        .order_by(User.username).limit(limit + 1)
    )
    if role is not None:
        query = query.where(User.role == role)
    if enabled is not None:
        query = query.where(User.enabled.is_(enabled))
    if department_id is not None:
        query = query.where(User.department_id == department_id)
    if after is not None:
        cursor_username = select(User.username).where(
            User.tenant_id == actor.tenant_id, User.id == after,
        ).scalar_subquery()
        query = query.where(User.username > cursor_username)
    records = db.execute(query).all()
    return UserDirectory(
        items=[view(user, role, actor, names) for user, role in records[:limit]],
        next_cursor=records[limit - 1][0].id if len(records) > limit else None,
    )


@router.get("/role-options", response_model=RoleOptions)
def role_options(actor: DirectoryPrincipal, db: DatabaseSession, assignable: bool = True):
    roles = db.scalars(select(Role).where(Role.tenant_id == actor.tenant_id).order_by(Role.slug))
    return RoleOptions(items=[role.slug for role in roles if not assignable or can_delegate(actor, role)])


@router.post("", response_model=UserView, status_code=201)
def add_user(payload: UserFields, request: Request, actor: MutationPrincipal, db: DatabaseSession):
    role = assignable_role(db, actor, payload.role)
    if db.scalar(select(Department.id).where(
        Department.tenant_id == actor.tenant_id, Department.id == payload.department_id,
    )) is None:
        raise HTTPException(422, "请选择有效部门")
    password = request.app.state.config.default_user_password
    if not 8 <= len(password) <= 256:
        raise HTTPException(503, "默认用户密码未正确配置")
    try:
        user = create_user(
            db, actor.tenant_id, payload.username, payload.display_name,
            password, role.slug, payload.department_id,
        )
        record(db, request, action="user.create", kind="新增", target_type="user", target_id=user.id,
               target_name=user.username, changes={"role": role.slug})
        result = view(user, role, actor, department_names(db, actor.tenant_id))
        publish_messenger(db, actor.tenant_id, "membership")
        db.commit()
        return result
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    except IntegrityError:
        raise HTTPException(409, "该邮箱或用户名已存在") from None


def require_not_department_manager(db, actor, user_id):
    if db.scalar(select(Department.id).where(Department.tenant_id == actor.tenant_id,
        Department.manager_user_id == user_id).limit(1)):
        raise HTTPException(409, "请先为该用户负责的部门指定其他负责人")


def existing_user(db: DatabaseSession, actor: Principal, user_id: str) -> User:
    user = db.scalar(select(User).where(
        User.tenant_id == actor.tenant_id, User.id == user_id, User.deleted_at.is_(None),
    ))
    if user is None:
        raise HTTPException(404, "租户用户不存在")
    return user


@router.patch("/{user_id}", response_model=UserView)
def edit_user(user_id: str, payload: UserEdit, request: Request, actor: UserStatusPrincipal,
              db: DatabaseSession):
    lock_memberships(db, actor.tenant_id)
    user = existing_user(db, actor, user_id)
    if payload.enabled is False:
        user = lock_user(db, actor.tenant_id, user_id)
        if user is None:
            raise HTTPException(404, "用户不存在")
        require_not_department_manager(db, actor, user_id)
    current_role = assignable_role(db, actor, user.role)
    role = current_role if payload.role is None else assignable_role(db, actor, payload.role)
    if payload.department_id is not None and db.scalar(select(Department.id).where(
        Department.tenant_id == actor.tenant_id, Department.id == payload.department_id,
    )) is None:
        raise HTTPException(422, "请选择有效部门")
    if user.id == actor.user_id and (role.slug != user.role or payload.enabled is False):
        raise HTTPException(409, "不能修改自己的角色或停用自己的账号")

    if user.enabled and manages_identity(current_role.permissions) and (
        payload.enabled is False or not manages_identity(role.permissions)
    ):
        ensure_manager(db, actor.tenant_id, exempt_user=user.id)

    previous_role, previous_status, previous_department = user.role, user.enabled, user.department_id
    if payload.username is not None:
        username = normalize_username(payload.username)
        if not username or len(username) > 254:
            raise HTTPException(422, "邮箱或用户名长度无效")
        user.username = username
    if payload.display_name is not None:
        name = payload.display_name.strip()
        if not name:
            raise HTTPException(422, "显示名不能为空")
        user.display_name = name

    try:
        # Holding the account row during session revocation serializes it with login.
        update_user(db, actor.tenant_id, user.id, role=role.slug, enabled=payload.enabled)
        if payload.department_id is not None:
            user.department_id = payload.department_id
        if previous_role != role.slug:
            record(db, request, action="user.role", kind="变更", target_type="user", target_id=user.id,
                   target_name=user.username, changes={"from": previous_role, "to": role.slug})
        if payload.enabled is not None and payload.enabled != previous_status:
            record(db, request, action="user.status", kind="变更", target_type="user", target_id=user.id,
                   target_name=user.username, changes={"enabled": payload.enabled})
        if previous_department != user.department_id:
            record(db, request, action="user.department", kind="变更", target_type="user", target_id=user.id,
                   target_name=user.username, changes={"from": previous_department, "to": user.department_id})
        result = view(user, role, actor, department_names(db, actor.tenant_id))
        if previous_department != user.department_id:
            sync_memberships(db, actor.tenant_id, [user.id])
        if previous_department != user.department_id or previous_status != user.enabled:
            publish_messenger(db, actor.tenant_id, "membership")
        db.commit()
        return result
    except IntegrityError:
        raise HTTPException(409, "该邮箱或用户名已存在") from None



@router.put("/{user_id}/password", status_code=204)
def reset_user_password(user_id: str, payload: NewPassword, actor: UserStatusPrincipal, db: DatabaseSession):
    user = lock_user(db, actor.tenant_id, user_id)
    if user is None:
        raise HTTPException(404, "租户用户不存在")
    assignable_role(db, actor, user.role)
    replace_password(db, user, payload.new_password.get_secret_value())
    db.commit()


@router.delete("/{user_id}", status_code=204)
def delete_user(user_id: str, request: Request, actor: UserStatusPrincipal, db: DatabaseSession):
    lock_memberships(db, actor.tenant_id)
    user = lock_user(db, actor.tenant_id, user_id)
    if user is None:
        raise HTTPException(404, "用户不存在")
    require_not_department_manager(db, actor, user_id)
    role = assignable_role(db, actor, user.role)
    if user.id == actor.user_id:
        raise HTTPException(409, "不能删除自己的账号")
    if user.enabled and manages_identity(role.permissions):
        ensure_manager(db, actor.tenant_id, exempt_user=user.id)
    record(db, request, action="user.delete", kind="删除", target_type="user", target_id=user.id,
           target_name=user.username, changes={"role": role.slug})
    update_user(db, actor.tenant_id, user.id, enabled=False)
    user.archived_role = role.slug
    user.role = None
    user.deleted_at = now()
    sync_memberships(db, actor.tenant_id, [user.id])
    publish_messenger(db, actor.tenant_id, "membership")
    db.commit()
