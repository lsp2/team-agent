from hashlib import sha256

from fastapi import HTTPException
from sqlalchemy import or_, select

from app.identity.models import Department, User
from .models import DepartmentGuest, DirectConversation


def active_users(tenant_id):
    return (User.tenant_id == tenant_id, User.enabled.is_(True), User.deleted_at.is_(None))


def get_user(db, actor, user_id):
    user = db.scalar(select(User).where(User.id == user_id, *active_users(actor.tenant_id)))
    if user is None:
        raise HTTPException(404, "用户不存在或已停用")
    return user


def departments(db, tenant_id):
    return {row.id: row for row in db.scalars(select(Department).where(Department.tenant_id == tenant_id))}


def ancestors(rows, department_id):
    result = set()
    while department_id and department_id in rows and department_id not in result:
        result.add(department_id)
        department_id = rows[department_id].parent_id
    return result


def department_path(rows, id_):
    names = []
    seen = set()
    while id_ and id_ in rows and id_ not in seen:
        seen.add(id_)
        names.append(rows[id_].name)
        id_ = rows[id_].parent_id
    return "-".join(reversed(names))


def group_access(db, actor, rows=None):
    user = get_user(db, actor, actor.user_id)
    rows = rows if rows is not None else departments(db, actor.tenant_id)
    ids = ancestors(rows, user.department_id)
    ids.update(dept.id for dept in rows.values() if dept.manager_user_id == actor.user_id)
    ids.update(db.scalars(select(DepartmentGuest.department_id).where(
        DepartmentGuest.tenant_id == actor.tenant_id, DepartmentGuest.user_id == actor.user_id,
    )))
    return ids.intersection(rows)


def group_members(db, actor, department):
    rows = departments(db, actor.tenant_id)
    descendants = {id_ for id_ in rows if department.id in ancestors(rows, id_)}
    guests = set(db.scalars(select(DepartmentGuest.user_id).where(
        DepartmentGuest.tenant_id == actor.tenant_id, DepartmentGuest.department_id == department.id,
    )))
    users = db.scalars(select(User).where(*active_users(actor.tenant_id),
        or_(User.department_id.in_(descendants), User.id == department.manager_user_id, User.id.in_(guests)),
    ).order_by(User.display_name, User.id)).all()
    return [(user, user.id in guests and user.department_id not in descendants and user.id != department.manager_user_id)
            for user in users]


def direct_id(tenant_id, first, second):
    pair = sorted((first, second))
    return sha256((tenant_id + ":" + ":".join(pair)).encode()).hexdigest()


def require_conversation(db, actor, conversation_id, *, lock=False):
    kind, sep, id_ = conversation_id.partition(":")
    if kind == "group" and sep:
        query = select(Department).where(Department.id == id_, Department.tenant_id == actor.tenant_id)
        row = db.scalar(query.with_for_update() if lock else query)
        if row is not None and id_ in group_access(db, actor):
            return row
    elif kind == "direct" and sep:
        row = db.scalar(select(DirectConversation).where(DirectConversation.id == id_,
            DirectConversation.tenant_id == actor.tenant_id,
            or_(DirectConversation.user_a == actor.user_id, DirectConversation.user_b == actor.user_id)))
        if row is not None:
            return row
    raise HTTPException(404, "会话不存在或无权访问")


def user_view(user, rows):
    return {"id": user.id, "username": user.username, "display_name": user.display_name,
            "department_name": department_path(rows, user.department_id)}
