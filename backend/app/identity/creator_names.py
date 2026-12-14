from collections.abc import Iterable

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from .http import Principal
from .models import User


class UserIdentity(BaseModel):
    username: str
    display_name: str
    role: str | None


def identity_from_principal(principal: Principal) -> UserIdentity:
    return UserIdentity(username=principal.username, display_name=principal.display_name, role=principal.role)


def identities_by_id(session: Session, tenant_id: str, user_ids: Iterable[str]) -> dict[str, UserIdentity]:
    """Load labels only for users referenced by the tenant's authorized records."""
    ids = set(user_ids)
    if not ids:
        return {}
    rows = session.execute(select(User.id, User.username, User.display_name, User.role).where(
        User.tenant_id == tenant_id, User.id.in_(ids),
    ))
    return {user_id: UserIdentity(username=username, display_name=display_name, role=role)
            for user_id, username, display_name, role in rows}


def usernames_by_id(session: Session, tenant_id: str, user_ids: Iterable[str]) -> dict[str, str]:
    """Resolve the creators of resources already authorized for the current tenant."""
    ids = set(user_ids)
    if not ids:
        return {}
    return dict(session.execute(select(User.id, User.username).where(
        User.tenant_id == tenant_id, User.id.in_(ids),
    )).tuples().all())
