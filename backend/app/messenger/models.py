from datetime import datetime, timezone
from sqlalchemy import Boolean, BigInteger, DateTime, false, ForeignKey, Index, Integer, JSON, LargeBinary, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def now():
    return datetime.now(timezone.utc)


class DirectConversation(Base):
    __tablename__ = "messenger_direct"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64), index=True)
    user_a: Mapped[str] = mapped_column(String(32), index=True)
    user_b: Mapped[str] = mapped_column(String(32), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class DepartmentGuest(Base):
    __tablename__ = "messenger_department_guests"
    department_id: Mapped[str] = mapped_column(ForeignKey("identity_departments.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("identity_users.id", ondelete="CASCADE"), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class GroupMembership(Base):
    __tablename__ = "messenger_group_memberships"
    __table_args__ = (Index("ix_messenger_membership_user", "tenant_id", "user_id"),)

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    department_id: Mapped[str] = mapped_column(ForeignKey("identity_departments.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("identity_users.id", ondelete="CASCADE"), primary_key=True)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Message(Base):
    __tablename__ = "messenger_messages"
    __table_args__ = (
        UniqueConstraint("tenant_id", "sender_id", "client_id"),
        Index("ix_messenger_conversation_seq", "tenant_id", "conversation_id", "id"),
        Index("ix_messenger_conversation_time", "tenant_id", "conversation_id", "created_at", "id"),
    )
    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    conversation_id: Mapped[str] = mapped_column(String(80))
    sender_id: Mapped[str] = mapped_column(String(32))
    sender_name: Mapped[str] = mapped_column(String(128))
    sender_is_agent: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    client_id: Mapped[str] = mapped_column(String(36))
    text: Mapped[str] = mapped_column(Text, default="")
    share_kind: Mapped[str | None] = mapped_column(String(16))
    share_name: Mapped[str | None] = mapped_column(String(255))
    share_description: Mapped[str | None] = mapped_column(Text)
    share_size: Mapped[int | None] = mapped_column(BigInteger)
    share_content_type: Mapped[str | None] = mapped_column(String(128))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class ConversationRead(Base):
    __tablename__ = "messenger_reads"
    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    conversation_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    last_read: Mapped[int] = mapped_column(BigInteger, default=0)


class ShareSnapshot(Base):
    __tablename__ = "messenger_shares"
    message_id: Mapped[int] = mapped_column(ForeignKey("messenger_messages.id", ondelete="CASCADE"), primary_key=True)
    data: Mapped[dict] = mapped_column(JSON)


class SharedSkill(Base):
    __tablename__ = "messenger_shared_skills"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    message_id: Mapped[int] = mapped_column(ForeignKey("messenger_messages.id", ondelete="CASCADE"), index=True)
    source_id: Mapped[str] = mapped_column(String(32))
    kind: Mapped[str] = mapped_column(String(16))
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(String(512))
    content: Mapped[str | None] = mapped_column(Text)
    source_url: Mapped[str | None] = mapped_column(String(2048))


class SharedSkillFile(Base):
    __tablename__ = "messenger_shared_skill_files"
    skill_id: Mapped[str] = mapped_column(ForeignKey("messenger_shared_skills.id", ondelete="CASCADE"), primary_key=True)
    path: Mapped[str] = mapped_column(String(512), primary_key=True)
    size: Mapped[int] = mapped_column(Integer)
    data: Mapped[bytes] = mapped_column(LargeBinary)


class ShareSave(Base):
    __tablename__ = "messenger_share_saves"
    message_id: Mapped[int] = mapped_column(ForeignKey("messenger_messages.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    result_id: Mapped[str] = mapped_column(String(64))


class ShareSaveRequest(Base):
    __tablename__ = "messenger_share_save_requests"
    message_id: Mapped[int] = mapped_column(ForeignKey("messenger_messages.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    request_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    result_id: Mapped[str] = mapped_column(String(64))


class TaskMessage(Base):
    """Immutable final messages are eligible for later dialogue grounding."""
    __tablename__ = "messenger_task_messages"
    message_id: Mapped[int] = mapped_column(ForeignKey("messenger_messages.id", ondelete="CASCADE"), primary_key=True)
    task_id: Mapped[str] = mapped_column(ForeignKey("messenger_group_tasks.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(16))
