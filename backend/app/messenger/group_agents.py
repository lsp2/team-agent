"""Group resources and durable group-agent tasks."""
from copy import deepcopy
from datetime import datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, ConfigDict, StringConstraints
from sqlalchemy import DateTime, ForeignKey, Index, JSON, String, Text, delete, func, select
from sqlalchemy.orm import Mapped, mapped_column, load_only, defer

from app.db import Base
from app.agents_domain.models import AgentRecord, now
from app.agents_domain.routes import _bound_model, _db
from app.identity import Principal, require
from app.identity.models import Department
from app.identity.audit import record
from .events import publish
from .models import Message, SharedSkill, TaskMessage
from app.knowledge.models import Library, LibraryGrant
from app.knowledge.agent_bindings import prune_knowledge_bindings, selectable_libraries
from app.platform_domain import PlatformRecord
from app.skills_domain.models import SkillRecord
from app.skills_domain.routes import _skill_summary, binding_counts, skill_agent_page
from app.skills_domain.package import download_package, package_manifest
from app.identity.creator_names import UserIdentity, identities_by_id
from app.pagination import Page
from app.skills_domain.bindings import copy_package_files
from app.personal_files.entries import get_entry, list_entries
from app.personal_files.tools import OperateFiles, file_tool_operation
from app.uploads.service import Upload
from .access import require_conversation, group_access, departments

router = APIRouter(prefix="/messenger/groups", tags=["group-agents"])
Actor = Annotated[Principal, Depends(require())]
TOOLS = {"platform.files", "office.read", "knowledge.search", "terminal.access", "skills.manage", "agents.delegate", "tasks.planning"}


class GroupTask(Base):
    __tablename__ = "messenger_group_tasks"
    __table_args__ = (Index("ix_group_task_queue", "status", "created_at"), Index("ix_group_task_agent", "agent_id", "status"))
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    group_id: Mapped[str] = mapped_column(ForeignKey("identity_departments.id", ondelete="CASCADE"))
    agent_id: Mapped[str] = mapped_column(String(64))
    agent_name: Mapped[str] = mapped_column(String(128))
    initiator: Mapped[str] = mapped_column(String(32))
    initiator_name: Mapped[str] = mapped_column(String(128))
    message_id: Mapped[int] = mapped_column(ForeignKey("messenger_messages.id", ondelete="CASCADE"))
    parent_id: Mapped[str | None] = mapped_column(String(32))
    root_id: Mapped[str] = mapped_column(String(32), index=True)
    instruction: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="queued")
    answer: Mapped[str] = mapped_column(Text, default="")
    error: Mapped[str | None] = mapped_column(Text)
    trace: Mapped[list] = mapped_column(JSON, default=list)
    artifact_ids: Mapped[list] = mapped_column(JSON, default=list)
    run_input: Mapped[dict] = mapped_column(JSON, default=dict)
    authorization_digest: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AgentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=128)
    version: int | None = Field(default=None, ge=1)
    description: str = Field(default="", max_length=4096)
    tags: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=16)]] = Field(default_factory=list, max_length=5)
    provider_id: str = Field(min_length=1, max_length=64)
    profile: str = Field(default="", max_length=100000)
    memory_enabled: bool = False
    tools: list[str] = Field(default_factory=list, max_length=20)
    knowledge_bases: list[str] = Field(default_factory=list, max_length=100)
    mcp: list[str] = Field(default_factory=list, max_length=100)


def group(db, actor, group_id, *, manage=False):
    row = require_conversation(db, actor, "group:" + group_id)
    if manage and not (row.manager_user_id == actor.user_id or actor.allows("platform.write")):
        raise HTTPException(403, "无权管理群智能体")
    return row


def group_scope(tenant_id, group_id):
    return SimpleNamespace(tenant_id=tenant_id, user_id="group:" + group_id)


def agents_query(tenant_id, group_id):
    return select(AgentRecord).where(AgentRecord.tenant_id == tenant_id, AgentRecord.owner_id == group_id,
                                     AgentRecord.visibility == "group", AgentRecord.status == "published")


def skills_query(tenant_id, group_id):
    return select(SkillRecord).where(SkillRecord.tenant_id == tenant_id, SkillRecord.owner_id == group_id,
                                     SkillRecord.visibility == "group")


def library_options(db, agent):
    rows = db.scalars(selectable_libraries(agent.tenant_id, "", "group", agent.id))
    return [{"id": row.id, "name": row.name} for row in rows]


def agent_view(row, manage=True):
    result = {"id": row.id, "name": row.name, "description": row.description, "tags": row.tags}
    if manage:
        result.update(version=row.version, provider_id=row.model["provider_id"], profile=row.profiles.get("agents", ""), memory_enabled=row.model.get("long_term_memory", False),
                      **{key: row.capabilities.get(key, []) for key in ("tools", "knowledge_bases", "mcp")})
    return result


