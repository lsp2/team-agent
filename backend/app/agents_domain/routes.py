from collections import Counter
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import String, cast, and_, or_, select

from app.identity import Principal, require
from app.identity.audit import record
from app.identity.models import Department
from app.messenger.models import GroupMembership
from app.pagination import Page
from app.identity.creator_names import UserIdentity, identities_by_id, identity_from_principal
from app.knowledge.agent_bindings import prune_knowledge_bindings, selectable_libraries
from app.knowledge.models import Library
from app.knowledge.routes import library_read_scope
from app.data_extension.config import CONNECTOR, CONNECTOR_NAME
from app.data_extension.releases import catalog_from, latest
from app.local_connectors import configured_connectors, connector_catalog
from app.local_file_extension.jobs import CONNECTOR as LOCAL_FILE_CONNECTOR, CONNECTOR_NAME as LOCAL_FILE_NAME, TOOLS as LOCAL_FILE_TOOLS
from app.sharing import (
    DeleteMode, cancel_publication, check_delete_mode, lock_sharing, pending_for, pending_requests, permits,
    protect_pending_request, require_permission, submit, team_delete_mode, withdraw_approval_id,
)
from app.skills_domain.builtins import connector_skill_id
from app.skills_domain.bindings import lock_selectable_skill_ids, sync_agent_skill_bindings, team_skill_ids

from .models import AgentRecord, TEMPLATE_VISIBILITIES, now
from .schemas import AgentList, Definition, Detail, EditFields, Instantiate, PublishTemplate, Summary, Version
from .secrets import seal

router = APIRouter(prefix="/agents", tags=["agents"])
Reader = Annotated[Principal, Depends(require("agents.read"))]
Writer = Annotated[Principal, Depends(require("agents.write"))]
SUMMARY_FIELDS = ("id", "name", "description", "visibility", "runtime", "tags", "status",
                  "version", "created_at", "updated_at")
CONFIG_FIELDS = ("model", "capabilities", "profiles")


def _db(request: Request):
    db = request.app.state.db
    if not db.available:
        raise HTTPException(503, "数据库未配置或不可用")
    return db


def _visible(principal: Principal):
    return (
        AgentRecord.tenant_id == principal.tenant_id,
        or_(
            AgentRecord.owner_id == principal.user_id,
            and_(AgentRecord.visibility == "template", AgentRecord.status.notin_(("pending", "rejected"))),
            and_(AgentRecord.visibility == "team", AgentRecord.status == "published"),
            AgentRecord.visibility.in_(("team", "template")) if permits(principal, "approvals.review") else False,
        ),
    )


def _record(session, principal: Principal, agent_id: str, *, lock: bool = False) -> AgentRecord:
    query = select(AgentRecord).where(AgentRecord.id == agent_id, *_visible(principal))
    row = session.scalar(query.with_for_update().execution_options(populate_existing=True) if lock else query)
    if row is None:
        raise HTTPException(404, "智能体或草稿不存在")
    return row


def _can_edit(row: AgentRecord, principal: Principal) -> bool:
    if not principal.allows("agents.write"):
        return False
    if row.visibility == "template":
        return permits(principal, "agents.edit_team")
    if row.visibility == "team":
        return permits(principal, "agents.edit_team") and (row.owner_id == principal.user_id or row.status == "published" or permits(principal, "approvals.review"))
    return row.owner_id == principal.user_id


def _delete_mode(row: AgentRecord, principal: Principal) -> DeleteMode | None:
    if not principal.allows("agents.write"):
        return None
    if row.visibility == "template":
        return team_delete_mode(principal, "agents.delete_team", published=_published_template(row))
    if row.visibility == "team":
        published = row.status == "published"
        if published or row.owner_id == principal.user_id or permits(principal, "approvals.review"):
            return team_delete_mode(principal, "agents.delete_team", published=published)
        return None
    return "direct" if row.owner_id == principal.user_id else None


def _published_template(row):
    return row.visibility == "template" and row.status not in ("pending", "rejected")


def visible_group_agent(principal: Principal):
    """Group references are limited to current memberships, including temporary guests."""
    memberships = select(GroupMembership.department_id).where(
        GroupMembership.tenant_id == principal.tenant_id, GroupMembership.user_id == principal.user_id,
    )
    return and_(AgentRecord.tenant_id == principal.tenant_id, AgentRecord.visibility == "group",
                AgentRecord.status == "published", AgentRecord.owner_id.in_(memberships))


