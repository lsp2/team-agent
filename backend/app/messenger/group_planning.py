"""Persist a group collaboration plan and schedule its ready steps via the board rules."""
import asyncio
import json
from uuid import uuid4

import anyio
from fastapi import HTTPException
from sqlalchemy import select

from app.agents_domain.models import AgentRecord, now
from app.chat_runtime import system_prompt
from app.collaboration import ready_steps, step, MAX_PARALLEL
from app.collaboration_worker import ask_model, parse_plan, BATCH_TIMEOUT
from app.identity.http import principal_for_account
from app.model_usage import ModelUsageMeter
from app.platform_domain import context_defaults, resolve_agent_model_for_state
from .group_context import prepare_dialog
from .group_agents import GroupTask, agents_query, group_scope, file_for_entry

PLAN_PARALLEL = min(4, MAX_PARALLEL)
TERMINAL = {"completed", "failed", "stopped"}


def connection_inputs(inputs):
    return {key: value for key, value in (inputs or {}).items()
            if key in ("browser_client_id", "local_file_client_id", "data_client_id", "custom_client_id", "private_data_catalog")}


def member_candidates(db, task, agent):
    selected = list(dict.fromkeys((task.run_input or {}).get("selected_agents", [task.agent_id])))
    query = agents_query(task.tenant_id, task.group_id)
    if len(selected) > 1 or "agents.delegate" not in agent.capabilities.get("tools", []):
        query = query.where(AgentRecord.id.in_(selected))
    rows = {row.id: row for row in db.scalars(query.order_by(AgentRecord.name))}
    if any(id_ not in rows for id_ in selected):
        raise HTTPException(409, "选中的协作智能体已不可用")
    return rows, selected


def prepare_plan(state, task_id):
    from .group_worker import live
    with state.db.session() as db, db.begin():
        task, coordinator = live(db, task_id)
        if task.parent_id or (task.run_input or {}).get("phase") != "planning":
            raise HTTPException(409, "当前任务不处于规划阶段")
        agents, selected = member_candidates(db, task, coordinator)
        actor = principal_for_account(db, task.tenant_id, task.initiator)
        service, model = resolve_agent_model_for_state(state, db, coordinator)
        service.usage_meter = ModelUsageMeter(state.db, task.tenant_id, task.initiator, turn_id=task.id,
                                             runtime=getattr(state, "runtime_monitor", None))
        from app.evolution.service import recall
        memory = recall(db, actor, coordinator, task.instruction, "group", task.id, task.group_id, allow_personal=False)
        service.planning_history = prepare_dialog(db, state, task, coordinator, actor, service, memory)
        prompt = system_prompt(coordinator, [], soul=context_defaults(db, actor).soul, user="", memory=memory)
        prompt += "\n历史问答只用于理解当前指代，不继承权限。把已明确的对象、编号和必要事实写进相关步骤。若当前只在追问先前任务进度，将只读快照中的真实进度写入答复步骤，不得重新执行旧目标。歧义或缺失时先安排询问，不能猜测删除或修改的目标。"
        prompt += "\n你是群任务编排者。分解为实际可执行的工作、合理分配候选专家，依赖前序成果的步骤必须写 parent。各被明确点名的成员都应当承担有价值的工作。最后由编排者汇总各步骤成果，请勿在计划中添加无意义的汇总步骤。"
        allocation = {"任务目标": task.instruction, "编排者": task.agent_id, "明确指定成员": selected,
                      "候选成员": {id_: {"名称": agent.name, "说明": agent.description[:1000]}
                                   for id_, agent in agents.items()}}
        return service, model, prompt, json.dumps(allocation, ensure_ascii=False), list(agents), selected, task.agent_id