@router.get("/agents")
def grouped_agents(request: Request, actor: Actor):
    with _db(request).session() as db:
        groups = departments(db, actor.tenant_id)
        ids = group_access(db, actor, groups)
        agents = db.scalars(select(AgentRecord).where(AgentRecord.tenant_id == actor.tenant_id,
            AgentRecord.owner_id.in_(ids), AgentRecord.visibility == "group", AgentRecord.status == "published")
            .order_by(AgentRecord.name)).all()
        result = []
        for group_id in sorted(ids, key=lambda id_: groups[id_].name):
            row = groups[group_id]
            manage = row.manager_user_id == actor.user_id or actor.allows("platform.write")
            result.append({"id": group_id, "name": row.name, "can_manage": manage,
                           "items": [agent_view(a, manage) for a in agents if a.owner_id == group_id]})
        return {"groups": result}


@router.get("/{group_id}/agents")
def list_agents(group_id: str, request: Request, actor: Actor):
    with _db(request).session() as db:
        row = group(db, actor, group_id)
        manage = row.manager_user_id == actor.user_id or actor.allows("platform.write")
        return {"items": [agent_view(a, manage) for a in db.scalars(agents_query(actor.tenant_id, group_id).order_by(AgentRecord.name))],
                "can_manage": manage}


@router.get("/{group_id}/options")
def options(group_id: str, request: Request, actor: Actor, agent_id: str = ""):
    with _db(request).session() as db:
        group(db, actor, group_id, manage=True)
        agent = db.scalar(agents_query(actor.tenant_id, group_id).where(AgentRecord.id == agent_id))
        if agent is None:
            agent = SimpleNamespace(id="", tenant_id=actor.tenant_id)
        providers = db.scalars(select(PlatformRecord).where(PlatformRecord.tenant_id == actor.tenant_id, PlatformRecord.kind == "provider"))
        from app.agents_domain.routes import agent_local_connectors
        connectors = agent_local_connectors(request, actor)["items"]
        return {"connectors": connectors, "providers": [{"id": p.id, "name": p.data.get("display_name", p.data.get("name", p.id))} for p in providers],
                "libraries": library_options(db, agent)}


@router.get("/{group_id}/libraries")
def group_libraries(group_id: str, request: Request, actor: Actor, agent_id: str = ""):
    from app.identity.creator_names import identities_by_id

    with _db(request).session() as db:
        group(db, actor, group_id, manage=True)
        agent = db.scalar(agents_query(actor.tenant_id, group_id).where(AgentRecord.id == agent_id))
        if agent_id and agent is None:
            raise HTTPException(404, "群智能体不存在")
        agent = agent or SimpleNamespace(id="", tenant_id=actor.tenant_id)
        rows = db.scalars(selectable_libraries(agent.tenant_id, "", "group", agent.id).order_by(Library.name)).all()
        creators = identities_by_id(db, actor.tenant_id, (row.created_by for row in rows))
        return {"items": [{"id": row.id, "name": row.name, "description": row.description, "visibility": row.visibility,
                           "created_at": row.created_at, "creator": creators.get(row.created_by),
                           "creator_username": creators[row.created_by].username if row.created_by in creators else None}
                          for row in rows]}


@router.get("/{group_id}/agents/{agent_id}")
def group_agent_detail(group_id: str, agent_id: str, request: Request, actor: Actor):
    with _db(request).session() as db:
        group(db, actor, group_id, manage=True)
        row = db.scalar(agents_query(actor.tenant_id, group_id).where(AgentRecord.id == agent_id))
        if not row:
            raise HTTPException(404, "群智能体不存在")
        result = agent_view(row)
        result["knowledge_bases"] = prune_knowledge_bindings(
            db, row.capabilities, row.tenant_id, row.owner_id, "group", row.id,
        ).get("knowledge_bases", [])
        return result


@router.put("/{group_id}/agents/{agent_id}")
def save_agent(group_id: str, agent_id: str, payload: AgentInput, request: Request, actor: Actor):
    with _db(request).session() as db, db.begin():
        group(db, actor, group_id, manage=True)
        row = db.scalar(agents_query(actor.tenant_id, group_id).where(AgentRecord.id == agent_id).with_for_update())
        if not row:
            if agent_id != "new":
                raise HTTPException(404, "群智能体不存在")
            row = AgentRecord(id=uuid4().hex, tenant_id=actor.tenant_id, owner_id=group_id, visibility="group",
                              status="published", runtime="agent", tags=[])
        elif payload.version is not None and row.version != payload.version:
            raise HTTPException(409, "配置已更新，请重新加载后再试")
        if not payload.name.strip() or set(payload.tools) - TOOLS:
            raise HTTPException(422, "智能体名称或工具配置无效")
        from app.agents_domain.routes import agent_local_connectors
        available = {item["id"] for item in agent_local_connectors(request, actor)["items"]}
        if set(payload.mcp) - available:
            raise HTTPException(422, "连接器不可用")
        row.name, row.description, row.tags = payload.name.strip(), payload.description, list(dict.fromkeys(payload.tags))
        row.model = _bound_model(db, actor.tenant_id, {"provider_id": payload.provider_id, "long_term_memory": payload.memory_enabled})
        row.profiles = {"agents": payload.profile}
        row.capabilities = {key: list(dict.fromkeys(getattr(payload, key))) for key in ("tools", "knowledge_bases", "mcp")}
        row.capabilities = prune_knowledge_bindings(db, row.capabilities, row.tenant_id, row.owner_id, "group", row.id)
        if agent_id != "new":
            row.version += 1
        row.updated_at = now()
        db.add(row)
        db.flush()
        record(db, request, action="agent.create" if agent_id == "new" else "agent.update", kind="新增" if agent_id == "new" else "变更", target_type="group_agent", target_id=row.id, target_name=row.name, changes={"group_id": group_id, "capabilities": row.capabilities})
        return agent_view(row)


