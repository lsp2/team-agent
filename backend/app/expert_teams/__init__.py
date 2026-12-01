from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import Field
from sqlalchemy import JSON, Integer, String, and_, delete, or_, select, update
from sqlalchemy.orm import Mapped, mapped_column

from app.agents_domain.models import AgentRecord
from app.agents_domain.routes import Reader, Writer, _db, _visible
from app.agents_domain.schemas import Name, Payload, Reference, Version
from app.db import Base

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
    visibility: Literal["private", "tenant", "platform_template"] = "private"
    concurrency: int = Field(default=1, ge=1, le=100)
    auto_dispatch: bool = False
    members: list[Reference] = Field(min_length=1, max_length=100)


class TeamUpdate(TeamInput):
    version: Version


class TeamView(TeamInput):
    id: str
    version: int
    can_edit: bool


class TeamList(Payload):
    items: list[TeamView]


def _accessible(principal):
    return (
        Team.tenant_id == principal.tenant_id,
        or_(Team.owner_id == principal.user_id, Team.definition["visibility"].as_string() != "private"),
    )


def _team(session, team_id, principal):
    row = session.scalar(select(Team).where(Team.id == team_id, *_accessible(principal)))
    if row is None:
        raise HTTPException(404, "专家团不存在")
    return row


def _view(row, principal):
    return TeamView(
        id=row.id,
        version=row.version,
        can_edit=row.owner_id == principal.user_id and principal.allows("agents.write"),
        **row.definition,
    )


def _members(session, principal, payload):
    members = payload.members
    if len(members) != len(set(members)):
        raise HTTPException(422, "同一位专家只能添加一次")
    rows = session.scalars(
        select(AgentRecord)
        .where(
            AgentRecord.id.in_(members),
            AgentRecord.visibility != "template",
            AgentRecord.status == "published",
            *_visible(principal),
        )
        .order_by(AgentRecord.id)
        .with_for_update()
    ).all()
    if len(rows) != len(members):
        raise HTTPException(422, "成员须为当前租户内可见且已发布的智能体")
    if payload.visibility != "private" and any(row.visibility == "private" for row in rows):
        raise HTTPException(422, "共享专家团的成员须对团队可见")


def _owned(row, principal):
    if row.owner_id != principal.user_id:
        raise HTTPException(403, "只有创建者可修改专家团")


def _owned_version(row, principal, version):
    return and_(
        Team.id == row.id,
        Team.tenant_id == principal.tenant_id,
        Team.owner_id == principal.user_id,
        Team.version == version,
    )


def _conflict():
    return HTTPException(409, "专家团已更新，请重新加载")


@router.get("", response_model=TeamList)
def list_teams(request: Request, principal: Reader):
    with _db(request).session() as session:
        rows = session.scalars(select(Team).where(*_accessible(principal)).order_by(Team.id))
        return TeamList(items=[_view(row, principal) for row in rows])


@router.post("", status_code=201, response_model=TeamView)
def create_team(request: Request, payload: TeamInput, principal: Writer):
    with _db(request).session() as session:
        _members(session, principal, payload)
        row = Team(
            id=uuid4().hex,
            tenant_id=principal.tenant_id,
            owner_id=principal.user_id,
            definition=payload.model_dump(mode="json"),
        )
        session.add(row)
        session.commit()
        return _view(row, principal)


@router.get("/{team_id}", response_model=TeamView)
def read_team(team_id: str, request: Request, principal: Reader):
    with _db(request).session() as session:
        return _view(_team(session, team_id, principal), principal)


@router.put("/{team_id}", response_model=TeamView)
def edit_team(team_id: str, request: Request, payload: TeamUpdate, principal: Writer):
    with _db(request).session() as session:
        row = _team(session, team_id, principal)
        _owned(row, principal)
        _members(session, principal, payload)
        result = session.scalars(
            update(Team)
            .where(_owned_version(row, principal, payload.version))
            .values(
                version=payload.version + 1,
                definition=payload.model_dump(mode="json", exclude={"version"}),
            )
            .returning(Team)
            .execution_options(populate_existing=True)
        ).one_or_none()
        if result is None:
            raise _conflict()
        view = _view(result, principal)
        session.commit()
        return view


@router.delete("/{team_id}", status_code=204)
def remove_team(
    team_id: str, request: Request, principal: Writer, version: Annotated[Version, Query()]
):
    with _db(request).session() as session:
        row = _team(session, team_id, principal)
        _owned(row, principal)
        removed = session.scalar(
            delete(Team)
            .where(_owned_version(row, principal, version))
            .returning(Team.id)
        )
        if removed is None:
            raise _conflict()
        session.commit()
        return Response(status_code=204)
