from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import and_, delete, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import aliased

from app.agents_domain.models import AgentRecord, now
from app.agents_domain.routes import Reader, Writer, _db
from app.automation.tasks import AutomationTask
from app.chat import ChatSession, get_agent
from app.identity.audit import record
from app.pagination import Page
from app.platform_domain import PlatformRecord, memory_source_enabled

from .models import Direction, Experience, LearningJob, Revision, Term, Usage
from .schemas import Content, Correction, Decision, DirectionInput, Learn, Release, SettingsInput, Toggle, ReviewDelete
from .service import candidate, SETTINGS_KEY, publish_revision, settings, source_file

router = APIRouter(prefix="/evolution", tags=["evolution"])
PAGE_SIZE = 30


def group_experience_access(db, principal):
    from app.messenger.access import departments, group_access
    rows = departments(db, principal.tenant_id)
    groups = group_access(db, principal, rows)
    managers = {id_ for id_ in groups if rows[id_].manager_user_id == principal.user_id
                or principal.allows("approvals.review") or principal.allows("platform.write")}
    def agent_ids(ids):
        return select(AgentRecord.id).where(AgentRecord.tenant_id == principal.tenant_id,
            AgentRecord.visibility == "group", AgentRecord.owner_id.in_(ids)).correlate(None)
    return agent_ids(groups), agent_ids(managers)


def allowed_experiences(db, principal, group_rules=None):
    owns = and_(Experience.scope == "private", Experience.owner_id == principal.user_id)
    team = and_(Experience.scope == "team", or_(
        Experience.status == "published", Experience.owner_id == principal.user_id,
        principal.allows("approvals.review"),
    ))
    group_ids, manager_ids = group_rules or group_experience_access(db, principal)
    group = and_(Experience.scope == "group", Experience.agent_id.in_(group_ids), or_(
        Experience.status == "published", Experience.owner_id == principal.user_id, Experience.agent_id.in_(manager_ids)))
    return Experience.tenant_id == principal.tenant_id, or_(owns, team, group)


def experience(db, principal, id_, *, lock=False):
    query = select(Experience).where(Experience.id == id_, *allowed_experiences(db, principal))
    row = db.scalar(query.with_for_update() if lock else query)
    if not row:
        raise HTTPException(404, "经验不存在")
    return row


def require_manager(db, principal, item, *, submitter=False):
    if item.scope == "group":
        _, manager_ids = group_experience_access(db, principal)
        if db.scalar(manager_ids.where(AgentRecord.id == item.agent_id)) or submitter and item.owner_id == principal.user_id and not item.version:
            return
        raise HTTPException(403, "没有群聊经验管理权限")
    if item.scope == "private" or principal.allows("approvals.review"):
        return
    if submitter and item.owner_id == principal.user_id and principal.allows("agents.share"):
        return
    raise HTTPException(403, "没有平台经验审核权限")


def experience_agent(db, principal, item):
    if item.scope == "group":
        from .group_learning import group_agent
        return group_agent(db, principal, item.agent_id)
    return get_agent(db, principal, item.agent_id)


def target(db, principal, payload, *, team=False, allow_group=False):
    if allow_group:
        candidate_agent = db.get(AgentRecord, payload.agent_id)
        if candidate_agent and candidate_agent.visibility == "group":
            from .group_learning import group_agent
            agent = group_agent(db, principal, payload.agent_id)
        else:
            agent = get_agent(db, principal, payload.agent_id)
    else:
        agent = get_agent(db, principal, payload.agent_id)
    if team and agent.visibility != "team":
        raise HTTPException(422, "平台经验须绑定已发布的平台智能体")
    direction = db.get(Direction, payload.direction_id) if payload.direction_id else None
    if payload.direction_id and (not direction or direction.tenant_id != principal.tenant_id):
        raise HTTPException(404, "学习方向不存在")
    return agent, direction


def display_source(source):
    if source and source.get("kind") == "release" and source.get("name") == "团队发布申请":
        return {**source, "name": "平台发布申请"}
    return source


def experience_view(item, revision, principal, *, review=False, agent_name=None, group_editable=False):
    editable = group_editable if item.scope == "group" else (item.scope == "private" or principal.allows("approvals.review"))
    see_draft = editable or item.owner_id == principal.user_id
    is_candidate = (review or not revision) and see_draft
    return {"id": item.id, "agent_id": item.agent_id, "agent_name": agent_name, "direction_id": item.direction_id,
            "business": item.business, "scope": item.scope, "status": item.status,
            "enabled": item.enabled, "version": item.version, "latest_version": item.latest_version,
            "pending_revision": see_draft and bool(item.draft), "editable": editable,
            "content": item.draft if is_candidate else revision.content if revision else None,
            "source": display_source(item.draft_source if is_candidate else revision.source if revision else None),
            "decision": item.decision if see_draft else None, "updated_at": item.updated_at}


