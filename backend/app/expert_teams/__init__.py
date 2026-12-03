from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import Field
from sqlalchemy import JSON, Integer, String, and_, func, or_, select
from sqlalchemy.orm import Mapped, mapped_column

from app.agents_domain.models import AgentRecord
from app.agents_domain.routes import Reader, Writer, _db, _visible
from app.agents_domain.schemas import Name, Payload, Reference, Version
from app.db import Base
from app.sharing import (
    cancel_publication, lock_sharing, pending_items, permits, protect_destructive_request,
    require_permission, submit,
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


class TeamUpdate(TeamInput):
    version: Version


class TeamView(TeamInput):
    id: str
    version: int
    status: Literal["draft", "published", "pending", "rejected"]
    can_edit: bool
    can_delete: bool
    can_unshare: bool
    can_share: bool
    pending_action: str | None = None


class TeamList(Payload):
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


def _allowed(row, principal, action):
    if not principal.allows("agents.write"):
        return False
    if row.definition["visibility"] == "private":
        return action != "unshare" and row.owner_id == principal.user_id
    return permits(principal, f"teams.{action}_team") and (
        row.owner_id == principal.user_id or _status(row) == "published" or permits(principal, "approvals.review")
    )


def _view(row, principal, action=None):
    destructive = action in ("delete", "unshare")
    definition = dict(row.definition)
    if definition["visibility"] == "platform_template":
        definition["visibility"] = "tenant"
    definition["status"] = _status(row)
    return TeamView(
        id=row.id, version=row.version, pending_action=action,
        can_edit=_allowed(row, principal, "edit") and not destructive,
        can_delete=_allowed(row, principal, "delete") and not destructive,
        can_unshare=(_allowed(row, principal, "unshare") and _status(row) == "published" and not destructive),
        can_share=(row.owner_id == principal.user_id and definition["visibility"] == "private"
                   and _status(row) == "published" and principal.allows("agents.write")
                   and permits(principal, "teams.share")),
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
    actions = pending_items(session, principal.tenant_id, "agent", members)
    if any(action in ("delete", "unshare") for action in actions.values()):
        raise HTTPException(422, "不能添加待审核删除或取消共享的智能体")
    if payload.visibility != "private" and any(row.visibility == "private" for row in rows):
        raise HTTPException(422, "共享专家团的成员须对团队可见")


def _check_version(row, version):
    if row.version != version:
        raise HTTPException(409, "专家团已更新，请重新加载")


def _insert(session, principal, payload):
    _members(session, principal, payload)
    definition = payload.model_dump(mode="json", exclude={"version"})
    action = None
    if payload.visibility == "tenant":
        require_permission(principal, "teams.share")
        definition["status"], action = "pending", "publish"
    row = Team(id=uuid4().hex, tenant_id=principal.tenant_id, owner_id=principal.user_id, definition=definition)
    session.add(row)
    if action:
        submit(session, principal, "team", row.id, payload.name, action)
    session.commit()
    return _view(row, principal, action)


@router.get("", response_model=TeamList)
def list_teams(request: Request, principal: Reader):
    with _db(request).session() as session:
        rows = session.scalars(select(Team).where(*_accessible(principal)).order_by(Team.id)).all()
        actions = pending_items(session, principal.tenant_id, "team", [row.id for row in rows])
        return TeamList(items=[_view(row, principal, actions.get(row.id)) for row in rows])


@router.post("", status_code=201, response_model=TeamView)
def create_team(request: Request, payload: TeamInput, principal: Writer):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        return _insert(session, principal, payload)


@router.get("/{team_id}", response_model=TeamView)
def read_team(team_id: str, request: Request, principal: Reader):
    with _db(request).session() as session:
        row = _team(session, team_id, principal)
        actions = pending_items(session, principal.tenant_id, "team", [row.id])
        return _view(row, principal, actions.get(row.id))


@router.put("/{team_id}", response_model=TeamView)
def edit_team(team_id: str, request: Request, payload: TeamUpdate, principal: Writer):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _team(session, team_id, principal)
        if not _allowed(row, principal, "edit"):
            raise HTTPException(403, "当前角色无权修改此专家团")
        _check_version(row, payload.version)
        protect_destructive_request(session, principal, "team", row.id)
        current_visibility = "private" if row.definition["visibility"] == "private" else "tenant"
        publishing_draft = current_visibility == "private" and _status(row) == "draft" and payload.visibility == "tenant"
        if payload.visibility != current_visibility and not publishing_draft:
            raise HTTPException(409, "请使用共享或取消共享操作")
        _members(session, principal, payload)
        definition = payload.model_dump(mode="json", exclude={"version"})
        action = None
        if payload.visibility == "tenant":
            if _status(row) == "published" and payload.status != "published":
                raise HTTPException(409, "请提交取消共享申请")
            if _status(row) != "published":
                require_permission(principal, "teams.share")
                definition["status"], action = "pending", "publish"
        row.definition, row.version = definition, row.version + 1
        if action:
            submit(session, principal, "team", row.id, payload.name, action)
        session.commit()
        return _view(row, principal, action)


@router.post("/{team_id}/share", status_code=201, response_model=TeamView)
def share_team(team_id: str, request: Request, payload: TeamUpdate, principal: Writer):
    require_permission(principal, "teams.share")
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _team(session, team_id, principal)
        _check_version(row, payload.version)
        if row.owner_id != principal.user_id or row.definition["visibility"] != "private" or _status(row) != "published":
            raise HTTPException(409, "只能共享自己已发布的个人专家团")
        return _insert(session, principal, payload.model_copy(update={"visibility": "tenant"}))


@router.delete("/{team_id}", status_code=204)
def remove_team(team_id: str, request: Request, principal: Writer, version: Annotated[Version, Query()]):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _team(session, team_id, principal)
        if not _allowed(row, principal, "delete"):
            raise HTTPException(403, "当前角色无权删除此专家团")
        _check_version(row, version)
        if row.definition["visibility"] != "private" and _status(row) == "published":
            submit(session, principal, "team", row.id, row.definition["name"], "delete")
            status = 202
        else:
            cancel_publication(session, principal, "team", row.id)
            session.delete(row)
            status = 204
        session.commit()
        return Response(status_code=status)


@router.post("/{team_id}/unshare", status_code=202)
def unshare_team(team_id: str, request: Request, principal: Writer, version: Annotated[Version, Query()]):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _team(session, team_id, principal)
        if not _allowed(row, principal, "unshare") or _status(row) != "published":
            raise HTTPException(403, "当前角色无权取消此专家团的共享")
        _check_version(row, version)
        submit(session, principal, "team", row.id, row.definition["name"], "unshare")
        session.commit()
        return Response(status_code=202)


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
    elif approved:
        if approval.action == "delete":
            session.delete(row)
            return
        row.definition = {**row.definition, "visibility": "private"}
    else:
        return
    row.version += 1