def agent_references(session, principal, agents, *, include_provider_fields=False):
    """Return display fields for already authorized agents, resolving creators in one batch."""
    creators = identities_by_id(session, principal.tenant_id, (
        agent.owner_id for agent in agents if agent.visibility != "group"
    ))
    group_ids = {agent.owner_id for agent in agents if agent.visibility == "group"}
    groups = dict(session.execute(select(Department.id, Department.name).where(
        Department.tenant_id == principal.tenant_id, Department.id.in_(group_ids),
    )).all()) if group_ids else {}
    items = []
    for agent in agents:
        # A group agent's owner is a department, never a user.
        creator = None
        if agent.visibility != "group":
            creator = creators.get(agent.owner_id)
            if creator is None and agent.owner_id == principal.user_id:
                creator = identity_from_principal(principal)
        item = {
            "id": agent.id, "name": agent.name, "description": agent.description,
            "visibility": agent.visibility,
            "status": None if agent.visibility == "private_template" or _published_template(agent) else agent.status,
            "creator": creator, "creator_username": (creator.username or None) if creator else None,
        }
        if agent.visibility == "group":
            item["group_name"] = groups.get(agent.owner_id)
        if include_provider_fields:
            item.update(runtime=agent.runtime, tags=agent.tags)
        items.append(item)
    return items


def _conflict():
    return HTTPException(409, "配置已更新，请重新加载后再试")


def _summary(row: AgentRecord, principal: Principal, creator: UserIdentity | None = None,
             pending_action=None) -> dict:
    if creator is None and row.owner_id == principal.user_id:
        creator = identity_from_principal(principal)
    pending = pending_action is not None or row.status == "pending"
    delete_mode = None if pending else _delete_mode(row, principal)
    owns_personal_template = (row.visibility == "private_template" and row.owner_id == principal.user_id
                               and principal.allows("agents.write"))
    owns_personal_agent = (row.visibility == "private" and row.status == "published"
                           and row.owner_id == principal.user_id and principal.allows("agents.write"))
    return {
        **{key: getattr(row, key) for key in SUMMARY_FIELDS},
        "status": None if row.visibility == "private_template" or _published_template(row) else row.status,
        "can_request_team_template": owns_personal_template and permits(principal, "agents.share"),
        "can_create_team_template": owns_personal_template and permits(principal, "agents.create_team"),
        "can_edit": _can_edit(row, principal) and not pending,
        "can_delete": delete_mode is not None,
        "delete_mode": delete_mode,
        "can_share": owns_personal_agent and permits(principal, "agents.share"),
        "can_create_team": owns_personal_agent and permits(principal, "agents.create_team"),
        "pending_action": pending_action.action if pending_action else None,
        "withdraw_approval_id": withdraw_approval_id(pending_action, principal),
        "creator": creator,
        "creator_username": (creator.username or None) if creator else None,
    }


def _detail(row: AgentRecord, principal: Principal, creator: UserIdentity | None = None,
            pending_action=None, *, capabilities=None) -> Detail:
    capabilities = row.capabilities if capabilities is None else capabilities
    return Detail(
        **_summary(row, principal, creator, pending_action),
        model={**row.model, "api_key_configured": bool(row.model_secret)},
        capabilities={**capabilities, "skills": [
            skill_id for skill_id in row.capabilities.get("skills", ()) if skill_id != connector_skill_id(row.tenant_id)
        ]},
        profiles={"agents": row.profiles.get("agents", "")},
    )


def _patch(row: AgentRecord, values: dict) -> dict:
    for field in CONFIG_FIELDS:
        if field in values:
            values[field] = {**getattr(row, field), **values[field]}
    return values


def _secret_update(row: AgentRecord, payload) -> dict:
    model = payload.model
    if model is None or "api_key" not in model.model_fields_set:
        return {}
    key = model.api_key
    return {"model_secret": seal(key.get_secret_value(), context=f"{row.tenant_id}:{row.id}") if key else None}


def _dump(payload, *, partial=False) -> dict:
    return payload.model_dump(mode="json", exclude={"model": {"api_key"}, "version": True, "direct": True}, exclude_unset=partial)


