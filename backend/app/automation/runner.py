"""Lease-based background runner shared by all application processes."""
import asyncio
from contextlib import aclosing, asynccontextmanager
from dataclasses import dataclass
from datetime import timedelta
import logging
from uuid import uuid4

import anyio
from fastapi import HTTPException
from sqlalchemy import and_, delete, func, or_, select

from app.agents_domain.models import now
from app.identity.http import principal_for_account
from .schedule import allowed_day, next_run
from .tasks import AutomationRun, AutomationTask, READ, WRITE, schedule_adapter, selected_skills

logger = logging.getLogger(__name__)
RUN_SECONDS = 180
LEASE_SECONDS = RUN_SECONDS + 60
WORKER_SLOTS = 4
RUN_HISTORY = 100
MAX_LOG_OUTPUT = 24_000


@dataclass(frozen=True)
class Job:
    task_id: str
    run_id: str
    tenant_id: str
    owner_id: str
    agent_id: str
    name: str
    description: str
    skill_ids: tuple[str, ...]


def claim_run(database):
    instant = now()
    with database.session() as db, db.begin():
        task = db.scalar(
            select(AutomationTask).where(or_(
                and_(AutomationTask.active_run_id.is_(None),
                     or_(AutomationTask.requested_at.is_not(None),
                         and_(AutomationTask.enabled.is_(True), AutomationTask.next_run_at <= instant))),
                and_(AutomationTask.active_run_id.is_not(None), AutomationTask.lease_until <= instant),
            )).order_by(func.coalesce(AutomationTask.requested_at, AutomationTask.next_run_at,
                                      AutomationTask.lease_until), AutomationTask.id)
            .limit(1).with_for_update(skip_locked=True)
        )
        if task is None:
            return None
        if task.active_run_id is not None:
            stale = db.get(AutomationRun, task.active_run_id)
            if stale is not None:
                stale.status, stale.finished_at = "interrupted", instant
                stale.error = "运行进程中断，或执行租约已到期"
            task.active_run_id = task.lease_until = None
            return None
        manual = task.requested_at is not None
        scheduled = task.requested_at if manual else task.next_run_at
        if manual:
            task.requested_at = None
        else:
            schedule = schedule_adapter.validate_python(task.schedule)
            task.next_run_at = next_run(schedule, task.timezone, instant)
            if not allowed_day(schedule, task.timezone, instant):
                return None
        run = AutomationRun(id=uuid4().hex, task_id=task.id, status="running",
                            trigger="manual" if manual else "schedule", scheduled_at=scheduled, started_at=instant)
        db.add(run)
        task.active_run_id, task.lease_until = run.id, instant + timedelta(seconds=LEASE_SECONDS)
        return Job(task.id, run.id, task.tenant_id, task.owner_id, task.agent_id, task.name,
                   task.description, tuple(task.skill_ids))


def finish_run(database, job, status, output=None, error=None, pause_schedule=False):
    with database.session() as db, db.begin():
        task = db.scalar(select(AutomationTask).where(AutomationTask.id == job.task_id).with_for_update())
        if task is None or task.active_run_id != job.run_id:
            return
        run = db.get(AutomationRun, job.run_id)
        run.status, run.finished_at = status, now()
        run.output, run.error = output, error[:500] if error else None
        task.active_run_id = task.lease_until = None
        if pause_schedule and task.skill_ids == list(job.skill_ids):
            task.enabled = False
            task.next_run_at = task.requested_at = None
        obsolete = select(AutomationRun.id).where(AutomationRun.task_id == task.id).order_by(
            AutomationRun.started_at.desc(), AutomationRun.id.desc(),
        ).offset(RUN_HISTORY).limit(RUN_HISTORY)
        db.execute(delete(AutomationRun).where(AutomationRun.id.in_(obsolete)))


def authorize_job(db, job):
    from app.chat import get_agent

    principal = principal_for_account(db, job.tenant_id, job.owner_id)
    if not (principal.allows(READ) and principal.allows(WRITE)):
        raise HTTPException(403, "任务创建账号已失去自动化执行权限")
    agent = get_agent(db, principal, job.agent_id)
    try:
        skills = selected_skills(db, agent, principal, job.skill_ids)
    except HTTPException as exc:
        raise HTTPException(403, str(exc.detail)) from exc
    return principal, agent, skills


