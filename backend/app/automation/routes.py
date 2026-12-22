"""The automation workbench shares task services with the agent toolset."""
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import and_, func, select

from app.agents_domain.models import AgentRecord
from app.agents_domain.routes import _db
from app.identity import Principal, require
from app.identity.audit import record
from .tasks import (
    READ, WRITE, TASK_ID, AutomationTask, NewTask, Operation, TaskPatch, RunSelection, DeleteRuns,
    create_task, detail, find_task, list_tasks, operate, owned_tasks, task_view, update_task,
    list_runs, deletion_plan, delete_runs,
)

router = APIRouter(prefix="/automation", tags=["automation"])
Reader = Annotated[Principal, Depends(require(READ))]
Writer = Annotated[Principal, Depends(require(WRITE))]


def require_reader(principal):
    if not principal.allows(READ):
        raise HTTPException(403, "权限不足")


@router.get("/agents")
def agents(request: Request, principal: Reader, candidates: bool = False):
    from app.chat import agent_access

    with _db(request).session() as db:
        if candidates:
            agents = db.scalars(select(AgentRecord).where(*agent_access(principal))
                                .order_by(AgentRecord.name, AgentRecord.id))
            items = [{"id": agent.id, "name": agent.name, "description": agent.description,
                      "visibility": agent.visibility, "available": True} for agent in agents]
        else:
            scheduled = owned_tasks(principal).with_only_columns(
                AutomationTask.agent_id, func.max(AutomationTask.agent_name).label("name"),
            ).group_by(AutomationTask.agent_id).subquery()
            rows = db.execute(select(scheduled.c.agent_id, scheduled.c.name, AgentRecord).outerjoin(
                AgentRecord, and_(AgentRecord.id == scheduled.c.agent_id, *agent_access(principal)),
            ).order_by(func.coalesce(AgentRecord.name, scheduled.c.name), scheduled.c.agent_id))
            items = [{"id": id_, "name": agent.name if agent else name,
                      "description": agent.description if agent else "",
                      "visibility": agent.visibility if agent else None, "available": agent is not None}
                     for id_, name, agent in rows]
    return {"items": items, "timezone": request.app.state.config.automation_timezone}


@router.get("/tasks")
def list_items(request: Request, principal: Reader, agent_id: Annotated[str, Query(min_length=1, max_length=64)],
               offset: Annotated[int, Query(ge=0)] = 0):
    with _db(request).session() as db:
        return list_tasks(db, principal, agent_id, offset)


@router.get("/tasks/{task_id}")
def get_item(task_id: TASK_ID, request: Request, principal: Reader, include_runs: bool = True):
    with _db(request).session() as db:
        return detail(db, find_task(db, principal, task_id), include_runs)


@router.get("/tasks/{task_id}/runs")
def run_history(task_id: TASK_ID, request: Request, principal: Reader,
                offset: Annotated[int, Query(ge=0)] = 0, limit: Annotated[int, Query(ge=1, le=60)] = 12):
    with _db(request).session() as db:
        return list_runs(db, find_task(db, principal, task_id), offset, limit)


@router.post("/tasks/{task_id}/runs/deletion-plan")
def plan_run_deletion(task_id: TASK_ID, payload: RunSelection, request: Request, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db:
        return deletion_plan(db, find_task(db, principal, task_id), payload.ids)


@router.post("/tasks/{task_id}/runs/delete")
def remove_runs(task_id: TASK_ID, payload: DeleteRuns, request: Request, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db, db.begin():
        task = find_task(db, principal, task_id, lock=True)
        result = delete_runs(db, principal, task, payload.items)
        record(db, request, action="automation.runs.delete", kind="删除", target_type="automation",
               target_id=task.id, target_name=task.name, changes=result)
        if result["folders_deleted"]:
            record(db, request, action="file.delete", kind="删除", target_type="file",
                   target_id=task.id, target_name=task.name, changes={"automation_run_folders": result["folders_deleted"]})
        return result


@router.post("/tasks", status_code=201)
def new_item(payload: NewTask, request: Request, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db, db.begin():
        task = create_task(db, principal, payload.agent_id, payload, request.app.state.config.automation_timezone)
        record(db, request, action="automation.create", kind="新增", target_type="automation",
               target_id=task.id, target_name=task.name, changes={"agent_id": task.agent_id})
        return task_view(task)


@router.put("/tasks/{task_id}")
def edit_item(task_id: TASK_ID, payload: TaskPatch, request: Request, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db, db.begin():
        task = update_task(db, principal, find_task(db, principal, task_id, lock=True), payload)
        record(db, request, action="automation.update", kind="变更", target_type="automation",
               target_id=task.id, target_name=task.name,
               changes={"fields": sorted(payload.model_dump(exclude_unset=True))})
        return task_view(task)


@router.post("/tasks/{task_id}/operation")
def operate_item(task_id: TASK_ID, payload: Operation, request: Request, principal: Writer):
    require_reader(principal)
    with _db(request).session() as db, db.begin():
        task = find_task(db, principal, task_id, lock=True)
        record(db, request, action="automation.operation", kind="变更", target_type="automation",
               target_id=task.id, target_name=task.name, changes={"operation": payload.action})
        return operate(db, principal, task, payload.action)
