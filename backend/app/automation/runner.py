"""Lease-based background runner shared by all application processes."""
import asyncio
from contextlib import aclosing, asynccontextmanager
from dataclasses import dataclass
from datetime import timedelta
from functools import partial
from pathlib import PurePath
import logging
from uuid import UUID, uuid4

import anyio
from fastapi import HTTPException
from sqlalchemy import and_, delete, func, or_, select

from app.agent_guidance import runtime_soul
from app.agents_domain.models import now
from app.browser_extension.jobs import SCHEDULED_BROWSER_TOOL, execute_scheduled_browser
from app.local_connectors import browser_connector_enabled
from app.model_usage import ModelUsageMeter
from app.chat_files import CONTENT_TYPES, SAVE_FILE_TOOLSET, connector_archive, file_content, publish_generated_file, validated_file_view
from app.office_writes import OFFICE_WRITE_INPUTS, build_office_file
from app.office_tools import OFFICE_TOOLSET
from app.personal_files.entries import attach_upload, lock_tree, source_folder
from app.personal_files.sources import automation_origin
from app.personal_files.tools import FILE_TOOLSETS
from app.identity.http import principal_for_account
from app.skills_domain.package import attachment_manifest
from app.skills_domain.execution import RUN_SKILL_NAME, TERMINAL_TOOLSET, execute_script, prepare_skill_operation, sandbox_configured, script_io_slots
from app.uploads.service import AUTOMATION_FILE_PREFIX, Upload
from .schedule import allowed_day, next_run, utc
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
    from app.evolution.service import recall
    from app.platform_domain import agent_memory_enabled, context_defaults, resolve_agent_model_for_state

    with state.db.session() as db, db.begin():
        principal, agent, skills = authorize_job(db, job)
        service, model = resolve_agent_model_for_state(state, db, agent)
        service.usage_meter = ModelUsageMeter(state.db, principal.tenant_id, principal.user_id)
        context = context_defaults(db, principal)
        memory_on = agent_memory_enabled(db, agent)
        memory = recall(db, principal, agent, f"{job.name}\n{job.description}", "automation", job.run_id, job.task_id) if memory_on else ""
        use_browser = browser_connector_enabled(agent.capabilities)
        soul = runtime_soul(context.soul, memory_enabled=memory_on, memory_requests_enabled=False, browser=use_browser)
        skill_packages = attachment_manifest(db, [skill.id for skill in skills])
        instructions = system_prompt(agent, skills, soul=soul, user=context.user, memory=memory, skill_files=skill_packages)
        instructions += "\n这是后台定时任务。请根据任务描述完成工作，并在最终答复中给出结果。"
        tools = set(agent.capabilities.get("tools", ()))
        use_knowledge = ("knowledge.search" in tools and principal.allows("knowledge.read")
                         and bool(agent.capabilities.get("knowledge_bases")))
        files_allowed = principal.allows("uploads.read") and principal.allows("uploads.write")
        return (service, model, instructions, use_knowledge, files_allowed and not FILE_TOOLSETS.isdisjoint(tools),
                files_allowed and OFFICE_TOOLSET in tools, use_browser, skill_packages,
                bool(skill_packages and TERMINAL_TOOLSET in tools and sandbox_configured()))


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


def authorize_run_file(db, job, toolset):
    principal, agent, _ = authorize_job(db, job)
    if not all(principal.allows(permission) for permission in ("uploads.read", "uploads.write")):
        raise HTTPException(403, "任务创建账号无权保存文件")
    allowed = FILE_TOOLSETS if toolset == SAVE_FILE_TOOLSET else {toolset}
    if allowed.isdisjoint(agent.capabilities.get("tools", ())):
        raise HTTPException(403, "该智能体的文件工具已停用")
    task = db.scalar(select(AutomationTask).where(AutomationTask.id == job.task_id).with_for_update())
    if task is None or task.active_run_id != job.run_id or task.lease_until is None or utc(task.lease_until) <= now():
        raise HTTPException(409, "任务运行已结束")
    return principal, task


