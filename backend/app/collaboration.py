"""User-owned collaboration boards and durable scheduling state."""
from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import Field, model_validator
from sqlalchemy import DateTime, Index, Integer, JSON, String, case, func, or_, select
from sqlalchemy.orm import Mapped, mapped_column

from .agents_domain.models import AgentRecord, now
from .agents_domain.routes import Reader, Writer, _db
from .agents_domain.schemas import Name, Payload, Reference, Version
from .chat import agent_access
from .db import Base
from .expert_teams import Team, _accessible, _status
from .identity.audit import record
from .identity.creator_names import identities_by_id, identity_from_principal
from .sharing import pending_requests

router = APIRouter(prefix="/collaboration", tags=["collaboration"])
MAX_PARALLEL = 8
PAGE_SIZE = 50
BoardLane = Literal["triage", "queued", "running", "completed"]


class Board(Base):
    __tablename__ = "collaboration_boards"
    __table_args__ = (
        Index("ix_collaboration_owner", "tenant_id", "owner_id", "created_at", "id"),
        Index("ix_collaboration_dispatch", "state", "queued_at", "lease_until"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    owner_id: Mapped[str] = mapped_column(String(64))
    definition: Mapped[dict] = mapped_column(JSON)
    steps: Mapped[list] = mapped_column(JSON, default=list)
    state: Mapped[str] = mapped_column(String(16), default="draft")
    phase: Mapped[str | None] = mapped_column(String(16))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    queued_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    claim_id: Mapped[str | None] = mapped_column(String(32))
    error: Mapped[str | None] = mapped_column(String(512))
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class BoardInput(Payload):
    name: Name
    max_parallel: int = Field(ge=1, le=MAX_PARALLEL, strict=True)
    agent_ids: list[Reference] = Field(default_factory=list, max_length=100)
    team_id: Reference | None = None
    coordinator_id: Reference
    executor_id: Reference
    background: str = Field(max_length=6000)
    goal: Annotated[str, Field(min_length=1, max_length=6000)]
    constraints: str = Field(max_length=6000)
    acceptance: Annotated[str, Field(min_length=1, max_length=6000)]
    auto_advance: bool = False
    auto_dispatch: bool = False

    @model_validator(mode="before")
    @classmethod
    def drop_legacy_triage(cls, value):
        if isinstance(value, dict):
            return {key: item for key, item in value.items() if key != "auto_triage"}
        return value

    @model_validator(mode="after")
    def source_and_context(self):
        if bool(self.agent_ids) == bool(self.team_id):
            raise ValueError("请选择候选智能体或一个专家团")
        if len(self.agent_ids) != len(set(self.agent_ids)):
            raise ValueError("候选智能体不能重复")
        if not self.goal.strip() or not self.acceptance.strip():
            raise ValueError("请填写任务目标和验收标准")
        return self


class BoardUpdate(BoardInput):
    version: Version


class BoardAction(Payload):
    action: Literal["triage", "run", "advance", "pause", "resume"]
    version: Version


class StepAction(Payload):
    action: Literal["run", "pause", "resume", "assign"]
    version: Version
    agent_id: Reference | None = None
    instruction: Annotated[str, Field(min_length=1, max_length=4000)] | None = None


def dependencies_met(steps, item):
    return item["parent"] is None or steps[item["parent"]]["state"] == "completed"


def ready_steps(steps, states=("pending",)):
    return [index for index, item in enumerate(steps)
            if item["state"] in states and dependencies_met(steps, item)]


def schedule_ready(row):
    if ready_steps(row.steps, ("queued",)):
        enqueue(row, "single")
        return
    config = row.definition
    ready = ready_steps(row.steps)
    roots = config["auto_dispatch"] and any(row.steps[index]["parent"] is None for index in ready)
    children = config["auto_advance"] and any(row.steps[index]["parent"] is not None for index in ready)
    if roots or children:
        enqueue(row, "execute" if roots and children else "execute_roots" if roots else "execute_children")


def candidates(db, actor, ids=None):
    query = select(AgentRecord).where(*agent_access(actor))
    if ids is not None:
        query = query.where(AgentRecord.id.in_(ids))
    agents = db.scalars(query.order_by(AgentRecord.name, AgentRecord.id)).all()
    pending = pending_requests(db, actor.tenant_id, "agent", [agent.id for agent in agents])
    return {agent.id: agent for agent in agents if agent.id not in pending or pending[agent.id].action != "delete"}


def published_teams(db, actor, team_id=None):
    query = select(Team).where(*_accessible(actor))
    if team_id:
        query = query.where(Team.id == team_id)
    rows = db.scalars(query.order_by(Team.id)).all()
    pending = pending_requests(db, actor.tenant_id, "team", [row.id for row in rows])
    return {row.id: row for row in rows if _status(row) == "published"
            and (row.id not in pending or pending[row.id].action != "delete")}


def authorize_members(db, actor, definition):
    team_id = definition.get("team_id")
    team = None
    ids = definition["agent_ids"]
    if team_id:
        team = published_teams(db, actor, team_id).get(team_id)
        if team is None:
            raise HTTPException(422, "所选专家团已不可用")
        ids = team.definition.get("members", [])
    agents = candidates(db, actor, ids)
    if not ids or any(id_ not in agents for id_ in ids):
        raise HTTPException(422, "候选成员须为当前账号可使用的已发布智能体")
    if any(definition[field] not in ids for field in ("coordinator_id", "executor_id")):
        raise HTTPException(422, "编排 Profile 和默认执行者必须属于所选候选成员")
    return {id_: agents[id_] for id_ in ids}, team


def owned(actor):
    return select(Board).where(Board.tenant_id == actor.tenant_id, Board.owner_id == actor.user_id)


def find_board(db, actor, board_id, *, lock=False):
    query = owned(actor).where(Board.id == board_id)
    row = db.scalar(query.with_for_update() if lock else query)
    if row is None:
        raise HTTPException(404, "协作任务不存在")
    return row


def writer(actor):
    if not actor.allows("agents.read"):
        raise HTTPException(403, "无权访问协作任务")


def enqueue(row, phase):
    row.state, row.phase, row.queued_at, row.error = "queued", phase, now(), None


def step(title, instruction, agent_id, parent=None):
    return {"title": title, "instruction": instruction, "agent_id": agent_id, "parent": parent,
            "state": "pending", "output": None, "error": None}


def view(row, actor, *, detail=True):
    steps = row.steps if detail else [
        {key: value for key, value in item.items() if key not in ("output", "error", "artifacts", "tools", "retry_error")} for item in row.steps
    ]
    return {"id": row.id, "definition": {key: value for key, value in row.definition.items() if key != "auto_triage"},
            "state": row.state, "version": row.version,
            "steps": steps, "phase": row.phase, "error": row.error, "created_at": row.created_at,
            "started_at": row.started_at, "creator": identity_from_principal(actor).model_dump(),
            "creator_username": actor.username or actor.display_name,
            "busy": row.claim_id is not None}


def checked_version(row, version):
    if row.version != version:
        raise HTTPException(409, "任务已更新，请刷新后重试")


def set_definition(db, actor, row, payload):
    definition = payload.model_dump(exclude={"version"})
    members, team = authorize_members(db, actor, definition)
    row.definition = {**definition, "member_names": {id_: agent.name for id_, agent in members.items()},
                      "team_name": team.definition["name"] if team else None}
    row.state, row.error = "draft", None
    enqueue(row, "triage")


@router.get("/options")
def options(request: Request, actor: Reader):
    with _db(request).session() as db:
        agents = candidates(db, actor)
        teams = published_teams(db, actor)
        creators = identities_by_id(db, actor.tenant_id, (agent.owner_id for agent in agents.values()))
        return {
            "agents": [{"id": agent.id, "name": agent.name, "description": agent.description,
                        "visibility": agent.visibility, "tags": agent.tags or [],
                        "creator": creators[agent.owner_id].model_dump() if agent.owner_id in creators else None,
                        "creator_username": creators[agent.owner_id].username if agent.owner_id in creators else None}
                       for agent in agents.values()],
            "teams": [{"id": team.id, "name": team.definition["name"], "members": team.definition["members"]}
                      for team in teams.values() if team.definition.get("members") and
                      all(id_ in agents for id_ in team.definition["members"])],
            "max_parallel": MAX_PARALLEL,
        }


@router.get("")
def list_boards(
    request: Request,
    actor: Reader,
    offset: Annotated[int, Query(ge=0)] = 0,
    q: Annotated[str, Query(max_length=128)] = "",
    lanes: Annotated[list[BoardLane] | None, Query(max_length=4)] = None,
):
    lane = case(
        (Board.state == "completed", "completed"),
        (or_(Board.phase == "triage", func.json_array_length(Board.steps) == 0), "triage"),
        (Board.state == "running", "running"),
        else_="queued",
    )
    base = owned(actor)
    if term := q.strip():
        base = base.where(Board.definition["name"].as_string().icontains(term, autoescape=True))
    visible = base.where(lane.in_(lanes)) if lanes is not None else base
    with _db(request).session() as db:
        rows = db.execute(visible.add_columns(lane).order_by(Board.created_at.desc(), Board.id.desc())
                          .offset(offset).limit(PAGE_SIZE + 1)).all()
        has_active = db.scalar(select(base.where(or_(
            Board.claim_id.is_not(None), Board.state.in_(("queued", "running")),
        )).exists()))
        return {"items": [{**view(row, actor, detail=False), "lane": board_lane} for row, board_lane in rows[:PAGE_SIZE]],
                "next_offset": offset + PAGE_SIZE if len(rows) > PAGE_SIZE else None,
                "has_active": bool(has_active)}


@router.get("/{board_id}")
def detail(board_id: str, request: Request, actor: Reader):
    with _db(request).session() as db:
        row = find_board(db, actor, board_id)
        definition = row.definition
        ids = definition["agent_ids"]
        if definition["team_id"]:
            team = published_teams(db, actor, definition["team_id"]).get(definition["team_id"])
            ids = team.definition["members"] if team else []
        return {**view(row, actor), "candidate_names": {id_: agent.name for id_, agent in candidates(db, actor, ids).items()} if ids else {}}


@router.post("", status_code=201)
def create(payload: BoardInput, request: Request, actor: Writer):
    writer(actor)
    with _db(request).session() as db, db.begin():
        row = Board(id=uuid4().hex, tenant_id=actor.tenant_id, owner_id=actor.user_id)
        set_definition(db, actor, row, payload)
        db.add(row)
        db.flush()
        record(db, request, action="collaboration.create", kind="新增", target_type="collaboration",
               target_id=row.id, target_name=row.definition["name"], changes={"state": row.state})
        return view(row, actor)


@router.put("/{board_id}")
def edit(board_id: str, payload: BoardUpdate, request: Request, actor: Writer):
    writer(actor)
    with _db(request).session() as db, db.begin():
        row = find_board(db, actor, board_id, lock=True)
        checked_version(row, payload.version)
        if row.state not in ("draft", "failed") or row.steps:
            raise HTTPException(409, "已分解或执行的任务无法修改配置")
        set_definition(db, actor, row, payload)
        row.version += 1
        record(db, request, action="collaboration.update", kind="变更", target_type="collaboration",
               target_id=row.id, target_name=row.definition["name"],
               changes={"version": row.version, "state": row.state})
        return view(row, actor)


@router.post("/{board_id}/restart")
def restart(board_id: str, payload: BoardUpdate, request: Request, actor: Writer):
    writer(actor)
    with _db(request).session() as db, db.begin():
        row = find_board(db, actor, board_id, lock=True)
        checked_version(row, payload.version)
        row.steps = []
        row.claim_id = row.lease_until = row.phase = row.queued_at = row.started_at = None
        set_definition(db, actor, row, payload)
        row.version += 1
        record(db, request, action="collaboration.action", kind="变更", target_type="collaboration",
               target_id=row.id, target_name=row.definition["name"],
               changes={"version": row.version, "action": "restart"})
        return view(row, actor)


@router.post("/{board_id}/actions")
def operate(board_id: str, payload: BoardAction, request: Request, actor: Writer):
    writer(actor)
    with _db(request).session() as db, db.begin():
        row = find_board(db, actor, board_id, lock=True)
        checked_version(row, payload.version)
        if payload.action == "pause":
            if row.state not in ("queued", "running", "waiting"):
                raise HTTPException(409, "当前任务无法暂停")
            if row.state == "waiting":
                row.phase = None
            row.state = "paused"
        elif payload.action == "resume":
            if row.state != "paused":
                raise HTTPException(409, "当前任务未暂停")
            authorize_members(db, actor, row.definition)
            if row.claim_id:
                row.state = "running"
            elif not row.steps:
                enqueue(row, "triage")
            elif row.phase and ready_steps(row.steps, ("pending", "queued")):
                enqueue(row, row.phase)
            else:
                row.state = "waiting"
                schedule_ready(row)
        else:
            queue_board_action(db, actor, row, payload.action)
        row.version += 1
        record(db, request, action="collaboration.action", kind="变更", target_type="collaboration",
               target_id=row.id, target_name=row.definition["name"],
               changes={"version": row.version, "action": payload.action})
        return view(row, actor)


def queue_board_action(db, actor, row, action):
    if row.state not in ("draft", "waiting", "failed"):
        raise HTTPException(409, "当前任务状态不支持此操作")
    authorize_members(db, actor, row.definition)
    if action == "advance":
        if not ready_steps(row.steps, ("pending", "failed")):
            raise HTTPException(409, "没有可以推进的步骤，请先处理暂停任务或完成父任务")
        row.steps = [{**item, "state": "pending", "retry_error": item.get("error"), "error": None}
                     if item["state"] == "failed" else item for item in row.steps]
    elif row.steps:
        raise HTTPException(409, "当前任务已存在执行计划")
    enqueue(row, "execute" if action == "advance" else "triage")


@router.post("/{board_id}/steps/{index}/actions")
def operate_step(board_id: str, index: int, payload: StepAction, request: Request, actor: Writer):
    writer(actor)
    with _db(request).session() as db, db.begin():
        row = find_board(db, actor, board_id, lock=True)
        checked_version(row, payload.version)
        if not 0 <= index < len(row.steps):
            raise HTTPException(404, "步骤不存在")
        steps = list(row.steps)
        item = {**steps[index]}
        action = payload.action
        status = item["state"]
        if action == "pause" and status in ("pending", "queued", "running"):
            item["state"] = "paused"
        elif action == "resume" and status == "paused":
            item["state"], item["error"] = "pending", None
        elif action == "assign" and status in ("pending", "queued", "paused", "failed"):
            members, _ = authorize_members(db, actor, row.definition)
            if payload.agent_id not in members:
                raise HTTPException(422, "请选择仍有权限使用的候选成员")
            item["agent_id"] = payload.agent_id
            if payload.instruction is not None:
                if not payload.instruction.strip():
                    raise HTTPException(422, "请填写步骤指令")
                item["instruction"] = payload.instruction.strip()
            row.definition = {**row.definition, "member_names": {key: agent.name for key, agent in members.items()}}
        elif action == "run" and status in ("pending", "failed", "paused"):
            if row.state == "paused":
                raise HTTPException(409, "请先继续协作任务")
            if not dependencies_met(steps, item):
                raise HTTPException(409, "父任务尚未完成")
            authorize_members(db, actor, row.definition)
            if status == "failed":
                item["retry_error"] = item.get("error")
            item["state"], item["error"] = "queued", None
        else:
            raise HTTPException(409, "当前步骤状态不支持此操作")
        steps[index] = item
        row.steps = steps
        if not row.claim_id and row.state != "paused":
            if action == "run" and row.state != "queued":
                enqueue(row, "single")
            elif action == "pause" and row.state == "queued" and not ready_steps(steps, ("queued", "pending")):
                row.state = "waiting"
            elif action == "resume" and row.state == "waiting":
                schedule_ready(row)
        row.version += 1
        record(db, request, action="collaboration.action", kind="变更", target_type="collaboration",
               target_id=row.id, target_name=row.definition["name"],
               changes={"version": row.version, "index": index, "action": action})
        return view(row, actor)


@router.delete("/{board_id}", status_code=204)
def remove(board_id: str, request: Request, actor: Writer, version: Annotated[int, Query(ge=1)]):
    writer(actor)
    with _db(request).session() as db, db.begin():
        row = find_board(db, actor, board_id, lock=True)
        checked_version(row, version)
        if row.state in ("queued", "running") or row.claim_id:
            raise HTTPException(409, "排队或运行中的任务暂不能删除")
        record(db, request, action="collaboration.delete", kind="删除", target_type="collaboration",
               target_id=row.id, target_name=row.definition["name"], changes={"state": row.state})
        db.delete(row)
    return Response(status_code=204)