class GroupAgentCopy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target_group_id: str = Field(min_length=1, max_length=32)


@router.post("/{group_id}/agents/{agent_id}/copy", status_code=201)
def copy_agent(group_id: str, agent_id: str, payload: GroupAgentCopy, request: Request, actor: Actor):
    with _db(request).session() as db, db.begin():
        group(db, actor, group_id, manage=True)
        target = group(db, actor, payload.target_group_id, manage=True)
        db.execute(select(Department.id).where(Department.id == target.id).with_for_update())
        source = db.scalar(agents_query(actor.tenant_id, group_id).where(AgentRecord.id == agent_id))
        if not source:
            raise HTTPException(404, "群智能体不存在")

        base = source.name[:125] + "-副本"
        names = set(db.scalars(agents_query(actor.tenant_id, target.id).with_only_columns(AgentRecord.name)))
        name = base
        number = 2
        while name in names:
            suffix = f" ({number})"
            name = base[:128 - len(suffix)] + suffix
            number += 1
        row = AgentRecord(id=uuid4().hex, tenant_id=actor.tenant_id, owner_id=target.id,
                          name=name, description=source.description, visibility="group", status="published",
                          runtime=source.runtime, tags=deepcopy(source.tags), model=deepcopy(source.model),
                          profiles=deepcopy(source.profiles), capabilities=deepcopy(source.capabilities))
        original_ids = set(row.capabilities.get("knowledge_bases", []))
        row.capabilities = prune_knowledge_bindings(db, row.capabilities, row.tenant_id, row.owner_id, "group", row.id)
        removed = len(original_ids - set(row.capabilities.get("knowledge_bases", [])))
        db.add(row)
        db.flush()
        record(db, request, action="agent.copy_group", kind="新增", target_type="group_agent",
               target_id=row.id, target_name=row.name, changes={"source_id": source.id,
               "source_group_id": group_id, "group_id": target.id})
        return {"agent": agent_view(row), "removed_knowledge": removed}


@router.delete("/{group_id}/agents/{agent_id}", status_code=204)
def delete_agent(group_id: str, agent_id: str, request: Request, actor: Actor):
    with _db(request).session() as db, db.begin():
        group(db, actor, group_id, manage=True)
        row = db.scalar(agents_query(actor.tenant_id, group_id).where(AgentRecord.id == agent_id).with_for_update())
        if not row:
            raise HTTPException(404, "群智能体不存在")
        if db.scalar(select(GroupTask.id).where(GroupTask.agent_id == row.id, GroupTask.status.in_(("pending", "queued", "running", "waiting", "waiting_child", "awaiting_reply", "timed_out"))).limit(1)):
            raise HTTPException(409, "请先结束智能体的任务")
        from app.evolution.service import delete_agent_data
        delete_agent_data(db, actor.tenant_id, row.id)
        db.execute(delete(LibraryGrant).where(LibraryGrant.subject_type == "agent", LibraryGrant.subject_id == row.id))
        record(db, request, action="agent.delete", kind="删除", target_type="group_agent", target_id=row.id, target_name=row.name, changes={"group_id": group_id})
        db.delete(row)


def skill_view(row):
    return {"id": row.id, "name": row.name, "description": row.description, "source_id": row.copied_from}


def group_skill_cards(db, actor, department, rows, *, hub):
    ids = [row.id for row in rows]
    if not ids:
        return []
    can_manage = department.manager_user_id == actor.user_id or actor.allows("platform.write")
    if hub:
        creators = identities_by_id(db, actor.tenant_id, [row.owner_id for row in rows])
        bound = binding_counts(db, actor, ids)
        added = set(db.scalars(skills_query(actor.tenant_id, department.id).with_only_columns(
            SkillRecord.copied_from).where(SkillRecord.copied_from.in_(ids))))
        return [_skill_summary(row, actor, bound.get(row.id, 0), creators.get(row.owner_id),
                               added=row.id in added, used=row.id in bound).model_dump() for row in rows]

    source_ids = [row.copied_from for row in rows if row.copied_from]
    source_owners = dict(db.execute(select(SkillRecord.id, SkillRecord.owner_id).where(
        SkillRecord.tenant_id == actor.tenant_id, SkillRecord.id.in_(source_ids))).all())
    creators = identities_by_id(db, actor.tenant_id, source_owners.values())
    # Generated group skills have an immutable author in the original sharing message.
    bot_creators = {}
    for skill_id, sender_name in db.execute(select(SharedSkill.source_id, Message.sender_name)
        .join(Message, Message.id == SharedSkill.message_id).where(
            SharedSkill.source_id.in_(ids), Message.tenant_id == actor.tenant_id,
            Message.conversation_id == "group:" + department.id, Message.sender_is_agent.is_(True))
        .order_by(Message.id)):
        bot_creators.setdefault(skill_id, UserIdentity(username="", display_name=sender_name, role=None))
    available = db.scalar(select(func.count()).select_from(agents_query(actor.tenant_id, department.id).subquery())) or 0
    items = []
    for row in rows:
        creator = creators.get(source_owners.get(row.copied_from)) if row.copied_from else bot_creators.get(row.id)
        summary = _skill_summary(row, actor, available, creator).model_dump()
        summary.update(source_id=row.copied_from, from_skillhub=bool(row.copied_from),
                       can_delete=can_manage, can_edit=can_manage)
        items.append(summary)
    return items


