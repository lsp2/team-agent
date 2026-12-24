from sqlalchemy import and_, or_, select

from .models import Library, LibraryGrant, now


def selectable_libraries(tenant_id, owner_id, visibility, agent_id=""):
    agent_grant = select(LibraryGrant.library_id).where(
        LibraryGrant.library_id == Library.id,
        LibraryGrant.subject_type == "agent",
        LibraryGrant.subject_id == agent_id,
    )
    active_agent = agent_grant.where(
        LibraryGrant.permission.in_(("read", "write", "manage")),
        or_(LibraryGrant.expires_at.is_(None), LibraryGrant.expires_at > now()),
    ).exists()
    owned = Library.created_by == owner_id
    shared = active_agent
    if visibility != "group":
        shared = or_(active_agent, and_(owned, ~agent_grant.exists()))
    scopes = [Library.visibility == "tenant", and_(Library.visibility == "shared", shared)]
    if visibility in ("private", "private_template"):
        user_grant = select(LibraryGrant.library_id).where(
            LibraryGrant.library_id == Library.id,
            LibraryGrant.subject_type == "user",
            LibraryGrant.subject_id == owner_id,
            LibraryGrant.permission.in_(("read", "write", "manage")),
            or_(LibraryGrant.expires_at.is_(None), LibraryGrant.expires_at > now()),
        ).exists()
        scopes = [
            scopes[0], and_(scopes[1], or_(owned, user_grant)),
            and_(Library.visibility == "private", owned),
        ]
    return select(Library).where(
        Library.tenant_id == tenant_id, Library.status == "active", or_(*scopes),
    )


def prune_knowledge_bindings(db, capabilities, tenant_id, owner_id, visibility, agent_id=""):
    ids = capabilities.get("knowledge_bases", [])
    if not ids:
        return capabilities
    allowed = set(db.scalars(
        selectable_libraries(tenant_id, owner_id, visibility, agent_id)
        .with_only_columns(Library.id).where(Library.id.in_(ids))
    ))
    return {**capabilities, "knowledge_bases": [id_ for id_ in dict.fromkeys(ids) if id_ in allowed]}
