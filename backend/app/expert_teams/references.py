from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import JSONB


def reject_member_change(session, row) -> None:
    from . import Team

    teams = select(Team.definition).where(Team.tenant_id == row.tenant_id)
    if session.bind.dialect.name == "postgresql":
        referenced = session.scalar(teams.with_only_columns(Team.id).where(
            Team.definition["members"].cast(JSONB).contains([row.id]),
        ).limit(1)) is not None
    else:
        referenced = any(row.id in definition["members"] for definition in session.scalars(teams))
    if referenced:
        raise HTTPException(409, "请先从相关专家团移除此智能体")
