"""Snapshot resources at share time and create recipient-owned copies on save."""
from uuid import uuid4

from fastapi import HTTPException
from minio.commonconfig import CopySource
from sqlalchemy import insert, literal, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.agents_domain.models import AgentRecord
from app.agents_domain.routes import _bound_model
from app.identity.audit import record
from app.identity.http import principal_for_account
from app.knowledge.models import Library, LibraryGrant
from app.knowledge.routes import access
from app.sharing import protect_pending_request
from app.personal_files.entries import Entry, create_entry, lock_tree, read_file_references, visible
from app.skills_domain.bindings import copy_skill, sync_agent_skill_bindings
from app.skills_domain.models import SkillBinding, SkillFile, SkillRecord
from app.uploads.service import PERSONAL_UPLOAD_PREFIX, UPLOAD_TTL, Upload, now, object_storage_errors
from .models import ShareSave, ShareSaveRequest, ShareSnapshot, SharedSkill, SharedSkillFile


def require_permission(actor, permission):
    if not actor.allows(permission):
        raise HTTPException(403, "当前账号无权进行此操作")


def personal_skill_scope(actor):
    return (SkillRecord.tenant_id == actor.tenant_id, SkillRecord.owner_id == actor.user_id,
            SkillRecord.visibility == "private", SkillRecord.source != "builtin",
            SkillRecord.copied_from.is_(None), SkillRecord.shared_from.is_(None))


def personal_agent_scope(actor):
    return (AgentRecord.tenant_id == actor.tenant_id, AgentRecord.owner_id == actor.user_id,
            AgentRecord.visibility == "private", AgentRecord.status == "published")


def options(db, actor, kind, query):
    if kind == "agent":
        require_permission(actor, "agents.read")
        stmt = select(AgentRecord).where(*personal_agent_scope(actor))
        if query:
            stmt = stmt.where(AgentRecord.name.icontains(query, autoescape=True))
        return [{"id": row.id, "name": row.name, "description": row.description,
                 "knowledge_count": len(row.capabilities.get("knowledge_bases", []))}
                for row in db.scalars(stmt.order_by(AgentRecord.updated_at.desc()).limit(50))]
    if kind == "skill":
        require_permission(actor, "agents.read")
        stmt = select(SkillRecord).where(*personal_skill_scope(actor))
        if query:
            stmt = stmt.where(SkillRecord.name.icontains(query, autoescape=True))
        return [{"id": row.id, "name": row.name, "description": row.description}
                for row in db.scalars(stmt.order_by(SkillRecord.updated_at.desc()).limit(50))]
    require_permission(actor, "uploads.read")
    stmt = select(Entry, Upload).join(Upload, Upload.id == Entry.upload_id).where(
        *visible(actor), Upload.tenant_id == actor.tenant_id, Upload.user_id == actor.user_id, Upload.status == "completed")
    if query:
        stmt = stmt.where(Entry.name.icontains(query, autoescape=True))
    return [{"id": entry.id, "name": entry.name, "size": upload.size, "content_type": upload.content_type}
            for entry, upload in db.execute(stmt.order_by(Entry.updated_at.desc()).limit(50))]


def snapshot_skill(db, message_id, skill, kind="copy"):
    row = SharedSkill(id=uuid4().hex, message_id=message_id, source_id=skill.id, kind=kind,
                      name=skill.name, description=skill.description, content=skill.content if kind == "copy" else None,
                      source_url=skill.source_url if kind == "copy" else None)
    db.add(row)
    db.flush()
    if kind == "copy":
        db.execute(insert(SharedSkillFile).from_select(
            ["skill_id", "path", "size", "data"],
            select(literal(row.id), SkillFile.path, SkillFile.size, SkillFile.data).where(SkillFile.skill_id == skill.id),
        ))
    return row