@router.get("/experiences")
def list_experiences(request: Request, principal: Reader,
                     view: Literal["review", "library"] = "library",
                     scope: Literal["all", "private", "team", "group"] = "all",
                     status: Literal["all", "enabled", "disabled", "pending", "rejected", "returned"] = "all",
                     agent_id: str = Query(default="", max_length=32),
                     q: str = Query(default="", max_length=128), offset: int = Query(default=0, ge=0),
                     limit: int = Query(default=PAGE_SIZE, ge=1, le=100)):
    with _db(request).session() as db:
        group_rules = group_experience_access(db, principal)
        rule = allowed_experiences(db, principal, group_rules)
        _, group_managers = group_rules
        managed_agent_ids = set(db.scalars(group_managers))
        query = select(Experience, Revision, AgentRecord.name).outerjoin(Revision, and_(
            Experience.id == Revision.experience_id, Experience.version == Revision.version,
        )).outerjoin(AgentRecord, and_(AgentRecord.id == Experience.agent_id,
                                      AgentRecord.tenant_id == principal.tenant_id)).where(*rule)
        if view == "review":
            query = query.where(Experience.draft.is_not(None), or_(
                Experience.scope == "private", Experience.owner_id == principal.user_id,
                principal.allows("approvals.review"),
                and_(Experience.scope == "group", Experience.agent_id.in_(managed_agent_ids)),
            ))
            if status == "pending":
                query = query.where(Experience.status.in_(("pending", "published")), Experience.decision.is_(None))
            if status in ("returned", "rejected"):
                query = query.where(Experience.status == status if status == "rejected" else Experience.decision.is_not(None),
                                    Experience.status != "rejected" if status == "returned" else True)
            title = Experience.draft["title"].as_string()
        else:
            query = query.where(Experience.status == "published")
            if status in ("enabled", "disabled"):
                query = query.where(Experience.enabled.is_(status == "enabled"))
            title = Revision.content["title"].as_string()
        if agent_id:
            query = query.where(Experience.agent_id == agent_id)
        if scope != "all":
            query = query.where(Experience.scope == scope)
        if q.strip():
            query = query.where(title.icontains(q.strip(), autoescape=True))
        rows = db.execute(query.order_by(Experience.updated_at.desc(), Experience.id).offset(offset).limit(limit + 1)).all()
        return {"items": [experience_view(item, revision, principal, review=view == "review", agent_name=name, group_editable=item.agent_id in managed_agent_ids)
                          for item, revision, name in rows[:limit]],
                "next_offset": offset + limit if len(rows) > limit else None}


@router.post("/corrections", status_code=201)
def corrections(payload: Correction, request: Request, principal: Writer):
    with _db(request).session() as db, db.begin():
        if not memory_source_enabled(db, principal.tenant_id, "correction"):
            raise HTTPException(403, "人工纠正记忆来源已停用")
        agent, direction = target(db, principal, payload, allow_group=True)
        scope = "group" if agent.visibility == "group" else "private"
        item = candidate(db, principal, agent, direction, payload.content.model_dump(),
                         {"kind": "correction", "name": "人工纠正"}, scope=scope)
        record(db, request, action="evolution.correct", kind="新增", target_type="evolution",
               target_id=item.id, target_name=payload.content.title, changes={"agent_id": item.agent_id})
        return {"id": item.id}


@router.post("/experiences/{id_}/review")
def review(id_: str, payload: Decision, request: Request, principal: Writer):
    with _db(request).session() as db, db.begin():
        item = experience(db, principal, id_, lock=True)
        require_manager(db, principal, item)
        if not item.draft or item.decision or item.status == "rejected":
            raise HTTPException(409, "经验已处理，请刷新列表")
        record(db, request, action="evolution.review", kind="变更", target_type="evolution",
               target_id=item.id, target_name=item.draft["title"], changes={"decision": payload.action})
        if payload.action == "approve":
            agent = experience_agent(db, principal, item)
            if item.scope == "team" and agent.visibility != "team":
                raise HTTPException(409, "平台智能体已不可用")
            source_file(db, principal, item.draft_source or {})
            content = payload.content.model_dump() if payload.content else item.draft
            publish_revision(db, item, content, item.draft_source or {}, principal.user_id)
        else:
            if not payload.note:
                raise HTTPException(422, "请填写审核意见")
            item.decision = payload.note
            if item.version == 0:
                item.status = "rejected" if payload.action == "reject" else "returned"
            elif payload.action == "reject":
                item.draft, item.draft_source = None, None
            item.updated_at = now()
        return {"id": item.id}


