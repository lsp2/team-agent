from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Role, User


def manages_identity(permissions: set[str] | list[str]) -> bool:
    return "identity.manage" in permissions or "*" in permissions


def ensure_manager(
    db: Session, tenant_id: str, *, exempt_user: str | None = None, exempt_role: str | None = None,
) -> None:
    # The caller holds the tenant lock, so this check also covers concurrent user and role edits.
    query = select(Role.permissions).where(Role.tenant_id == tenant_id)
    enabled_users = select(User.id).where(
        User.tenant_id == Role.tenant_id, User.role == Role.slug, User.enabled.is_(True), User.deleted_at.is_(None),
    )
    if exempt_user is not None:
        enabled_users = enabled_users.where(User.id != exempt_user)
    if exempt_role is not None:
        query = query.where(Role.slug != exempt_role)
    if not any(manages_identity(permissions) for permissions in db.scalars(query.where(enabled_users.exists()))):
        raise HTTPException(409, "租户必须保留至少一名启用且有身份管理权限的用户")
