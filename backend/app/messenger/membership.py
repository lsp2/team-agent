"""Persist the beginning of each uninterrupted department-group membership."""
from collections import defaultdict
from datetime import datetime, timezone

from sqlalchemy import func, select

from app.identity.models import AuditEvent, Department, Tenant, User
from .access import ancestors
from .models import DepartmentGuest, GroupMembership, Message, now


def utc(value):
    return value.replace(tzinfo=value.tzinfo or timezone.utc)


def lock_memberships(db, tenant_id):
    db.execute(select(Tenant.id).where(Tenant.id == tenant_id).with_for_update())


def sync_memberships(db, tenant_id, user_ids=None, *, legacy=False):
    db.flush()
    departments = {row.id: row for row in db.scalars(select(Department).where(Department.tenant_id == tenant_id))}
    users = select(User).where(User.tenant_id == tenant_id, User.deleted_at.is_(None))
    guests = select(DepartmentGuest).where(DepartmentGuest.tenant_id == tenant_id)
    memberships = select(GroupMembership).where(GroupMembership.tenant_id == tenant_id)
    if user_ids is not None:
        users = users.where(User.id.in_(user_ids))
        guests = guests.where(DepartmentGuest.user_id.in_(user_ids))
        memberships = memberships.where(GroupMembership.user_id.in_(user_ids))
    guest_dates = {(row.user_id, row.department_id): utc(row.created_at) for row in db.scalars(guests)}
    invited_groups = defaultdict(set)
    for user_id, group_id in guest_dates:
        invited_groups[user_id].add(group_id)
    managers = defaultdict(set)
    for department in departments.values():
        managers[department.manager_user_id].add(department.id)
    existing = {(row.user_id, row.department_id): row for row in db.scalars(memberships)}
    instant = now()
    user_dates = {}
    department_dates = {}
    sent_dates = {}
    if legacy:
        rows = db.scalars(select(AuditEvent).where(AuditEvent.tenant_id == tenant_id, AuditEvent.action.in_(
            ("user.create", "user.department", "department.update"),
        )).order_by(AuditEvent.created_at))
        for event in rows:
            if event.action.startswith("user."):
                user_dates[event.target_id] = utc(event.created_at)
            elif any(event.changes.get("from", {}).get(key) != event.changes.get("to", {}).get(key)
                     for key in ("parent_id", "manager_user_id")):
                department_dates[event.target_id] = utc(event.created_at)
        sent_dates = {(user_id, conversation_id): utc(at) for user_id, conversation_id, at in db.execute(
            select(Message.sender_id, Message.conversation_id, func.min(Message.created_at)).where(
                Message.tenant_id == tenant_id, Message.conversation_id.startswith("group:"),
            ).group_by(Message.sender_id, Message.conversation_id)
        )}
    for user in db.scalars(users):
        ordinary = ancestors(departments, user.department_id)
        managed = managers[user.id]
        invited = invited_groups[user.id]
        for group_id in (ordinary | managed | invited).intersection(departments):
            key = (user.id, group_id)
            if existing.pop(key, None) is not None:
                continue
            joined = instant
            if legacy:
                dates = []
                if group_id in invited:
                    dates.append(guest_dates[key])
                if group_id in ordinary or group_id in managed:
                    known = user_dates.get(user.id) or sent_dates.get((user.id, "group:" + group_id))
                    if known is not None:
                        relevant = (ordinary if group_id in ordinary else {group_id})
                        dates.append(max(known, utc(departments[group_id].created_at),
                                         *(department_dates[id_] for id_ in relevant if id_ in department_dates)))
                if dates:
                    joined = min(dates)
            db.add(GroupMembership(tenant_id=tenant_id, user_id=user.id, department_id=group_id, joined_at=joined))
    for row in existing.values():
        db.delete(row)
    db.flush()


def group_cutoffs(db, actor, group_ids):
    rows = db.execute(select(GroupMembership.department_id, GroupMembership.joined_at).where(
        GroupMembership.tenant_id == actor.tenant_id, GroupMembership.user_id == actor.user_id,
        GroupMembership.department_id.in_(group_ids),
    ))
    cutoffs = {id_: utc(joined) for id_, joined in rows}
    # An untracked membership must never reveal earlier group history.
    return {id_: cutoffs.get(id_, datetime.max.replace(tzinfo=timezone.utc)) for id_ in group_ids}