@router.put("/experiences/{id_}/candidate")
def revise(id_: str, payload: Content, request: Request, principal: Writer):
    with _db(request).session() as db, db.begin():
        item = experience(db, principal, id_, lock=True)
        require_manager(db, principal, item, submitter=True)
        if item.scope == "team" and item.version and not principal.allows("approvals.review"):
            raise HTTPException(403, "没有平台经验编辑权限")
        if item.draft and not item.decision:
            raise HTTPException(409, "已有正在审核的版本")
        revision = db.get(Revision, (item.id, item.version)) if item.version else None
        source = item.draft_source or (revision.source if revision else {})
        agent = experience_agent(db, principal, item)
        if item.scope == "private" and agent.visibility == "private":
            publish_revision(db, item, payload.model_dump(), source, principal.user_id)
        else:
            item.draft_source = source
            item.draft, item.decision, item.updated_at = payload.model_dump(), None, now()
            if not item.version:
                item.status = "pending"
        record(db, request, action="evolution.update", kind="变更", target_type="evolution",
               target_id=item.id, target_name=payload.title, changes={"version": item.version})
        return {"id": item.id}


@router.post("/experiences/{id_}/team", status_code=201)
def release_team(id_: str, payload: Release, request: Request, principal: Writer):
    if not principal.allows("agents.share"):
        raise HTTPException(403, "没有申请发布平台经验的权限")
    with _db(request).session() as db, db.begin():
        source = experience(db, principal, id_)
        if source.scope != "private" or source.status != "published":
            raise HTTPException(409, "请从已发布的个人经验创建平台版")
        agent, direction = target(db, principal, payload, team=True)
        # Only the submitter's explicitly approved-for-sharing text crosses the boundary.
        result = candidate(db, principal, agent, direction, payload.content.model_dump(),
                           {"kind": "release", "name": "平台发布申请", "note": payload.source_note}, scope="team")
        record(db, request, action="evolution.update", kind="变更", target_type="evolution",
               target_id=result.id, target_name=payload.content.title, changes={"source_id": source.id})
        return {"id": result.id}


@router.patch("/experiences/{id_}")
def toggle(id_: str, payload: Toggle, request: Request, principal: Writer):
    with _db(request).session() as db, db.begin():
        item = experience(db, principal, id_, lock=True)
        require_manager(db, principal, item)
        if item.status != "published":
            raise HTTPException(409, "经验尚未发布")
        item.enabled, item.updated_at = payload.enabled, now()
        record(db, request, action="evolution.update", kind="变更", target_type="evolution",
               target_id=item.id, changes={"enabled": payload.enabled})
        return {"id": item.id}


def remove_experience(db, request, item, *, draft_only=False):
    if draft_only:
        if not item.draft:
            raise HTTPException(409, "经验已退出待审核区，请刷新列表")
        title = item.draft.get("title", item.id)
    else:
        revision = db.get(Revision, (item.id, item.version)) if item.version else None
        title = (revision.content if revision else item.draft or {}).get("title", item.id)
    record(db, request, action="evolution.delete", kind="删除", target_type="evolution",
           target_id=item.id, target_name=title, changes={"scope": item.scope, "draft_only": draft_only})
    if draft_only and item.version:
        item.draft, item.draft_source, item.decision, item.updated_at = None, None, None, now()
        return
    db.execute(delete(Usage).where(Usage.experience_id == item.id))
    db.execute(delete(Term).where(Term.experience_id == item.id))
    db.execute(delete(Revision).where(Revision.experience_id == item.id))
    db.delete(item)


@router.post("/experiences/review/batch-delete", status_code=204)
def delete_review_candidates(payload: ReviewDelete, request: Request, principal: Writer):
    with _db(request).session() as db, db.begin():
        ids = set(payload.ids)
        rows = db.scalars(select(Experience).where(Experience.id.in_(ids), *allowed_experiences(db, principal))
                          .order_by(Experience.id).with_for_update()).all()
        if len(rows) != len(ids):
            raise HTTPException(404, "部分经验不存在或不可访问")
        for item in rows:
            require_manager(db, principal, item)
            if item.draft is None:
                raise HTTPException(409, "部分经验已退出待审核区，请刷新列表")
        for item in rows:
            remove_experience(db, request, item, draft_only=True)


@router.delete("/experiences/{id_}", status_code=204)
def delete_experience(id_: str, request: Request, principal: Writer):
    with _db(request).session() as db, db.begin():
        item = experience(db, principal, id_, lock=True)
        require_manager(db, principal, item)
        remove_experience(db, request, item)


