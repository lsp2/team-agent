"""Personal automation tasks and their persisted run history."""
from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import HTTPException
from pydantic import Field, StringConstraints, TypeAdapter, ValidationError
from sqlalchemy import Boolean, DateTime, ForeignKey, Index, JSON, String, Text, delete, func, select
from sqlalchemy.orm import Mapped, mapped_column

from app.agents_domain.models import now
from app.db import Base
from .schedule import Schedule, StrictModel, next_run, utc

READ = "agents.read"
WRITE = "agents.write"
TASK_ID = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")]
NAME = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128, pattern=r"^[^\x00]+$")]
DESCRIPTION = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=24000, pattern=r"^[^\x00]+$")]
SKILL_IDS = Annotated[list[Annotated[str, StringConstraints(min_length=1, max_length=32)]], Field(max_length=8)]
schedule_adapter = TypeAdapter(Schedule)


class TaskFields(StrictModel):
    name: NAME
    description: DESCRIPTION
    schedule: Schedule
    skill_ids: SKILL_IDS = Field(default_factory=list)


class NewTask(TaskFields):
    agent_id: Annotated[str, StringConstraints(min_length=1, max_length=64)]


class TaskPatch(StrictModel):
    name: NAME | None = None
    description: DESCRIPTION | None = None
    schedule: Schedule | None = None
    skill_ids: SKILL_IDS | None = None


class Operation(StrictModel):
    action: Literal["pause", "resume", "run", "delete"]


