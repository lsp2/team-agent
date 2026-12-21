from contextlib import contextmanager
from dataclasses import dataclass
from datetime import timedelta
from hashlib import sha256
import re
from secrets import token_urlsafe
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from .models import Department, LoginSession, Role, Tenant, User
from .service import lock_user, normalize_username, now, replace_password, revoke_session, verify_password


COOKIE = "agent_workspace_session"
COOKIE_PATH = "/api/v1"
SESSION_TTL = timedelta(hours=12)
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
router = APIRouter(prefix="/auth", tags=["identity"])


@dataclass(frozen=True)
class Principal:
    tenant_id: str
    user_id: str
    permissions: frozenset[str]
    role: str
    display_name: str
    session_id: str
    username: str = ""

    def allows(self, permission: str) -> bool:
        return "*" in self.permissions or permission in self.permissions


class LoginBody(BaseModel):
    department_code: str = Field(min_length=1, max_length=64)
    username: str = Field(min_length=1, max_length=254)
    password: SecretStr = Field(min_length=1, max_length=256)


class NewPassword(BaseModel):
    model_config = ConfigDict(extra="forbid")
    new_password: SecretStr = Field(min_length=8, max_length=256)


class PasswordChange(NewPassword):
    current_password: SecretStr = Field(min_length=1, max_length=256)


class SessionView(BaseModel):
    username: str
    tenant_id: str
    user_id: str
    display_name: str
    role: str
    permissions: list[str]


@contextmanager
def identity_database(request: Request):
    database = request.app.state.db
    if not database.available:
        raise HTTPException(503, "身份数据库未配置或不可用")
    try:
        with database.session() as session:
            yield session
    except OperationalError:
        raise HTTPException(503, "身份数据库不可用") from None


def identity_session(request: Request):
    with identity_database(request) as session:
        yield session


DatabaseSession = Annotated[Session, Depends(identity_session)]


def unauthorized(message: str = "请重新登录") -> HTTPException:
    return HTTPException(401, message, headers={"WWW-Authenticate": "Bearer", "Cache-Control": "no-store"})


def check_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    service_origin = f"{request.url.scheme}://{request.url.netloc}"
    fetch_site = request.headers.get("sec-fetch-site")
    if (origin is not None and origin != service_origin) or fetch_site in {"same-site", "cross-site"}:
        raise HTTPException(403, "请求来源无效")


def token_from_request(request: Request) -> str:
    auth = request.headers.get("authorization")
    if auth is not None:
        scheme, _, token = auth.partition(" ")
        if scheme.lower() != "bearer":
            raise unauthorized()
    else:
        token = request.cookies.get(COOKIE, "")
        if token and request.method not in SAFE_METHODS:
            check_origin(request)
    if not TOKEN_PATTERN.fullmatch(token):
        raise unauthorized()
    return token


def token_digest(token: str) -> str:
    return sha256(token.encode("ascii")).hexdigest()


def get_principal(request: Request) -> Principal:
    digest = token_digest(token_from_request(request))
    with identity_database(request) as db:
        principal = principal_for_digest(db, digest)
    request.state.principal = principal
    return principal


def principal_in_session(request: Request, db: Session) -> Principal:
    principal = principal_for_digest(db, token_digest(token_from_request(request)))
    request.state.principal = principal
    return principal


def principal_for_digest(db: Session, digest: str) -> Principal:
    record = db.execute(
        select(LoginSession, User, Role)
        .join(User, (User.id == LoginSession.user_id) & (User.tenant_id == LoginSession.tenant_id))
        .join(Tenant, Tenant.id == LoginSession.tenant_id)
        .join(Role, (Role.tenant_id == User.tenant_id) & (Role.slug == User.role))
        .where(
            LoginSession.token_digest == digest,
            LoginSession.revoked_at.is_(None),
            LoginSession.expires_at > now(),
            User.enabled.is_(True),
            User.deleted_at.is_(None),
            Tenant.enabled.is_(True),
        )
    ).one_or_none()
    if record is None:
        raise unauthorized()
    session, user, role = record
    return Principal(
        tenant_id=user.tenant_id, user_id=user.id, permissions=frozenset(role.permissions), role=user.role,
        display_name=user.display_name, session_id=session.id, username=user.username,
    )

