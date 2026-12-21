from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, ForeignKeyConstraint, Index, JSON, String, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column

from ..db import Base


class Tenant(Base):
    __tablename__ = "identity_tenants"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)


class BrowserPublishDefault(Base):
    __tablename__ = "browser_extension_publish_v1"

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)


class Role(Base):
    __tablename__ = "identity_roles"

    tenant_id: Mapped[str] = mapped_column(ForeignKey(Tenant.id), primary_key=True)
    slug: Mapped[str] = mapped_column(String(64), primary_key=True)
    permissions: Mapped[list[str]] = mapped_column(JSON)


class RoleRevision(Base):
    __tablename__ = "identity_role_revisions"
    __table_args__ = (
        ForeignKeyConstraint(["tenant_id", "slug"], [Role.tenant_id, Role.slug]),
    )

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    slug: Mapped[str] = mapped_column(String(64), primary_key=True)
    version: Mapped[str] = mapped_column(String(32))


class Department(Base):
    __tablename__ = "identity_departments"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id"),
        UniqueConstraint("code", name="uq_identity_department_code"),
        Index("ix_identity_departments_tenant_parent", "tenant_id", "parent_id"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(ForeignKey(Tenant.id))
    name: Mapped[str] = mapped_column(String(128))
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    manager_user_id: Mapped[str | None] = mapped_column(String(32))
    parent_id: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=text("CURRENT_TIMESTAMP"))


class User(Base):
    __tablename__ = "identity_users"
    __table_args__ = (
        Index("uq_identity_users_active_username", "tenant_id", "username", unique=True,
              postgresql_where=text("deleted_at IS NULL"), sqlite_where=text("deleted_at IS NULL")),
        UniqueConstraint("tenant_id", "id"),
        ForeignKeyConstraint(["tenant_id", "role"], [Role.tenant_id, Role.slug]),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(ForeignKey(Tenant.id))
    username: Mapped[str] = mapped_column(String(254))
    display_name: Mapped[str] = mapped_column(String(128))
    password_hash: Mapped[str] = mapped_column(String(256))
    role: Mapped[str | None] = mapped_column(String(64))
    department_id: Mapped[str] = mapped_column(String(32), nullable=False)
    archived_role: Mapped[str | None] = mapped_column(String(64))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)


class AuditEvent(Base):
    __tablename__ = "identity_audit_events"
    __table_args__ = (Index("ix_identity_audit_events_tenant_created", "tenant_id", "created_at", "id"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    actor_id: Mapped[str] = mapped_column(String(32))
    actor_username: Mapped[str] = mapped_column(String(254))
    actor_display_name: Mapped[str] = mapped_column(String(128))
    actor_role: Mapped[str] = mapped_column(String(64))
    action: Mapped[str] = mapped_column(String(48))
    kind: Mapped[str] = mapped_column(String(8))
    domains: Mapped[str] = mapped_column(String(128))
    target_type: Mapped[str] = mapped_column(String(16))
    target_id: Mapped[str] = mapped_column(String(64))
    target_name: Mapped[str] = mapped_column(String(254))
    changes: Mapped[dict] = mapped_column(JSON)
    request_id: Mapped[str] = mapped_column(String(80))


class LoginSession(Base):
    __tablename__ = "identity_sessions"
    __table_args__ = (ForeignKeyConstraint(["tenant_id", "user_id"], [User.tenant_id, User.id]),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    user_id: Mapped[str] = mapped_column(String(32), index=True)
    token_digest: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