def group_skill_query(actor, group_id, hub):
    if hub:
        return select(SkillRecord).where(SkillRecord.tenant_id == actor.tenant_id, SkillRecord.visibility == "team")
    return skills_query(actor.tenant_id, group_id)


@router.get("/{group_id}/skills")
def list_skills(group_id: str, request: Request, actor: Actor, q: str = "", hub: bool = False, page: Page = Depends()):
    with _db(request).session() as db:
        department = group(db, actor, group_id, manage=hub)
        stmt = group_skill_query(actor, group_id, hub)
        if term := q.strip():
            stmt = stmt.where(SkillRecord.name.icontains(term, autoescape=True) |
                              SkillRecord.description.icontains(term, autoescape=True))
        stmt, total = page.apply(db, stmt.order_by(SkillRecord.name, SkillRecord.id))
        if page.limit is None:
            stmt = stmt.limit(200)
        rows = db.scalars(stmt.options(defer(SkillRecord.content))).all()
        return {"items": group_skill_cards(db, actor, department, rows, hub=hub),
                "total": total if total is not None else len(rows)}


@router.get("/{group_id}/skills/{skill_id}")

def group_skill_detail(group_id: str, skill_id: str, request: Request, actor: Actor, hub: bool = False):
    with _db(request).session() as db:
        department = group(db, actor, group_id, manage=hub)
        row = db.scalar(group_skill_query(actor, group_id, hub).where(SkillRecord.id == skill_id))
        if not row:
            raise HTTPException(404, "技能不存在")
        return {**group_skill_cards(db, actor, department, [row], hub=hub)[0],
                "content": row.content, "files": package_manifest(db, row)}


@router.get("/{group_id}/skills/{skill_id}/agents")
def group_skill_agents(group_id: str, skill_id: str, request: Request, actor: Actor,
                       hub: bool = False, page: Page = Depends()):
    with _db(request).session() as db:
        group(db, actor, group_id, manage=hub)
        if not db.scalar(group_skill_query(actor, group_id, hub).with_only_columns(
                SkillRecord.id).where(SkillRecord.id == skill_id)):
            raise HTTPException(404, "技能不存在")
        return skill_agent_page(db, actor, skill_id, page,
                                group_agents=None if hub else agents_query(actor.tenant_id, group_id))


@router.get("/{group_id}/skills/{skill_id}/download")
def download_group_skill(group_id: str, skill_id: str, request: Request, actor: Actor, hub: bool = False):
    with _db(request).session() as db:
        group(db, actor, group_id, manage=hub)
        row = db.scalar(group_skill_query(actor, group_id, hub).where(SkillRecord.id == skill_id))
        if not row:
            raise HTTPException(404, "技能不存在")
        return download_package(db, row)


@router.post("/{group_id}/skills/{skill_id}")
def add_skill(group_id: str, skill_id: str, request: Request, actor: Actor):
    with _db(request).session() as db, db.begin():
        group(db, actor, group_id, manage=True)
        db.execute(select(Department.id).where(Department.id == group_id).with_for_update())
        source = db.scalar(select(SkillRecord).where(SkillRecord.id == skill_id, SkillRecord.tenant_id == actor.tenant_id,
                                                   SkillRecord.visibility == "team"))
        if not source:
            raise HTTPException(404, "SkillHub 技能不存在")
        existing = db.scalar(skills_query(actor.tenant_id, group_id).where(SkillRecord.copied_from == source.id))
        if existing:
            return skill_view(existing)
        row = SkillRecord(id=uuid4().hex, tenant_id=actor.tenant_id, owner_id=group_id, visibility="group",
                          name=source.name, description=source.description, content=source.content,
                          source="tenant", copied_from=source.id, source_url=source.source_url)
        db.add(row)
        db.flush()
        copy_package_files(db, source.id, row.id)
        record(db, request, action="skill.add_personal", kind="新增", target_type="group_skill", target_id=row.id, target_name=row.name, changes={"group_id": group_id, "source": source.id})
        return skill_view(row)


