"""Group experience candidates and bounded learning evidence."""
from uuid import uuid4
from sqlalchemy import and_, func, or_, select
from fastapi import HTTPException

from app.agents_domain.models import AgentRecord
from app.messenger.access import group_access
from app.messenger.membership import group_cutoffs, utc
from app.platform_domain import agent_memory_source_enabled
from app.chat_tool_markup import strip_tool_markup
from .models import Experience, LearningJob, Revision
from .schemas import Content
from .service import candidate, redact_input


def group_agent(db, actor, agent_id):
    row = db.scalar(select(AgentRecord).where(AgentRecord.id == agent_id,
        AgentRecord.tenant_id == actor.tenant_id, AgentRecord.visibility == "group", AgentRecord.status == "published"))
    if not row or row.owner_id not in group_access(db, actor):
        raise HTTPException(404, "群智能体不可用")
    return row


def group_memory_source(task):
    from .memory import requests_rule
    return "explicit" if requests_rule(task.instruction) else "task"


def submit_group_experience(db, actor, task, agent, content):
    from .memory import SENSITIVE_RULE
    if (agent.id, agent.tenant_id, agent.owner_id) != (task.agent_id, task.tenant_id, task.group_id):
        raise HTTPException(403, "群任务与智能体不匹配")
    if not agent_memory_source_enabled(db, agent, group_memory_source(task)):
        raise HTTPException(403, "当前记忆来源或智能体长期记忆已停用")
    parsed = Content.model_validate(content).model_dump()
    if any(SENSITIVE_RULE.search(value) for value in parsed.values()):
        raise HTTPException(422, "长期记忆不能保存凭据")
    # Repeated tool calls and post-task learning should not produce equal candidates.
    if db.bind.dialect.name == "postgresql":
        db.execute(select(func.pg_advisory_xact_lock(179311, func.hashtext(agent.id))))
    existing = db.scalar(select(Experience).outerjoin(Revision, and_(
        Revision.experience_id == Experience.id, Revision.version == Experience.version)).where(
        Experience.tenant_id == task.tenant_id, Experience.agent_id == agent.id, Experience.scope == "group",
        or_(
            and_(Experience.draft["title"].as_string() == parsed["title"],
                 Experience.draft["trigger"].as_string() == parsed["trigger"]),
            and_(Revision.content["title"].as_string() == parsed["title"],
                 Revision.content["trigger"].as_string() == parsed["trigger"]),
        )).limit(1))
    if existing:
        return existing
    return candidate(db, actor, agent, None, parsed, {
        "kind": "group_feedback", "name": "群任务经验", "memory_source": group_memory_source(task), "group_id": task.group_id, "task_id": task.id,
    }, scope="group")


def queue_group_learning(db, task, agent):
    if not agent_memory_source_enabled(db, agent, group_memory_source(task)):
        return
    request_key = "group-learning:" + task.id
    if db.scalar(select(LearningJob.id).where(LearningJob.tenant_id == task.tenant_id,
        LearningJob.owner_id == task.initiator, LearningJob.request_key == request_key)):
        return
    db.add(LearningJob(id=uuid4().hex, tenant_id=task.tenant_id, owner_id=task.initiator,
        agent_id=agent.id, request_key=request_key,
        source={"kind": "group_feedback", "name": "群任务反馈", "memory_source": group_memory_source(task), "group_id": task.group_id, "task_id": task.id}))