def copy_object(store, source, target):
    if not store.available:
        raise HTTPException(503, "文件服务暂时不可用")
    try:
        with object_storage_errors():
            result = store._client.copy_object(store.bucket, target, CopySource(store.bucket, source))
        return result.etag
    except Exception:
        try:
            store._client.remove_object(store.bucket, target)
        except Exception:
            pass
        raise


def may_grant_library(db, library, principal):
    if principal is None or not principal.allows("knowledge.write"):
        return False
    if library.visibility == "private" and not principal.allows("knowledge.share"):
        return False
    try:
        access(db, library, principal, "manage")
        return True
    except HTTPException:
        return False


def validate_share_libraries(db, actor, agent, confirmed):
    ids = set(agent.capabilities.get("knowledge_bases", ()))
    if not ids:
        return
    if not confirmed:
        raise HTTPException(422, "请确认随智能体分享绑定知识库的读取权限")
    rows = {row.id: row for row in db.scalars(select(Library).where(
        Library.tenant_id == actor.tenant_id, Library.id.in_(ids)))}
    if set(rows) != ids:
        raise HTTPException(409, "绑定的部分知识库已不存在")
    for library in rows.values():
        if library.visibility != "tenant" and not may_grant_library(db, library, actor):
            raise HTTPException(403, f"没有知识库「{library.name}」的授权权限，请联系知识库管理员")


def grant_read(db, request, library, subject_type, subject_id, grantor, message_id):
    if subject_type == "user" and library.created_by == subject_id:
        return
    insert_for = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    result = db.execute(insert_for(LibraryGrant).values(
        library_id=library.id, subject_type=subject_type, subject_id=subject_id, permission="read",
        expires_at=None, created_by=grantor.user_id,
    ).on_conflict_do_update(
        index_elements=["library_id", "subject_type", "subject_id"],
        set_={"permission": "read", "expires_at": None, "created_by": grantor.user_id},
        where=or_(LibraryGrant.permission.not_in(("read", "write", "manage")), LibraryGrant.expires_at <= now()),
    ))
    if result.rowcount:
        record(db, request, action="knowledge.grant", kind="变更", target_type="knowledge",
               target_id=library.id, target_name=library.name, changes={"subject_type": subject_type,
               "subject_id": subject_id, "permission": "read", "via_message": message_id,
               "authorized_by": grantor.user_id})


def save_knowledge_bindings(db, request, actor, message, agent_id, ids, confirmed):
    if not actor.allows("knowledge.read") or not ids:
        return []
    try:
        sender = principal_for_account(db, actor.tenant_id, message.sender_id)
    except HTTPException:
        sender = None
    libraries = db.scalars(select(Library).where(Library.tenant_id == actor.tenant_id,
        Library.id.in_(ids)).order_by(Library.id).with_for_update()).all()
    allowed = set()
    for library in libraries:
        if library.visibility == "tenant":
            # Tenant visibility already allows the new user and agent to read.
            allowed.add(library.id)
            continue
        if library.created_by == actor.user_id:
            allowed.add(library.id)
            continue
        # Old messages did not explicitly authorize transferring knowledge permissions.
        if not confirmed or not may_grant_library(db, library, sender):
            continue
        try:
            protect_pending_request(db, sender, "knowledge", library.id)
        except HTTPException:
            continue
        if library.visibility == "private":
            library.visibility = "shared"
            record(db, request, action="knowledge.update", kind="变更", target_type="knowledge",
                   target_id=library.id, target_name=library.name, changes={"visibility": {"from": "private", "to": "shared"},
                   "via_message": message.id, "authorized_by": sender.user_id})
        grant_read(db, request, library, "user", actor.user_id, sender, message.id)
        grant_read(db, request, library, "agent", agent_id, sender, message.id)
        allowed.add(library.id)
    return [id_ for id_ in dict.fromkeys(ids) if id_ in allowed]



