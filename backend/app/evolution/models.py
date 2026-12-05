from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.agents_domain.models import now
from app.db import Base


class Direction(Base):
    __tablename__ = "evolution_directions"
    __table_args__ = (UniqueConstraint("tenant_id", "business", "name"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64), index=True)
    business: Mapped[str] = mapped_column(String(128), default="")
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(Text)
    method: Mapped[str] = mapped_column(String(24))


class LearningJob(Base):
    __tablename__ = "evolution_learning_jobs"
    __table_args__ = (UniqueConstraint("tenant_id", "owner_id", "request_key"),
                      Index("ix_evolution_job_claim", "status", "lease_until", "created_at"))

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    owner_id: Mapped[str] = mapped_column(String(64), index=True)
    agent_id: Mapped[str] = mapped_column(String(64))
    direction_id: Mapped[str | None] = mapped_column(ForeignKey("evolution_directions.id"))
    request_key: Mapped[str] = mapped_column(String(192))
    source: Mapped[dict] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(16), default="queued")
    error: Mapped[str | None] = mapped_column(Text)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    lease: Mapped[str | None] = mapped_column(String(32))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    candidate_count: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Experience(Base):
    __tablename__ = "evolution_experiences"
    __table_args__ = (Index("ix_evolution_scope", "tenant_id", "scope", "agent_id", "enabled"),
                      Index("ix_evolution_owner", "tenant_id", "owner_id", "updated_at"))

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    owner_id: Mapped[str] = mapped_column(String(64))
    scope: Mapped[str] = mapped_column(String(12))
    agent_id: Mapped[str] = mapped_column(String(64))
    direction_id: Mapped[str | None] = mapped_column(ForeignKey("evolution_directions.id"))
    business: Mapped[str] = mapped_column(String(128), default="")
    status: Mapped[str] = mapped_column(String(12), default="pending")
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    version: Mapped[int] = mapped_column(Integer, default=0)
    latest_version: Mapped[int] = mapped_column(Integer, default=0)
    draft: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))
    draft_source: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))
    decision: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Revision(Base):
    __tablename__ = "evolution_revisions"

    experience_id: Mapped[str] = mapped_column(ForeignKey("evolution_experiences.id"), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    content: Mapped[dict] = mapped_column(JSON)
    source: Mapped[dict] = mapped_column(JSON)
    reviewer_id: Mapped[str] = mapped_column(String(64))
    length: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Term(Base):
    __tablename__ = "evolution_terms"
    __table_args__ = (Index("ix_evolution_term_lookup", "term", "experience_id", "version"),)

    experience_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    term: Mapped[str] = mapped_column(String(72), primary_key=True)
    frequency: Mapped[int] = mapped_column(Integer)


class Usage(Base):
    __tablename__ = "evolution_usages"
    __table_args__ = (UniqueConstraint("tenant_id", "kind", "run_id", "experience_id", "version"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    actor_id: Mapped[str] = mapped_column(String(64), index=True)
    agent_id: Mapped[str] = mapped_column(String(64))
    experience_id: Mapped[str] = mapped_column(String(32), index=True)
    version: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(12))
    run_id: Mapped[str] = mapped_column(String(32))
    context_id: Mapped[str] = mapped_column(String(64))
    input_summary: Mapped[str] = mapped_column(Text)
    injected: Mapped[str] = mapped_column(Text)
    budget_units: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
