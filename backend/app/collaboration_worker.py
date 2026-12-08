"""Execute bounded collaboration batches using existing model providers."""
import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
from functools import partial
import json
import logging
import os
from uuid import uuid4

import anyio
from fastapi import HTTPException
from pydantic import Field, TypeAdapter, ValidationError
from sqlalchemy import and_, or_, select

from .agents_domain.schemas import Name, Payload
from .chat_runtime import system_prompt
from .collaboration import Board, authorize_members, enqueue, now, step
from .identity.http import principal_for_account
from .platform_domain import context_defaults, resolve_agent_model_for_state
from .schemas import Chat

logger = logging.getLogger(__name__)
WORKER_SLOTS = 2
BATCH_TIMEOUT = 75
LEASE_SECONDS = 105


class PlanItem(Payload):
    title: Name
    instruction: str = Field(min_length=1, max_length=4000)
    agent_id: str | None = Field(default=None, max_length=64)
    parent: int | None = Field(default=None, ge=0, strict=True)


plan_adapter = TypeAdapter(list[PlanItem])


def parse_plan(text, member_ids, coordinator, executor):
    raw = text.strip()
    if raw.startswith("```") and raw.endswith("```"):
        _, _, raw = raw[3:-3].partition("\n")
    try:
        items = plan_adapter.validate_json(raw)
        if not 1 <= len(items) <= 20 or any(
            (item.parent is not None and item.parent >= index)
            or (item.agent_id is not None and item.agent_id not in member_ids)
            or not item.instruction.strip()
            for index, item in enumerate(items)
        ):
            raise ValueError
    except (ValidationError, ValueError) as exc:
        raise HTTPException(502, "编排模型返回的任务计划无效，可重新分解") from exc
    parents = {item.parent for item in items}
    return [step(item.title, item.instruction.strip(), coordinator if index in parents else (item.agent_id or executor), item.parent)
            for index, item in enumerate(items)]


def ready_steps(steps):
    return [
        index for index, item in enumerate(steps)
        if item["state"] == "pending" and (item["parent"] is None or steps[item["parent"]]["state"] == "completed")
    ]


def claim(database):
    with database.session() as db, db.begin():
        row = db.scalar(select(Board).where(or_(
            Board.state == "queued",
            and_(Board.state == "running", Board.lease_until <= now()),
        )).order_by(Board.queued_at, Board.id).limit(1).with_for_update(skip_locked=True))
        if row is None:
            return None
        if row.state == "running":
            row.state, row.error = "failed", "上次执行中断，可重新推进待执行任务"
            row.claim_id = row.lease_until = None
            row.version += 1
            return None
        row.state = "running"
        row.claim_id = uuid4().hex
        row.lease_until = now() + timedelta(seconds=LEASE_SECONDS)
        row.version += 1
        return row.id, row.claim_id


def authorized_board(db, row):
    actor = principal_for_account(db, row.tenant_id, row.owner_id)
    if not (actor.allows("agents.read") and actor.allows("agents.write")):
        raise HTTPException(403, "账号已失去协作执行权限")
    agents, team = authorize_members(db, actor, row.definition)
    return actor, agents, team


def prepare(state, board_id):
    with state.db.session() as db:
        row = db.get(Board, board_id)
        if row is None:
            raise HTTPException(404, "协作任务已删除")
        actor, agents, team = authorized_board(db, row)
        definition, tasks = row.definition, row.steps
        context = context_defaults(db, actor)
        shared = "\n\n".join(f"{label}\n{definition[key]}" for key, label in (
            ("background", "任务背景"), ("goal", "任务目标"), ("constraints", "约束"), ("acceptance", "验收标准"),
        ) if definition[key].strip())
        if row.phase == "triage":
            assignments = [(-1, definition["coordinator_id"], shared + "\n\n可分配成员\n" +
                            json.dumps({id_: agent.name for id_, agent in agents.items()}, ensure_ascii=False))]
        else:
            team_limit = team.definition.get("concurrency", definition["max_parallel"]) if team else definition["max_parallel"]
            limit = min(definition["max_parallel"], team_limit)
            assignments = []
            ready = ready_steps(tasks)
            if row.phase == "execute_roots":
                ready = [index for index in ready if tasks[index]["parent"] is None]
            for index in ready[:limit]:
                item = tasks[index]
                if item["agent_id"] not in agents:
                    raise HTTPException(403, "计划中的执行者已离开候选成员")
                prompt = shared + "\n\n本步骤\n" + item["instruction"]
                if item["parent"] is not None:
                    prompt += "\n\n父任务结果\n" + (tasks[item["parent"]]["output"] or "")
                assignments.append((index, item["agent_id"], prompt))
            if not assignments:
                raise HTTPException(409, "暂无可运行步骤，请先完成父任务")
        calls = []
        for index, agent_id, prompt in assignments:
            agent = agents[agent_id]
            service, model = resolve_agent_model_for_state(state, db, agent)
            instructions = system_prompt(agent, [], soul=context.soul, user=context.user)
            calls.append((index, service, model, instructions, prompt))
        return calls, definition, list(agents)