@router.delete("/{group_id}/skills/{skill_id}", status_code=204)
def remove_skill(group_id: str, skill_id: str, request: Request, actor: Actor):
    with _db(request).session() as db, db.begin():
        group(db, actor, group_id, manage=True)
        row = db.scalar(skills_query(actor.tenant_id, group_id).where(SkillRecord.id == skill_id).with_for_update())
        if not row:
            raise HTTPException(404, "群技能不存在")
        record(db, request, action="skill.delete", kind="删除", target_type="group_skill", target_id=row.id, target_name=row.name, changes={"group_id": group_id})
        db.delete(row)


QUESTION_WAIT = timedelta(minutes=15)
QUESTION_STATES = ("awaiting_reply", "timed_out")
ACTIVE_STATES = ("pending", "queued", "running", "waiting", "waiting_child", "awaiting_reply")


def question_action(task, actor):
    inputs = task.run_input or {}
    if task.initiator == actor.user_id and task.status in QUESTION_STATES and inputs.get("question"):
        return {"task_id": task.id, "message_id": inputs.get("question_message_id", task.message_id),
                "agent_id": task.agent_id, "agent_name": task.agent_name, "timed_out": task.status == "timed_out"}


def notify_question(db, task):
    mid = (task.run_input or {}).get("question_message_id")
    if mid:
        publish(db, task.tenant_id, "question", conversation_id="group:" + task.group_id, message_id=mid)


def lock_task_tree(db, root_id):
    # All tree mutations lock the coordinator first, then children in stable order.
    db.scalar(select(GroupTask.id).where(GroupTask.id == root_id).with_for_update())
    return db.scalars(select(GroupTask).where(GroupTask.root_id == root_id)
        .order_by(GroupTask.id)
        .with_for_update().execution_options(populate_existing=True)).all()


def resume_question(db, actor, group_id, task_id, question_id, agent_id, instruction, message_id, run_input, digest):
    from .group_planning import connection_inputs
    root_id = db.scalar(visible_tasks(db, actor, group_id).where(
        GroupTask.id == task_id, GroupTask.initiator == actor.user_id,
        GroupTask.agent_id == agent_id).with_only_columns(GroupTask.root_id))
    tree = lock_task_tree(db, root_id) if root_id else []
    task = next((row for row in tree if row.id == task_id), None)
    action = question_action(task, actor) if task else None
    if not action or action["message_id"] != question_id:
        raise HTTPException(409, "该问题已失效或不属于当前用户")
    if task.status == "timed_out":
        if any(row.status == "running" for row in tree):
            raise HTTPException(409, "请等待并行步骤完成后再恢复协作")
        check_capacity(db, actor)
    for row in tree:
        if row.status == "running" or row.status not in (*ACTIVE_STATES, "timed_out"):
            continue
        inputs = dict(row.run_input or {})
        if row.status == "timed_out":
            row.status = inputs.pop("paused_status", "awaiting_reply")
            row.finished_at, row.error = None, None
            if row.status == "awaiting_reply":
                row.lease_until = now() + QUESTION_WAIT
                notify_question(db, row)
        for key in connection_inputs(inputs):
            inputs.pop(key)
        row.run_input = {**inputs,
                         **connection_inputs(run_input), "resumed_at_message": message_id}
        row.authorization_digest = digest
    notify_question(db, task)
    inputs = dict(task.run_input)
    inputs.pop("question_message_id", None)
    inputs["replies"] = [*inputs.get("replies", []), {"question": inputs.pop("question"),
                         "answer": instruction, "message_id": message_id}]
    task.run_input = inputs
    db.add(TaskMessage(message_id=message_id, task_id=task.id, kind="reply"))
    task.status, task.error, task.lease_until, task.finished_at = "queued", None, None, None


def check_capacity(db, actor):
    queued = db.scalar(select(func.count()).select_from(GroupTask).where(GroupTask.tenant_id == actor.tenant_id,
        GroupTask.initiator == actor.user_id, GroupTask.parent_id.is_(None), GroupTask.status.in_(("queued", "running", "waiting", "waiting_child", "awaiting_reply"))))
    if queued >= 8:
        raise HTTPException(429, "待执行群任务过多")


def enqueue(db, actor, message, ids, run_input=None, digest=None, *, reply_task_id=None, reply_to=None):
    if not ids:
        return
    if not message.conversation_id.startswith("group:") or not message.text.strip():
        raise HTTPException(422, "请选择群智能体并输入任务内容")
    group_id = message.conversation_id.split(":", 1)[1]
    rows = {a.id: a for a in db.scalars(agents_query(actor.tenant_id, group_id).where(AgentRecord.id.in_(ids)))}
    if set(rows) != set(ids):
        raise HTTPException(422, "部分群智能体不可用")
    instruction = message.text
    selected = list(dict.fromkeys(ids))
    message.text = " ".join("@" + rows[id_].name for id_ in selected) + " " + instruction
    if reply_task_id:
        return resume_question(db, actor, group_id, reply_task_id, reply_to, selected[0],
                               instruction, message.id, run_input, digest)
    check_capacity(db, actor)
    root_id = uuid4().hex
    from .group_context import capture, capture_active
    coordinator = rows[selected[0]]
    inputs = {**(run_input or {}), "selected_agents": selected,
              "dialog_pairs": capture(db, actor, group_id, message, selected),
              "active_roots": capture_active(db, actor, group_id, message.id, selected),
              "phase": "planning" if len(selected) > 1 or "tasks.planning" in coordinator.capabilities.get("tools", []) else "execute"}
    db.add(GroupTask(id=root_id, root_id=root_id, tenant_id=actor.tenant_id, group_id=group_id,
        agent_id=coordinator.id, agent_name=coordinator.name, initiator=actor.user_id, initiator_name=actor.display_name,
        message_id=message.id, instruction=instruction, run_input=inputs, authorization_digest=digest))
    db.flush()
    db.add(TaskMessage(message_id=message.id, task_id=root_id, kind="instruction"))


