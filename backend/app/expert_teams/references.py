from fastapi import HTTPException
from sqlalchemy import and_, or_, select
from sqlalchemy.dialects.postgresql import JSONB

from app.identity.creator_names import usernames_by_id


def reject_member_change(session, row, principal=None) -> None:
    from . import Team, _accessible

    teams = select(Team.definition, Team.owner_id).where(Team.tenant_id == row.tenant_id)
    if principal is not None:
        can_identify_owner = principal.allows("identity.manage")
        teams = teams.add_columns(or_(can_identify_owner, and_(*_accessible(principal))).label("visible"))
    if session.bind.dialect.name == "postgresql":
        teams = teams.where(Team.definition["members"].cast(JSONB).contains([row.id]))
    matches = [result for result in session.execute(teams) if row.id in result[0]["members"]]
    if not matches:
        return

    visible = sorted((result[0]["name"], result.owner_id) for result in matches
                     if principal is not None and result.visible)
    if not visible:
        raise HTTPException(409, "此智能体仍被专家团引用。请由对应专家团的管理者先移除成员并保存。")
    creators = usernames_by_id(session, row.tenant_id, (owner_id for _, owner_id in visible[:3]))
    labels = [f"「{name}」" + (f"（创建者：{creators[owner_id]}）" if owner_id in creators else "")
              for name, owner_id in visible[:3]]
    names = "、".join(labels)
    if len(visible) > 3:
        names += f"等 {len(visible)} 个专家团"
    raise HTTPException(409, f"此智能体仍被专家团 {names} 使用。请先在专家团配置中移除此成员并保存。")