def prepare_run(state, job):
    from app.chat_runtime import system_prompt
    from app.platform_domain import context_defaults, resolve_agent_model_for_state

    with state.db.session() as db:
        principal, agent, skills = authorize_job(db, job)
        service, model = resolve_agent_model_for_state(state, db, agent)
        context = context_defaults(db, principal)
        instructions = system_prompt(agent, skills, soul=context.soul, user=context.user)
        instructions += "\n这是后台定时任务。请根据任务描述完成工作，并在最终答复中给出结果。"
        knowledge = "knowledge.search" in agent.capabilities.get("tools", ()) and principal.allows("knowledge.read")
        return service, model, instructions, knowledge and bool(agent.capabilities.get("knowledge_bases"))


def job_knowledge(database, job, question, library_id):
    from app.chat import authorized_knowledge, available_chat_libraries, require_chat_library

    with database.session() as db:
        def authorize():
            principal, agent, _ = authorize_job(db, job)
            if not principal.allows("knowledge.read") or "knowledge.search" not in agent.capabilities.get("tools", ()):
                raise HTTPException(403, "任务已失去知识库访问权限")
            if library_id is None:
                return available_chat_libraries(db, principal, agent)
            library = require_chat_library(db, principal, agent, library_id)
            return [{"id": library.id, "name": library.name}]

        return authorized_knowledge(db, authorize, question)


def authorize_completion(database, job):
    with database.session() as db:
        authorize_job(db, job)


async def execute_run(state, job):
    from app.chat_runtime import run_agent

    async def knowledge(query=None, library_id=None):
        try:
            return await anyio.to_thread.run_sync(job_knowledge, state.db, job, query, library_id)
        except HTTPException as exc:
            return {"error": str(exc.detail)}

    output = []
    size = 0
    pause_schedule = False
    status, answer, error = "interrupted", None, "任务运行已中断"
    try:
        loop = asyncio.get_running_loop()
        async with asyncio.timeout(RUN_SECONDS) as deadline:
            service, model, instructions, use_knowledge = await anyio.to_thread.run_sync(prepare_run, state, job)
            messages = [{"role": "system", "content": instructions},
                        {"role": "user", "content": f"{job.name}\n\n{job.description}"}]
            async with aclosing(run_agent(
                service, model, messages, [], False, difficulty="medium",
                remaining=lambda: deadline.when() - loop.time(), knowledge=knowledge if use_knowledge else None,
            )) as updates:
                async for kind, value in updates:
                    if kind == "failure":
                        raise HTTPException(502, value)
                    if kind == "delta" and size < MAX_LOG_OUTPUT:
                        output.append(value[:MAX_LOG_OUTPUT - size])
                        size += len(value)
            answer = "".join(output).strip()
            if not answer:
                raise HTTPException(502, "模型未返回任务结果")
            await anyio.to_thread.run_sync(authorize_completion, state.db, job)
            status, error = "completed", None
    except TimeoutError:
        status, error = "failed", "自动化任务执行超时"
    except HTTPException as exc:
        status, error = "failed", str(exc.detail)
        pause_schedule = exc.status_code in (403, 404)
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("Automation run failed: %s", job.run_id)
        status, error = "failed", "自动化任务执行失败"
    finally:
        try:
            await anyio.to_thread.run_sync(
                finish_run, state.db, job, status, answer if status == "completed" else None, error, pause_schedule,
            )
        except Exception:
            logger.exception("Unable to persist automation run: %s", job.run_id)


@asynccontextmanager
async def maintain_automation(app):
    async def dispatch():
        while True:
            try:
                while len(workers) < WORKER_SLOTS:
                    job = await anyio.to_thread.run_sync(claim_run, app.state.db)
                    if job is None:
                        break
                    worker = asyncio.create_task(execute_run(app.state, job))
                    workers.add(worker)
                    worker.add_done_callback(workers.discard)
            except Exception:
                logger.exception("Could not claim automation tasks")
                await asyncio.sleep(5)
            await asyncio.sleep(1)

    workers = set()
    dispatcher = asyncio.create_task(dispatch()) if app.state.db.available else None
    try:
        yield
    finally:
        if dispatcher:
            dispatcher.cancel()
            await asyncio.gather(dispatcher, return_exceptions=True)
        pending = tuple(workers)
        for worker in pending:
            worker.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
