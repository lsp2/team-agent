from fastapi import HTTPException
from sqlalchemy import select


def reject_member_change(session, row) -> None:
    from . import Team

    definitions = session.scalars(select(Team.definition).where(Team.tenant_id == row.tenant_id))
    if any(row.id in definition["members"] for definition in definitions):
        raise HTTPException(409, "请先从相关专家团移除此智能体")