@router.get("/experiences/{id_}/versions")
def versions(id_: str, request: Request, principal: Reader):
    with _db(request).session() as db:
        item = experience(db, principal, id_)
        rows = db.scalars(select(Revision).where(Revision.experience_id == item.id)
                          .order_by(Revision.version.desc()).limit(100))
        return {"items": [{"version": row.version, "content": row.content, "source": display_source(row.source),
                           "created_at": row.created_at, "active": row.version == item.version} for row in rows]}


@router.post("/experiences/{id_}/versions/{version}/restore")
def restore(id_: str, version: int, request: Request, principal: Writer):
    with _db(request).session() as db, db.begin():
        item = experience(db, principal, id_, lock=True)
        require_manager(db, principal, item)
        revision = db.get(Revision, (item.id, version))
        if not revision:
            raise HTTPException(404, "经验版本不存在")
        source_file(db, principal, revision.source)
        item.version, item.updated_at = version, now()
        record(db, request, action="evolution.update", kind="变更", target_type="evolution",
               target_id=item.id, changes={"version": version})
        return {"id": item.id}


@router.get("/usage")
def usage(request: Request, principal: Reader, offset: int = Query(default=0, ge=0),
          limit: int = Query(default=PAGE_SIZE, ge=1, le=100),
          experience_id: str | None = Query(default=None, max_length=32)):
    with _db(request).session() as db:
        chat = aliased(ChatSession)
        automation = aliased(AutomationTask)
        group_agents, _ = group_experience_access(db, principal)
        query = select(Usage, Experience.scope, Revision.content, AgentRecord.name).join(
            Experience, Experience.id == Usage.experience_id,
        ).join(Revision, and_(Revision.experience_id == Usage.experience_id, Revision.version == Usage.version)
        ).join(AgentRecord, AgentRecord.id == Usage.agent_id).outerjoin(
            chat, and_(Usage.kind == "chat", Usage.context_id == chat.id, chat.owner_id == principal.user_id),
        ).outerjoin(automation, and_(Usage.kind == "automation", Usage.context_id == automation.id,
                                    automation.owner_id == principal.user_id)).where(Usage.tenant_id == principal.tenant_id, Usage.actor_id == principal.user_id,
                or_(chat.id.is_not(None), automation.id.is_not(None), and_(Usage.kind == 'group', Usage.agent_id.in_(group_agents))))
        if experience_id:
            query = query.where(Usage.experience_id == experience_id)
        rows = db.execute(query.order_by(Usage.created_at.desc(), Usage.id).offset(offset).limit(limit + 1)).all()
        return {"items": [{"id": row.id, "experience_id": row.experience_id, "title": content["title"],
                           "scope": scope, "agent_name": name, "version": row.version,
                           "kind": row.kind, "context_id": row.context_id, "run_id": row.run_id,
                           "input_summary": row.input_summary, "injected": row.injected,
                           "budget_units": row.budget_units, "created_at": row.created_at}
                          for row, scope, content, name in rows[:limit]],
                "next_offset": offset + limit if len(rows) > limit else None}


def job_view(row):
    return {"id": row.id, "source": row.source["name"], "status": row.status, "error": row.error,
            "agent_id": row.agent_id, "candidate_count": row.candidate_count, "created_at": row.created_at}


@router.get("/learning")
def list_learning(request: Request, principal: Reader, offset: int = Query(default=0, ge=0),
                  limit: int = Query(default=PAGE_SIZE, ge=1, le=100)):
    with _db(request).session() as db:
        rows = db.scalars(select(LearningJob).where(LearningJob.tenant_id == principal.tenant_id,
                          LearningJob.owner_id == principal.user_id).order_by(LearningJob.created_at.desc(),
                          LearningJob.id).offset(offset).limit(limit + 1)).all()
        return {"items": [job_view(row) for row in rows[:limit]],
                "next_offset": offset + limit if len(rows) > limit else None}


