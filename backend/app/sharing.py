"""Tenant-scoped moderation for resources that can be used by other users."""
from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import DateTime, Index, Integer, String, func, select
from sqlalchemy.orm import Mapped, mapped_column

from app.agents_domain.models import now
from app.db import Base
from app.identity import Principal, require
from app.identity.audit import record
from app.identity.creator_names import identities_by_id

from app.sharing_permissions import REVIEW_PERMISSION


class Approval(Base):
    __tablename__ = "sharing_approvals"
    __table_args__ = (Index("ix_sharing_approval_target", "tenant_id", "kind", "target_id", "status"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64), index=True)
    kind: Mapped[str] = mapped_column(String(16))
    target_id: Mapped[str] = mapped_column(String(64))
    action: Mapped[str] = mapped_column(String(16))
    name: Mapped[str] = mapped_column(String(128))
    applicant_id: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16), default="pending")
    version: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    reviewer_id: Mapped[str | None] = mapped_column(String(64))
    note: Mapped[str | None] = mapped_column(String(1000))


def lock_sharing(db, tenant_id):
    # Serialize only mutations to the sharing graph. Reads, uploads and indexing run independently.
    if db.bind.dialect.name == "postgresql":
        db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended("sharing:" + tenant_id, 0))))
    elif db.bind.dialect.name == "sqlite":
        db.connection().exec_driver_sql("BEGIN IMMEDIATE")


def permits(actor, permission):
    return actor.allows(permission)


def require_permission(actor, permission):
    if not permits(actor, permission):
        raise HTTPException(403, "当前角色没有执行此共享操作的权限")


DeleteMode = Literal["direct", "approval"]


def team_delete_mode(actor, permission: str, *, published: bool = True) -> DeleteMode | None:
    if permits(actor, permission + "_direct"):
        return "direct"
    if permits(actor, permission):
        return "approval" if published else "direct"
    return None


def check_delete_mode(mode: DeleteMode, expected_mode: DeleteMode | None) -> None:
    if expected_mode is not None and mode != expected_mode:
        raise HTTPException(409, "删除方式已变更，请刷新后重新确认")


def pending_requests(db, tenant_id, kind, target_ids):
    return {row.target_id: row for row in db.scalars(select(Approval).where(
        Approval.tenant_id == tenant_id, Approval.kind == kind, Approval.target_id.in_(target_ids),
        Approval.status == "pending",
    ))}


def withdraw_approval_id(approval, actor):
    if approval and (approval.applicant_id == actor.user_id or permits(actor, REVIEW_PERMISSION)):
        return approval.id
    return None


def pending_for(db, tenant_id, kind, target_id):
    return db.scalar(select(Approval).where(
        Approval.tenant_id == tenant_id, Approval.kind == kind, Approval.target_id == target_id,
        Approval.status == "pending",
    ))


def submit(db, actor, kind, target_id, name, action):
    row = pending_for(db, actor.tenant_id, kind, target_id)
    if row is not None:
        if row.action != "publish" or action != "publish":
            raise HTTPException(409, "该资源已有待处理的申请")
        row.name, row.updated_at = name, now()
        row.version += 1
    else:
        row = Approval(id=uuid4().hex, tenant_id=actor.tenant_id, kind=kind, target_id=target_id,
                       action=action, name=name, applicant_id=actor.user_id)
        db.add(row)
    return row


def cancel_publication(db, actor, kind, target_id):
    row = pending_for(db, actor.tenant_id, kind, target_id)
    if row is not None:
        if row.action != "publish":
            raise HTTPException(409, "该资源已有待处理的申请")
        row.status, row.updated_at = "withdrawn", now()


def protect_pending_request(db, actor, kind, target_id):
    if pending_for(db, actor.tenant_id, kind, target_id) is not None:
        raise HTTPException(409, "待审核期间仅可撤消申请")