def group_material(db, actor, source, *, include_text=False):
    from app.messenger.group_agents import GroupTask
    from app.messenger.models import Message
    from app.evolution.memory import SENSITIVE_RULE

    task = db.get(GroupTask, source.get("task_id"))
    if not task or task.tenant_id != actor.tenant_id or task.group_id != source.get("group_id"):
        raise HTTPException(404, "群任务来源不存在")
    group_agent(db, actor, task.agent_id)
    if not include_text:
        # Reviewed group knowledge can survive the original member's leave/rejoin.
        return None
    if task.initiator != actor.user_id:
        raise HTTPException(403, "无权提取其他成员的原始任务资料")
    cutoff = group_cutoffs(db, actor, [task.group_id])[task.group_id]
    source_message = db.get(Message, task.message_id)
    if source_message is None or utc(source_message.created_at) < cutoff:
        raise HTTPException(403, "群任务所属成员资格已变更")

    def safe(value, limit):
        # Use evidence text only; never submit raw connector payloads or reasoning.
        if not isinstance(value, str):
            return ""
        if SENSITIVE_RULE.search(value):
            return "[已移除凭据信息]"
        return "\n".join(redact_input(line) for line in strip_tool_markup(value[:limit]).splitlines())[:limit]

    history = db.scalars(select(Message).where(Message.tenant_id == task.tenant_id,
        Message.conversation_id == "group:" + task.group_id, Message.created_at >= cutoff,
        Message.id <= task.message_id).order_by(Message.id.desc()).limit(15)).all()
    received = db.scalars(select(Message).where(Message.tenant_id == task.tenant_id,
        Message.conversation_id == "group:" + task.group_id, Message.created_at >= cutoff,
        Message.id > task.message_id, Message.created_at <= (task.finished_at or task.created_at))
        .order_by(Message.id.desc()).limit(20)).all()
    related = db.scalars(select(GroupTask).where(GroupTask.tenant_id == task.tenant_id,
        GroupTask.group_id == task.group_id, GroupTask.root_id == task.root_id,
        GroupTask.id != task.id, GroupTask.status.in_(("completed", "failed"))).limit(8)).all()
    steps = [f"{safe(step.get('title') or step.get('name'), 120)}: {step.get('status')} {safe(step.get('detail'), 300)}"
             for step in task.trace or [] if step.get("kind") == "tool"][-24:]
    return {"group_feedback": {
        "任务要求": safe(task.instruction, 2500),
        "群聊反馈与上下文": "\n".join(f"{item.sender_name}: {safe(item.text, 500)}" for item in reversed(history))[:4000],
        "任务期间群消息": "\n".join(f"{item.sender_name}: {safe(item.text, 500)}" for item in reversed(received))[:3500],
        "智能体答复": safe(task.answer, 4000),
        "执行情况": "\n".join(steps)[:3000],
        "协作结果": "\n".join(f"{item.agent_name}: {safe(item.answer or item.error, 500)}" for item in related)[:2500],
        "任务结果": safe(task.error or task.status, 400),
    }}


def migrate_legacy_group_memories(connection):
    from uuid import NAMESPACE_URL, uuid5
    from sqlalchemy import delete
    from app.messenger.group_agents import GroupMemory
    from app.agents_domain.models import now

    for row in connection.execute(select(GroupMemory.__table__)).mappings():
        agents = connection.execute(select(AgentRecord.id).where(
            AgentRecord.tenant_id == row["tenant_id"], AgentRecord.visibility == "group",
            AgentRecord.owner_id == row["group_id"],
            AgentRecord.id == row["agent_id"] if row["agent_id"] else True)).scalars().all()
        for agent_id in agents:
            text = row["content"]
            id_ = uuid5(NAMESPACE_URL, f"legacy-group-memory:{row['id']}:{agent_id}").hex
            if not connection.scalar(select(Experience.id).where(Experience.id == id_)):
                connection.execute(Experience.__table__.insert().values(
                    id=id_, tenant_id=row["tenant_id"], owner_id=row["created_by"], scope="group",
                    agent_id=agent_id, direction_id=None, business="", status="pending", enabled=False,
                    version=0, latest_version=0, draft=Content(title=text[:128] or "历史群记忆",
                        trigger="执行与该经验相关的任务时", guidance=text[:2000] or "历史群记忆").model_dump(),
                    draft_source={"kind": "correction", "name": "历史群记忆"}, created_at=row["created_at"], updated_at=now()))
        if agents:
            connection.execute(delete(GroupMemory).where(GroupMemory.id == row["id"]))
