from datetime import datetime, timezone
from hashlib import scrypt
from hmac import compare_digest
import re
from secrets import token_bytes
from uuid import uuid4

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.messenger.membership import lock_memberships, sync_memberships
from .models import BrowserPublishDefault, Department, LoginSession, Role, RoleRevision, Tenant, User


_LOGIN_SALT_BYTES = 16
_DUMMY_PASSWORD_HASH = bytes(16 + 32).hex()

DEFAULT_PERMISSIONS = {
    "viewer": {
        "agents.read", "documents.read", "knowledge.read", "platform.read", "uploads.read",
    },
    "developer": {
        "agents.delete_team", "agents.delete_template", "agents.edit_team", "agents.edit_template",
        "agents.read", "agents.request_team_template", "agents.share", "agents.write",
        "connectors.browser.publish", "documents.read", "documents.write",
        "knowledge.delete_team", "knowledge.edit_team", "knowledge.read", "knowledge.share",
        "knowledge.unshare_team", "knowledge.write", "platform.read", "skills.share",
        "teams.delete_team", "teams.edit_team", "teams.share", "uploads.read", "uploads.write",
    },
    "admin": {"*"},
    "owner": {
        "agents.delete_team", "agents.delete_template", "agents.read", "agents.request_team_template",
        "agents.share", "agents.write", "documents.read", "documents.write",
        "knowledge.delete_team", "knowledge.edit_team", "knowledge.read", "knowledge.share",
        "knowledge.unshare_team", "knowledge.write", "skills.share", "teams.delete_team",
        "teams.share", "uploads.read", "uploads.write",
    },
}


def now() -> datetime:
    return datetime.now(timezone.utc)


def _derive_password(password: str, salt: bytes) -> bytes:
    return scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=1, maxmem=64 * 1024**2, dklen=32)


def hash_password(password: str) -> str:
    if not 8 <= len(password) <= 256:
        raise ValueError("密码长度必须为 8 到 256 个字符")
    salt = token_bytes(_LOGIN_SALT_BYTES)
    return (salt + _derive_password(password, salt)).hex()


def normalize_username(username: str) -> str:
    return username.strip().casefold()


def verify_password(password: str, encoded: str | None) -> bool:
    raw = bytes.fromhex(encoded if encoded is not None else _DUMMY_PASSWORD_HASH)
    match = compare_digest(_derive_password(password, raw[:_LOGIN_SALT_BYTES]), raw[_LOGIN_SALT_BYTES:])
    return encoded is not None and match


def create_tenant(
    db: Session, tenant_id: str, name: str, *,
    department_name: str = "总部", department_code: str = "default",
) -> Tenant:
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", tenant_id):
        raise ValueError("租户标识必须由小写字母、数字、下划线或连字符组成")
    if not name.strip() or len(name) > 128:
        raise ValueError("租户名称长度无效")
    tenant = Tenant(id=tenant_id, name=name.strip())
    db.add(tenant)
    db.flush()
    db.add_all([
        Role(tenant_id=tenant_id, slug=slug, permissions=sorted(permissions))
        for slug, permissions in DEFAULT_PERMISSIONS.items()
    ])
    db.add(BrowserPublishDefault(tenant_id=tenant_id))
    department_id = uuid4().hex
    root_code = department_code
    if db.scalar(select(Department.id).where(Department.code == root_code)) is not None:
        root_code = f"D-{department_id}"
        while db.scalar(select(Department.id).where(Department.code == root_code)) is not None:
            root_code = f"D-{uuid4().hex}"
    db.add(Department(id=department_id, tenant_id=tenant_id, name=department_name, code=root_code))
    db.flush()
    return tenant


