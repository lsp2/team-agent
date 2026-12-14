from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import Field
from sqlalchemy import JSON, Integer, String, and_, func, or_, select
from sqlalchemy.orm import Mapped, mapped_column

from app.agents_domain.models import AgentRecord
from app.agents_domain.routes import Reader, Writer, _db, _visible
from app.agents_domain.schemas import Name, Payload, Reference, Version
from app.db import Base
from app.identity.audit import record
from app.pagination import Page
from app.identity.creator_names import UserIdentity, identities_by_id, identity_from_principal
from app.sharing import (
    DeleteMode, cancel_publication, check_delete_mode, lock_sharing, pending_for, pending_requests, permits,
    protect_pending_request, require_permission, submit, team_delete_mode, withdraw_approval_id,
)

router = APIRouter(prefix="/expert-teams", tags=["expert-teams"])


class Team(Base):
    __tablename__ = "expert_teams"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64), index=True)
    owner_id: Mapped[str] = mapped_column(String(64))
    version: Mapped[int] = mapped_column(Integer, default=1)
    definition: Mapped[dict] = mapped_column(JSON)


class TeamInput(Payload):
    name: Name
    description: str = Field(default="", max_length=4096)
    category: str = Field(default="", max_length=128)
    badge: str = Field(default="", max_length=48)
    tags: list[Reference] = Field(default_factory=list, max_length=100)
    visibility: Literal["private", "tenant"] = "private"
    concurrency: int = Field(default=1, ge=1, le=100)
    auto_dispatch: bool = False
    members: list[Reference] = Field(min_length=1, max_length=100)
    status: Literal["draft", "published"] = "published"


class TeamCreate(TeamInput):
    direct: bool = False


class TeamUpdate(TeamInput):
    version: Version


class TeamShare(TeamUpdate):
    direct: bool = False


class TeamView(TeamInput):
    id: str
    creator: UserIdentity | None = None
    creator_username: str | None = None
    version: int
    status: Literal["draft", "published", "pending", "rejected"]
    can_edit: bool
    can_delete: bool
    delete_mode: DeleteMode | None = None
    can_share: bool
    can_create_team: bool
    pending_action: str | None = None
    withdraw_approval_id: str | None = None


class TeamList(Payload):
    total: int | None = None
    categories: list[str] = Field(default_factory=list)
    items: list[TeamView]


def _status(row):
    return row.definition.get("status", "published")


def _accessible(principal):
    shared = Team.definition["visibility"].as_string() != "private"
    published = func.coalesce(Team.definition["status"].as_string(), "published") == "published"
    return (
        Team.tenant_id == principal.tenant_id,
        or_(Team.owner_id == principal.user_id, and_(shared, published),
            shared if permits(principal, "approvals.review") else False),
    )


def _team(session, team_id, principal):
    row = session.scalar(select(Team).where(Team.id == team_id, *_accessible(principal)))
    if row is None:
        raise HTTPException(404, "专家团不存在")
    return row


def _can_edit(row, principal):
    if not principal.allows("agents.write"):
        return False
    if row.definition["visibility"] == "private":
        return row.owner_id == principal.user_id
    return permits(principal, "teams.edit_team") and (
        row.owner_id == principal.user_id or _status(row) == "published" or permits(principal, "approvals.review")
    )


def _delete_mode(row, principal) -> DeleteMode | None:
    if not principal.allows("agents.write"):
        return None
    if row.definition["visibility"] == "private":
        return "direct" if row.owner_id == principal.user_id else None
    published = _status(row) == "published"
    if published or row.owner_id == principal.user_id or permits(principal, "approvals.review"):
        return team_delete_mode(principal, "teams.delete_team", published=published)
    return None


def _view(row, principal, action=None, creator: UserIdentity | None = None):
    pending = action is not None or _status(row) == "pending"
    delete_mode = None if pending else _delete_mode(row, principal)
    definition = dict(row.definition)
    if definition["visibility"] == "platform_template":
        definition["visibility"] = "tenant"
    definition["status"] = _status(row)
    if creator is None and row.owner_id == principal.user_id:
        creator = identity_from_principal(principal)
    owns_published_team = (row.owner_id == principal.user_id and definition["visibility"] == "private"
                           and _status(row) == "published" and principal.allows("agents.write"))
    return TeamView(
        id=row.id, version=row.version, pending_action=action.action if action else None,
        withdraw_approval_id=withdraw_approval_id(action, principal), creator=creator,
        creator_username=(creator.username or None) if creator else None,
        can_edit=_can_edit(row, principal) and not pending,
        can_delete=delete_mode is not None, delete_mode=delete_mode,
        can_share=owns_published_team and permits(principal, "teams.share"),
        can_create_team=owns_published_team and permits(principal, "teams.create_team"),
        **definition,
    )


