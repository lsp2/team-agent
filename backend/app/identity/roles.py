from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from .audit import record
from .directory import UPDATE_USER_STATUS, DirectoryPrincipal, MutationPrincipal, can_delegate
from .governance import ensure_manager, manages_identity
from .http import DatabaseSession, Principal
from .models import Role, RoleRevision, User
from .service import DEFAULT_PERMISSIONS, update_role
from app.pagination import Page
from app.sharing import permits
from app.sharing_permissions import REVIEW_PERMISSION, TEAM_PERMISSIONS


router = APIRouter(prefix="/governance/roles", tags=["role-directory"])

PERMISSIONS = {
    **TEAM_PERMISSIONS,
    REVIEW_PERMISSION: ("治理与安全", "审批共享申请"),
    "skills.manage": ("技能库", "管理 SkillHub 技能"),
    "agents.read": ("智能体", "查看智能体"),
    "agents.write": ("智能体", "创建和修改智能体"),
    "documents.read": ("文档", "查看租户文档"),
    "documents.write": ("文档", "创建租户文档"),
    "documents.legacy": ("文档", "访问历史文档"),
    "knowledge.read": ("知识", "查看知识"),
    "knowledge.write": ("知识", "修改知识"),
    "uploads.read": ("文件", "查看上传文件"),
    "uploads.write": ("文件", "上传文件"),
    "platform.read": ("平台", "查看平台设置"),
    "platform.write": ("平台", "修改平台设置"),
    "connectors.custom.manage": ("连接器", "管理自定义连接器"),
    "connectors.browser.publish": ("连接器", "更新连接器工具"),
    "identity.manage": ("治理与安全", "管理用户和角色"),
    "identity.audit": ("治理与安全", "查看安全审计"),
    UPDATE_USER_STATUS: ("治理与安全", "修改用户状态"),
}

INITIAL_VERSION = '"0"'


class PermissionFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    permissions: set[str]


class RoleCreate(PermissionFields):
    slug: str = Field(min_length=1, max_length=64, pattern=r"^[a-z0-9][a-z0-9_-]*$")


class RoleView(BaseModel):
    slug: str
    permissions: list[str]
    built_in: bool
    can_edit: bool
    can_delete: bool
    version: str


class RoleList(BaseModel):
    total: int | None = None
    items: list[RoleView]


class PermissionItem(BaseModel):
    id: str
    group: str
    label: str
    can_grant: bool


class PermissionList(BaseModel):
    items: list[PermissionItem]


def version_of(revision: RoleRevision | None) -> str:
    return f'"{revision.version}"' if revision is not None else INITIAL_VERSION


def view(role: Role, revision: RoleRevision | None, actor: Principal, assigned: bool = False) -> RoleView:
    return RoleView(
        slug=role.slug, permissions=sorted(set(role.permissions)),
        built_in=role.slug in DEFAULT_PERMISSIONS, can_edit=role.slug != "admin" and can_delegate(actor, role),
        can_delete=role.slug not in DEFAULT_PERMISSIONS and not assigned and can_delegate(actor, role),
        version=version_of(revision),
    )


def validate_permissions(permissions: set[str], existing: set[str], actor: Principal) -> None:
    if permissions - existing - PERMISSIONS.keys():
        raise HTTPException(422, "只能新增权限目录中的原子权限")
    if "*" in permissions and permissions != existing:
        raise HTTPException(422, "请先将通配权限转换为原子权限")
    if not all(permits(actor, permission) if permission in TEAM_PERMISSIONS or permission == REVIEW_PERMISSION
               else actor.allows(permission) for permission in permissions):
        raise HTTPException(403, "只能授予自己拥有的权限")


def role_assignments():
    return select(User.id).where(User.tenant_id == Role.tenant_id, User.role == Role.slug).exists()


@router.get("", response_model=RoleList, response_model_exclude_unset=True)
def list_roles(actor: DirectoryPrincipal, db: DatabaseSession, response: Response,
               page: Annotated[Page, Depends()], kind: str | None = None):
    response.headers["Cache-Control"] = "no-store"
    query = select(Role, RoleRevision, role_assignments()).outerjoin(
        RoleRevision, (RoleRevision.tenant_id == Role.tenant_id) & (RoleRevision.slug == Role.slug),
    ).where(Role.tenant_id == actor.tenant_id)
    if kind:
        built_in = Role.slug.in_(DEFAULT_PERMISSIONS)
        query = query.where(built_in if kind == "builtin" else ~built_in)
    query, total = page.apply(db, query.order_by(Role.slug))
    roles = db.execute(query)
    return RoleList(items=[view(role, revision, actor, assigned) for role, revision, assigned in roles],
                    **({"total": total} if total is not None else {}))