def prepare_share(db, request, actor, message, share):
    kind, resource_id = share.kind, share.resource_id
    message.share_kind = kind
    if kind == "skill":
        require_permission(actor, "agents.read")
        row = db.scalar(select(SkillRecord).where(SkillRecord.id == resource_id, *personal_skill_scope(actor)).with_for_update())
        if row is None:
            raise HTTPException(403, "仅可分享自己创建的个人技能；来自分享或 SkillHub 的技能不能再次分享")
        skill = snapshot_skill(db, message.id, row)
        message.share_name, message.share_description = row.name, row.description
        db.add(ShareSnapshot(message_id=message.id, data={"skill_id": skill.id}))
        return None
    if kind == "agent":
        require_permission(actor, "agents.read")
        row = db.scalar(select(AgentRecord).where(AgentRecord.id == resource_id, *personal_agent_scope(actor)).with_for_update())
        if row is None:
            raise HTTPException(404, "个人智能体不存在")
        if row.model_secret or not row.model.get("provider_id"):
            raise HTTPException(422, "请先为智能体配置平台模型供应商，个人模型密钥不能随配置分享")
        validate_share_libraries(db, actor, row, share.confirm_knowledge)
        bound = db.scalars(select(SkillRecord).join(SkillBinding, SkillBinding.skill_id == SkillRecord.id).where(
            SkillRecord.tenant_id == actor.tenant_id, SkillBinding.tenant_id == actor.tenant_id,
            SkillBinding.agent_id == row.id, SkillBinding.enabled.is_(True),
        ).order_by(SkillRecord.id).with_for_update(of=SkillRecord)).all()
        skill_ids = []
        for skill in bound:
            if skill.source == "builtin":
                target = snapshot_skill(db, message.id, skill, "builtin")
            elif skill.visibility == "team" or skill.from_skillhub:
                source = db.get(SkillRecord, skill.copied_from) if skill.from_skillhub else skill
                if not source or source.tenant_id != actor.tenant_id or source.visibility != "team":
                    raise HTTPException(422, "智能体的 SkillHub 技能已不可用")
                target = snapshot_skill(db, message.id, source, "team")
            elif skill.owner_id == actor.user_id and skill.visibility == "private" and not skill.shared_from:
                target = snapshot_skill(db, message.id, skill)
            else:
                raise HTTPException(422, "智能体包含不可再次分享的技能，请先解除绑定")
            skill_ids.append(target.id)
        data = {key: getattr(row, key) for key in ("name", "description", "runtime", "tags", "model", "capabilities", "profiles")}
        data["skill_ids"] = skill_ids
        data["knowledge_confirmed"] = share.confirm_knowledge
        message.share_name, message.share_description = row.name, row.description
        db.add(ShareSnapshot(message_id=message.id, data=data))
        return None
    file = read_file_references(db, actor, [resource_id])[0]
    key = "message-shares/" + uuid4().hex
    message.share_name, message.share_size = file["name"], file["size"]
    message.share_content_type = file["content_type"]
    db.add(ShareSnapshot(message_id=message.id, data={"key": key, "name": file["name"],
                                                     "size": file["size"], "content_type": file["content_type"]}))
    copy_object(request.app.state.store, file["key"], key)
    return key


def save_skill(db, actor, snapshot):
    if snapshot.kind in ("team", "builtin"):
        source = db.scalar(select(SkillRecord).where(SkillRecord.id == snapshot.source_id,
            SkillRecord.tenant_id == actor.tenant_id).with_for_update())
        if source is None or (snapshot.kind == "team" and source.visibility != "team"):
            raise HTTPException(409, "引用的共享技能已不可用")
        return source if snapshot.kind == "builtin" else copy_skill(db, source, actor.user_id, "private")
    existing = db.scalar(select(SkillRecord).where(SkillRecord.tenant_id == actor.tenant_id,
        SkillRecord.owner_id == actor.user_id, SkillRecord.visibility == "private", SkillRecord.shared_from == snapshot.id))
    if existing is not None:
        return existing
    row = SkillRecord(id=uuid4().hex, tenant_id=actor.tenant_id, owner_id=actor.user_id, name=snapshot.name,
                      description=snapshot.description, content=snapshot.content, source="tenant",
                      source_url=snapshot.source_url, visibility="private", shared_from=snapshot.id)
    db.add(row)
    db.flush()
    db.execute(insert(SkillFile).from_select(["skill_id", "path", "size", "data"],
        select(literal(row.id), SharedSkillFile.path, SharedSkillFile.size, SharedSkillFile.data)
        .where(SharedSkillFile.skill_id == snapshot.id)))
    return row


