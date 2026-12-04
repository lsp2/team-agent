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
    archived_role: Mapped[str | None] = mapped_column(String(64))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)


class LoginSession(Base):
    __tablename__ = "identity_sessions"
    __table_args__ = (ForeignKeyConstraint(["tenant_id", "user_id"], [User.tenant_id, User.id]),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    user_id: Mapped[str] = mapped_column(String(32), index=True)
    token_digest: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