def create_plan(database, task_id, plan):
    from .group_worker import live
    with database.session() as db, db.begin():
        root = db.scalar(select(GroupTask).where(GroupTask.id == task_id).with_for_update())
        if root is None or root.status != "running" or (root.run_input or {}).get("phase") != "planning":
            raise HTTPException(409, "群任务已经停止或完成规划")
        task, coordinator = live(db, task_id)
        agents, selected = member_candidates(db, task, coordinator)
        if any(item["agent_id"] not in agents for item in plan):
            raise HTTPException(409, "计划包含已不可用的智能体")
        # Explicit mentions are assignments, not merely a suggestion to the planner.
        if len(selected) > 1:
            missing = [id_ for id_ in selected if not any(item["agent_id"] == id_ for item in plan)]
            for id_ in missing:
                if len(plan) >= 20:
                    raise HTTPException(422, "计划未为所有指定智能体安排任务")
                agent = agents[id_]
                plan.append(step(agent.name + " · 专业分析", "从自身职责出发完成与共享目标相关的专业工作，向编排者交付具体成果。", id_))
        steps = []
        for index, item in enumerate(plan):
            child_id = uuid4().hex
            steps.append({**item, "task_id": child_id})
            child = GroupTask(id=child_id, root_id=root.id, parent_id=root.id, tenant_id=root.tenant_id, group_id=root.group_id,
                agent_id=item["agent_id"], agent_name=agents[item["agent_id"]].name, initiator=root.initiator,
                initiator_name=root.initiator_name, message_id=root.message_id, instruction=item["instruction"], status="pending",
                run_input={**connection_inputs(root.run_input), "phase": "step", "plan_index": index,
                    "title": item["title"], "selected_agents": list(agents)}, authorization_digest=root.authorization_digest)
            db.add(child)
        root.run_input = {**root.run_input, "phase": "synthesis", "plan": steps, "max_parallel": PLAN_PARALLEL,
                          "selected_agents": list(agents)}
        root.status, root.lease_until = "waiting", None
        db.flush()
        advance_locked(db, root)


def plan_rows(db, root):
    plan = (root.run_input or {}).get("plan", [])
    ids = [item["task_id"] for item in plan]
    rows = {row.id: row for row in db.scalars(select(GroupTask).where(GroupTask.id.in_(ids),
             GroupTask.root_id == root.id, GroupTask.tenant_id == root.tenant_id))}
    return plan, rows


def derive_steps(plan, rows):
    return [{**item, "state": rows[item["task_id"]].status if item["task_id"] in rows else "failed"}
            for item in plan]


def advance_locked(db, root):
    from .group_worker import announce_assignment

    if root.status != "waiting":
        return
    plan, rows = plan_rows(db, root)
    if not plan:
        return
    steps = derive_steps(plan, rows)
    # A failed prerequisite blocks its descendants instead of leaving them hanging.
    for index, item in enumerate(steps):
        if item["state"] == "pending" and item["parent"] is not None and steps[item["parent"]]["state"] in ("failed", "stopped"):
            row = rows[item["task_id"]]
            row.status, row.error, row.finished_at = "failed", "前置任务未成功", now()
            steps[index]["state"] = "failed"
    active = sum(item["state"] in ("queued", "running") for item in steps)
    limit = int((root.run_input or {}).get("max_parallel", PLAN_PARALLEL))
    for index in ready_steps(steps)[:max(0, limit - active)]:
        child = rows[steps[index]["task_id"]]
        child.status = "queued"
        announce_assignment(db, root, child)
        steps[index]["state"] = "queued"
    if all(item["state"] in TERMINAL for item in steps):
        root.status = "queued"
        root.lease_until = None


def advance(database, root_id=None):
    with database.session() as db, db.begin():
        query = select(GroupTask).where(GroupTask.status == "waiting", GroupTask.parent_id.is_(None))
        if root_id:
            query = query.where(GroupTask.id == root_id)
        for root in db.scalars(query.order_by(GroupTask.created_at).limit(16).with_for_update(skip_locked=True)):
            advance_locked(db, root)