def _bound_model(session, tenant_id, model):
    from app.platform_domain import PlatformRecord

    provider_id = model["provider_id"]
    provider = session.get(PlatformRecord, (tenant_id, "provider", provider_id))
    if provider is None:
        raise HTTPException(422, "所选模型供应商不存在")
    return {
        "provider_id": provider_id, "provider": "", "name": "", "url": None, "multimodal": False,
        "long_term_memory": model.get("long_term_memory", False),
    }


@router.get("/local-connectors")
def agent_local_connectors(request: Request, principal: Reader):
    from app.custom_connectors import custom_catalog

    items = connector_catalog(configured_connectors(request, principal.tenant_id))
    with _db(request).session() as db:
        tools = catalog_from(latest(db, principal.tenant_id)).tools
        custom = custom_catalog(db, principal.tenant_id)
    description = ("通过当前浏览器已登录的平台查询业务数据。"
                   if tools else "发布包含业务工具的数据接口扩展版本后，智能体即可查询已连接的平台。")
    items.append({
        "id": CONNECTOR, "name": CONNECTOR_NAME, "protocol": "mcp",
        "description": description, "tools": [tool.name for tool in tools],
    })
    items.append({
        "id": LOCAL_FILE_CONNECTOR, "name": LOCAL_FILE_NAME, "protocol": "mcp",
        "description": "读取和编辑用户在 Win7 客户端授权的本机文件与 Office 文档。",
        "tools": list(LOCAL_FILE_TOOLS),
    })
    return {"items": [*items, *custom]}


@router.get("/model-providers")
def agent_model_providers(request: Request, principal: Reader):
    from app.platform_domain import PlatformRecord, default_agent_model

    with _db(request).session() as session:
        providers = session.scalars(select(PlatformRecord).where(
            PlatformRecord.tenant_id == principal.tenant_id, PlatformRecord.kind == "provider",
        ).order_by(PlatformRecord.id))
        items = []
        for row in providers:
            model = default_agent_model(row)
            items.append({
                "id": row.id, "display_name": row.data["display_name"],
                "default_model": model["display_name"] if model else None,
            })
        return {"items": items}


@router.get("", response_model=AgentList, response_model_exclude_unset=True)
def list_agents(request: Request, principal: Reader, page: Annotated[Page, Depends()],
                kind: str | None = None, source: str | None = None, status: str | None = None,
                q: str = Query(default="", max_length=128)):
    from app.sharing import Approval

    with _db(request).session() as session:
        query = select(AgentRecord).where(*_visible(principal))
        template = AgentRecord.visibility.in_(TEMPLATE_VISIBILITIES)
        team = AgentRecord.visibility.in_(("team", "template"))
        if kind:
            query = query.where(template if kind == "templates" else ~template)
        if source:
            query = query.where(team if source == "team" else ~team)
        if status:
            pending_delete = select(Approval.id).where(
                Approval.tenant_id == principal.tenant_id, Approval.target_id == AgentRecord.id,
                Approval.kind == "agent", Approval.action == "delete", Approval.status == "pending",
            ).exists()
            draft = or_(
                AgentRecord.status == "draft",
                and_(template, AgentRecord.status == "published"),
            )
            if status == "pending_delete":
                query = query.where(pending_delete)
            elif status == "draft":
                query = query.where(draft, ~pending_delete)
            elif status == "published":
                query = query.where(AgentRecord.status == status, ~template, ~pending_delete)
            else:
                query = query.where(AgentRecord.status == status, ~pending_delete)
        if term := q.strip():
            query = query.where(AgentRecord.name.icontains(term, autoescape=True) |
                                AgentRecord.description.icontains(term, autoescape=True) |
                                cast(AgentRecord.tags, String).icontains(term, autoescape=True))
        query, total = page.apply(session, query.order_by(AgentRecord.updated_at.desc(), AgentRecord.id))
        rows = session.scalars(query).all()
        creators = identities_by_id(session, principal.tenant_id, (row.owner_id for row in rows))
        actions = pending_requests(session, principal.tenant_id, "agent", [row.id for row in rows])
        return AgentList(items=[
            Summary(**_summary(row, principal, creators.get(row.owner_id), actions.get(row.id))) for row in rows
        ], **({'total': total} if total is not None else {}))


