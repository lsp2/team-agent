"""Tenant-scoped department groups, private chats and resource shares."""
import asyncio
import json
from typing import Annotated, Literal
from uuid import UUID

import anyio
from fastapi.responses import StreamingResponse
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.agents_domain.routes import _db
from app.identity import Principal, require
from app.identity.models import Department, User
from app.identity.http import principal_for_digest, token_digest, token_from_request
from .access import (active_users, ancestors, department_path, departments, direct_id, get_user, group_access,
                     group_members, require_conversation, user_view)
from .events import publish
from .membership import group_cutoffs, lock_memberships, sync_memberships, utc
from .models import ConversationRead, DepartmentGuest, DirectConversation, Message, ShareSave, ShareSnapshot
from .shares import options, prepare_share, save_resource
from app.data_extension.jobs import PrivateDataCatalog

router = APIRouter(prefix="/messenger", tags=["messenger"])
Actor = Annotated[Principal, Depends(require())]
ResourceKind = Literal["agent", "skill", "file"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class UserInput(Input):
    user_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class ShareInput(Input):
    kind: ResourceKind
    resource_id: str = Field(min_length=1, max_length=64)
    confirm_knowledge: bool = False


class SendInput(Input):
    client_id: UUID
    text: str = Field(default="", max_length=12000)
    share: ShareInput | None = None
    reply_task_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    reply_to: int | None = Field(default=None, ge=1)
    agent_ids: list[str] = Field(default_factory=list, max_length=8)
    browser_client_id: UUID | None = None
    local_file_client_id: UUID | None = None
    data_client_id: UUID | None = None
    custom_client_id: UUID | None = None
    private_data_catalog: PrivateDataCatalog | None = None


class ReadInput(Input):
    message_id: int = Field(ge=0)


class SaveInput(Input):
    request_id: UUID | None = None
    folder_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    new_folder: str | None = Field(default=None, min_length=1, max_length=255)


def lock_account(db, actor):
    if db.scalar(select(User.id).where(User.id == actor.user_id, *active_users(actor.tenant_id)).with_for_update()) is None:
        raise HTTPException(403, "当前账号已停用或不可用")


def message_view(row, saved=False):
    share = None
    if row.share_kind:
        share = {"kind": row.share_kind, "name": row.share_name, "description": row.share_description,
                 "size": row.share_size, "content_type": row.share_content_type, "saved": saved}
    return {"id": row.id, "sender_id": row.sender_id, "sender_name": row.sender_name, "sender_is_agent": row.sender_is_agent,
            "text": row.text, "created_at": row.created_at.isoformat(), "share": share}


def message_scope(db, actor, conversation_id):
    conditions = [Message.tenant_id == actor.tenant_id, Message.conversation_id == conversation_id]
    if conversation_id.startswith("group:"):
        group_id = conversation_id.split(":", 1)[1]
        conditions.append(Message.created_at >= group_cutoffs(db, actor, [group_id])[group_id])
    return conditions


def require_message_access(db, actor, row, *, lock=False):
    require_conversation(db, actor, row.conversation_id, lock=lock)
    if row.conversation_id.startswith("group:"):
        group_id = row.conversation_id.split(":", 1)[1]
        if utc(row.created_at) < group_cutoffs(db, actor, [group_id])[group_id]:
            raise HTTPException(404, "消息不存在")


def conversation_metrics(db, actor, ids, cutoffs):
    if not ids:
        return {}
    scopes = [and_(Message.conversation_id == id_, Message.created_at >= cutoff) for id_, cutoff in cutoffs.items()]
    directs = [id_ for id_ in ids if id_ not in cutoffs]
    if directs:
        scopes.append(Message.conversation_id.in_(directs))
    last_read = func.coalesce(ConversationRead.last_read, 0)
    query = select(Message.conversation_id, func.max(Message.id),
                   func.sum(case((and_(Message.id > last_read, Message.sender_id != actor.user_id), 1), else_=0))
        ).outerjoin(ConversationRead, and_(
            ConversationRead.tenant_id == actor.tenant_id, ConversationRead.user_id == actor.user_id,
            ConversationRead.conversation_id == Message.conversation_id,
        )).where(Message.tenant_id == actor.tenant_id, or_(*scopes)).group_by(Message.conversation_id)
    results = {conv: (latest, unread) for conv, latest, unread in db.execute(query)}
    latest_rows = {row.id: row for row in db.scalars(select(Message).where(
        Message.tenant_id == actor.tenant_id, Message.id.in_([id_ for id_, _ in results.values()])))}
    return {conv: {"unread": int(unread or 0), "last": message_view(latest_rows[id_]), "last_id": id_}
            for conv, (id_, unread) in results.items()}


def message_views(db, actor, conversation_id, items, *, questions=True):
    ids = [row.id for row in items]
    saved = set(db.scalars(select(ShareSave.message_id).where(ShareSave.user_id == actor.user_id,
        ShareSave.message_id.in_(ids)))) if any(row.share_kind for row in items) else set()
    actions = {}
    if questions and conversation_id.startswith("group:") and any(row.sender_is_agent for row in items):
        from .group_agents import QUESTION_STATES, GroupTask, question_action, visible_tasks
        query = visible_tasks(db, actor, conversation_id.split(":", 1)[1]).where(
            GroupTask.initiator == actor.user_id, GroupTask.status.in_(QUESTION_STATES),
            GroupTask.run_input["question_message_id"].as_integer().in_(ids))
        for task in db.scalars(query):
            actions[task.run_input["question_message_id"]] = question_action(task, actor)
    return [{**message_view(row, row.id in saved), "question": actions.get(row.id)} for row in items]


def event_message(database, digest, event):
    # Notifications carry IDs only. Resolve content under current session and membership.
    with database.session() as db:
        actor = principal_for_digest(db, digest)
        row = db.get(Message, event["message_id"])
        if not row or row.tenant_id != actor.tenant_id or row.conversation_id != event["conversation_id"]:
            return None
        require_message_access(db, actor, row)
        return message_views(db, actor, row.conversation_id, [row], questions=event["kind"] != "progress")[0]


def check_event_session(database, digest):
    with database.session() as db:
        principal_for_digest(db, digest)


@router.get("/events")
async def events(request: Request, actor: Actor):
    hub = getattr(request.app.state, "messenger_events", None)
    if hub is None:
        raise HTTPException(503, "消息推送服务暂时不可用")
    database = _db(request)
    digest = token_digest(token_from_request(request))

    async def stream():
        async with hub.subscribe(actor.tenant_id, actor.user_id) as queue:
            yield "data: " + json.dumps({"kind": "ready" if hub.ready else "disconnected"}) + "\n\n"
            loop = asyncio.get_running_loop()
            next_check = loop.time() + 20
            while True:
                event = None
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=max(0, next_check - loop.time()))
                except TimeoutError:
                    pass
                if loop.time() >= next_check:
                    try:
                        await anyio.to_thread.run_sync(check_event_session, database, digest)
                    except HTTPException:
                        return
                    next_check = loop.time() + 20
                if event is None:
                    yield ": keepalive\n\n"
                else:
                    if event.get("message_id"):
                        try:
                            row = await anyio.to_thread.run_sync(event_message, database, digest, event)
                        except HTTPException:
                            continue
                        if not row:
                            continue
                        event = {**event, "message": row}
                    yield "data: " + json.dumps(event, ensure_ascii=False) + "\n\n"

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@router.get("/conversations")
def conversations(request: Request, actor: Actor):
    with _db(request).session() as db:
        rows = departments(db, actor.tenant_id)
        group_ids = sorted(group_access(db, actor, rows),
                           key=lambda id_: (len(ancestors(rows, id_)), department_path(rows, id_), id_))
        joined = group_cutoffs(db, actor, group_ids)
        groups = [{"id": "group:" + id_, "kind": "group", "name": rows[id_].name,
                   "manager_id": rows[id_].manager_user_id, "joined_at": joined[id_]} for id_ in group_ids]
        directs = db.scalars(select(DirectConversation).where(DirectConversation.tenant_id == actor.tenant_id,
            or_(DirectConversation.user_a == actor.user_id, DirectConversation.user_b == actor.user_id))).all()
        peers = {row.user_b if row.user_a == actor.user_id else row.user_a for row in directs}
        users = {user.id: user for user in db.scalars(select(User).where(User.tenant_id == actor.tenant_id, User.id.in_(peers)))}
        private = []
        for row in directs:
            peer = users.get(row.user_b if row.user_a == actor.user_id else row.user_a)
            if peer is not None:
                private.append({"id": "direct:" + row.id, "kind": "direct", "name": peer.display_name,
                                "peer_id": peer.id, "active": peer.enabled and peer.deleted_at is None})
        metrics = conversation_metrics(db, actor, [row["id"] for row in [*groups, *private]],
                                       {"group:" + id_: cutoff for id_, cutoff in joined.items()})
        for row in [*groups, *private]:
            row.update(metrics.get(row["id"], {"unread": 0, "last": None, "last_id": 0}))
        private.sort(key=lambda row: (-row["last_id"], row["name"]))
        return {"items": groups + private, "unread": sum(row["unread"] for row in groups + private)}


