from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy import delete, or_, select, update

from app.identity import Principal, require
from app.identity.creator_names import usernames_by_id
from app.skills_domain.bindings import lock_selectable_skill_ids, sync_agent_skill_bindings

from .models import AgentRecord, now
from .schemas import AgentList, Definition, Detail, EditFields, Instantiate, Summary, Version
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
        or_(AgentRecord.owner_id == principal.user_id, AgentRecord.visibility.in_(("team", "template"))),
    )


def _record(session, principal: Principal, agent_id: str, *, lock: bool = False) -> AgentRecord:
    query = select(AgentRecord).where(AgentRecord.id == agent_id, *_visible(principal))
    row = session.scalar(query.with_for_update().execution_options(populate_existing=True) if lock else query)
    if row is None:
        raise HTTPException(404, "智能体或模板不存在")
    return row


def _can_edit(row: AgentRecord, principal: Principal) -> bool:
    return row.owner_id == principal.user_id and principal.allows("agents.write")


def _owned(row: AgentRecord, principal: Principal) -> None:
    if row.owner_id != principal.user_id:
        raise HTTPException(403, "只有创建者可修改该配置")


def _conflict():
    return HTTPException(409, "配置已更新，请重新加载后再试")


def _summary(row: AgentRecord, principal: Principal, creator_username: str | None = None) -> dict:
    if creator_username is None and row.owner_id == principal.user_id:
        creator_username = principal.username or None
    return {**{key: getattr(row, key) for key in SUMMARY_FIELDS}, "can_edit": _can_edit(row, principal),
            "creator_username": creator_username}


def _detail(row: AgentRecord, principal: Principal, creator_username: str | None = None) -> Detail:
    return Detail(
        **_summary(row, principal, creator_username),
        model={**row.model, "api_key_configured": bool(row.model_secret)},
        capabilities=row.capabilities,
        profiles=row.profiles,
    )


def _owned_version(row: AgentRecord, principal: Principal, version: int):
    return (
        AgentRecord.id == row.id,
        AgentRecord.tenant_id == principal.tenant_id,
        AgentRecord.owner_id == principal.user_id,
        AgentRecord.version == version,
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
    return payload.model_dump(mode="json", exclude={"model": {"api_key"}, "version": True}, exclude_unset=partial)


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


@router.get("", response_model=AgentList)
def list_agents(request: Request, principal: Reader):
    with _db(request).session() as session:
        rows = session.scalars(select(AgentRecord).where(*_visible(principal)).order_by(
            AgentRecord.updated_at.desc(), AgentRecord.id
        )).all()
        creators = usernames_by_id(session, principal.tenant_id, (row.owner_id for row in rows))
        return AgentList(items=[Summary(**_summary(row, principal, creators.get(row.owner_id))) for row in rows])


@router.post("", response_model=Detail, status_code=201)
def create_agent(request: Request, payload: Definition, principal: Writer):
    row = AgentRecord(id=uuid4().hex, tenant_id=principal.tenant_id, owner_id=principal.user_id, **_dump(payload))
    with _db(request).session() as session:
        if row.model.get("provider_id"):
            row.model = _bound_model(session, row.tenant_id, row.model)
        else:
            for key, value in _secret_update(row, payload).items():
                setattr(row, key, value)
        skill_ids = lock_selectable_skill_ids(session, principal, row.capabilities["skills"])
        session.add(row)
        if skill_ids:
            session.flush()
            sync_agent_skill_bindings(session, row, skill_ids)
        session.commit()
        return _detail(row, principal)


@router.get("/{agent_id}", response_model=Detail)
def read_agent(agent_id: str, request: Request, principal: Reader):
    with _db(request).session() as session:
        row = _record(session, principal, agent_id)
        creators = usernames_by_id(session, principal.tenant_id, [row.owner_id])
        return _detail(row, principal, creators.get(row.owner_id))


@router.put("/{agent_id}", response_model=Detail)
def edit_agent(agent_id: str, request: Request, payload: EditFields, principal: Writer):
    from app.expert_teams.references import reject_member_change

    with _db(request).session() as session:
        skill_ids = None
        if payload.capabilities is not None and "skills" in payload.capabilities.model_fields_set:
            _owned(_record(session, principal, agent_id), principal)
            skill_ids = lock_selectable_skill_ids(session, principal, payload.capabilities.skills)
        row = _record(session, principal, agent_id, lock=True)
        _owned(row, principal)
        if row.version != payload.version:
            raise _conflict()
        values = _patch(row, _dump(payload, partial=True))
        if (payload.visibility is not None and payload.visibility != row.visibility) or payload.status == "draft" and row.status == "published":
            reject_member_change(session, row)
        if values.get("model", {}).get("provider_id"):
            values.update(model=_bound_model(session, row.tenant_id, values["model"]), model_secret=None)
        else:
            values.update(_secret_update(row, payload))
        values.update(version=row.version + 1, updated_at=now())
        result = session.scalars(update(AgentRecord).where(
            *_owned_version(row, principal, payload.version)
        ).values(**values).returning(AgentRecord).execution_options(populate_existing=True)).one_or_none()
        if result is None:
            raise _conflict()
        if skill_ids is not None:
            sync_agent_skill_bindings(session, result, skill_ids)
        response = _detail(result, principal)
        session.commit()
        return response


@router.delete("/{agent_id}", status_code=204)
def delete_agent(agent_id: str, request: Request, principal: Writer, version: Annotated[Version, Query()]):
    from app.expert_teams.references import reject_member_change

    with _db(request).session() as session:
        row = _record(session, principal, agent_id, lock=True)
        _owned(row, principal)
        reject_member_change(session, row)
        removed = session.scalar(delete(AgentRecord).where(
            *_owned_version(row, principal, version)
        ).returning(AgentRecord.id))
        if removed is None:
            raise _conflict()
        session.commit()
        return Response(status_code=204)


@router.post("/{agent_id}/instantiate", response_model=Detail, status_code=201)
def instantiate_template(agent_id: str, request: Request, payload: Instantiate, principal: Writer):
    with _db(request).session() as session:
        source = _record(session, principal, agent_id)
        references = (payload.capabilities.skills if payload.capabilities is not None
                      and "skills" in payload.capabilities.model_fields_set else source.capabilities.get("skills", []))
        skill_ids = lock_selectable_skill_ids(session, principal, references)
        source = _record(session, principal, agent_id, lock=True)
        if source.version != payload.version:
            raise _conflict()
        if source.visibility != "template":
            raise HTTPException(409, "仅可从模板新建智能体")
        values = _patch(source, _dump(payload, partial=True))
        defaults = {key: getattr(source, key) for key in ("description", "runtime", "tags", *CONFIG_FIELDS)}
        row = AgentRecord(
            id=uuid4().hex, tenant_id=principal.tenant_id, owner_id=principal.user_id,
            **(defaults | {"visibility": "private", "status": "draft"} | values),
        )
        if row.model.get("provider_id"):
            row.model = _bound_model(session, row.tenant_id, row.model)
        else:
            for key, value in _secret_update(row, payload).items():
                setattr(row, key, value)
        session.add(row)
        if skill_ids:
            session.flush()
            sync_agent_skill_bindings(session, row, skill_ids)
        session.commit()
        return _detail(row, principal)