def bind_team_skills(session, row, owner_id, *, publish, request):
    ids = team_skill_ids(session, row.tenant_id, owner_id, row.capabilities.get("skills", []), publish=publish, request=request)
    if ids != row.capabilities.get("skills", []):
        row.capabilities = {**row.capabilities, "skills": ids}
    return set(ids)


def validate_agent_tags(tags, previous=()):
    added = Counter(tags) - Counter(previous)
    if len(tags) > 5 and added:
        raise HTTPException(422, "最多选择 5 个标签")
    if any(len(tag) > 16 for tag in added):
        raise HTTPException(422, "单个标签最多 16 个字符")


def _insert(session, principal, values, payload, *, request: Request, audit_action: str, direct=False):
    validate_agent_tags(values.get("tags", []))
    values["profiles"] = {"agents": values["profiles"].get("agents", "")}
    row = AgentRecord(id=uuid4().hex, tenant_id=principal.tenant_id, owner_id=principal.user_id, **values)
    row.capabilities = prune_knowledge_bindings(session, row.capabilities, row.tenant_id, row.owner_id, row.visibility, row.id)
    platform_visibility = row.visibility in ("team", "template")
    from app.custom_connectors import validate_bindings

    validate_bindings(session, row.tenant_id, row.capabilities)
    if direct and not platform_visibility:
        raise HTTPException(422, "直接创建权限只用于平台版")
    if row.visibility == "private_template":
        row.status = "draft"
    elif platform_visibility:
        require_permission(principal, "agents.create_team" if direct else "agents.share")
        row.status = "published" if direct else "pending"
        bind_team_skills(session, row, principal.user_id, publish=direct, request=request)

    if row.model.get("provider_id"):
        row.model = _bound_model(session, row.tenant_id, row.model)
    else:
        for key, value in _secret_update(row, payload).items():
            setattr(row, key, value)
    skill_ids = lock_selectable_skill_ids(session, principal, row.capabilities.get("skills", []))
    session.add(row)
    session.flush()
    if skill_ids:
        sync_agent_skill_bindings(session, row, skill_ids)
    action = None
    if row.status == "pending":
        action = submit(session, principal, "agent", row.id, row.name, "publish")
    if row.visibility in ("team", "template"):
        record(session, request, action=audit_action, kind="新增", target_type="agent", target_id=row.id,
               target_name=row.name, changes={"visibility": row.visibility, "skills": row.capabilities.get("skills", [])})
    session.commit()
    return _detail(row, principal, pending_action=action)


@router.post("", response_model=Detail, status_code=201)
def create_agent(request: Request, payload: Definition, principal: Writer):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        values = _dump(payload)
        if payload.visibility in TEMPLATE_VISIBILITIES:
            values["visibility"] = "private_template"
        if payload.visibility == "private" and "visibility" in payload.model_fields_set and "status" not in payload.model_fields_set:
            values["status"] = "published"
        return _insert(session, principal, values, payload, request=request,
                       audit_action="agent.create", direct=payload.direct)


@router.get("/knowledge-options")
def knowledge_options(request: Request, principal: Reader,
                      visibility: Annotated[str, Query(pattern="^(private|team|private_template|template)$")],
                      agent_id: str = ""):
    if not principal.allows("knowledge.read"):
        raise HTTPException(403, "当前角色无权查看知识库")
    with _db(request).session() as session:
        row = _record(session, principal, agent_id) if agent_id else None
        owner_id = row.owner_id if row else principal.user_id
        bound = row.capabilities.get("knowledge_bases", []) if row else []
        _, user_scope = library_read_scope(principal)
        query = selectable_libraries(principal.tenant_id, owner_id, row.visibility if row else visibility, agent_id)
        libraries = session.scalars(query.where(or_(user_scope, Library.id.in_(bound))).order_by(Library.name)).all()
        creators = identities_by_id(session, principal.tenant_id, (library.created_by for library in libraries))
        return {"items": [{
            "id": library.id, "name": library.name, "description": library.description, "visibility": library.visibility,
            "creator": creators.get(library.created_by),
            "creator_username": creators[library.created_by].username if library.created_by in creators else None,
        } for library in libraries]}