async def ask_model(index, service, model, instructions, prompt):
    if index < 0:
        instructions += (
            '\n将共享任务拆为 1–20 个步骤。仅返回 JSON 数组。每项含 title、instruction、'
            '可选 agent_id 和可选 parent。parent 为父步骤从 0 开始的索引，只允许引用较早步骤。'
            '无父步骤用 null，agent_id 只用候选成员标识，缺省时使用默认执行者。'
        )
    else:
        instructions += "\n执行分配给你的步骤，遵守共享目标、约束和验收标准。直接给出该步骤产物。"
    try:
        response = await service.chat(Chat(model=model, messages=[
            {"role": "system", "content": instructions}, {"role": "user", "content": prompt},
        ]))
        answer = response.choices[0].message.content.strip() if response.choices and response.choices[0].message.content else ""
        if not answer:
            raise HTTPException(502, "模型没有返回结果")
        return index, answer[:24_000 if index < 0 else 6000], None
    except HTTPException as exc:
        return index, None, str(exc.detail)[:500]


def finish(database, board_id, claim_id, *, plan=None, results=(), error=None):
    with database.session() as db, db.begin():
        row = db.scalar(select(Board).where(Board.id == board_id, Board.claim_id == claim_id)
                        .with_for_update())
        if row is None:
            return
        row.claim_id = row.lease_until = None
        row.version += 1
        definition = row.definition
        if error is None:
            try:
                _, members, _ = authorized_board(db, row)
                checked_steps = plan if plan is not None else [row.steps[index] for index, _, _ in results]
                if any(item["agent_id"] not in members for item in checked_steps):
                    raise HTTPException(403, "计划中的执行者已离开候选成员")
            except HTTPException as exc:
                error = str(exc.detail)
        if error:
            row.state, row.error = "failed", error[:500]
            return
        row.state = "waiting"
        if plan is not None:
            row.steps = plan
        else:
            steps = list(row.steps)
            for index, output, failure in results:
                steps[index] = {**steps[index], "state": "failed" if failure else "completed",
                                "output": output, "error": failure}
            row.steps = steps
            if any(item["state"] == "failed" for item in steps):
                row.state = "failed"
                row.error = "有步骤执行失败，可查看原因后重新推进"
                return
            if all(item["state"] == "completed" for item in steps):
                row.state = "completed"
                return
        ready = ready_steps(row.steps)
        # Without automatic child advancement, only start a new batch if eligible root steps remain.
        if definition["auto_dispatch"] and ready and (definition["auto_advance"] or any(
            row.steps[index]["parent"] is None for index in ready
        )):
            enqueue(row, "execute_roots" if not definition["auto_advance"] else "execute")


async def execute(state, board_id, claim_id):
    finish_values = {}
    try:
        async with asyncio.timeout(BATCH_TIMEOUT):
            calls, definition, member_ids = await anyio.to_thread.run_sync(prepare, state, board_id)
            async with asyncio.TaskGroup() as group:
                workers = [group.create_task(ask_model(*args)) for args in calls]
            results = [worker.result() for worker in workers]
            if results[0][0] < 0:
                _, raw, error = results[0]
                if error:
                    raise HTTPException(502, error)
                finish_values["plan"] = parse_plan(raw, member_ids, definition["coordinator_id"], definition["executor_id"])
            else:
                finish_values["results"] = results
    except asyncio.CancelledError:
        raise
    except HTTPException as exc:
        finish_values["error"] = str(exc.detail)
    except TimeoutError:
        finish_values["error"] = "本批次执行超时"
    except Exception:
        logger.exception("Collaboration execution failed: %s", board_id)
        finish_values["error"] = "协作任务暂时无法运行"
    await anyio.to_thread.run_sync(partial(finish, state.db, board_id, claim_id, **finish_values))


@asynccontextmanager
async def maintain_collaboration(app):
    async def run():
        while True:
            try:
                job = await anyio.to_thread.run_sync(claim, app.state.db)
                if job:
                    await execute(app.state, *job)
                    continue
            except Exception:
                logger.exception("Collaboration scheduler unavailable")
                await asyncio.sleep(3)
            await asyncio.sleep(1)

    enabled = app.state.db.available and os.getenv("CHAT_PROCESS_ROLE", "combined") != "api"
    tasks = [asyncio.create_task(run()) for _ in range(WORKER_SLOTS)] if enabled else []
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
