"""Agent tool definitions and ownership checks for scheduled tasks."""
from typing import Annotated

from fastapi import HTTPException
from pydantic import Field, ValidationError
from sqlalchemy import select

from app.identity.http import principal_for_digest
from .schedule import StrictModel
from .tasks import (
    READ, WRITE, TASK_ID, Operation, TaskFields, TaskPatch, create_task, detail,
    find_task, list_tasks, operate, task_view, update_task,
)

AUTOMATION_TOOLSET = "automation.tasks"


class ListTasks(StrictModel):
    offset: Annotated[int, Field(ge=0)] = 0


class TaskReference(StrictModel):
    task_id: TASK_ID


class EditTask(TaskReference):
    changes: TaskPatch


class TaskOperation(TaskReference, Operation):
    pass


DEFINITIONS = {
    "list_scheduled_tasks": (ListTasks, "列出定时任务",
                             "List your user's scheduled tasks for this agent. Use next_offset to continue."),
    "get_scheduled_task": (TaskReference, "查看定时任务",
                           "Get one task and its recent run statuses for the current user and agent."),
    "create_scheduled_task": (TaskFields, "创建定时任务",
                              "Create a task only at the user's request. Description is the instruction executed with "
                              "the current agent's default model. Use only bound skill IDs or leave them empty. "
                              "Weekly weekdays are ISO 1=Monday through 7=Sunday. Time is local HH:mm."),
    "update_scheduled_task": (EditTask, "修改定时任务",
                              "Update user-requested fields of an owned task by ID. Supply the full schedule when changing frequency."),
    "operate_scheduled_task": (TaskOperation, "操作定时任务",
                               "Pause, resume, enqueue a run, or delete an owned task by ID, only at the user's request."),
}
AUTOMATION_TITLES = {name: title for name, (_, title, _) in DEFINITIONS.items()}
AUTOMATION_TOOLS = [
    {"type": "function", "function": {"name": name, "description": description, "parameters": schema.model_json_schema()}}
    for name, (schema, _, description) in DEFINITIONS.items()
]


def tool_summary(task):
    return {key: value for key, value in task.items() if key != "description"} | {
        "description": task["description"][:500],
    }


def execute_automation_tool(database, digest, session_id, turn_id, zone_name, name, raw_args):
    from app.chat import ChatTurn, get_agent, owned_session

    try:
        schema = DEFINITIONS[name][0]
        args = schema.model_validate_json(raw_args)
        with database.session() as db, db.begin():
            principal = principal_for_digest(db, digest)
            if not principal.allows(READ):
                raise HTTPException(403, "当前账号无权使用定时任务")
            conversation = owned_session(db, principal, session_id)
            agent = get_agent(db, principal, conversation.agent_id)
            if AUTOMATION_TOOLSET not in agent.capabilities.get("tools", ()):
                raise HTTPException(403, "当前智能体已停用定时任务工具集")
            turn = db.scalar(select(ChatTurn).where(ChatTurn.id == turn_id, ChatTurn.conversation_id == session_id)
                             .with_for_update())
            if turn is None or turn.status != "running" or turn.stop_requested:
                raise HTTPException(409, "当前回复已结束")
            if isinstance(args, ListTasks):
                tasks = list_tasks(db, principal, agent.id, args.offset)
                tasks["items"] = [tool_summary(task) for task in tasks["items"]]
                return {"tasks": tasks["items"], "next_offset": tasks["next_offset"], "timezone": zone_name,
                        "name": f"找到 {len(tasks['items'])} 个任务"}
            if not isinstance(args, TaskReference):
                if not principal.allows(WRITE):
                    raise HTTPException(403, "当前账号无权修改定时任务")
                row = create_task(db, principal, agent.id, args, zone_name)
                return {"task": tool_summary(task_view(row)), "name": row.name}
            writing = isinstance(args, (EditTask, TaskOperation))
            if writing and not principal.allows(WRITE):
                raise HTTPException(403, "当前账号无权修改定时任务")
            row = find_task(db, principal, args.task_id, agent_id=agent.id, lock=writing)
            if isinstance(args, EditTask):
                update_task(db, principal, row, args.changes)
            elif isinstance(args, TaskOperation):
                result = operate(db, principal, row, args.action)
                return {"result": tool_summary(result) if "description" in result else result, "name": row.name}
            elif not writing:
                data = detail(db, row)
                return {"task": tool_summary(data["task"]), "runs": [
                    {**run, "output": run["output"][:800] if run["output"] else None} for run in data["runs"][:5]
                ], "name": row.name}
            return {"task": tool_summary(task_view(row)), "name": row.name}
    except ValidationError:
        return {"error": "定时任务参数无效，请检查执行频率、任务说明和技能绑定"}
    except HTTPException as exc:
        return {"error": str(exc.detail)}