@router.get("/{agent_id}", response_model=Detail)
def read_agent(agent_id: str, request: Request, principal: Reader):
    with _db(request).session() as session:
        row = _record(session, principal, agent_id)
        creators = identities_by_id(session, principal.tenant_id, [row.owner_id])
        actions = pending_requests(session, principal.tenant_id, "agent", [row.id])
        capabilities = prune_knowledge_bindings(session, row.capabilities, row.tenant_id, row.owner_id, row.visibility, row.id)
        return _detail(row, principal, creators.get(row.owner_id), actions.get(row.id), capabilities=capabilities)


@router.put("/{agent_id}", response_model=Detail)
def edit_agent(agent_id: str, request: Request, payload: EditFields, principal: Writer):
    from app.custom_connectors import validate_bindings
    from app.expert_teams.references import reject_member_change

    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _record(session, principal, agent_id, lock=True)
        if not _can_edit(row, principal):
            raise HTTPException(403, "当前角色无权编辑此智能体")
        if row.version != payload.version:
            raise _conflict()
        protect_pending_request(session, principal, "agent", row.id)
        values = _patch(row, _dump(payload, partial=True))
        if "tags" in values:
            validate_agent_tags(values["tags"], row.tags)
        validate_bindings(session, row.tenant_id, values.get("capabilities", row.capabilities))
        visibility = values.get("visibility", row.visibility)
        publishing_draft = row.visibility == "private" and row.status == "draft" and visibility == "team"
        if visibility != row.visibility and not publishing_draft:
            raise HTTPException(409, "请使用发布共享、删除或存为草稿操作")
        values["capabilities"] = prune_knowledge_bindings(
            session, values.get("capabilities", row.capabilities), row.tenant_id, row.owner_id, visibility, row.id,
        )
        status = values.get("status", row.status)
        action = None
        if visibility == "private_template":
            status = "draft"
        elif visibility == "template":
            if _published_template(row):
                status = "published"
            else:
                require_permission(principal, "agents.share")
                status, action = "pending", "publish"
        elif visibility == "team":
            if row.status == "published" and status != "published":
                raise HTTPException(409, "请提交删除申请")
            if row.status != "published":
                require_permission(principal, "agents.share")
                status, action = "pending", "publish"
        elif row.status == "published" and status == "draft":
            reject_member_change(session, row, principal)
        if status == "draft":
            cancel_publication(session, principal, "agent", row.id)
        if values.get("model", {}).get("provider_id"):
            values.update(model=_bound_model(session, row.tenant_id, values["model"]), model_secret=None)
        else:
            values.update(_secret_update(row, payload))
        values.update(status=status, version=row.version + 1, updated_at=now())
        for key, value in values.items():
            setattr(row, key, value)
        if row.visibility in ("team", "template"):
            ids = bind_team_skills(session, row, principal.user_id, publish=status == "published", request=request)
            sync_agent_skill_bindings(session, row, ids)
        elif payload.capabilities is not None and "skills" in payload.capabilities.model_fields_set:
            ids = lock_selectable_skill_ids(session, principal, payload.capabilities.skills)
            sync_agent_skill_bindings(session, row, ids)
        approval = submit(session, principal, "agent", row.id, row.name, action) if action else None
        creators = identities_by_id(session, principal.tenant_id, [row.owner_id])
        if row.visibility in ("team", "template"):
            record(session, request, action="agent.update", kind="变更", target_type="agent", target_id=row.id,
                   target_name=row.name, changes={"visibility": row.visibility, "skills": row.capabilities.get("skills", [])})
        session.commit()
        return _detail(row, principal, creators.get(row.owner_id), approval)


@router.delete("/{agent_id}", status_code=204, responses={202: {"description": "已提交删除申请"}})
def delete_agent(agent_id: str, request: Request, principal: Writer, version: Annotated[Version, Query()],
                 expected_mode: DeleteMode | None = None):
    from app.expert_teams.references import reject_member_change

    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _record(session, principal, agent_id, lock=True)
        approval = pending_for(session, principal.tenant_id, "agent", row.id)
        if approval is not None and approval.action == "publish":
            if not withdraw_approval_id(approval, principal):
                raise HTTPException(403, "当前账号无权撤消此申请")
            mode = "direct"
        else:
            mode = _delete_mode(row, principal)
            if mode is None:
                raise HTTPException(403, "当前角色无权删除此智能体")
            if approval is not None:
                raise HTTPException(409, "待审核期间仅可撤消申请")
        if row.version != version:
            raise _conflict()
        check_delete_mode(mode, expected_mode)
        reject_member_change(session, row, principal)
        if row.visibility in ("team", "template"):
            record(session, request, action="agent.delete", kind="删除", target_type="agent", target_id=row.id,
                   target_name=row.name, changes={"mode": mode})
        if mode == "approval":
            submit(session, principal, "agent", row.id, row.name, "delete")
            status = 202
        else:
            cancel_publication(session, principal, "agent", row.id)
            from app.evolution.service import delete_agent_data

            delete_agent_data(session, row.tenant_id, row.id)
            session.delete(row)
            status = 204
        session.commit()
        return Response(status_code=status)