@router.get("/users")
def users(request: Request, actor: Actor, q: Annotated[str, Query(max_length=128)] = ""):
    with _db(request).session() as db:
        query = select(User).where(*active_users(actor.tenant_id), User.id != actor.user_id)
        if term := q.strip():
            query = query.where(or_(User.display_name.icontains(term, autoescape=True), User.username.icontains(term, autoescape=True)))
        rows = departments(db, actor.tenant_id)
        return {"items": [user_view(user, rows) for user in db.scalars(query.order_by(User.display_name, User.id).limit(50))]}


@router.post("/direct")
def start_direct(payload: UserInput, request: Request, actor: Actor):
    if payload.user_id == actor.user_id:
        raise HTTPException(422, "不能与自己建立私聊")
    with _db(request).session() as db, db.begin():
        peer = get_user(db, actor, payload.user_id)
        id_ = direct_id(actor.tenant_id, actor.user_id, peer.id)
        first, second = sorted((actor.user_id, peer.id))
        insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
        result = db.execute(insert(DirectConversation).values(id=id_, tenant_id=actor.tenant_id, user_a=first, user_b=second)
                            .on_conflict_do_nothing(index_elements=["id"]))
        if result.rowcount:
            publish(db, actor.tenant_id, "conversations", users=(first, second))
        return {"id": "direct:" + id_}


