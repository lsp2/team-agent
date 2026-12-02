from sqlalchemy import or_, select

from .models import SkillBinding, SkillRecord, now


def lock_selectable_skill_ids(session, principal, references):
    if not references:
        return set()
    return set(session.scalars(select(SkillRecord.id).where(
        SkillRecord.id.in_(references),
        SkillRecord.tenant_id == principal.tenant_id,
        or_(SkillRecord.owner_id == principal.user_id, SkillRecord.visibility == "team"),
    ).order_by(SkillRecord.id).with_for_update()))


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