def save_run_artifact(state, job, args, *, tool=None, data=None):
    toolset = OFFICE_TOOLSET if tool else SAVE_FILE_TOOLSET
    prefix = f"{AUTOMATION_FILE_PREFIX}{job.task_id}/{job.run_id}/"

    def authorize(db):
        return authorize_run_file(db, job, toolset)

    def publish(db, principal, task, upload, entry):
        lock_tree(db, principal)
        origin = automation_origin(job.run_id)
        run = db.get(AutomationRun, job.run_id)
        folder = source_folder(db, principal, origin, job.name, run.started_at, restore=True, zone_name=task.timezone)
        saved = attach_upload(db, principal, folder.id, upload, f"{origin}/{upload.id}")
        upload.name = entry["name"] = saved.name

    if tool:
        content_type = OFFICE_WRITE_INPUTS[tool][1]
    elif args.entries is not None:
        content_type, data = "application/zip", connector_archive(args.entries)
    else:
        content_type = CONTENT_TYPES[PurePath(args.name).suffix.lower()]
    if data is None:
        data = file_content(state.db, state.store, authorize, prefix, args, content_type)
    if args.validate_only:
        with state.db.session() as db:
            authorize(db)
        return validated_file_view(args.name, content_type, data)
    return publish_generated_file(state.db, state.store, authorize, prefix, job.run_id, args.name, content_type, data, publish)


def authorize_run_skill(database, job, name, args):
    with database.session() as db:
        principal, agent, skills = authorize_job(db, job)
        task = db.get(AutomationTask, job.task_id)
        if task is None or task.active_run_id != job.run_id or task.lease_until is None or utc(task.lease_until) <= now():
            raise HTTPException(409, "任务运行已结束")
        skill = next((item for item in skills if item.id == args.skill_id), None)
        if skill is None:
            raise HTTPException(403, "技能未在当前任务中启用")
        return prepare_skill_operation(db, skill, name, args, agent.capabilities.get("tools", ()))


async def execute_run(state, job):
    from app.chat_runtime import run_agent

    async def browser(command):
        return await execute_scheduled_browser(state.db, job, command)

    async def skill_operation(name, args):
        try:
            if name == RUN_SKILL_NAME:
                async with script_io_slots:
                    result = await anyio.to_thread.run_sync(authorize_run_skill, state.db, job, name, args)
                    return await execute_script(result)
            return await anyio.to_thread.run_sync(authorize_run_skill, state.db, job, name, args)
        except HTTPException as exc:
            return {"error": str(exc.detail)}

    async def knowledge(query=None, library_id=None):
        try:
            return await anyio.to_thread.run_sync(job_knowledge, state.db, job, query, library_id)
        except HTTPException as exc:
            return {"error": str(exc.detail)}

    async def save_file(args):
        try:
            return await anyio.to_thread.run_sync(save_run_artifact, state, job, args, abandon_on_cancel=True)
        except HTTPException as exc:
            return {"error": str(exc.detail)}

    async def write_office(tool, args):
        def source_file():
            with state.db.session() as db:
                principal, _ = authorize_run_file(db, job, OFFICE_TOOLSET)
                prefix = f"{AUTOMATION_FILE_PREFIX}{job.task_id}/{job.run_id}/"
                row = db.scalar(select(Upload).where(
                    Upload.id == UUID(str(args.source_file_id)), Upload.status == "completed",
                    Upload.tenant_id == principal.tenant_id, Upload.user_id == principal.user_id,
                    Upload.object_key.startswith(prefix, autoescape=True),
                ))
                if row is None:
                    raise HTTPException(404, "只能编辑当前任务运行生成的 Office 文件")
                return {"key": row.object_key, "name": row.name, "size": row.size}

        try:
            source = await anyio.to_thread.run_sync(source_file) if args.source_file_id else None
            data = await build_office_file(state.store, source, args)
            return await anyio.to_thread.run_sync(partial(save_run_artifact, state, job, args, tool=tool, data=data),
                                                  abandon_on_cancel=True)
        except HTTPException as exc:
            return {"error": str(exc.detail)}

    output = []
    size = 0
    pause_schedule = False
    status, answer, error = "interrupted", None, "任务运行已中断"
    try:
        loop = asyncio.get_running_loop()
        async with asyncio.timeout(RUN_SECONDS) as deadline:
            service, model, instructions, use_knowledge, use_files, use_office, use_browser, skill_packages, run_skill_enabled = await anyio.to_thread.run_sync(prepare_run, state, job)
            messages = [{"role": "system", "content": instructions},
                        {"role": "user", "content": f"{job.name}\n\n{job.description}"}]
            async with aclosing(run_agent(
                service, model, messages, [], False, difficulty="medium",
                remaining=lambda: deadline.when() - loop.time(), knowledge=knowledge if use_knowledge else None,
                save_file=save_file if use_files else None, write_office=write_office if use_office else None,
                browser=browser if use_browser else None, browser_tool=SCHEDULED_BROWSER_TOOL,
                skill_operation=skill_operation if skill_packages else None, run_skill_enabled=run_skill_enabled,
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