@router.get("/conversations/{conversation_id}/members")
def members(conversation_id: str, request: Request, actor: Actor):
    with _db(request).session() as db:
        group = require_conversation(db, actor, conversation_id)
        if not isinstance(group, Department):
            raise HTTPException(422, "仅部门群支持群成员管理")
        rows = departments(db, actor.tenant_id)
        items = [{**user_view(user, rows), "temporary": guest, "owner": user.id == group.manager_user_id}
                 for user, guest in group_members(db, actor, group)]
        items.sort(key=lambda user: (not user["owner"], user["display_name"]))
        return {"items": items, "can_manage": actor.user_id == group.manager_user_id}


@router.post("/conversations/{conversation_id}/members", status_code=204)
def add_member(conversation_id: str, payload: UserInput, request: Request, actor: Actor):
    with _db(request).session() as db, db.begin():
        lock_memberships(db, actor.tenant_id)
        group = require_conversation(db, actor, conversation_id, lock=True)
        if not isinstance(group, Department) or group.manager_user_id != actor.user_id:
            raise HTTPException(403, "只有群主可添加临时成员")
        user = get_user(db, actor, payload.user_id)
        if any(member.id == user.id for member, _ in group_members(db, actor, group)):
            return
        db.add(DepartmentGuest(department_id=group.id, user_id=user.id, tenant_id=actor.tenant_id))
        sync_memberships(db, actor.tenant_id, [user.id])
        publish(db, actor.tenant_id, "membership", conversation_id=conversation_id, users=(user.id,))


@router.delete("/conversations/{conversation_id}/members/{user_id}", status_code=204)
def remove_member(conversation_id: str, user_id: str, request: Request, actor: Actor):
    with _db(request).session() as db, db.begin():
        lock_memberships(db, actor.tenant_id)
        group = require_conversation(db, actor, conversation_id, lock=True)
        if not isinstance(group, Department) or group.manager_user_id != actor.user_id:
            raise HTTPException(403, "只有群主可移除临时成员")
        guest = db.get(DepartmentGuest, (group.id, user_id))
        if guest is None or guest.tenant_id != actor.tenant_id:
            raise HTTPException(422, "只能移除临时成员")
        db.delete(guest)
        sync_memberships(db, actor.tenant_id, [user_id])
        publish(db, actor.tenant_id, "membership", conversation_id=conversation_id, users=(user_id,))


@router.get("/conversations/{conversation_id}/messages")
def messages(conversation_id: str, request: Request, actor: Actor, before: int | None = Query(default=None, ge=1),
             limit: int = Query(default=20, ge=1, le=100)):
    with _db(request).session() as db:
        require_conversation(db, actor, conversation_id)
        stmt = select(Message).where(*message_scope(db, actor, conversation_id))
        if before is not None:
            stmt = stmt.where(Message.id < before)
        rows = db.scalars(stmt.order_by(Message.id.desc()).limit(limit + 1)).all()
        items = rows[:limit]
        return {"items": message_views(db, actor, conversation_id, items[::-1]),
                "before": items[-1].id if len(rows) > limit else None}


def cleanup_object(request, key):
    if key:
        try:
            store = request.app.state.store
            store._client.remove_object(store.bucket, key)
        except Exception:
            # Retain the original database or storage failure.
            pass


