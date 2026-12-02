from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import User


def usernames_by_id(session: Session, tenant_id: str, user_ids: Iterable[str]) -> dict[str, str]:
    """Resolve the creators of resources already authorized for the current tenant."""
    ids = set(user_ids)
    if not ids:
        return {}
    return dict(session.execute(select(User.id, User.username).where(
        User.tenant_id == tenant_id, User.id.in_(ids),
    )).tuples().all())