@router.get("/permissions", response_model=PermissionList)
def list_permissions(actor: DirectoryPrincipal, response: Response):
    response.headers["Cache-Control"] = "no-store"
    return PermissionList(items=[
        PermissionItem(id=permission, group=group, label=label, can_grant=(permits(actor, permission) if permission in TEAM_PERMISSIONS or permission == REVIEW_PERMISSION else actor.allows(permission)))
        for permission, (group, label) in PERMISSIONS.items()
    ])


@router.post("", response_model=RoleView, status_code=201)
def add_role(payload: RoleCreate, request: Request, actor: MutationPrincipal, db: DatabaseSession,
             response: Response):
    if payload.slug in DEFAULT_PERMISSIONS or db.get(Role, (actor.tenant_id, payload.slug)) is not None:
        raise HTTPException(409, "租户角色标识已存在")
    validate_permissions(payload.permissions, set(), actor)
    role = Role(tenant_id=actor.tenant_id, slug=payload.slug, permissions=sorted(payload.permissions))
    db.add(role)
    db.flush()
    revision = RoleRevision(tenant_id=actor.tenant_id, slug=role.slug, version=uuid4().hex)
    db.add(revision)
    record(db, request, action="role.create", kind="新增", target_type="role", target_id=role.slug,
           changes={"permissions": sorted(payload.permissions)})
    result = view(role, revision, actor)
    db.commit()
    response.headers["ETag"] = result.version
    return result


@router.patch("/{slug}", response_model=RoleView)
def edit_role(
    slug: str, payload: PermissionFields, request: Request, actor: MutationPrincipal, db: DatabaseSession,
    response: Response, if_match: Annotated[str | None, Header()] = None,
):
    role = db.get(Role, (actor.tenant_id, slug))
    if role is None:
        raise HTTPException(404, "租户角色不存在")
    if role.slug == "admin":
        raise HTTPException(403, "内置管理员固定拥有全部权限")
    if not can_delegate(actor, role):
        raise HTTPException(403, "当前账号无权管理此角色")
    revision = db.get(RoleRevision, (role.tenant_id, slug))
    if if_match is None:
        raise HTTPException(428, "保存前请读取角色当前版本")
    if version_of(revision) != if_match:
        raise HTTPException(412, "角色权限已被修改，请重新打开后编辑")

    existing = set(role.permissions)
    validate_permissions(payload.permissions, existing, actor)
    if manages_identity(existing) and not manages_identity(payload.permissions):
        ensure_manager(db, actor.tenant_id, exempt_role=slug)
    if payload.permissions != existing:
        update_role(db, role.tenant_id, slug, payload.permissions)
        revision = db.get(RoleRevision, (role.tenant_id, slug))
        record(db, request, action="role.update", kind="变更", target_type="role", target_id=slug, changes={
                   "added": sorted(payload.permissions - existing),
                   "removed": sorted(existing - payload.permissions),
               })

    assigned = db.scalar(select(role_assignments()).select_from(Role).where(
        Role.tenant_id == actor.tenant_id, Role.slug == slug,
    ))
    result = view(role, revision, actor, bool(assigned))
    db.commit()
    response.headers["ETag"] = result.version
    return result


@router.delete("/{slug}", status_code=204)
def delete_role(slug: str, request: Request, actor: MutationPrincipal, db: DatabaseSession,
                if_match: Annotated[str | None, Header()] = None):
    found = db.execute(select(Role, role_assignments()).where(
        Role.tenant_id == actor.tenant_id, Role.slug == slug,
    )).one_or_none()
    if found is None:
        raise HTTPException(404, "租户角色不存在")
    role, assigned = found
    if not can_delegate(actor, role):
        raise HTTPException(403, "当前账号无权管理此角色")
    if slug in DEFAULT_PERMISSIONS or assigned:
        raise HTTPException(409, "内置角色或仍有关联用户记录的角色不能删除")
    revision = db.get(RoleRevision, (actor.tenant_id, slug))
    if if_match is None:
        raise HTTPException(428, "删除前请读取角色当前版本")
    if version_of(revision) != if_match:
        raise HTTPException(412, "角色权限已被修改，请重新打开后删除")
    if revision is not None:
        db.delete(revision)
        db.flush()
    record(db, request, action="role.delete", kind="删除", target_type="role", target_id=slug,
           changes={"permissions": sorted(role.permissions)})
    db.delete(role)
    db.commit()