def task_view(row, actor, department, *, detail=False):
    keys = ("id", "root_id", "parent_id", "agent_id", "agent_name", "initiator_name",
            "instruction", "status", "error", "created_at", "started_at", "finished_at")
    result = {key: getattr(row, key) for key in keys}
    result["phase"] = (row.run_input or {}).get("phase")
    result["title"] = (row.run_input or {}).get("title") or row.instruction[:120]
    result["question"] = (row.run_input or {}).get("question")
    result["waiting_until"] = row.lease_until if row.status == "awaiting_reply" else None
    result["can_stop"] = row.initiator == actor.user_id or actor.user_id == department.manager_user_id or actor.allows("platform.write")
    if detail:
        result.update(answer=row.answer, trace=row.trace, reply=question_action(row, actor))
    return result


def visible_tasks(db, actor, group_id):
    from .membership import group_cutoffs
    cutoff = group_cutoffs(db, actor, [group_id])[group_id]
    return select(GroupTask).join(Message, Message.id == GroupTask.message_id).where(
        GroupTask.tenant_id == actor.tenant_id, GroupTask.group_id == group_id, Message.created_at >= cutoff)


FINISHED_GROUP_TASKS = ("completed", "failed", "stopped", "timed_out")


def task_summary_query(db, actor, group_id):
    return visible_tasks(db, actor, group_id).options(load_only(
        GroupTask.id, GroupTask.root_id, GroupTask.parent_id, GroupTask.agent_id, GroupTask.agent_name,
        GroupTask.initiator, GroupTask.initiator_name, GroupTask.instruction, GroupTask.status,
        GroupTask.created_at, GroupTask.started_at, GroupTask.finished_at, GroupTask.run_input))


def task_summary(row, actor, department):
    inputs = row.run_input or {}
    return {
        "id": row.id, "root_id": row.root_id, "parent_id": row.parent_id,
        "agent_id": row.agent_id, "agent_name": row.agent_name, "initiator_name": row.initiator_name,
        "title": inputs.get("title") or row.instruction[:120], "status": row.status, "phase": inputs.get("phase"),
        "created_at": row.created_at, "started_at": row.started_at, "finished_at": row.finished_at,
        "can_stop": row.initiator == actor.user_id or actor.user_id == department.manager_user_id or actor.allows("platform.write"),
    }


@router.get("/{group_id}/task-queue")
def task_queue(group_id: str, request: Request, actor: Actor):
    with _db(request).session() as db:
        department = group(db, actor, group_id)
        agents = {id_: {"id": id_, "name": name, "tasks": []}
            for id_, name in db.execute(agents_query(actor.tenant_id, group_id).with_only_columns(
                AgentRecord.id, AgentRecord.name).order_by(AgentRecord.name, AgentRecord.id))}
        rows = db.scalars(task_summary_query(db, actor, group_id).where(GroupTask.status.not_in(FINISHED_GROUP_TASKS))
            .order_by(GroupTask.created_at, GroupTask.id))
        for row in rows:
            agent = agents.setdefault(row.agent_id, {"id": row.agent_id, "name": row.agent_name, "tasks": []})
            agent["tasks"].append(task_summary(row, actor, department))
        return {"agents": list(agents.values())}


@router.get("/{group_id}/task-queue/{agent_id}/history")
def task_history(group_id: str, agent_id: str, request: Request, actor: Actor,
                 offset: int = Query(0, ge=0), limit: int = Query(12, ge=1, le=60)):
    with _db(request).session() as db:
        department = group(db, actor, group_id)
        rows = db.scalars(task_summary_query(db, actor, group_id).where(
            GroupTask.agent_id == agent_id, GroupTask.status.in_(FINISHED_GROUP_TASKS))
            .order_by(GroupTask.created_at.desc(), GroupTask.id.desc()).offset(offset).limit(limit + 1)).all()
        return {"items": [task_summary(row, actor, department) for row in rows[:limit]],
                "next_offset": offset + limit if len(rows) > limit else None}


@router.get("/{group_id}/tasks")
def tasks(group_id: str, request: Request, actor: Actor, roots_only: bool = False):
    with _db(request).session() as db:
        department = group(db, actor, group_id)
        query = visible_tasks(db, actor, group_id)
        if roots_only:
            query = query.where(GroupTask.parent_id.is_(None), GroupTask.id == GroupTask.root_id)
        rows = db.scalars(query.order_by(GroupTask.created_at.desc()).limit(100))
        return {"items": [task_view(row, actor, department) for row in rows]}