def view(db, row, users=None):
    if users is None:
        users = identities_by_id(db, row.tenant_id, [user for user in (row.applicant_id, row.reviewer_id) if user])
    applicant = users.get(row.applicant_id)
    reviewer = users.get(row.reviewer_id)
    return {
        "id": row.id, "kind": row.kind, "target_id": row.target_id, "name": row.name,
        "action": row.action, "status": row.status, "version": row.version,
        "applicant": applicant.username if applicant else None, "reviewer": reviewer.username if reviewer else None,
        "applicant_user": applicant.model_dump() if applicant else None,
        "reviewer_user": reviewer.model_dump() if reviewer else None,
        "created_at": row.created_at, "updated_at": row.updated_at, "note": row.note,
    }


router = APIRouter(prefix="/approvals", tags=["approvals"])


@router.get("")
def list_approvals(
    request: Request, actor: Annotated[Principal, Depends(require())],
    status: Literal["pending", "approved", "rejected", "withdrawn"] | None = None,
    kind: Literal["agent", "team", "knowledge"] | None = None,
    action: Literal["publish", "delete", "unshare"] | None = None,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=100),
):
    from app.agents_domain.routes import _db

    with _db(request).session() as db:
        query = select(Approval).where(Approval.tenant_id == actor.tenant_id)
        if not permits(actor, REVIEW_PERMISSION):
            query = query.where(Approval.applicant_id == actor.user_id)
        if status:
            query = query.where(Approval.status == status)
        if kind:
            query = query.where(Approval.kind == kind)
        if action:
            query = query.where(Approval.action == action)
        rows = db.scalars(query.order_by(Approval.updated_at.desc(), Approval.id).offset(offset).limit(limit + 1)).all()
        users = identities_by_id(db, actor.tenant_id, {u for row in rows for u in (row.applicant_id, row.reviewer_id) if u})
        return {"items": [view(db, row, users) for row in rows[:limit]], "has_more": len(rows) > limit}


@router.get("/{approval_id}")
def read_approval(approval_id: str, request: Request,
                  actor: Annotated[Principal, Depends(require())]):
    from app.agents_domain.models import AgentRecord
    from app.agents_domain.routes import _db
    from app.expert_teams import Team
    from app.knowledge.models import Library
    from app.platform_domain import PlatformRecord, default_agent_model
    from app.skills_domain.models import SkillRecord

    with _db(request).session() as db:
        query = select(Approval).where(Approval.id == approval_id, Approval.tenant_id == actor.tenant_id)
        if not permits(actor, REVIEW_PERMISSION):
            query = query.where(Approval.applicant_id == actor.user_id)
        row = db.scalar(query)
        if row is None:
            raise HTTPException(404, "审批申请不存在")
        result = view(db, row)
        result["description"], result["details"] = "", {}
        if row.status != "pending":
            return result

        def names(model, ids):
            if not ids:
                return []
            return list(db.scalars(select(model.name).where(
                model.tenant_id == row.tenant_id, model.id.in_(ids),
            ).order_by(model.name)))

        if row.kind == "agent":
            target = db.get(AgentRecord, row.target_id)
            if target is not None and target.tenant_id == row.tenant_id:
                result["description"] = target.description
                result["details"] = {
                    "可见范围": [{"team": "团队", "template": "团队草稿", "private_template": "个人草稿", "private": "个人"}[target.visibility]],
                }
                if row.action == "publish" or permits(actor, REVIEW_PERMISSION):
                    provider_id = target.model.get("provider_id")
                    provider = db.get(PlatformRecord, (row.tenant_id, "provider", provider_id)) if provider_id else None
                    default_model = default_agent_model(provider) if provider is not None else None
                    result["details"].update({
                        "模型供应商": [provider.data["display_name"]] if provider is not None else [],
                        "模型": [default_model["display_name"]] if default_model else [],
                        "标签": target.tags,
                        "技能": names(SkillRecord, target.capabilities.get("skills", [])),
                        "知识库": names(Library, target.capabilities.get("knowledge_bases", [])),
                    })
        elif row.kind == "team":
            target = db.get(Team, row.target_id)
            if target is not None and target.tenant_id == row.tenant_id:
                result["description"] = target.definition["description"]
                definition = target.definition
                result["details"] = {
                    "可见范围": ["个人" if definition["visibility"] == "private" else "团队"],
                    "成员专家": names(AgentRecord, definition["members"]),
                    "最大并发成员数": [str(definition["concurrency"])],
                    "协作方式": ["自动调度" if definition["auto_dispatch"] else "手动调度"],
                }
        else:
            target = db.get(Library, row.target_id)
            if target is not None and target.tenant_id == row.tenant_id:
                result["description"] = target.description
                result["details"] = {"可见范围": ["租户可见" if target.visibility == "tenant" else "授权共享"]}
        return result


