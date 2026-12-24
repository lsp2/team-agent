"""Durable, tenant-scoped accounting for model requests attributed to workspace users."""

from datetime import datetime
import logging
from uuid import uuid4

import anyio
from sqlalchemy import DateTime, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base

logger = logging.getLogger(__name__)


class ModelUsageEvent(Base):
    __tablename__ = "model_usage_events"
    __table_args__ = (Index("ix_model_usage_tenant_time", "tenant_id", "requested_at"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    user_id: Mapped[str] = mapped_column(String(64))
    turn_id: Mapped[str | None] = mapped_column(String(32), index=True)
    requested_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    input_tokens: Mapped[int]
    output_tokens: Mapped[int]
    total_tokens: Mapped[int]
    estimated: Mapped[bool]


class ModelUsageMeter:
    def __init__(self, database, tenant_id, user_id, *, turn_id=None, runtime=None):
        self.database = database
        self.tenant_id = tenant_id
        self.user_id = user_id
        self.turn_id = turn_id
        self.runtime = runtime

    def _save(self, row):
        with self.database.session() as db, db.begin():
            db.add(row)

    async def record(self, requested_at, usage):
        counts = usage or {}
        row = ModelUsageEvent(
            id=uuid4().hex, tenant_id=self.tenant_id, user_id=self.user_id, turn_id=self.turn_id,
            requested_at=requested_at, input_tokens=counts.get("input_tokens", 0),
            output_tokens=counts.get("output_tokens", 0), total_tokens=counts.get("total_tokens", 0),
            estimated=counts.get("source") == "estimated",
        )
        if self.runtime is not None:
            self.runtime.record_usage(self.tenant_id, counts)
        try:
            await anyio.to_thread.run_sync(self._save, row)
        except Exception:
            logger.exception("Unable to persist model usage event")