@router.get("/{group_id}/tasks/{task_id}")
def task_detail(group_id: str, task_id: str, request: Request, actor: Actor, include_collaboration: bool = True):
    with _db(request).session() as db:
        department = group(db, actor, group_id)
        row = db.scalar(visible_tasks(db, actor, group_id).where(GroupTask.id == task_id))
        if not row:
            raise HTTPException(404, "任务不存在")
        from .group_planning import collaboration_rows
        result = task_view(row, actor, department, detail=True)
        if include_collaboration:
            result["collaboration"] = collaboration_rows(db, row)
        return result


@router.post("/{group_id}/tasks/{task_id}/stop", status_code=204)
def stop_task(group_id: str, task_id: str, request: Request, actor: Actor, question_id: int | None = None):
    with _db(request).session() as db, db.begin():
        department = group(db, actor, group_id)
        root_id = db.scalar(visible_tasks(db, actor, group_id).where(GroupTask.id == task_id).with_only_columns(GroupTask.root_id))
        tree = lock_task_tree(db, root_id) if root_id else []
        row = next((item for item in tree if item.id == task_id), None)
        if not row or not (row.initiator == actor.user_id or department.manager_user_id == actor.user_id or actor.allows("platform.write")):
            raise HTTPException(403, "无权停止该任务")
        if question_id is not None and (question_action(row, actor) or {}).get("message_id") != question_id:
            raise HTTPException(409, "该问题已失效")
        for item in tree:
            if item.status in (*ACTIVE_STATES, "timed_out"):
                notify_question(db, item)
                item.status, item.finished_at, item.lease_until = "stopped", now(), None


@router.get("/{group_id}/files")
def files(group_id: str, request: Request, actor: Actor, parent_id: str = "", q: str = "", offset: int = Query(0, ge=0), limit: int = Query(12, ge=1, le=60), sort: str = "name", reverse: bool = False):
    with _db(request).session() as db:
        group(db, actor, group_id)
        return list_entries(db, group_scope(actor.tenant_id, group_id), parent_id, query=q[:255], offset=offset, limit=limit, sort=sort if sort in ('name', 'time') else 'name', reverse=reverse)


@router.post("/{group_id}/files/operate")
def operate_file(group_id: str, payload: OperateFiles, request: Request, actor: Actor):
    with _db(request).session() as db, db.begin():
        group(db, actor, group_id, manage=True)
        return file_tool_operation(db, group_scope(actor.tenant_id, group_id), payload, payload.parent_id or "")


def file_for_entry(db, scope, id_):
    entry = get_entry(db, scope, id_)
    upload = db.get(Upload, entry.upload_id) if entry.upload_id else None
    if upload is None or upload.status != "completed" or (upload.tenant_id, upload.user_id) != (scope.tenant_id, scope.user_id):
        raise HTTPException(404, "群文件不存在")
    return {"id": str(upload.id), "entry_id": entry.id, "name": entry.name, "size": upload.size,
            "content_type": upload.content_type, "key": upload.object_key}


@router.get("/{group_id}/files/{entry_id}/download")
def download(group_id: str, entry_id: str, request: Request, actor: Actor):
    from fastapi.responses import StreamingResponse
    from app.personal_files.downloads import archive_manifest, zip_chunks, download_headers, download_upload
    store = request.app.state.store
    with _db(request).session() as db:
        group(db, actor, group_id)
        scope = group_scope(actor.tenant_id, group_id)
        entry = get_entry(db, scope, entry_id)
        if entry.upload_id is not None:
            file_for_entry(db, scope, entry_id)
            return download_upload(store, db.get(Upload, entry.upload_id), entry.name)
        name, manifest = archive_manifest(db, scope, [entry_id])
    return StreamingResponse(zip_chunks(store, manifest), media_type="application/zip", headers=download_headers(name))


class GroupFileImport(BaseModel):
    entry_id: str = Field(min_length=32, max_length=32)
    parent_id: str = ""


@router.post("/{group_id}/files/import")
def import_file(group_id: str, payload: GroupFileImport, request: Request, actor: Actor):
    """Copy a personal file to the independent group space without buffering the file."""
    from app.personal_files.entries import read_file_references, create_entry, lock_tree
    from app.uploads.service import PERSONAL_UPLOAD_PREFIX, UPLOAD_TTL
    from .shares import copy_object
    from uuid import uuid4
    database, store = _db(request), request.app.state.store
    with database.session() as db:
        group(db, actor, group_id)
        source = read_file_references(db, actor, [payload.entry_id])[0]
    upload_id = uuid4()
    key = PERSONAL_UPLOAD_PREFIX + str(upload_id)
    try:
        etag = copy_object(store, source["key"], key)
        with database.session() as db, db.begin():
            group(db, actor, group_id)
            current = read_file_references(db, actor, [payload.entry_id])[0]
            if current["key"] != source["key"]:
                raise HTTPException(409, "源文件已更新，请重试")
            scope = group_scope(actor.tenant_id, group_id)
            lock_tree(db, scope)
            from datetime import timedelta
            upload = Upload(id=upload_id, request_id=upload_id, tenant_id=actor.tenant_id,
                            user_id=scope.user_id, name=source["name"], size=source["size"], content_type=source["content_type"],
                            status="completed", object_key=key, etag=etag, expires_at=now() + UPLOAD_TTL)
            db.add(upload)
            db.flush()
            item = create_entry(db, scope, payload.parent_id, source["name"], upload_id=upload.id, unique=True)
            upload.name = item.name
            return {"id": item.id, "name": item.name}
    except Exception:
        try:
            store._client.remove_object(store.bucket, key)
        except Exception:
            pass
        raise



