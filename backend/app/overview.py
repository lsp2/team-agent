"""Read-only tenant dashboard and model consumption reports."""

from datetime import datetime, time, timedelta, timezone
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import case, func, literal, select, union, union_all

from .agents_domain.models import AgentRecord, now
from .automation.tasks import AutomationRun, AutomationTask
from .browser_extension.jobs import BrowserJob
from .chat import LEASE_SECONDS, ChatSession, ChatTurn, active_lease
from .identity import Principal, require
from .identity.creator_names import identities_by_id
from .identity.http import DatabaseSession
from .identity.models import User
from .local_file_extension.jobs import LocalFileProcessingRecord
from .model_usage import ModelUsageEvent
from .pagination import Page
from .sharing import Approval

router = APIRouter(prefix="/overview", tags=["overview"])
Reader = Annotated[Principal, Depends(require("platform.read"))]
UsageRange = Literal["today", "yesterday", "7d", "30d", "month"]
USAGE_FIELDS = ("requests", "input_tokens", "output_tokens", "total_tokens", "estimated_requests", "historical_samples")


def count(db, model, *filters):
    return db.scalar(select(func.count()).select_from(model).where(*filters))


@router.get("")
def overview(actor: Reader, db: DatabaseSession):
    tenant_id = actor.tenant_id
    instant = now()
    start = instant - timedelta(days=7)
    chats = select(ChatTurn).join(ChatSession).where(ChatSession.tenant_id == tenant_id)
    jobs = select(AutomationRun).join(AutomationTask).where(AutomationTask.tenant_id == tenant_id)
    active = union(
        chats.with_only_columns(ChatSession.agent_id).where(ChatTurn.created_at >= start),
        jobs.with_only_columns(AutomationTask.agent_id).where(AutomationRun.started_at >= start),
    )
    agents = (AgentRecord.tenant_id == tenant_id, AgentRecord.visibility.in_(("private", "team")))
    metrics = {
        "sessions": count(db, ChatSession, ChatSession.tenant_id == tenant_id, ChatSession.deleted_at.is_(None)),
        "active_agents": count(db, AgentRecord, *agents, AgentRecord.id.in_(active)),
        "agents": count(db, AgentRecord, *agents),
        "pending_approvals": count(db, Approval, Approval.tenant_id == tenant_id, Approval.status == "pending"),
    }
    return {"metrics": metrics}


@router.get("/work-records")
def work_records(request: Request, actor: Reader, db: DatabaseSession, page: Annotated[Page, Depends()],
                 range_: Annotated[UsageRange, Query(alias="range")] = "7d"):
    starts, stop = usage_period(range_, ZoneInfo(request.app.state.config.automation_timezone), now())
    cutoff = now() - timedelta(seconds=LEASE_SECONDS)
    chat_at = func.coalesce(ChatTurn.started_at, ChatTurn.created_at)
    chat_status = case((~active_lease(cutoff) & (ChatTurn.status == "running"), "interrupted"),
                       else_=ChatTurn.status)
    chats = select(
        ChatTurn.id.label("id"), literal("chat").label("kind"), chat_status.label("status"),
        chat_at.label("at"), ChatTurn.started_at.label("started_at"), ChatTurn.finished_at.label("finished_at"),
        ChatSession.owner_id.label("owner_id"), ChatSession.agent_name.label("agent_name"),
    ).join(ChatSession, ChatSession.id == ChatTurn.conversation_id).where(
        ChatSession.tenant_id == actor.tenant_id, chat_at >= starts[0], chat_at < stop,
    )
    automations = select(
        AutomationRun.id.label("id"), literal("automation").label("kind"), AutomationRun.status.label("status"),
        AutomationRun.started_at.label("at"), AutomationRun.started_at.label("started_at"),
        AutomationRun.finished_at.label("finished_at"), AutomationTask.owner_id.label("owner_id"),
        AutomationTask.agent_name.label("agent_name"),
    ).join(AutomationTask, AutomationTask.id == AutomationRun.task_id).where(
        AutomationTask.tenant_id == actor.tenant_id, AutomationRun.started_at >= starts[0],
        AutomationRun.started_at < stop,
    )
    records = union_all(chats, automations).subquery("work_records")
    query = select(records).order_by(records.c.at.desc(), records.c.id.desc())
    query, total = page.apply(db, query)
    rows = db.execute(query).mappings().all()
    users = identities_by_id(db, actor.tenant_id, (row["owner_id"] for row in rows))
    items = []
    for row in rows:
        started, finished = row["started_at"], row["finished_at"]
        duration = max(0.0, (_utc(finished) - _utc(started)).total_seconds()) if started and finished else None
        items.append({"id": row["id"], "status": row["status"], "kind": row["kind"],
                      "at": _utc(row["at"]).isoformat(), "agent_name": row["agent_name"],
                      "duration_seconds": duration, "user": users.get(row["owner_id"])})
    return {"items": items, "total": total if total is not None else len(items)}