@router.post("/learning", status_code=202)
def learn(payload: Learn, request: Request, principal: Writer):
    with _db(request).session() as db, db.begin():
        if not memory_source_enabled(db, principal.tenant_id, "learning"):
            raise HTTPException(403, "学习资料记忆来源已停用")
        agent, direction = target(db, principal, payload)
        source = {"kind": payload.kind, "id": str(payload.source_id) if payload.kind == "upload" else payload.source_id.hex}
        if payload.library_id:
            source["library_id"] = payload.library_id
        file = source_file(db, principal, source)
        source["name"] = file["name"]
        key = f"{payload.kind}:{payload.source_id.hex}:{agent.id}:{direction.id if direction else ''}"
        criteria = (LearningJob.tenant_id == principal.tenant_id, LearningJob.owner_id == principal.user_id,
                    LearningJob.request_key == key)
        existing = db.scalar(select(LearningJob).where(*criteria))
        if existing:
            return job_view(existing)
        row = LearningJob(id=uuid4().hex, agent_id=agent.id, tenant_id=principal.tenant_id,
                          owner_id=principal.user_id, direction_id=direction.id if direction else None,
                          request_key=key, source=source)
        try:
            with db.begin_nested():
                db.add(row)
                db.flush()
                record(db, request, action="evolution.learning", kind="新增", target_type="evolution",
                       target_id=row.id, target_name=row.source["name"])
        except IntegrityError:
            row = db.scalar(select(LearningJob).where(*criteria))
            if row is None:
                raise
        return job_view(row)


@router.post("/learning/{id_}/retry", status_code=202)
def retry(id_: str, request: Request, principal: Writer):
    with _db(request).session() as db, db.begin():
        row = db.scalar(select(LearningJob).where(LearningJob.id == id_, LearningJob.tenant_id == principal.tenant_id,
                        LearningJob.owner_id == principal.user_id).with_for_update())
        if not row:
            raise HTTPException(404, "学习任务不存在")
        if row.status != "failed":
            raise HTTPException(409, "只有失败的任务可重试")
        from .worker import authorize
        authorize(db, row)
        row.status, row.error, row.attempts = "queued", None, 0
        record(db, request, action="evolution.learning", kind="变更", target_type="evolution",
               target_id=row.id, target_name=row.source["name"], changes={"status": "queued"})
        return job_view(row)


@router.get("/settings")
def get_settings(request: Request, principal: Reader):
    with _db(request).session() as db:
        return settings(db, principal.tenant_id)


@router.get("/models")
def models(request: Request, principal: Reader):
    with _db(request).session() as db:
        rows = db.scalars(select(PlatformRecord).where(PlatformRecord.tenant_id == principal.tenant_id,
                          PlatformRecord.kind == "provider").order_by(PlatformRecord.id))
        return {"items": [{"id": row.id, "name": row.data["display_name"], "models": [
            {"name": model["name"], "display_name": model["display_name"]}
            for model in row.data.get("models", []) if model["kind"] == "llm"]} for row in rows]}


def require_settings_permission(principal):
    if not principal.allows("platform.write"):
        raise HTTPException(403, "没有进化中心设置权限")


@router.put("/settings")
def put_settings(payload: SettingsInput, request: Request, principal: Writer):
    require_settings_permission(principal)
    with _db(request).session() as db, db.begin():
        if payload.provider_id:
            provider = db.get(PlatformRecord, (principal.tenant_id, "provider", payload.provider_id))
            if not provider or not any(model["name"] == payload.model and model["kind"] == "llm"
                                       for model in provider.data.get("models", [])):
                raise HTTPException(422, "所选供应商或模型不可用")
        key = (principal.tenant_id, *SETTINGS_KEY)
        row = db.get(PlatformRecord, key, with_for_update=True)
        if row is None:
            row = PlatformRecord(tenant_id=key[0], kind=key[1], id=key[2], secret=None)
            db.add(row)
        row.data = payload.model_dump()
        record(db, request, action="evolution.settings", kind="变更", target_type="evolution",
               target_id=row.id, target_name=payload.model or row.id, changes=payload.model_dump())
        return row.data


@router.get("/directions")
def list_directions(request: Request, principal: Reader, page: Page = Depends()):
    with _db(request).session() as db:
        query = select(Direction).where(Direction.tenant_id == principal.tenant_id).order_by(Direction.name, Direction.id)
        query, total = page.apply(db, query)
        rows = db.scalars(query)
        return {"items": [{"id": row.id, "business": row.business, "name": row.name,
                           "description": row.description, "method": row.method} for row in rows],
                **({"total": total} if total is not None else {})}


@router.post("/directions", status_code=201)
def create_direction(payload: DirectionInput, request: Request, principal: Writer):
    require_settings_permission(principal)
    try:
        with _db(request).session() as db, db.begin():
            row = Direction(id=uuid4().hex, tenant_id=principal.tenant_id, **payload.model_dump())
            db.add(row)
            db.flush()
            record(db, request, action="evolution.direction", kind="新增", target_type="evolution",
                   target_id=row.id, target_name=payload.name, changes={"business": payload.business})
            return {"id": row.id}
    except IntegrityError:
        raise HTTPException(409, "该业务已存在同名方向") from None
