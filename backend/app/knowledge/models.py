from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, ForeignKeyConstraint, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def now():
    return datetime.now(timezone.utc)


class Library(Base):
    __tablename__ = "knowledge_libraries"
    __table_args__ = (Index("ix_knowledge_libraries_tenant", "tenant_id", "visibility"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(ForeignKey("identity_tenants.id"), index=True)
    created_by: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(Text, default="")
    visibility: Mapped[str] = mapped_column(String(16), default="private")
    status: Mapped[str] = mapped_column(String(16), default="active")
    sync_destination: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class LibraryGrant(Base):
    __tablename__ = "knowledge_library_grants"
    __table_args__ = (ForeignKeyConstraint(["library_id"], ["knowledge_libraries.id"], ondelete="CASCADE"),)

    library_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    subject_type: Mapped[str] = mapped_column(String(16), primary_key=True)
    subject_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    permission: Mapped[str] = mapped_column(String(16))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class LibraryFolder(Base):
    __tablename__ = "knowledge_library_folders"
    __table_args__ = (
        ForeignKeyConstraint(["library_id"], ["knowledge_libraries.id"], ondelete="CASCADE"),
        UniqueConstraint("library_id", "id"),
        Index("ix_knowledge_folders_library", "library_id"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    library_id: Mapped[str] = mapped_column(String(32))
    parent_id: Mapped[str | None] = mapped_column(String(32))
    name: Mapped[str] = mapped_column(String(128))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class LibraryDocument(Base):
    __tablename__ = "knowledge_library_documents"
    __table_args__ = (
        ForeignKeyConstraint(["library_id"], ["knowledge_libraries.id"], ondelete="CASCADE"),
        UniqueConstraint("upload_id"),
        Index("ix_knowledge_documents_library_folder", "library_id", "folder_id"),
        Index("ix_knowledge_documents_object_key", "object_key"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    library_id: Mapped[str] = mapped_column(String(32))
    upload_id: Mapped[str] = mapped_column(String(36))
    folder_id: Mapped[str | None] = mapped_column(String(32))
    name: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str] = mapped_column(String(128))
    size: Mapped[int] = mapped_column(Integer)
    object_key: Mapped[str] = mapped_column(String(256))
    uploaded_by: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class KnowledgeDelivery(Base):
    __tablename__ = "knowledge_deliveries"
    __table_args__ = (
        ForeignKeyConstraint(["library_id"], ["knowledge_libraries.id"], ondelete="CASCADE"),
        ForeignKeyConstraint(["document_id"], ["knowledge_library_documents.id"], ondelete="CASCADE"),
        Index("ix_knowledge_deliveries_status", "status", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    library_id: Mapped[str] = mapped_column(String(32))
    document_id: Mapped[str] = mapped_column(String(32))
    destination: Mapped[str] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(16), default="waiting")
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)