@router.get("/local-files")
def local_file_records(request: Request, actor: Reader, db: DatabaseSession, page: Annotated[Page, Depends()],
                       range_: Annotated[UsageRange, Query(alias="range")] = "7d"):
    starts, stop = usage_period(range_, ZoneInfo(request.app.state.config.automation_timezone), now())
    query = select(LocalFileProcessingRecord, BrowserJob.status, BrowserJob.expires_at).outerjoin(
        BrowserJob, BrowserJob.id == LocalFileProcessingRecord.id,
    ).where(
        LocalFileProcessingRecord.tenant_id == actor.tenant_id,
        LocalFileProcessingRecord.started_at >= starts[0], LocalFileProcessingRecord.started_at < stop,
    ).order_by(LocalFileProcessingRecord.started_at.desc(), LocalFileProcessingRecord.id.desc())
    query, total = page.apply(db, query)
    rows = db.execute(query).all()
    users = identities_by_id(db, actor.tenant_id, (row[0].user_id for row in rows))
    items = []
    instant = now()
    for record, job_status, expires_at in rows:
        status = record.status
        if status == "running" and (job_status not in ("claimed", "executing") or
                                     expires_at is None or _utc(expires_at) <= instant):
            status = "failed"
        items.append({"id": record.id, "file_name": record.file_name, "summary": record.summary,
                      "status": status, "started_at": _utc(record.started_at).isoformat(),
                      "user": users.get(record.user_id)})
    return {"items": items, "total": total if total is not None else len(items)}


def _utc(at):
    return at.astimezone(timezone.utc) if at.tzinfo else at.replace(tzinfo=timezone.utc)


def usage_period(period: UsageRange, zone: ZoneInfo, instant: datetime):
    today = instant.astimezone(zone).date()

    def midnight(day):
        return datetime.combine(day, time(), zone).astimezone(timezone.utc)

    if period in ("today", "yesterday"):
        day = today - timedelta(days=int(period == "yesterday"))
        current = midnight(day)
        stop = min(instant, midnight(day + timedelta(days=1)))
        starts = [current]
        while starts[-1] + timedelta(hours=1) < stop:
            starts.append(starts[-1] + timedelta(hours=1))
    else:
        day = today.replace(day=1) if period == "month" else today - timedelta(days=6 if period == "7d" else 29)
        stop = instant
        starts = [midnight(day + timedelta(days=offset)) for offset in range((today - day).days + 1)]
    return starts, stop


def usage_records(tenant_id, start, stop):
    events = ModelUsageEvent
    recorded = select(
        events.user_id, events.requested_at.label("at"), literal(1).label("requests"),
        events.input_tokens, events.output_tokens, events.total_tokens,
        case((events.estimated.is_(True), 1), else_=0).label("estimated_requests"),
        literal(0).label("historical_samples"),
    ).where(events.tenant_id == tenant_id, events.requested_at >= start, events.requested_at < stop)
    previous = ChatTurn.context_usage
    input_tokens = func.coalesce(previous["input_tokens"].as_integer(), 0)
    output_tokens = func.coalesce(previous["output_tokens"].as_integer(), 0)
    historical = select(
        ChatSession.owner_id, ChatTurn.created_at, literal(0), input_tokens, output_tokens,
        func.coalesce(previous["total_tokens"].as_integer(), input_tokens + output_tokens),
        literal(0), literal(1),
    ).join(ChatSession).where(
        ChatSession.tenant_id == tenant_id, ChatTurn.created_at >= start, ChatTurn.created_at < stop,
        previous["input_tokens"].as_integer().is_not(None),
        ~select(events.id).where(events.turn_id == ChatTurn.id, events.tenant_id == tenant_id).exists(),
    )
    return union_all(recorded, historical).cte("usage_records")


def totals(records):
    return [func.sum(records.c[field]).label(field) for field in USAGE_FIELDS]


@router.get("/usage")
def usage(request: Request, actor: Reader, db: DatabaseSession, range_: Annotated[UsageRange, Query(alias="range")] = "7d"):
    zone = ZoneInfo(request.app.state.config.automation_timezone)
    starts, stop = usage_period(range_, zone, now())
    records = usage_records(actor.tenant_id, starts[0], stop)
    bucket = case(*((records.c.at < start, index) for index, start in enumerate(starts[1:])),
                  else_=len(starts) - 1) if len(starts) > 1 else literal(0)
    rows = db.execute(select(bucket.label("bucket"), *totals(records)).group_by("bucket")).mappings()
    by_bucket = {row["bucket"]: row for row in rows}
    clock = "%H:%M" if range_ in ("today", "yesterday") else "%m/%d"
    series = [
        {"at": start.isoformat(), "label": start.astimezone(zone).strftime(clock),
         **{field: by_bucket.get(index, {}).get(field) or 0 for field in USAGE_FIELDS}}
        for index, start in enumerate(starts)
    ]
    return {"series": series, "totals": {field: sum(point[field] for point in series) for field in USAGE_FIELDS}}


@router.get("/usage/users")
def user_usage(request: Request, actor: Reader, db: DatabaseSession, page: Annotated[Page, Depends()],
               range_: Annotated[UsageRange, Query(alias="range")] = "7d"):
    starts, stop = usage_period(range_, ZoneInfo(request.app.state.config.automation_timezone), now())
    records = usage_records(actor.tenant_id, starts[0], stop)
    by_user = select(records.c.user_id, *totals(records)).group_by(records.c.user_id).subquery()
    query = select(
        *by_user.c, User.username, User.display_name,
    ).outerjoin(User, (User.id == by_user.c.user_id) & (User.tenant_id == actor.tenant_id)).order_by(
        by_user.c.total_tokens.desc(), by_user.c.requests.desc(), by_user.c.user_id,
    )
    query, total = page.apply(db, query)
    items = [dict(row) for row in db.execute(query).mappings()]
    return {"items": items, "total": total if total is not None else len(items)}