def _members(session, principal, payload):
    members = payload.members
    if len(members) != len(set(members)):
        raise HTTPException(422, "同一位专家只能添加一次")
    rows = session.scalars(
        select(AgentRecord)
        .where(
            AgentRecord.id.in_(members),
            AgentRecord.visibility.in_(("private", "team")),
            AgentRecord.status == "published",
            *_visible(principal),
        )
        .order_by(AgentRecord.id)
        .with_for_update()
    ).all()
    if len(rows) != len(members):
        raise HTTPException(422, "成员须为当前租户内可见且已发布的智能体")
    actions = pending_requests(session, principal.tenant_id, "agent", members)
    if any(request.action == "delete" for request in actions.values()):
        raise HTTPException(422, "不能添加待审核删除的智能体")
    if payload.visibility != "private" and any(row.visibility == "private" for row in rows):
        raise HTTPException(422, "共享专家团的成员须对团队可见")


def _check_version(row, version):
    if row.version != version:
        raise HTTPException(409, "专家团已更新，请重新加载")


def _insert(session, principal, payload, *, request: Request, audit_action: str, direct=False):
    if direct and payload.visibility != "tenant":
        raise HTTPException(422, "直接创建权限只用于团队版")
    if payload.visibility == "tenant":
        require_permission(principal, "teams.create_team" if direct else "teams.share")
    _members(session, principal, payload)
    definition = payload.model_dump(mode="json", exclude={"version", "direct"})
    needs_review = payload.visibility == "tenant" and not direct
    if payload.visibility == "tenant":
        definition["status"] = "pending" if needs_review else "published"
    row = Team(id=uuid4().hex, tenant_id=principal.tenant_id, owner_id=principal.user_id, definition=definition)
    session.add(row)
    approval = submit(session, principal, "team", row.id, payload.name, "publish") if needs_review else None
    record(session, request, action=audit_action, kind="新增", target_type="team", target_id=row.id,
           target_name=row.definition["name"], changes={"visibility": row.definition["visibility"]})
    session.commit()
    return _view(row, principal, approval)


@router.get("", response_model=TeamList, response_model_exclude_unset=True)
def list_teams(request: Request, principal: Reader, page: Annotated[Page, Depends()],
               source: str | None = None, status: str | None = None, category: str | None = None, dispatch: str | None = None):
    from app.sharing import Approval

    with _db(request).session() as session:
        query = select(Team).where(*_accessible(principal))
        category_name = Team.definition["category"].as_string()
        if source:
            private = Team.definition["visibility"].as_string() == "private"
            query = query.where(private if source == "private" else ~private)
        if status:
            pending_delete = select(Approval.id).where(
                Approval.tenant_id == principal.tenant_id, Approval.target_id == Team.id,
                Approval.kind == "team", Approval.action == "delete", Approval.status == "pending",
            ).exists()
            query = query.where(pending_delete if status == "pending_delete" else
                                ((func.coalesce(Team.definition["status"].as_string(), "published") == status) & ~pending_delete))
        if category:
            query = query.where(category_name == category)
        if dispatch:
            query = query.where(func.coalesce(Team.definition["auto_dispatch"].as_boolean(), False) == (dispatch == "auto"))
        query, total = page.apply(session, query.order_by(Team.id))
        rows = session.scalars(query).all()
        metadata = {}
        if total is not None:
            metadata = {"total": total, "categories": list(session.scalars(
                select(category_name).where(*_accessible(principal), category_name != "").distinct().order_by(category_name)
            ))}
        actions = pending_requests(session, principal.tenant_id, "team", [row.id for row in rows])
        creators = identities_by_id(session, principal.tenant_id, (row.owner_id for row in rows))
        return TeamList(items=[_view(row, principal, actions.get(row.id), creators.get(row.owner_id)) for row in rows], **metadata)


@router.post("", status_code=201, response_model=TeamView)
def create_team(request: Request, payload: TeamCreate, principal: Writer):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        return _insert(session, principal, payload, request=request,
                       audit_action="team.create", direct=payload.direct)


@router.get("/{team_id}", response_model=TeamView)
def read_team(team_id: str, request: Request, principal: Reader):
    with _db(request).session() as session:
        row = _team(session, team_id, principal)
        actions = pending_requests(session, principal.tenant_id, "team", [row.id])
        creators = identities_by_id(session, principal.tenant_id, [row.owner_id])
        return _view(row, principal, actions.get(row.id), creators.get(row.owner_id))