@router.post("/conversations/{conversation_id}/messages", status_code=201)
def send_message(conversation_id: str, payload: SendInput, request: Request, actor: Actor):
    text = payload.text.strip()
    if not text and payload.share is None:
        raise HTTPException(422, "请输入消息或选择分享资源")
    if payload.reply_task_id or payload.reply_to:
        if not payload.reply_task_id or not payload.reply_to or len(payload.agent_ids) != 1 or payload.share:
            raise HTTPException(422, "请指定唯一的待答复问题和智能体")
    key = None
    try:
        with _db(request).session() as db, db.begin():
            lock_account(db, actor)
            conversation = require_conversation(db, actor, conversation_id)
            if isinstance(conversation, DirectConversation):
                get_user(db, actor, conversation.user_b if conversation.user_a == actor.user_id else conversation.user_a)
            existing = db.scalar(select(Message).where(Message.tenant_id == actor.tenant_id,
                Message.sender_id == actor.user_id, Message.client_id == str(payload.client_id)))
            if existing is not None:
                if existing.conversation_id != conversation_id:
                    raise HTTPException(409, "消息请求标识已使用")
                return message_view(existing)
            row = Message(tenant_id=actor.tenant_id, conversation_id=conversation_id, sender_id=actor.user_id,
                          sender_name=actor.display_name, client_id=str(payload.client_id), text=text)
            db.add(row)
            db.flush()
            if payload.share:
                key = prepare_share(db, request, actor, row, payload.share)
            # Do not hold the group lock during a large object copy; recheck membership before commit.
            require_conversation(db, actor, conversation_id, lock=True)
            if payload.agent_ids:
                from .group_agents import enqueue
                enqueue(db, actor, row, payload.agent_ids, payload.model_dump(mode="json", exclude_none=True, include={
                    "browser_client_id", "local_file_client_id", "data_client_id", "custom_client_id", "private_data_catalog"}),
                    token_digest(token_from_request(request)), reply_task_id=payload.reply_task_id, reply_to=payload.reply_to)
            publish(db, actor.tenant_id, "message", conversation_id=conversation_id, message_id=row.id)
            return message_view(row)
    except Exception:
        cleanup_object(request, key)
        raise


@router.post("/conversations/{conversation_id}/read", status_code=204)
def mark_read(conversation_id: str, payload: ReadInput, request: Request, actor: Actor):
    with _db(request).session() as db, db.begin():
        lock_account(db, actor)
        require_conversation(db, actor, conversation_id)
        last = db.scalar(select(func.max(Message.id)).where(*message_scope(db, actor, conversation_id))) or 0
        id_ = min(last, payload.message_id)
        row = db.get(ConversationRead, (actor.tenant_id, actor.user_id, conversation_id))
        if row is None:
            db.add(ConversationRead(tenant_id=actor.tenant_id, user_id=actor.user_id, conversation_id=conversation_id, last_read=id_))
            publish(db, actor.tenant_id, "read", users=(actor.user_id,))
        elif id_ > row.last_read:
            row.last_read = id_
            publish(db, actor.tenant_id, "read", users=(actor.user_id,))


@router.get("/share-options")
def share_options(request: Request, actor: Actor, kind: ResourceKind, q: Annotated[str, Query(max_length=255)] = ""):
    if not q.strip():
        return {"items": []}
    with _db(request).session() as db:
        return {"items": options(db, actor, kind, q.strip())}


@router.get("/messages/{message_id}/file")
def shared_file(message_id: int, request: Request, actor: Actor):
    from app.personal_files.downloads import download_object
    with _db(request).session() as db:
        row = db.scalar(select(Message).where(Message.id == message_id, Message.tenant_id == actor.tenant_id))
        if row is None or row.share_kind != "file":
            raise HTTPException(404, "分享文件不存在")
        require_message_access(db, actor, row)
        snapshot = db.get(ShareSnapshot, row.id)
        if snapshot is None or not snapshot.data.get("key"):
            raise HTTPException(404, "分享文件不存在")
        data = snapshot.data
        return download_object(request.app.state.store, data["key"], data["size"], data["name"])


@router.post("/messages/{message_id}/save")
def save_message_share(message_id: int, payload: SaveInput, request: Request, actor: Actor):
    key = None
    try:
        with _db(request).session() as db, db.begin():
            lock_account(db, actor)
            row = db.scalar(select(Message).where(Message.id == message_id, Message.tenant_id == actor.tenant_id))
            if row is None or row.share_kind is None:
                raise HTTPException(404, "分享资源不存在")
            require_message_access(db, actor, row)
            if row.sender_id == actor.user_id:
                raise HTTPException(422, "此资源由你分享")
            result, key = save_resource(db, request, actor, row, payload.folder_id, payload.new_folder,
                                        str(payload.request_id) if payload.request_id else None)
            require_message_access(db, actor, row, lock=True)
            return result
    except Exception:
        cleanup_object(request, key)
        raise
