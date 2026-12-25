"""Shared execution budget. Durable work stays in the four domain queues."""

import asyncio
import logging
import os
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timedelta
from hashlib import blake2b
from uuid import uuid4

import anyio
from fastapi import HTTPException
from sqlalchemy import DateTime, delete, func, select, text, update
from sqlalchemy.orm import Mapped, mapped_column

from .agents_domain.models import now
from .db import Base

log = logging.getLogger(__name__)
TTL = timedelta(seconds=45)
current_run = ContextVar("current_run", default=None)


def limit(name, default, maximum=1024):
    value = int(os.getenv(name, str(default)))
    if not 1 <= value <= maximum:
        raise ValueError(f"{name} must be between 1 and {maximum}")
    return value


@dataclass(frozen=True)
class Limits:
    user: int = 8
    group: int = 4
    models: int = 32
    provider: int = 16
    parked: int = 16
    office: int = 4

    @classmethod
    def from_env(cls):
        return cls(
            limit("RUNTIME_USER_SLOTS", 8),
            limit("RUNTIME_GROUP_SLOTS", 4),
            limit("RUNTIME_MODEL_SLOTS", 32),
            limit("RUNTIME_PROVIDER_SLOTS", 16),
            limit("RUNTIME_WAITING_LIMIT", 16, 128),
            limit("RUNTIME_OFFICE_SLOTS", 4),
        )


class Permit(Base):
    __tablename__ = "runtime_permits"
    id: Mapped[str] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(index=True)
    owner: Mapped[str] = mapped_column(index=True)
    scope: Mapped[str | None] = mapped_column(index=True)
    units: Mapped[int]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


def serialize(db, key):
    # Only hold the transaction lock during count + insert, never during a request.
    if db.get_bind().dialect.name == "postgresql":
        number = int.from_bytes(
            blake2b(key.encode(), digest_size=8, person=b"runtime").digest(), "big", signed=True
        )
        db.execute(text("select pg_advisory_xact_lock(:k)"), {"k": number})


def used(column, key, kind="run"):
    return (
        select(func.coalesce(func.sum(Permit.units), 0))
        .where(Permit.kind == kind, column == key, Permit.expires_at > now())
        .scalar_subquery()
    )


def release(database, token):
    with database.session() as db, db.begin():
        db.execute(delete(Permit).where(Permit.id == token))


def renew(database, token):
    with database.session() as db, db.begin():
        return (
            db.execute(
                update(Permit)
                .where(Permit.id == token, Permit.expires_at > now())
                .values(expires_at=now() + TTL)
            ).rowcount
            == 1
        )


async def guard(database, token, task):
    try:
        while True:
            await asyncio.sleep(10)
            if not await anyio.to_thread.run_sync(renew, database, token):
                break
    except Exception:
        log.exception("Cannot renew execution permit")
    task.cancel()


@asynccontextmanager
async def held(database, token, owner_task=None):
    heartbeat = asyncio.create_task(guard(database, token, owner_task or asyncio.current_task()))
    try:
        yield
    finally:
        heartbeat.cancel()
        await asyncio.gather(heartbeat, return_exceptions=True)
        try:
            await anyio.to_thread.run_sync(release, database, token)
        except Exception:
            log.exception("Cannot release execution permit, expiry will reclaim it")


class Resources:
    def __init__(self, database, limits):
        self.db, self.limits = database, limits

    def acquire(self, kind, key, token):
        model = kind == "model"
        with self.db.session() as db, db.begin():
            serialize(db, "model" if model else kind + ":" + key)
            if (
                model
                and db.scalar(
                    select(func.count())
                    .select_from(Permit)
                    .where(Permit.kind == kind, Permit.expires_at > now())
                )
                >= self.limits.models
            ):
                return False
            maximum = {"model": self.limits.provider, "office": self.limits.office, "client": 1}[kind]
            if db.scalar(select(used(Permit.owner, key, kind))) >= maximum:
                return False
            db.add(Permit(id=token, kind=kind, owner=key, units=1, expires_at=now() + TTL))
            return True

    @asynccontextmanager
    async def take(self, kind, key):
        token = uuid4().hex
        deadline = asyncio.get_running_loop().time() + 30
        delay = 0.05
        while not await anyio.to_thread.run_sync(self.acquire, kind, key, token):
            if asyncio.get_running_loop().time() >= deadline:
                raise HTTPException(503, "执行资源繁忙，请稍后重试")
            await asyncio.sleep(delay)
            delay = min(0.5, delay * 1.5)
        async with held(self.db, token):
            yield


@asynccontextmanager
async def model_slot(service):
    resources = getattr(service, "resources", None)
    if resources is None:
        yield
        return
    from urllib.parse import urlsplit

    endpoint = urlsplit(service.base)
    port = endpoint.port or (443 if endpoint.scheme == "https" else 80)
    host = (endpoint.hostname or "").encode("idna").decode("ascii").lower().rstrip(".")
    async with resources.take("model", f"{host}:{port}"):
        yield


@asynccontextmanager
async def office_slot():
    run = current_run.get()
    if run is None:
        yield
        return
    async with run.pool.state.resources.take("office", "shared"):
        yield


class Admission:
    """Reserved in the same transaction as the domain claim."""

    def __init__(self, capacity, limits):
        self.capacity, self.limits = capacity, limits
        self.token = uuid4().hex
        self.units = 0

    def eligible(self, tenant, owner, group=None):
        expr = used(Permit.owner, tenant + ":" + owner) < self.limits.user
        if group is not None:
            expr &= used(Permit.scope, tenant + ":" + group) < self.limits.group
        return expr

    def reserve(self, db, tenant, owner, group=None, requested=1):
        self.tenant, self.owner, self.group = tenant, owner, group
        user = tenant + ":" + owner
        scope = tenant + ":" + group if group else None
        serialize(db, "owner:" + user)
        available = self.limits.user - db.scalar(select(used(Permit.owner, user)))
        if scope:
            serialize(db, "group:" + scope)
            available = min(available, self.limits.group - db.scalar(select(used(Permit.scope, scope))))
        if available < 1:
            return False
        self.units = min(self.capacity, requested, available)
        db.add(
            Permit(
                id=self.token, kind="run", owner=user, scope=scope, units=self.units, expires_at=now() + TTL
            )
        )
        return True


@asynccontextmanager
async def wait_for_user():
    run = current_run.get()
    if run is None:
        yield
    else:
        async with run.park():
            yield
