from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import or_, select

from .models import SkillBinding, SkillRecord, now


def lock_selectable_skill_ids(session, principal, references):
    if not references:
        return set()
    return set(session.scalars(select(SkillRecord.id).where(
        SkillRecord.id.in_(references),
        SkillRecord.tenant_id == principal.tenant_id,
        or_(SkillRecord.owner_id == principal.user_id, SkillRecord.visibility == "team", SkillRecord.source == "builtin"),
    ).order_by(SkillRecord.id).with_for_update()))


def copy_skill(session, skill, owner_id, visibility, *, request=None):
    if visibility == "team" and skill.from_skillhub:
        raise HTTPException(422, "从 SkillHub 添加的技能不能再次共享")
    existing = session.scalar(select(SkillRecord).where(
        SkillRecord.tenant_id == skill.tenant_id, SkillRecord.owner_id == owner_id,
        SkillRecord.visibility == visibility, SkillRecord.copied_from == skill.id,
    ).order_by(SkillRecord.id).limit(1))
    if existing is not None:
        return existing
    copy = SkillRecord(id=uuid4().hex, tenant_id=skill.tenant_id, owner_id=owner_id,
                       name=skill.name, description=skill.description, content=skill.content,
                       source="tenant", source_url=skill.source_url, visibility=visibility,
                       copied_from=skill.id)
    session.add(copy)
    session.flush()
    if request is not None:
        from app.identity.audit import record

        record(session, request, action="skill.publish" if visibility == "team" else "skill.add_personal",
               kind="新增", target_type="skill", target_id=copy.id, target_name=copy.name,
               changes={"copied_from": skill.id, "visibility": visibility, "owner_id": owner_id})
    return copy


def team_skill_ids(session, tenant_id, owner_id, references, *, publish, request=None):
    if not references:
        return []
    rows = {row.id: row for row in session.scalars(select(SkillRecord).where(
        SkillRecord.tenant_id == tenant_id, SkillRecord.id.in_(references),
        or_(SkillRecord.visibility == "team", SkillRecord.owner_id == owner_id, SkillRecord.source == "builtin"),
    ).order_by(SkillRecord.id).with_for_update())}
    if rows.keys() != set(references):
        raise HTTPException(422, "团队版包含当前无法共享的技能")
    hub_sources = {skill.copied_from for skill in rows.values() if skill.from_skillhub}
    if hub_sources:
        available = set(session.scalars(select(SkillRecord.id).where(
            SkillRecord.tenant_id == tenant_id, SkillRecord.visibility == "team", SkillRecord.id.in_(hub_sources),
        )))
        if available != hub_sources:
            raise HTTPException(422, "团队版绑定的部分技能已从 SkillHub 移除，请替换后再发布")

    result = []
    for skill_id in references:
        skill = rows[skill_id]
        if publish and skill.from_skillhub:
            result.append(skill.copied_from)
        elif publish and skill.visibility != "team" and skill.source != "builtin":
            result.append(copy_skill(session, skill, owner_id, "team", request=request).id)
        else:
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
