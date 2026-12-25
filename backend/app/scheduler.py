"""One fair, bounded dispatcher per Worker process, shared by all agent sources."""

import asyncio
import logging
import os
from contextlib import asynccontextmanager

import anyio
from fastapi import HTTPException
from sqlalchemy import delete, update

from .agents_domain.models import now
from .runtime import Admission, Permit, current_run, held, limit
from .runtime_monitor import RuntimeMonitor

logger = logging.getLogger(__name__)


def sources():
    from .automation.runner import claim_run, execute_run
    from .chat_queue import claim_job, execute_chat
    from .collaboration_worker import claim as claim_board
    from .collaboration_worker import execute as execute_board
    from .messenger.group_worker import claim as claim_group
    from .messenger.group_worker import execute as execute_group

    return (
        ("chat", claim_job, lambda state, job, units: execute_chat(state, job)),
        ("group", claim_group, lambda state, job, units: execute_group(state, job[0])),
        ("board", claim_board, lambda state, job, units: execute_board(state, *job, capacity=units)),
        ("automation", claim_run, lambda state, job, units: execute_run(state, job)),
    )


class Execution:
    def __init__(self, pool, admission):
        self.pool, self.admission = pool, admission
        self.lease = None

    async def enter(self, owner_task=None):
        a = self.admission
        self.lease = held(self.pool.db, a.token, owner_task)
        await self.lease.__aenter__()
        self.pool.free -= a.units
        if not self.pool.free:
            self.pool.available.clear()
        self.pool.monitor.active[a.tenant] += a.units

    async def shrink(self, units):
        """Return slots for finished parallel steps while the slower ones continue."""
        ticket = self.admission
        freed = ticket.units - units
        if freed <= 0 or units < 1:
            return

        def resize():
            with self.pool.db.session() as db, db.begin():
                result = db.execute(
                    update(Permit)
                    .where(Permit.id == ticket.token, Permit.units == ticket.units, Permit.expires_at > now())
                    .values(units=units)
                )
                return result.rowcount == 1

        if not await anyio.to_thread.run_sync(resize):
            raise HTTPException(409, "协作执行名额已失效")
        ticket.units = units
        self.pool.monitor.active[ticket.tenant] -= freed
        self.pool.free += freed
        self.pool.available.set()
        self.pool.changed.set()

    async def leave(self):
        if self.lease:
            lease, self.lease = self.lease, None
            a = self.admission
            self.pool.monitor.active[a.tenant] -= a.units
            try:
                await lease.__aexit__(None, None, None)
            finally:
                self.pool.free += a.units
                self.pool.available.set()
                self.pool.changed.set()

    @asynccontextmanager
    async def park(self):
        pool, old = self.pool, self.admission
        if pool.parked >= pool.limits.parked:
            raise HTTPException(429, "等待答复的任务已达上限，请稍后重试")
        pool.parked += 1
        try:
            await self.leave()
            yield

            # A resumed turn must reacquire both local and cross-process capacity.
            def resume():
                ticket = Admission(1, pool.limits)
                with pool.db.session() as db, db.begin():
                    if ticket.reserve(db, old.tenant, old.owner, old.group):
                        return ticket

            while True:
                # Wake resumed turns before the next queue scan.
                await pool.available.wait()
                async with pool.lock:
                    if pool.free:
                        ticket = await anyio.to_thread.run_sync(resume)
                        if ticket:
                            self.admission = ticket
                            await self.enter()
                            return
                await asyncio.sleep(0.1)
        finally:
            pool.parked -= 1


class Scheduler:
    def __init__(self, state, monitor, queues=None):
        self.state, self.db, self.monitor = state, state.db, monitor
        self.limits = state.resources.limits
        self.free, self.parked = monitor.slots, 0
        self.queues = queues or sources()
        self.cursor = 0
        self.jobs = set()
        self.available = asyncio.Event()
        self.available.set()
        self.changed = asyncio.Event()
        self.lock = asyncio.Lock()

    def next_job(self):
        for _ in self.queues:
            kind, claim, execute = self.queues[self.cursor]
            self.cursor = (self.cursor + 1) % len(self.queues)
            admission = Admission(self.free, self.limits)
            try:
                job = claim(self.db, admission)
            except Exception:
                logger.exception("Unable to claim %s work", kind)
                continue
            if job:
                return kind, job, execute, admission

    async def execute(self, run, execute, job):
        token = current_run.set(run)
        try:
            await execute(self.state, job, run.admission.units)
        except Exception:
            logger.exception("Agent execution failed")
        finally:
            current_run.reset(token)
            await run.leave()

    async def dispatch(self):
        try:
            while True:
                self.changed.clear()
                async with self.lock:
                    picked = await anyio.to_thread.run_sync(self.next_job) if self.free else None
                    if picked:
                        kind, job, execute, ticket = picked
                        run = Execution(self, ticket)
                        task = asyncio.create_task(self.execute(run, execute, job), name="runtime:" + kind)
                        await run.enter(task)
                        self.jobs.add(task)
                        task.add_done_callback(self.jobs.discard)
                        continue
                try:
                    await asyncio.wait_for(self.changed.wait(), timeout=0.5)
                except TimeoutError:
                    pass
        finally:
            tasks = tuple(self.jobs)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


async def housekeeping(database):
    from .chat_queue import discard_expired

    def sweep():
        discard_expired(database)
        with database.session() as db, db.begin():
            db.execute(delete(Permit).where(Permit.expires_at <= now()))

    while True:
        try:
            await anyio.to_thread.run_sync(sweep)
        except Exception:
            logger.exception("Execution permit cleanup failed")
        await asyncio.sleep(60)


@asynccontextmanager
async def maintain_runtime(app):
    role = os.getenv("CHAT_PROCESS_ROLE", "combined")
    if role not in {"api", "worker", "combined"}:
        raise ValueError("CHAT_PROCESS_ROLE must be api, worker or combined")
    state = app.state
    state.chat_queue_enabled = True
    if role == "api" or not state.db.available:
        yield
        return
    monitor = state.runtime_monitor = RuntimeMonitor(role, limit("CHAT_WORKER_SLOTS", 4, 32))
    pool = Scheduler(state, monitor)
    tasks = [
        asyncio.create_task(coro)
        for coro in (pool.dispatch(), monitor.heartbeat(state.db), housekeeping(state.db))
    ]
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await monitor.publish(state.db, stopped=True)
