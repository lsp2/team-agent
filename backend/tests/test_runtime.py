"""Regression checks for shared admission, resource isolation and parked turns."""

import asyncio
from collections import deque
from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.agents_domain.models import now
from app.runtime import (
    Admission,
    Limits,
    Permit,
    Resources,
    release,
    renew,
    wait_for_user,
)
from app.runtime_monitor import RuntimeMonitor
from app.scheduler import Execution, Scheduler


@pytest.fixture
def database(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'permits.db'}")
    Permit.__table__.create(engine)
    try:
        yield SimpleNamespace(session=sessionmaker(engine))
    finally:
        engine.dispose()


def test_admission_counts_steps_across_workers_and_scopes(database):
    limits = Limits(user=3, group=2)

    def claim(tenant, owner, group=None, requested=1):
        ticket = Admission(4, limits)
        with database.session() as db, db.begin():
            if ticket.reserve(db, tenant, owner, group, requested):
                return ticket

    board = claim("t", "a", requested=8)
    assert board.units == 3
    assert not claim("t", "a", "g")
    assert claim("other", "a")
    assert claim("t", "b", "g", 3).units == 2
    release(database, board.token)
    assert not claim("t", "a", "g")
    assert claim("t", "a", "other")
    with database.session() as db, db.begin():
        rolled_back = Admission(1, limits)
        assert rolled_back.reserve(db, "t", "a")
        db.rollback()
    assert claim("t", "a", requested=4).units == 2


def test_provider_global_client_and_expired_leases(database):
    a, b = (Resources(database, Limits(provider=1, models=2, office=1)) for _ in range(2))
    assert a.acquire("model", "a", "1")
    assert not b.acquire("model", "a", "2")
    assert b.acquire("model", "b", "2")
    assert not a.acquire("model", "c", "3")
    assert a.acquire("client", "t:user", "4")
    assert not b.acquire("client", "t:user", "5")
    assert b.acquire("client", "t:other", "6")
    assert a.acquire("office", "shared", "office")
    assert not b.acquire("office", "shared", "office2")
    assert renew(database, "1")
    with database.session() as db, db.begin():
        db.get(Permit, "1").expires_at = now() - timedelta(seconds=1)
    assert not renew(database, "1")
    assert b.acquire("model", "a", "7")
    release(database, "1")
    assert not a.acquire("model", "a", "8")


def test_park_releases_only_slot_and_reacquires_after_other_work(database):
    async def scenario():
        state = SimpleNamespace(db=database, resources=Resources(database, Limits(user=1)))
        answer, finished = asyncio.Event(), asyncio.Event()
        events = []

        def source(*jobs):
            queue = deque(jobs)

            def claim(db, ticket):
                if queue:
                    with db.session() as session, session.begin():
                        if ticket.reserve(session, "t", "owner"):
                            return queue.popleft()

            return claim

        async def execute(state, job, units):
            assert units == 1 and pool.free == 0 and monitor.active["t"] == 1
            events.append(job)
            if job == "question":
                async with wait_for_user():
                    assert pool.free == 1 and pool.parked == 1
                    await answer.wait()
                assert pool.free == 0 and pool.parked == 0
                events.append("resumed")
            elif job == "other":
                answer.set()
                await asyncio.sleep(0.05)
                assert "resumed" not in events
            if len(events) == 4:
                finished.set()

        monitor = RuntimeMonitor("worker", 1)
        pool = Scheduler(
            state,
            monitor,
            [
                ("chat", source("question", "next"), execute),
                ("board", source("other"), execute),
            ],
        )
        dispatch = asyncio.create_task(pool.dispatch())
        try:
            async with asyncio.timeout(5):
                await finished.wait()
                while pool.jobs:
                    await asyncio.sleep(0.01)
        finally:
            dispatch.cancel()
            await asyncio.gather(dispatch, return_exceptions=True)
        assert events[:2] == ["question", "other"]
        assert sorted(events[2:]) == ["next", "resumed"]
        assert pool.free == 1 and monitor.active["t"] == 0
        with database.session() as db:
            assert db.scalar(select(Permit)) is None

    asyncio.run(scenario())


def test_cancellation_releases_nested_leases(database):
    async def scenario():
        resources = Resources(database, Limits())
        entered = asyncio.Event()

        async def task():
            async with resources.take("client", "t:user"), resources.take("model", "url"):
                entered.set()
                await asyncio.Future()

        worker = asyncio.create_task(task())
        await asyncio.wait_for(entered.wait(), timeout=3)
        worker.cancel()
        with pytest.raises(asyncio.CancelledError):
            await worker
        with database.session() as db:
            assert db.scalar(select(Permit)) is None

    asyncio.run(scenario())


def test_parallel_batch_returns_finished_step_slots(database):
    async def scenario():
        limits = Limits(user=3)
        pool = Scheduler(
            SimpleNamespace(db=database, resources=Resources(database, limits)),
            RuntimeMonitor("worker", 3),
            queues=[("empty", None, None)],
        )
        ticket = Admission(3, limits)
        with database.session() as db, db.begin():
            assert ticket.reserve(db, "t", "a", requested=3)
        batch = Execution(pool, ticket)
        await batch.enter()
        try:
            assert pool.free == 0
            await batch.shrink(1)
            assert pool.free == 2 and pool.monitor.active["t"] == 1
            with database.session() as db:
                assert db.get(Permit, ticket.token).units == 1
                other = Admission(3, limits)
                assert other.reserve(db, "t", "a", requested=3)
                assert other.units == 2
        finally:
            await batch.leave()
        assert pool.free == 3

    asyncio.run(scenario())