def remember_save(db, actor, message, result_id, request_id):
    existing = db.get(ShareSave, (message.id, actor.user_id))
    if existing is None:
        db.add(ShareSave(message_id=message.id, user_id=actor.user_id, result_id=result_id))
    else:
        existing.result_id = result_id
    if request_id:
        db.add(ShareSaveRequest(message_id=message.id, user_id=actor.user_id, request_id=request_id, result_id=result_id))


def save_resource(db, request, actor, message, folder_id, new_folder, request_id=None):
    snapshot = db.get(ShareSnapshot, message.id)
    if snapshot is None or message.share_kind is None:
        raise HTTPException(404, "消息没有可保存资源")
    existing = (db.get(ShareSaveRequest, (message.id, actor.user_id, request_id)) if request_id
                else db.get(ShareSave, (message.id, actor.user_id)))
    if existing is not None:
        return {"id": existing.result_id, "already_saved": True}, None
    data = snapshot.data
    kind = message.share_kind
    if kind in ("agent", "skill"):
        require_permission(actor, "agents.read")
        require_permission(actor, "agents.write")
        skills = {row.id: row for row in db.scalars(select(SharedSkill).where(SharedSkill.message_id == message.id))}
        if kind == "skill":
            row = save_skill(db, actor, skills[data["skill_id"]])
            result_id, skipped = row.id, []
        else:
            skill_ids = [save_skill(db, actor, skills[id_]).id for id_ in data["skill_ids"]]
            capabilities = dict(data["capabilities"])
            requested_kb = capabilities.get("knowledge_bases", [])
            agent_id = uuid4().hex
            allowed = save_knowledge_bindings(db, request, actor, message, agent_id, requested_kb,
                                              data.get("knowledge_confirmed", False))
            skipped = [id_ for id_ in requested_kb if id_ not in allowed]
            capabilities["knowledge_bases"] = allowed
            capabilities["skills"] = list(dict.fromkeys(skill_ids))
            model = _bound_model(db, actor.tenant_id, data["model"])
            row = AgentRecord(id=agent_id, tenant_id=actor.tenant_id, owner_id=actor.user_id,
                name=data["name"], description=data["description"], runtime=data["runtime"], tags=data["tags"],
                model=model, capabilities=capabilities, profiles=data["profiles"], status="published", visibility="private")
            db.add(row)
            db.flush()
            sync_agent_skill_bindings(db, row, set(skill_ids))
            result_id = row.id
        remember_save(db, actor, message, result_id, request_id)
        return {"id": result_id, "skipped_knowledge_bases": len(skipped)}, None
    require_permission(actor, "uploads.read")
    require_permission(actor, "uploads.write")
    lock_tree(db, actor)
    if new_folder:
        folder = create_entry(db, actor, folder_id or "", new_folder)
        folder_id = folder.id
    upload_id = uuid4()
    key = PERSONAL_UPLOAD_PREFIX + str(upload_id)
    upload = Upload(id=upload_id, request_id=upload_id, tenant_id=actor.tenant_id, user_id=actor.user_id,
                    name=data["name"], size=data["size"], content_type=data["content_type"], status="completed",
                    object_key=key, expires_at=now() + UPLOAD_TTL)
    db.add(upload)
    db.flush()
    entry = create_entry(db, actor, folder_id or "", data["name"], upload_id=upload_id, unique=True)
    upload.etag = copy_object(request.app.state.store, data["key"], key)
    remember_save(db, actor, message, entry.id, request_id)
    return {"id": entry.id, "name": entry.name}, key