class GroupMemory(Base):
    __tablename__ = "messenger_group_memories"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    group_id: Mapped[str] = mapped_column(ForeignKey("identity_departments.id", ondelete="CASCADE"), index=True)
    agent_id: Mapped[str | None] = mapped_column(String(64))
    content: Mapped[str] = mapped_column(Text)
    created_by: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
class GroupFileExport(BaseModel):
    entry_id: str = Field(min_length=32, max_length=32)
    folder_id: str | None = None
    new_folder: str | None = Field(default=None, min_length=1, max_length=255)
    request_id: UUID


@router.get("/{group_id}/files/tree")
def group_file_tree(group_id: str, request: Request, actor: Actor):
    from app.personal_files.entries import folder_tree
    with _db(request).session() as db:
        group(db, actor, group_id)
        return {"items": folder_tree(db, group_scope(actor.tenant_id, group_id))}


def export_manifest(db, scope, entry_id):
    from app.personal_files.entries import descendants, roots_for
    roots = roots_for(db, scope, [entry_id])
    rows = descendants(db, scope, roots)
    uploads = {row.id: file_for_entry(db, scope, row.id) for row in rows if row.upload_id}
    return {row.id: {"id": row.id, "parent": row.parent_id, "name": row.name, "file": uploads.get(row.id)} for row in rows}


@router.post("/{group_id}/files/export")
def export_file(group_id: str, payload: GroupFileExport, request: Request, actor: Actor):
    from app.personal_files.entries import create_entry, lock_tree, origin_entry
    from app.uploads.service import PERSONAL_UPLOAD_PREFIX, UPLOAD_TTL
    from .shares import copy_object

    if not actor.allows("uploads.write") or not actor.allows("uploads.read"):
        raise HTTPException(403, "无权保存到个人网盘")
    database, store = _db(request), request.app.state.store
    scope = group_scope(actor.tenant_id, group_id)
    origin = "group-export:" + str(payload.request_id)
    with database.session() as db:
        group(db, actor, group_id)
        existing = origin_entry(db, actor, origin)
        if existing and existing.deleted_at is None:
            return {"id": existing.id, "name": existing.name}
        manifest = export_manifest(db, scope, payload.entry_id)
    copied = {}
    committed = False
    try:
        # Object-store copies are independent of the write transaction and use no
        # application-side file buffering. Only publish entries once every copy succeeds.
        for row in manifest.values():
            file = row["file"]
            if file is None:
                continue
            id_ = uuid4()
            key = PERSONAL_UPLOAD_PREFIX + str(id_)
            etag = copy_object(store, file["key"], key)
            copied[row["id"]] = (id_, key, etag)
        with database.session() as db, db.begin():
            group(db, actor, group_id)
            current = export_manifest(db, scope, payload.entry_id)
            if current != manifest:
                raise HTTPException(409, "群文件已变更，请重新保存")
            lock_tree(db, actor)
            existing = origin_entry(db, actor, origin)
            if existing and existing.deleted_at is None:
                return {"id": existing.id, "name": existing.name}
            if existing:
                raise HTTPException(409, "原保存结果已删除，请重新操作")
            destination = payload.folder_id or ""
            if payload.new_folder:
                destination = create_entry(db, actor, destination, payload.new_folder).id
            created = {}
            children = {}
            for row in manifest.values():
                children.setdefault(row["parent"], []).append(row)
            stack = [(manifest[payload.entry_id], destination)]
            while stack:
                row, parent = stack.pop()
                file = row["file"]
                upload_id = None
                if file:
                    upload_id, key, etag = copied[row["id"]]
                    db.add(Upload(id=upload_id, request_id=upload_id, tenant_id=actor.tenant_id, user_id=actor.user_id,
                        name=row["name"], size=file["size"], content_type=file["content_type"], status="completed",
                        object_key=key, etag=etag, expires_at=now() + UPLOAD_TTL))
                    db.flush()
                item = create_entry(db, actor, parent, row["name"], upload_id=upload_id, unique=True,
                    origin=origin if row["id"] == payload.entry_id else None)
                created[row["id"]] = item
                stack.extend((child, item.id) for child in children.get(row["id"], []))
            root = created[payload.entry_id]
            result = {"id": root.id, "name": root.name}
        committed = True
        return result
    finally:
        if not committed:
            for _, key, _ in copied.values():
                try:
                    store._client.remove_object(store.bucket, key)
                except Exception:
                    pass