def create_user(db: Session, tenant_id: str, username: str, display_name: str, password: str, role: str, department_id: str | None = None) -> User:
    lock_memberships(db, tenant_id)
    username = normalize_username(username)
    if not username or len(username) > 254 or not display_name.strip() or len(display_name) > 128:
        raise ValueError("用户名或显示名长度无效")
    if db.get(Role, (tenant_id, role)) is None:
        raise LookupError("租户角色不存在")
    if department_id is None:
        department_id = db.scalar(select(Department.id).where(
            Department.tenant_id == tenant_id, Department.parent_id.is_(None),
        ))
    if department_id is None or db.scalar(select(Department.id).where(
        Department.tenant_id == tenant_id, Department.id == department_id,
    )) is None:
        raise LookupError("用户所属部门不存在")
    user = User(
        id=uuid4().hex, tenant_id=tenant_id, username=username, display_name=display_name.strip(),
        password_hash=hash_password(password), role=role, department_id=department_id,
    )
    db.add(user)
    db.flush()
    sync_memberships(db, tenant_id, [user.id])
    return user


def seed_initial_admin(
    db: Session, tenant_id: str, password: str, username: str = "admin", *,
    department_name: str = "总部", department_code: str = "default",
) -> None:
    if db.get(Tenant, tenant_id) is None:
        create_tenant(db, tenant_id, "内部工作台",
                      department_name=department_name, department_code=department_code)
        admin = create_user(db, tenant_id, username, "管理员", password, "admin")
        root = db.scalar(select(Department).where(
            Department.tenant_id == tenant_id, Department.parent_id.is_(None),
        ))
        if root is not None:
            root.manager_user_id = admin.id


def update_role(db: Session, tenant_id: str, slug: str, permissions: set[str]) -> None:
    db.scalar(select(Tenant.id).where(Tenant.id == tenant_id).with_for_update())
    role = db.get(Role, (tenant_id, slug), populate_existing=True)
    if role is None:
        raise LookupError("租户角色不存在")
    if any(
        permission != "*" and not re.fullmatch(r"[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*", permission)
        for permission in permissions - set(role.permissions)
    ):
        raise ValueError("权限标识须使用 resource.action 格式")
    role.permissions = sorted(permissions)
    revision = db.get(RoleRevision, (tenant_id, slug))
    if revision is None:
        revision = RoleRevision(tenant_id=tenant_id, slug=slug)
        db.add(revision)
    revision.version = uuid4().hex
    db.flush()


def revoke_session(db: Session, tenant_id: str, user_id: str, session_id: str) -> None:
    db.execute(update(LoginSession).where(
        LoginSession.tenant_id == tenant_id, LoginSession.user_id == user_id,
        LoginSession.id == session_id, LoginSession.revoked_at.is_(None),
    ).values(revoked_at=now()))


def lock_user(db: Session, tenant_id: str, user_id: str) -> User | None:
    return db.scalar(select(User).where(
        User.tenant_id == tenant_id, User.id == user_id, User.deleted_at.is_(None),
    ).with_for_update().execution_options(populate_existing=True))


def revoke_user_sessions(db: Session, user: User, *, keep_session_id: str | None = None) -> None:
    query = update(LoginSession).where(
        LoginSession.tenant_id == user.tenant_id, LoginSession.user_id == user.id,
        LoginSession.revoked_at.is_(None),
    )
    if keep_session_id is not None:
        query = query.where(LoginSession.id != keep_session_id)
    db.execute(query.values(revoked_at=now()))


def replace_password(db: Session, user: User, password: str, *, keep_session_id: str | None = None) -> None:
    # Both callers hold the same account lock as login until the hash and session revocations commit.
    user.password_hash = hash_password(password)
    revoke_user_sessions(db, user, keep_session_id=keep_session_id)


def update_user(
    db: Session, tenant_id: str, user_id: str, *, role: str | None = None, enabled: bool | None = None,
) -> None:
    user = db.scalar(select(User).where(
        User.tenant_id == tenant_id, User.id == user_id, User.deleted_at.is_(None),
    ).with_for_update())
    if user is None:
        raise LookupError("租户用户不存在")
    if role is not None:
        if db.get(Role, (tenant_id, role)) is None:
            raise LookupError("租户角色不存在")
        user.role = role
    if enabled is not None:
        user.enabled = enabled
    if enabled is False:
        revoke_user_sessions(db, user)
    db.flush()
