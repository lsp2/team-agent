from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import and_, delete, func, insert, literal, or_, select

from .builtins import connector_skill_id
from .models import SkillBinding, SkillFile, SkillRecord, now


def lock_selectable_skill_ids(session, principal, references):
    if not references:
        return set()
    return set(session.scalars(select(SkillRecord.id).where(
        SkillRecord.id.in_(references),
        SkillRecord.id != connector_skill_id(principal.tenant_id),
        SkillRecord.tenant_id == principal.tenant_id,
        or_(SkillRecord.owner_id == principal.user_id, SkillRecord.visibility == "team", SkillRecord.source == "builtin"),
    ).order_by(SkillRecord.id).with_for_update()))


def hub_conflict(session, skill, owner_id):
    """返回与个人技能同名的平台技能，同一来源的副本优先。"""
    same_copy = and_(SkillRecord.owner_id == owner_id, SkillRecord.copied_from == skill.id)
    return session.scalar(select(SkillRecord).where(
        SkillRecord.tenant_id == skill.tenant_id, SkillRecord.visibility == "team",
        or_(same_copy, func.lower(func.trim(SkillRecord.name)) == func.lower(func.trim(skill.name))),
    ).order_by(same_copy.desc().nulls_last(), SkillRecord.id).limit(1))


def check_hub_publish(session, skill, owner_id):
    if skill.from_skillhub or skill.shared_from:
        raise HTTPException(422, "来自 SkillHub 或分享的技能不能再次共享")
    if skill.source == "builtin" or skill.visibility != "private":
        raise HTTPException(422, "仅可共享个人库中的非内置技能")
    return hub_conflict(session, skill, owner_id)


def copy_package_files(session, source_id, target_id):
    session.execute(delete(SkillFile).where(SkillFile.skill_id == target_id))
    session.execute(insert(SkillFile).from_select(
        ["skill_id", "path", "size", "data"],
        select(literal(target_id), SkillFile.path, SkillFile.size, SkillFile.data)
        .where(SkillFile.skill_id == source_id),
    ))


def copy_skill(session, skill, owner_id, visibility, *, request=None, overwrite=False):
    if visibility == "team":
        existing = check_hub_publish(session, skill, owner_id)
    else:
        existing = session.scalar(select(SkillRecord).where(
            SkillRecord.tenant_id == skill.tenant_id, SkillRecord.owner_id == owner_id,
            SkillRecord.visibility == visibility, SkillRecord.copied_from == skill.id,
        ).order_by(SkillRecord.id).limit(1))
    if existing is not None:
        if visibility == "team" and existing.owner_id != owner_id:
            raise HTTPException(409, f"当前绑定的个人技能「{skill.name}」存在和 SkillHub 的同名技能，无法共享")
        if visibility == "team" and existing.copied_from != skill.id and not overwrite:
            raise HTTPException(409, f"SkillHub 已有你发布的同名技能「{existing.name}」，确认后将用个人版本覆盖")
        if overwrite:
            existing.name, existing.description = skill.name, skill.description
            existing.content, existing.source_url = skill.content, skill.source_url
            existing.copied_from = skill.id
            existing.created_at = existing.updated_at = now()
            copy_package_files(session, skill.id, existing.id)
            if request is not None:
                from app.identity.audit import record

                record(session, request, action="skill.publish", kind="变更", target_type="skill",
                       target_id=existing.id, target_name=existing.name,
                       changes={"copied_from": skill.id, "overwritten": True})
        return existing
    copy = SkillRecord(id=uuid4().hex, tenant_id=skill.tenant_id, owner_id=owner_id,
                       name=skill.name, description=skill.description, content=skill.content,
                       source="tenant", source_url=skill.source_url, visibility=visibility,
                       copied_from=skill.id)
    session.add(copy)
    session.flush()
    copy_package_files(session, skill.id, copy.id)
    if request is not None:
        from app.identity.audit import record

        record(session, request, action="skill.publish" if visibility == "team" else "skill.add_personal",
               kind="新增", target_type="skill", target_id=copy.id, target_name=copy.name,
               changes={"copied_from": skill.id, "visibility": visibility, "owner_id": owner_id})
    return copy


def team_skill_ids(session, tenant_id, owner_id, references, *, publish, request=None):
    reserved_id = connector_skill_id(tenant_id)
    references = [ref for ref in references if ref != reserved_id]
    if not references:
        return []
    rows = {row.id: row for row in session.scalars(select(SkillRecord).where(
        SkillRecord.tenant_id == tenant_id, SkillRecord.id.in_(references),
        or_(SkillRecord.visibility == "team", SkillRecord.owner_id == owner_id, SkillRecord.source == "builtin"),
    ).order_by(SkillRecord.id).with_for_update())}
    if rows.keys() != set(references):
        raise HTTPException(422, "平台版包含当前无法共享的技能")
    hub_sources = {skill.copied_from for skill in rows.values() if skill.from_skillhub}
    if hub_sources:
        available = set(session.scalars(select(SkillRecord.id).where(
            SkillRecord.tenant_id == tenant_id, SkillRecord.visibility == "team", SkillRecord.id.in_(hub_sources),
        )))
        if available != hub_sources:
            raise HTTPException(422, "平台版绑定的部分技能已从 SkillHub 移除，请替换后再发布")

    result = []
    pending_names = set()
    for skill_id in dict.fromkeys(references):
        skill = rows[skill_id]
        if skill.from_skillhub:
            result.append(skill.copied_from if publish else skill.id)
        elif skill.visibility == "team" or skill.source == "builtin":
            result.append(skill.id)
        elif publish:
            result.append(copy_skill(session, skill, owner_id, "team", request=request).id)
        else:
            if check_hub_publish(session, skill, owner_id) is None:
                name = skill.name.strip().lower()
                if name in pending_names:
                    raise HTTPException(409, f"平台版包含多个同名技能「{skill.name}」，请选择其中一个")
                pending_names.add(name)
            result.append(skill.id)
    return list(dict.fromkeys(result))


def sync_agent_skill_bindings(session, agent, skill_ids):
    existing = {binding.skill_id: binding for binding in session.scalars(select(SkillBinding).where(
        SkillBinding.tenant_id == agent.tenant_id, SkillBinding.agent_id == agent.id,
    ))}
    for skill_id, binding in existing.items():
        if skill_id in skill_ids and not binding.enabled:
            binding.enabled = True
            binding.updated_at = now()
        elif skill_id not in skill_ids and binding.enabled:
            session.delete(binding)
    for skill_id in skill_ids - existing.keys():
        session.add(SkillBinding(tenant_id=agent.tenant_id, agent_id=agent.id, skill_id=skill_id))