class AutomationTask(Base):
    __tablename__ = "automation_tasks"
    __table_args__ = (
        Index("ix_automation_owner_agent", "tenant_id", "owner_id", "agent_id", "created_at"),
        Index("ix_automation_due", "next_run_at"),
        Index("ix_automation_manual", "requested_at"),
        Index("ix_automation_lease", "lease_until"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    owner_id: Mapped[str] = mapped_column(String(64))
    agent_id: Mapped[str] = mapped_column(String(64))
    agent_name: Mapped[str] = mapped_column(String(128))
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(Text)
    schedule: Mapped[dict] = mapped_column(JSON)
    skill_ids: Mapped[list[str]] = mapped_column(JSON)
    timezone: Mapped[str] = mapped_column(String(64))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    active_run_id: Mapped[str | None] = mapped_column(String(32))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class AutomationRun(Base):
    __tablename__ = "automation_runs"
    __table_args__ = (Index("ix_automation_run_task", "task_id", "started_at", "id"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    task_id: Mapped[str] = mapped_column(ForeignKey("automation_tasks.id", ondelete="CASCADE"))
    trigger: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(16))
    scheduled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    browser_client_id: Mapped[str | None] = mapped_column(String(36))
    output: Mapped[str | None] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(String(500))


def task_view(task):
    return {
        "id": task.id, "agent_id": task.agent_id, "name": task.name, "description": task.description,
        "schedule": task.schedule, "skill_ids": task.skill_ids, "timezone": task.timezone, "enabled": task.enabled,
        "running": task.active_run_id is not None, "queued": task.requested_at is not None,
        "next_run_at": utc(task.next_run_at).isoformat() if task.next_run_at else None,
        "created_at": utc(task.created_at).isoformat(), "updated_at": utc(task.updated_at).isoformat(),
    }


def run_view(run):
    return {
        "id": run.id, "trigger": run.trigger, "status": run.status,
        "scheduled_at": utc(run.scheduled_at).isoformat(), "started_at": utc(run.started_at).isoformat(),
        "finished_at": utc(run.finished_at).isoformat() if run.finished_at else None,
        "output": run.output, "error": run.error,
    }


def owned_tasks(principal):
    return select(AutomationTask).where(
        AutomationTask.tenant_id == principal.tenant_id, AutomationTask.owner_id == principal.user_id,
    )


def find_task(db, principal, task_id, *, agent_id=None, lock=False):
    query = owned_tasks(principal).where(AutomationTask.id == task_id)
    if agent_id is not None:
        query = query.where(AutomationTask.agent_id == agent_id)
    row = db.scalar(query.with_for_update() if lock else query)
    if row is None:
        raise HTTPException(404, "自动化任务不存在")
    return row


def list_tasks(db, principal, agent_id, offset=0):
    rows = db.scalars(owned_tasks(principal).where(AutomationTask.agent_id == agent_id)
                     .order_by(AutomationTask.created_at.desc(), AutomationTask.id.desc()).offset(offset).limit(51)).all()
    return {"items": [task_view(row) for row in rows[:50]], "next_offset": offset + 50 if len(rows) > 50 else None}


class RunSelection(StrictModel):
    ids: list[TASK_ID] | None = None


class RunDeletion(StrictModel):
    id: TASK_ID
    folder_id: TASK_ID | None = None


class DeleteRuns(StrictModel):
    items: Annotated[list[RunDeletion], Field(min_length=1)]


def runs_query(task):
    return select(AutomationRun).where(AutomationRun.task_id == task.id)


def finished_runs(task):
    conditions = [AutomationRun.status != "running"]
    if task.active_run_id:
        conditions.append(AutomationRun.id != task.active_run_id)
    return conditions


def run_folders(db, task, run_ids):
    from app.personal_files.entries import Entry
    from app.personal_files.sources import automation_origin

    origins = {automation_origin(id_): id_ for id_ in run_ids}
    if not origins:
        return {}
    return {origins[row.origin_key]: row for row in db.scalars(select(Entry).where(
        Entry.tenant_id == task.tenant_id, Entry.owner_id == task.owner_id, Entry.deleted_at.is_(None),
        Entry.upload_id.is_(None), Entry.origin_key.in_(origins),
    ))}


def list_runs(db, task, offset=0, limit=20):
    query = runs_query(task)
    counts = db.execute(select(func.count(), func.count().filter(*finished_runs(task)))
                        .where(AutomationRun.task_id == task.id)).one()
    runs = list(db.scalars(query.order_by(AutomationRun.started_at.desc(), AutomationRun.id.desc())
                           .offset(offset).limit(limit)))
    folders = run_folders(db, task, [run.id for run in runs])
    return {"items": [
        {**run_view(run), "file_folder_id": folders[run.id].id if run.id in folders else None}
        for run in runs
    ], "total": counts[0], "deletable_total": counts[1]}


def detail(db, task, include_runs=True):
    return {"task": task_view(task), "runs": list_runs(db, task)["items"] if include_runs else []}


def deletion_plan(db, task, ids):
    query = select(AutomationRun.id, AutomationRun.started_at).where(
        AutomationRun.task_id == task.id, *finished_runs(task),
    )
    if ids is not None:
        query = query.where(AutomationRun.id.in_(ids))
    rows = list(db.execute(query.order_by(AutomationRun.started_at.desc(), AutomationRun.id.desc())))
    folders = run_folders(db, task, [row.id for row in rows])
    return {"items": [
        {"id": row.id, "started_at": utc(row.started_at).isoformat(),
         "folder_id": folders[row.id].id if row.id in folders else None,
         "folder_name": folders[row.id].name if row.id in folders else None}
        for row in rows
    ]}


def delete_runs(db, principal, task, items):
    from app.personal_files.entries import delete_entries, lock_tree

    requested = {item.id: item.folder_id for item in items}
    if any(requested.values()):
        if not (principal.allows("uploads.read") and principal.allows("uploads.write")):
            raise HTTPException(403, "没有个人网盘管理权限")
        lock_tree(db, principal)
    eligible = list(db.scalars(select(AutomationRun.id).where(
        AutomationRun.task_id == task.id, AutomationRun.id.in_(requested), *finished_runs(task),
    )))
    folders = run_folders(db, task, [id_ for id_ in eligible if requested[id_]])
    folder_ids = []
    for id_, folder in folders.items():
        if folder.id != requested[id_]:
            raise HTTPException(409, "运行日志的文件目录已变化，请重新确认")
        folder_ids.append(folder.id)
    if folder_ids:
        delete_entries(db, principal, folder_ids)
    if eligible:
        db.execute(delete(AutomationRun).where(AutomationRun.task_id == task.id, AutomationRun.id.in_(eligible)))
    return {"deleted": len(eligible), "folders_deleted": len(folder_ids), "skipped": len(requested) - len(eligible)}


def selected_skills(db, agent, principal, ids):
    from app.chat import bound_skills
    from app.skills_domain.models import SkillRecord

    ids = list(dict.fromkeys(ids))
    if not ids:
        return []
    rows = {skill.id: skill for skill in db.scalars(bound_skills(db, agent, principal).where(SkillRecord.id.in_(ids)))}
    if len(rows) != len(ids):
        raise HTTPException(422, "仅可选择当前智能体已绑定且可访问的技能")
    return [rows[id_] for id_ in ids]


def scheduled_at(schedule, zone_name, instant):
    occurrence = next_run(schedule, zone_name, instant)
    if occurrence is None:
        raise HTTPException(422, "请选择可计算且晚于当前时间的执行时间")
    return occurrence


def create_task(db, principal, agent_id, data, zone_name):
    from app.chat import get_agent

    agent = get_agent(db, principal, agent_id)
    skills = selected_skills(db, agent, principal, data.skill_ids)
    instant = now()
    row = AutomationTask(
        id=uuid4().hex, tenant_id=principal.tenant_id, owner_id=principal.user_id, agent_id=agent.id, agent_name=agent.name,
        name=data.name, description=data.description, schedule=schedule_adapter.dump_python(data.schedule, mode="json", exclude_none=True),
        skill_ids=[skill.id for skill in skills], timezone=zone_name, enabled=True,
        next_run_at=scheduled_at(data.schedule, zone_name, instant), created_at=instant, updated_at=instant,
    )
    db.add(row)
    db.flush()
    return row


def update_task(db, principal, task, patch):
    from app.chat import get_agent

    changes = patch.model_dump(exclude_unset=True)
    try:
        data = TaskFields.model_validate({**{name: getattr(task, name) for name in TaskFields.model_fields}, **changes})
    except ValidationError as error:
        raise HTTPException(422, "请填写完整的任务名称、描述和频率") from error
    agent = get_agent(db, principal, task.agent_id)
    skills = selected_skills(db, agent, principal, data.skill_ids)
    instant = now()
    config = schedule_adapter.dump_python(data.schedule, mode="json", exclude_none=True)
    if task.schedule != config:
        occurrence = scheduled_at(data.schedule, task.timezone, instant)
        if task.enabled:
            task.next_run_at = occurrence
    task.name, task.description, task.schedule = data.name, data.description, config
    task.skill_ids = [skill.id for skill in skills]
    task.updated_at = instant
    return task


def operate(db, principal, task, action):
    from app.chat import get_agent

    if action == "delete":
        if task.active_run_id is not None:
            raise HTTPException(409, "任务正在运行，请在执行结束后删除")
        db.execute(delete(AutomationRun).where(AutomationRun.task_id == task.id))
        db.delete(task)
        return {"deleted": True}
    instant = now()
    if action == "pause":
        task.enabled = False
        task.next_run_at = None
        task.requested_at = None
    else:
        agent = get_agent(db, principal, task.agent_id)
        selected_skills(db, agent, principal, task.skill_ids)
        if action == "resume" and not task.enabled:
            task.next_run_at = scheduled_at(schedule_adapter.validate_python(task.schedule), task.timezone, instant)
            task.enabled = True
        if action == "run":
            if task.active_run_id is not None or task.requested_at is not None:
                raise HTTPException(409, "任务已在排队或运行")
            task.requested_at = instant
    task.updated_at = instant
    return task_view(task)