def _copy_agent(session, principal, source, payload, visibility, *, request: Request, audit_action: str,
                direct=False):
    protect_pending_request(session, principal, "agent", source.id)
    if source.version != payload.version:
        raise _conflict()
    values = _patch(source, _dump(payload, partial=True))
    defaults = {key: getattr(source, key) for key in ("name", "description", "runtime", "tags", *CONFIG_FIELDS)}
    return _insert(session, principal, defaults | values | {"visibility": visibility, "status": "published"},
                   payload, request=request, audit_action=audit_action, direct=direct)


@router.post("/{agent_id}/instantiate", response_model=Detail, status_code=201)
def instantiate_template(agent_id: str, request: Request, payload: Instantiate, principal: Writer):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        source = _record(session, principal, agent_id, lock=True)
        if source.visibility not in TEMPLATE_VISIBILITIES or source.status in ("pending", "rejected"):
            raise HTTPException(409, "请选择可用的草稿")
        return _copy_agent(session, principal, source, payload, payload.visibility or "private",
                           request=request, audit_action="agent.instantiate", direct=payload.direct)


@router.post("/{agent_id}/save-template", response_model=Detail, status_code=201)
def save_agent_template(agent_id: str, request: Request, payload: EditFields, principal: Writer):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        source = _record(session, principal, agent_id, lock=True)
        if source.visibility in TEMPLATE_VISIBILITIES:
            raise HTTPException(409, "请选择智能体作为来源")
        return _copy_agent(session, principal, source, payload, "private_template",
                           request=request, audit_action="agent.template")


@router.post("/{agent_id}/publish-template", response_model=Detail, status_code=201)
def publish_team_template(agent_id: str, request: Request, payload: PublishTemplate, principal: Writer):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        source = _record(session, principal, agent_id, lock=True)
        if source.visibility != "private_template" or source.owner_id != principal.user_id:
            raise HTTPException(409, "只能从自己的个人草稿创建平台版")
        return _copy_agent(session, principal, source, payload, "template", request=request,
                           audit_action="agent.publish_template", direct=payload.direct)


@router.post("/{agent_id}/share", response_model=Detail, status_code=201)
def share_agent(agent_id: str, request: Request, payload: Instantiate, principal: Writer):
    require_permission(principal, "agents.create_team" if payload.direct else "agents.share")
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        source = _record(session, principal, agent_id, lock=True)
        if source.owner_id != principal.user_id or source.visibility != "private" or source.status != "published":
            raise HTTPException(409, "只能共享自己已发布的个人智能体")
        return _copy_agent(session, principal, source, payload, "team", request=request,
                           audit_action="agent.share", direct=payload.direct)


def apply_agent_decision(session, approval, approved, *, request=None):
    from app.expert_teams.references import reject_member_change

    row = session.get(AgentRecord, approval.target_id)
    if row is None or row.tenant_id != approval.tenant_id:
        raise HTTPException(409, "智能体已不存在")
    if approval.action == "publish":
        if row.status != "pending":
            raise HTTPException(409, "智能体当前不等待发布")
        if approved and row.visibility in ("team", "template"):
            row.capabilities = prune_knowledge_bindings(
                session, row.capabilities, row.tenant_id, row.owner_id, row.visibility, row.id,
            )
            ids = bind_team_skills(session, row, approval.applicant_id, publish=True, request=request)
            sync_agent_skill_bindings(session, row, ids)
        row.status = "published" if approved else "rejected"
    elif approval.action == "delete":
        if approved:
            reject_member_change(session, row)
            from app.evolution.service import delete_agent_data

            delete_agent_data(session, row.tenant_id, row.id)
            session.delete(row)
        return
    else:
        raise HTTPException(409, "平台版取消共享已并入删除，请重新提交删除申请")
    row.version += 1