def principal_for_account(db: Session, tenant_id: str, user_id: str) -> Principal:
    """Resolve the current role for background work owned by an account."""
    record = db.execute(
        select(User, Role)
        .join(Tenant, Tenant.id == User.tenant_id)
        .join(Role, (Role.tenant_id == User.tenant_id) & (Role.slug == User.role))
        .where(User.tenant_id == tenant_id, User.id == user_id, User.enabled.is_(True),
               User.deleted_at.is_(None), Tenant.enabled.is_(True))
    ).one_or_none()
    if record is None:
        raise HTTPException(403, "任务创建账号已停用或不可用")
    user, role = record
    return Principal(tenant_id=user.tenant_id, user_id=user.id, permissions=frozenset(role.permissions),
                     role=user.role, display_name=user.display_name, session_id="", username=user.username)


CurrentPrincipal = Annotated[Principal, Depends(get_principal)]


def require(permission: str | None = None):
    def authorized(principal: CurrentPrincipal) -> Principal:
        if permission is not None and not principal.allows(permission):
            raise HTTPException(403, "权限不足")
        return principal

    return authorized


@router.post("/login", response_model=SessionView)
def login(request: Request, response: Response, payload: LoginBody, db: DatabaseSession):
    check_origin(request)
    department = db.scalar(select(Department).where(Department.code == payload.department_code))
    user = db.scalar(select(User).where(
        User.tenant_id == department.tenant_id if department else False,
        User.department_id == department.id if department else False,
        User.username == normalize_username(payload.username),
        User.deleted_at.is_(None),
    ))
    password_hash = user.password_hash if user else None
    valid = verify_password(payload.password.get_secret_value(), password_hash)
    if not valid or user is None or department is None:
        raise unauthorized("部门编号、用户名或密码无效")

    # Serialize issuing new sessions with disabling the same user.
    user = db.scalar(
        select(User).where(User.id == user.id, User.tenant_id == user.tenant_id, User.deleted_at.is_(None))
        .with_for_update().execution_options(populate_existing=True)
    )
    tenant = db.get(Tenant, user.tenant_id) if user else None
    if (user is None or not user.enabled or tenant is None or not tenant.enabled
            or user.department_id != department.id
            or user.username != normalize_username(payload.username) or user.password_hash != password_hash):
        raise unauthorized("部门编号、用户名或密码无效")
    role = db.get(Role, (user.tenant_id, user.role))
    if role is None:
        raise unauthorized("部门编号、用户名或密码无效")

    token = token_urlsafe(32)
    db.add(LoginSession(
        id=uuid4().hex, tenant_id=user.tenant_id, user_id=user.id, token_digest=token_digest(token),
        expires_at=now() + SESSION_TTL,
    ))
    db.commit()
    response.set_cookie(
        COOKIE, token, max_age=int(SESSION_TTL.total_seconds()), path=COOKIE_PATH,
        secure=request.url.scheme == "https", httponly=True, samesite="strict",
    )
    response.headers["Cache-Control"] = "no-store"
    return SessionView(
        tenant_id=user.tenant_id, user_id=user.id, display_name=user.display_name, username=user.username,
        role=user.role, permissions=sorted(role.permissions),
    )


@router.get("/me", response_model=SessionView)
def me(response: Response, principal: CurrentPrincipal):
    response.headers["Cache-Control"] = "no-store"
    return SessionView(
        tenant_id=principal.tenant_id, user_id=principal.user_id, display_name=principal.display_name,
        username=principal.username,
        role=principal.role, permissions=sorted(principal.permissions),
    )


@router.put("/password", status_code=204)
def change_password(payload: PasswordChange, request: Request, db: DatabaseSession,
                    principal: CurrentPrincipal):
    user = lock_user(db, principal.tenant_id, principal.user_id)
    if user is None:
        raise unauthorized()
    current = principal_in_session(request, db)
    if not verify_password(payload.current_password.get_secret_value(), user.password_hash):
        raise HTTPException(400, "原密码不正确")
    replace_password(db, user, payload.new_password.get_secret_value(), keep_session_id=current.session_id)
    db.commit()


@router.post("/logout", status_code=204)
def logout(request: Request, db: DatabaseSession, principal: CurrentPrincipal):
    revoke_session(db, principal.tenant_id, principal.user_id, principal.session_id)
    db.commit()
    response = Response(status_code=204, headers={"Cache-Control": "no-store"})
    response.delete_cookie(
        COOKIE, path=COOKIE_PATH, secure=request.url.scheme == "https", httponly=True, samesite="strict",
    )
    return response
