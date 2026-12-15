"""Account-scoped dashboard summaries over existing workspace records."""

from datetime import timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from sqlalchemy import case, func, select, union

from .agents_domain.models import AgentRecord, TEMPLATE_VISIBILITIES, now
from .agents_domain.routes import _db, _visible
from .automation.tasks import AutomationRun, AutomationTask, owned_tasks
from .chat import LEASE_SECONDS, ChatSession, ChatTurn, active_lease, agent_access
from .expert_teams import Team, _accessible
from .identity import Principal, require
from .knowledge.models import Library
from .knowledge.routes import library_read_scope
from .platform_domain import PlatformRecord
from .sharing import Approval
from .sharing_permissions import REVIEW_PERMISSION
from .skills_domain.models import SkillRecord
from .skills_domain.routes import _principal_visible

router = APIRouter(prefix="/overview", tags=["overview"])
RECENT_RUNS_LIMIT = 60


def count(db, model, *filters):
    return db.scalar(select(func.count()).select_from(model).where(*filters))


def summarize(db, principal, *, object_store):
    instant = now()
    start = instant - timedelta(days=7)
    approvals = [Approval.tenant_id == principal.tenant_id, Approval.status == "pending"]
    if not principal.allows(REVIEW_PERMISSION):
        approvals.append(Approval.applicant_id == principal.user_id)
    metrics = {"sessions": None, "active_agents": None, "agents": None,
               "pending_approvals": count(db, Approval, *approvals)}
    resources = {"templates": None, "expert_teams": None, "skills": None,
                 "knowledge_libraries": None, "automation_tasks": None}
    runs = []
    usage = None

    if principal.allows("agents.read"):
        sessions = (ChatSession.tenant_id == principal.tenant_id, ChatSession.owner_id == principal.user_id)
        chats = select(ChatTurn).join(ChatSession, ChatSession.id == ChatTurn.conversation_id).where(*sessions)
        task_ids = owned_tasks(principal).with_only_columns(AutomationTask.id)
        jobs = select(AutomationRun).join(AutomationTask, AutomationTask.id == AutomationRun.task_id).where(
            AutomationTask.id.in_(task_ids),
        )
        recent_agents = union(
            chats.with_only_columns(ChatSession.agent_id).where(ChatTurn.created_at >= start),
            jobs.with_only_columns(AutomationTask.agent_id).where(AutomationRun.started_at >= start),
        )
        metrics.update(sessions=count(db, ChatSession, *sessions),
                       agents=count(db, AgentRecord, *_visible(principal),
                                    AgentRecord.visibility.in_(("private", "team"))),
                       active_agents=count(db, AgentRecord, *agent_access(principal),
                                           AgentRecord.id.in_(recent_agents)))
        resources.update(templates=count(db, AgentRecord, *_visible(principal),
                                         AgentRecord.visibility.in_(TEMPLATE_VISIBILITIES)),
                         expert_teams=count(db, Team, *_accessible(principal)),
                         skills=count(db, SkillRecord, *_principal_visible(principal)),
                         automation_tasks=db.scalar(select(func.count()).select_from(task_ids.subquery())))

        cutoff = instant - timedelta(seconds=LEASE_SECONDS)
        chat_status = case((~active_lease(cutoff) & (ChatTurn.status == "running"), "interrupted"), else_=ChatTurn.status)
        chat_rows = db.execute(chats.with_only_columns(
            ChatTurn.id, ChatSession.title, ChatSession.agent_name, chat_status, ChatTurn.created_at,
        ).order_by(ChatTurn.created_at.desc(), ChatTurn.id).limit(RECENT_RUNS_LIMIT))
        runs = [_run_view(row, "chat") for row in chat_rows]
        task_rows = db.execute(jobs.with_only_columns(
            AutomationRun.id, AutomationTask.name, AutomationTask.agent_name, AutomationRun.status, AutomationRun.started_at,
        ).order_by(AutomationRun.started_at.desc(), AutomationRun.id).limit(RECENT_RUNS_LIMIT))
        runs.extend(_run_view(row, "automation") for row in task_rows)
        runs = sorted(runs, key=lambda row: (row["at"], row["id"]), reverse=True)[:RECENT_RUNS_LIMIT]

        context = ChatTurn.context_usage
        values = db.execute(chats.with_only_columns(
            func.coalesce(func.sum(context["input_tokens"].as_integer()), 0),
            func.coalesce(func.sum(context["output_tokens"].as_integer()), 0),
            func.count(),
            func.coalesce(func.sum(case((context["source"].as_string() == "estimated", 1), else_=0)), 0),
        ).where(ChatTurn.created_at >= start, context.is_not(None))).one()
        usage = dict(zip(("input_tokens", "output_tokens", "turns", "estimated_turns"), values))

    knowledge = principal.allows("knowledge.read")
    if knowledge:
        resources["knowledge_libraries"] = count(db, Library, *library_read_scope(principal))
    models = None
    if principal.allows("platform.read"):
        providers = db.scalars(select(PlatformRecord.data).where(PlatformRecord.tenant_id == principal.tenant_id,
                                                                 PlatformRecord.kind == "provider"))
        models = sum(any(model["kind"] == "llm" for model in provider.get("models", ())) for provider in providers)
    return {"metrics": metrics, "resources": resources, "recent_runs": runs, "usage": usage,
            "services": {"model_providers": models, "knowledge": knowledge, "object_store": object_store}}


def _run_view(row, kind):
    id_, title, agent_name, status, at = row
    at = at.astimezone(timezone.utc) if at.tzinfo else at.replace(tzinfo=timezone.utc)
    return {"id": id_, "title": title, "agent_name": agent_name, "status": status, "kind": kind, "at": at.isoformat()}


@router.get("")
def overview(request: Request, principal: Annotated[Principal, Depends(require())]):
    with _db(request).session() as db:
        return summarize(db, principal, object_store=request.app.state.store.available)