@router.post("/{approval_id}/withdraw", status_code=204)
def withdraw(approval_id: str, request: Request, actor: Annotated[Principal, Depends(require())]):
    from app.agents_domain.models import AgentRecord
    from app.agents_domain.routes import _db
    from app.expert_teams import Team

    with _db(request).session() as db:
        lock_sharing(db, actor.tenant_id)
        row = db.get(Approval, approval_id)
        if row is None or row.tenant_id != actor.tenant_id:
            raise HTTPException(404, "审批申请不存在")
        if not withdraw_approval_id(row, actor):
            raise HTTPException(403, "当前账号无权撤消此申请")
        if row.status != "pending":
            raise HTTPException(409, "申请已处理，请刷新列表")
        if row.action == "publish" and row.kind in ("agent", "team"):
            target = db.get(AgentRecord if row.kind == "agent" else Team, row.target_id)
            if target is not None:
                status = target.status if row.kind == "agent" else target.definition.get("status")
                if target.tenant_id != row.tenant_id or status != "pending":
                    raise HTTPException(409, "发布记录已更新，请刷新列表")
                db.delete(target)
        row.status, row.updated_at, row.version = "withdrawn", now(), row.version + 1
        record(db, request, action="approval.withdraw", kind="变更", target_type="approval", target_id=row.id,
               target_name=row.name, changes={"kind": row.kind, "action": row.action, "status": "withdrawn"})
        db.commit()
    return Response(status_code=204)


class Decision(BaseModel):
    status: Literal["approved", "rejected"]
    version: int = Field(ge=1)
    note: str = Field(default="", max_length=1000)


@router.patch("/{approval_id}")
def decide(approval_id: str, payload: Decision, request: Request,
           actor: Annotated[Principal, Depends(require(REVIEW_PERMISSION))]):
    from app.agents_domain.routes import _db, apply_agent_decision
    from app.expert_teams import apply_team_decision
    from app.knowledge.routes import apply_library_decision

    require_permission(actor, REVIEW_PERMISSION)
    with _db(request).session() as db:
        lock_sharing(db, actor.tenant_id)
        row = db.scalar(select(Approval).where(Approval.id == approval_id, Approval.tenant_id == actor.tenant_id))
        if row is None:
            raise HTTPException(404, "审批申请不存在")
        if row.status != "pending" or row.version != payload.version:
            raise HTTPException(409, "申请已更新，请刷新后重新审核")
        approved = payload.status == "approved"
        if row.kind == "agent":
            apply_agent_decision(db, row, approved, request=request)
        else:
            apply = {"team": apply_team_decision, "knowledge": apply_library_decision}
            apply[row.kind](db, row, approved)
        row.status, row.reviewer_id, row.note, row.updated_at = (
            payload.status, actor.user_id, payload.note.strip() or None, now(),
        )
        result = view(db, row)
        record(db, request, action="approval.decide", kind="变更", target_type="approval", target_id=row.id,
               target_name=row.name, changes={"kind": row.kind, "action": row.action, "status": payload.status})
        db.commit()
        return result
