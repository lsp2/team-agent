"""Heartbeat snapshots for processes that execute queued chat turns."""
import asyncio
from collections import Counter
from datetime import datetime, timedelta, timezone
import logging
from pathlib import Path
import time
from typing import Annotated
from uuid import uuid4

import anyio
from fastapi import APIRouter, Depends
from sqlalchemy import DateTime, JSON, delete, select
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base
from .identity import Principal, require
from .identity.http import DatabaseSession
from .identity.service import now
from .pagination import Page

HEARTBEAT_SECONDS = 10
OFFLINE_AFTER_SECONDS = 35
RETENTION = timedelta(days=1)
logger = logging.getLogger(__name__)
router = APIRouter(prefix="/runtimes", tags=["runtime-monitor"])


class RuntimeSample(Base):
    __tablename__ = "runtime_samples"

    id: Mapped[str] = mapped_column(primary_key=True)
    role: Mapped[str]
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    sampled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    stopped: Mapped[bool]
    slots: Mapped[int]
    cpu_percent: Mapped[float | None]
    rss_bytes: Mapped[int | None]
    tenants: Mapped[dict] = mapped_column(JSON)


def resident_bytes():
    try:
        for line in Path("/proc/self/status").read_text(encoding="utf-8").splitlines():
            if line.startswith("VmRSS:"):
                return int(line.split()[1]) * 1024
    except (OSError, ValueError):
        pass
    return None


class RuntimeMonitor:
    def __init__(self, role, slots):
        self.id = uuid4().hex
        self.role = role
        self.slots = slots
        self.started_at = now()
        self.cpu = time.process_time()
        self.clock = time.monotonic()
        self.active = Counter()
        self.usage = {}

    def record_usage(self, tenant_id, sample):
        usage = self.usage.setdefault(tenant_id, Counter())
        for key in ("input_tokens", "output_tokens", "total_tokens"):
            usage[key] += sample[key]
        usage["requests"] += 1
        usage["estimated_requests"] += int(sample["source"] == "estimated")

    def sample(self, stopped=False):
        cpu, clock = time.process_time(), time.monotonic()
        percent = 100 * (cpu - self.cpu) / (clock - self.clock)
        self.cpu, self.clock = cpu, clock
        return RuntimeSample(
            id=self.id, role=self.role, started_at=self.started_at, sampled_at=now(),
            stopped=stopped, slots=self.slots, cpu_percent=round(percent, 1),
            rss_bytes=resident_bytes(),
            tenants={
                tenant: {"active": self.active[tenant], **self.usage.get(tenant, {})}
                for tenant in self.usage.keys() | self.active.keys()
            },
        )

    @staticmethod
    def save(database, sample, prune):
        with database.session() as db, db.begin():
            if prune:
                db.execute(delete(RuntimeSample).where(RuntimeSample.sampled_at < sample.sampled_at - RETENTION))
            db.merge(sample)

    async def publish(self, database, *, stopped=False, prune=False):
        try:
            await anyio.to_thread.run_sync(self.save, database, self.sample(stopped), prune)
        except Exception:
            logger.exception("Unable to publish runtime sample")

    async def heartbeat(self, database):
        sample_count = 0
        while True:
            await self.publish(database, prune=sample_count % 360 == 0)
            sample_count += 1
            await asyncio.sleep(HEARTBEAT_SECONDS)


Reader = Annotated[Principal, Depends(require("platform.read"))]


@router.get("")
def runtimes(actor: Reader, db: DatabaseSession, page: Annotated[Page, Depends()]):
    instant = now()
    query, total = page.apply(db, select(RuntimeSample).where(
        RuntimeSample.sampled_at >= instant - RETENTION,
    ).order_by(RuntimeSample.stopped, RuntimeSample.sampled_at.desc(), RuntimeSample.id))
    items = []
    for row in db.scalars(query):
        sampled_at = row.sampled_at.astimezone(timezone.utc) if row.sampled_at.tzinfo else row.sampled_at.replace(tzinfo=timezone.utc)
        online = not row.stopped and sampled_at >= instant - timedelta(seconds=OFFLINE_AFTER_SECONDS)
        usage = row.tenants.get(actor.tenant_id, {})
        items.append({
            "id": row.id, "role": row.role, "online": online, "started_at": row.started_at,
            "sampled_at": row.sampled_at, "slots": row.slots,
            "cpu_percent": row.cpu_percent if online else None, "rss_bytes": row.rss_bytes if online else None,
            "active": usage.get("active", 0) if online else 0,
            **{key: usage.get(key, 0) for key in
               ("input_tokens", "output_tokens", "total_tokens", "requests", "estimated_requests")},
        })
    return {"items": items, "total": total}
