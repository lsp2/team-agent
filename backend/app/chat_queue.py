"""Persist waiting turns and execute each claimed turn at most once."""
import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
import logging
import os
from types import SimpleNamespace

import anyio
from fastapi import HTTPException
from sqlalchemy import delete, select, update

from .chat import (QUEUE_TIMEOUT, WORKER_LEASE_SECONDS, ChatJob, ChatSession, ChatTurn, NewTurn,
                   TurnFeed, complete_turn, event, generate_turn, now, reserve_turn, turn_view)
from .identity.http import principal_for_digest
from .runtime_monitor import RuntimeMonitor

logger = logging.getLogger(__name__)


def claim_job(database):
    with database.session() as db, db.begin():
        job = db.scalar(select(ChatJob).join(ChatTurn).order_by(ChatJob.enqueued_at, ChatJob.turn_id)
                        .limit(1).with_for_update(of=ChatTurn, skip_locked=True))
        if job is None:
            return None
        started_at = now()
        claimed = db.execute(update(ChatTurn).where(
            ChatTurn.id == job.turn_id, ChatTurn.status == "running", ChatTurn.stop_requested.is_(False),
            ChatTurn.lease_until >= started_at,
        ).values(started_at=started_at, lease_until=started_at + timedelta(seconds=WORKER_LEASE_SECONDS))
          .returning(ChatTurn.id)).scalar_one_or_none()
        claim = (claimed, job.authorization_digest, job.browser_client_id) if claimed else ()
        db.delete(job)
        return claim


def prepare_job(app, turn_id, digest, browser_client_id):
    with app.state.db.session() as db:
        turn = db.get(ChatTurn, turn_id)
        if turn is None:
            raise HTTPException(404, "会话消息不存在")
        session = db.get(ChatSession, turn.conversation_id)
        principal = principal_for_digest(db, digest)
        if not session or session.deleted_at is not None or not principal.allows("agents.read") or (session.tenant_id, session.owner_id) != (principal.tenant_id, principal.user_id):
            raise HTTPException(403, "当前账号无权执行此会话")
        session_id = session.id
        payload = NewTurn(**turn.run_input, request_id=turn.request_id, text=turn.text, model=turn.model,
                          skill_ids=[item["id"] for item in turn.skills], library_ids=[item["id"] for item in turn.libraries],
                          browser_client_id=browser_client_id)
    payload, reservation = reserve_turn(SimpleNamespace(app=app), principal, session_id, payload,
                                        claimed_turn_id=turn_id, authorization_digest=digest)
    return payload, reservation, principal.tenant_id


def snapshot(database, turn_id, digest=None):
    with database.session() as db:
        result = db.execute(select(ChatTurn, ChatJob.turn_id).outerjoin(ChatJob)
                            .where(ChatTurn.id == turn_id)).one_or_none()
        if result is None:
            return None
        row, queued_id = result
        if digest is not None:
            principal = principal_for_digest(db, digest)
            session = db.get(ChatSession, row.conversation_id)
            if not session or session.deleted_at is not None or not principal.allows("agents.read") or (
                session.tenant_id, session.owner_id
            ) != (principal.tenant_id, principal.user_id):
                raise HTTPException(403, "会话访问权限已变更")
        view = turn_view(row, queued=queued_id is not None)
        view["queued"] = view["status"] == "running" and queued_id is not None
        return view