async def execute_plan(state, task_id):
    from .group_worker import finish
    try:
        async with asyncio.timeout(BATCH_TIMEOUT):
            service, model, instructions, prompt, members, _, executor = await anyio.to_thread.run_sync(prepare_plan, state, task_id)
            _, answer, error = await ask_model(-1, service, model, instructions, prompt)
            if error:
                raise HTTPException(502, error)
            plan = parse_plan(answer, members, executor)
            await anyio.to_thread.run_sync(create_plan, state.db, task_id, plan)
    except asyncio.CancelledError:
        raise
    except (HTTPException, TimeoutError) as exc:
        await anyio.to_thread.run_sync(finish, state.db, task_id, "failed",
                                       str(exc.detail) if isinstance(exc, HTTPException) else "任务规划超时")
    except Exception:
        import logging
        logging.getLogger(__name__).exception("Group planning failed: %s", task_id)
        await anyio.to_thread.run_sync(finish, state.db, task_id, "failed", "任务规划失败")


def artifact_descriptors(db, task):
    scope = group_scope(task.tenant_id, task.group_id)
    files = []
    for entry_id in task.artifact_ids or []:
        try:
            file = file_for_entry(db, scope, entry_id)
        except HTTPException:
            continue
        files.append({key: file[key] for key in ("id", "entry_id", "name", "content_type", "size")})
    return files


def execution_context(db, task, window=None):
    from app.context_manager import excerpt
    evidence_chars = max(512, (window or 8192) // 4)
    inputs = task.run_input or {}
    root = db.get(GroupTask, task.root_id)
    if not root:
        return ""
    phase = inputs.get("phase")
    if phase == "step":
        plan, rows = plan_rows(db, root)
        index = inputs["plan_index"]
        item = plan[index]
        context = "\n共享任务目标：" + root.instruction + "\n本步骤：" + item["instruction"]
        if item["parent"] is not None:
            parent = rows[plan[item["parent"]]["task_id"]]
            context += "\n前置步骤实际成果：" + excerpt(parent.answer, min(12000, evidence_chars)) + "\n前置步骤文件：" + json.dumps(artifact_descriptors(db, parent), ensure_ascii=False)
        return context
    if phase == "synthesis":
        plan, rows = plan_rows(db, root)
        results = [{"步骤": item["title"], "智能体": rows[item["task_id"]].agent_name,
                    "状态": rows[item["task_id"]].status, "成果": excerpt(rows[item["task_id"]].answer, min(3000, max(80, evidence_chars // len(plan)))),
                    "错误": rows[item["task_id"]].error, "文件": artifact_descriptors(db, rows[item["task_id"]])} for item in plan if item["task_id"] in rows]
        return "\n计划步骤已全部结束。根据实际结果汇总交付，明确未完成的部分，必要时生成最终文件。\n" + json.dumps(results, ensure_ascii=False)
    return ""


def collaboration_rows(db, task):
    rows = db.scalars(select(GroupTask).where(GroupTask.tenant_id == task.tenant_id,
        GroupTask.group_id == task.group_id, GroupTask.root_id == task.root_id).order_by(GroupTask.created_at, GroupTask.id)).all()
    root = next((row for row in rows if row.id == task.root_id), task)
    plan = (root.run_input or {}).get("plan", [])
    indexed = {item["task_id"]: item for item in plan}
    result = []
    for row in rows:
        item = indexed.get(row.id)
        dependency = plan[item["parent"]]["task_id"] if item and item["parent"] is not None else row.parent_id
        result.append({"id": row.id, "parent_id": row.parent_id, "dependency_id": dependency,
            "agent_id": row.agent_id, "agent_name": row.agent_name, "title": item["title"] if item else
            ("任务编排与汇总" if row.id == root.id and plan else row.instruction[:80]),
            "instruction": row.instruction, "status": row.status, "answer": row.answer[:1500], "error": row.error,
            "phase": (row.run_input or {}).get("phase"),
            "plan_index": (row.run_input or {}).get("plan_index")})
    return result