@router.put("/{team_id}", response_model=TeamView)
def edit_team(team_id: str, request: Request, payload: TeamUpdate, principal: Writer):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _team(session, team_id, principal)
        if not _can_edit(row, principal):
            raise HTTPException(403, "当前角色无权修改此专家团")
        _check_version(row, payload.version)
        protect_pending_request(session, principal, "team", row.id)
        current_visibility = "private" if row.definition["visibility"] == "private" else "tenant"
        publishing_draft = current_visibility == "private" and _status(row) == "draft" and payload.visibility == "tenant"
        if payload.visibility != current_visibility and not publishing_draft:
            raise HTTPException(409, "请使用发布共享或删除操作")
        _members(session, principal, payload)
        definition = payload.model_dump(mode="json", exclude={"version"})
        action = None
        if payload.visibility == "tenant":
            if _status(row) == "published" and payload.status != "published":
                raise HTTPException(409, "请提交删除申请")
            if _status(row) != "published":
                require_permission(principal, "teams.share")
                definition["status"], action = "pending", "publish"
        row.definition, row.version = definition, row.version + 1
        approval = submit(session, principal, "team", row.id, payload.name, action) if action else None
        creators = identities_by_id(session, principal.tenant_id, [row.owner_id])
        record(session, request, action="team.update", kind="变更", target_type="team", target_id=row.id,
               target_name=row.definition["name"], changes={"visibility": row.definition["visibility"]})
        session.commit()
        return _view(row, principal, approval, creators.get(row.owner_id))


@router.post("/{team_id}/share", status_code=201, response_model=TeamView)
def share_team(team_id: str, request: Request, payload: TeamShare, principal: Writer):
    require_permission(principal, "teams.create_team" if payload.direct else "teams.share")
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _team(session, team_id, principal)
        _check_version(row, payload.version)
        protect_pending_request(session, principal, "team", row.id)
        if row.owner_id != principal.user_id or row.definition["visibility"] != "private" or _status(row) != "published":
            raise HTTPException(409, "只能共享自己已发布的个人专家团")
        return _insert(session, principal, payload.model_copy(update={"visibility": "tenant"}),
                       request=request, audit_action="team.share", direct=payload.direct)


@router.delete("/{team_id}", status_code=204, responses={202: {"description": "已提交删除申请"}})
def remove_team(team_id: str, request: Request, principal: Writer, version: Annotated[Version, Query()],
                expected_mode: DeleteMode | None = None):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _team(session, team_id, principal)
        approval = pending_for(session, principal.tenant_id, "team", row.id)
        if approval is not None and approval.action == "publish":
            if not withdraw_approval_id(approval, principal):
                raise HTTPException(403, "当前账号无权撤消此申请")
            mode = "direct"
        else:
            mode = _delete_mode(row, principal)
            if mode is None:
                raise HTTPException(403, "当前角色无权删除此专家团")
            if approval is not None:
                raise HTTPException(409, "待审核期间仅可撤消申请")
        _check_version(row, version)
        check_delete_mode(mode, expected_mode)
        record(session, request, action="team.delete", kind="删除", target_type="team", target_id=row.id,
               target_name=row.definition["name"], changes={"mode": mode})
        if mode == "approval":
            submit(session, principal, "team", row.id, row.definition["name"], "delete")
            status = 202
        else:
            cancel_publication(session, principal, "team", row.id)
            session.delete(row)
            status = 204
        session.commit()
        return Response(status_code=status)


def apply_team_decision(session, approval, approved):
    row = session.get(Team, approval.target_id)
    if row is None or row.tenant_id != approval.tenant_id:
        raise HTTPException(409, "专家团已不存在")
    if approval.action == "publish":
        if _status(row) != "pending":
            raise HTTPException(409, "专家团当前不等待发布")
        if approved:
            count = len(session.scalars(select(AgentRecord.id).where(
                AgentRecord.tenant_id == row.tenant_id, AgentRecord.id.in_(row.definition["members"]),
                AgentRecord.visibility == "team", AgentRecord.status == "published",
            )).all())
            if count != len(row.definition["members"]):
                raise HTTPException(422, "共享专家团的成员须为已发布的团队智能体")
        row.definition = {**row.definition, "status": "published" if approved else "rejected"}
    elif approval.action == "delete":
        if approved:
            session.delete(row)
        return
    else:
        raise HTTPException(409, "团队版取消共享已并入删除，请重新提交删除申请")
    row.version += 1