async def stream_job(database, initial, digest):
    yield event("start", turn=initial)
    view = initial
    delay = 1
    clock = asyncio.get_running_loop().time
    next_heartbeat = next_authorization = clock() + 12
    while True:
        await asyncio.sleep(delay)
        try:
            check_access = clock() >= next_authorization
            updated = await anyio.to_thread.run_sync(snapshot, database, initial["id"], digest if check_access else None)
            if check_access:
                next_authorization = clock() + 12
        except HTTPException:
            yield event("error", message="会话访问权限已变更")
            return
        if updated is None:
            yield event("stopped")
            return
        if updated != view:
            view = updated
            yield event("snapshot", turn=view)
        elif clock() >= next_heartbeat:
            yield "\n"
            next_heartbeat = clock() + 12
        if view["status"] == "completed":
            yield event("done")
            return
        if view["status"] == "failed":
            yield event("error", message=view["failure_message"] or "回复生成失败，请重试")
            return
        if view["status"] == "interrupted":
            yield event("stopped", stopped_by_user=view["stopped_by_user"])
            return
        delay = 2 if view["queued"] else 1


def discard_expired(database):
    with database.session() as db, db.begin():
        db.execute(delete(ChatJob).where(ChatJob.enqueued_at < now() - timedelta(seconds=QUEUE_TIMEOUT)))


async def worker(app, monitor):
    database = app.state.db
    from .messenger.group_worker import claim as claim_group, execute as execute_group
    prefer_group = False
    while True:
        try:
            prefer_group = not prefer_group
            group_job = await anyio.to_thread.run_sync(claim_group, database) if prefer_group else None
            job = None if group_job else await anyio.to_thread.run_sync(claim_job, database)
            if job is None and not group_job and not prefer_group:
                group_job = await anyio.to_thread.run_sync(claim_group, database)
            if group_job:
                task_id, tenant_id = group_job
                monitor.active[tenant_id] += 1
                try:
                    await asyncio.gather(asyncio.create_task(execute_group(app.state, task_id)), return_exceptions=True)
                finally:
                    monitor.active[tenant_id] -= 1
                    if not monitor.active[tenant_id]:
                        del monitor.active[tenant_id]
                continue
        except Exception:
            logger.exception("Unable to claim a chat job")
            await asyncio.sleep(3)
            continue
        if job is None:
            await asyncio.sleep(1)
            continue
        if not job:
            continue
        turn_id = job[0]
        try:
            payload, reservation, tenant_id = await anyio.to_thread.run_sync(prepare_job, app, *job)
            feed = TurnFeed(on_context=lambda sample: monitor.record_usage(tenant_id, sample))
            feed.listening = False
            monitor.active[tenant_id] += 1
            try:
                await generate_turn(database, app.state.store, payload, reservation, feed, managed_lease=True)
            finally:
                monitor.active[tenant_id] -= 1
                if not monitor.active[tenant_id]:
                    del monitor.active[tenant_id]
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            if not isinstance(exc, HTTPException):
                logger.exception("Unable to prepare chat turn %s", turn_id)
            message = exc.detail if isinstance(exc, HTTPException) and isinstance(exc.detail, str) else "本轮对话暂时无法执行"
            try:
                await anyio.to_thread.run_sync(complete_turn, database, turn_id, "failed", "", "", None, None, message)
            except Exception:
                logger.exception("Unable to save failure for chat turn %s", turn_id)


@asynccontextmanager
async def maintain_chat_queue(app):
    # A combined process also supports small installations running API and workers together.
    role = os.getenv("CHAT_PROCESS_ROLE", "combined")
    if role not in {"api", "worker", "combined"}:
        raise ValueError("CHAT_PROCESS_ROLE must be api, worker or combined")
    slots = int(os.getenv("CHAT_WORKER_SLOTS", "4"))
    if not 1 <= slots <= 32:
        raise ValueError("CHAT_WORKER_SLOTS must be between 1 and 32")
    app.state.chat_queue_enabled = True
    if role == "api" or not app.state.db.available:
        yield
        return
    await anyio.to_thread.run_sync(discard_expired, app.state.db)
    monitor = RuntimeMonitor(role, slots)
    tasks = [asyncio.create_task(worker(app, monitor)) for _ in range(slots)]
    tasks.append(asyncio.create_task(monitor.heartbeat(app.state.db)))
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await monitor.publish(app.state.db, stopped=True)
