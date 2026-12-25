"""One PostgreSQL notification listener per API process; SSE fans out only to permitted users."""
import asyncio
from collections import defaultdict
from contextlib import asynccontextmanager
import json
import logging

import anyio
import psycopg
from sqlalchemy import or_, select, text
from sqlalchemy.engine import make_url

from app.identity.models import User
from .access import active_users, ancestors, departments
from .models import DepartmentGuest, DirectConversation

CHANNEL = "team_agent_messenger"
logger = logging.getLogger(__name__)


def publish(db, tenant_id, kind, *, conversation_id=None, users=(), message_id=None):
    if db.get_bind().dialect.name != "postgresql":
        return
    payload = {"tenant": tenant_id, "kind": kind, "conversation_id": conversation_id, "users": list(users), "message_id": message_id}
    # PostgreSQL delivers notifications only after the enclosing transaction commits.
    db.execute(text("SELECT pg_notify(:channel, :payload)"),
               {"channel": CHANNEL, "payload": json.dumps(payload, separators=(",", ":"))})


class MessengerEvents:
    def __init__(self):
        self.subscribers = defaultdict(set)
        self.ready = False

    @asynccontextmanager
    async def subscribe(self, tenant_id, user_id):
        key = (tenant_id, user_id)
        queue = asyncio.Queue(maxsize=16)
        self.subscribers[key].add(queue)
        try:
            yield queue
        finally:
            self.subscribers[key].discard(queue)
            if not self.subscribers[key]:
                self.subscribers.pop(key, None)

    def emit(self, event, *, tenant=None, recipients=None):
        for (tenant_id, user_id), queues in tuple(self.subscribers.items()):
            if tenant is not None and tenant_id != tenant:
                continue
            if recipients is not None and user_id not in recipients:
                continue
            for queue in tuple(queues):
                if queue.full():
                    while not queue.empty():
                        queue.get_nowait()
                    queue.put_nowait(event if event["kind"] in ("ready", "disconnected") else {"kind": "resync"})
                else:
                    queue.put_nowait(event)


def recipients_for(database, tenant_id, conversation_id):
    kind, _, id_ = conversation_id.partition(":")
    with database.session() as db:
        if kind == "direct":
            row = db.get(DirectConversation, id_)
            if row is not None and row.tenant_id == tenant_id:
                return {row.user_a, row.user_b}
        elif kind == "group":
            rows = departments(db, tenant_id)
            group = rows.get(id_)
            if group is not None:
                descendants = {dept_id for dept_id in rows if id_ in ancestors(rows, dept_id)}
                guests = select(DepartmentGuest.user_id).where(
                    DepartmentGuest.tenant_id == tenant_id, DepartmentGuest.department_id == id_,
                )
                return set(db.scalars(select(User.id).where(*active_users(tenant_id), or_(
                    User.department_id.in_(descendants), User.id == group.manager_user_id, User.id.in_(guests),
                ))))
    return set()


async def listen(database, hub, dsn):
    while True:
        try:
            connection = await psycopg.AsyncConnection.connect(dsn, autocommit=True, connect_timeout=3)
            async with connection:
                await connection.execute("LISTEN " + CHANNEL)
                hub.ready = True
                hub.emit({"kind": "ready"})
                async for notice in connection.notifies():
                    try:
                        payload = json.loads(notice.payload)
                        tenant_id, kind = payload["tenant"], payload["kind"]
                        if not any(key[0] == tenant_id for key in hub.subscribers):
                            continue
                        conversation_id = payload.get("conversation_id")
                        recipients = set(payload.get("users", ()))
                        if conversation_id:
                            recipients.update(await anyio.to_thread.run_sync(recipients_for, database, tenant_id, conversation_id))
                        elif kind == "membership" and not recipients:
                            recipients = None
                        hub.emit({"kind": kind, "conversation_id": conversation_id, "message_id": payload.get("message_id")}, tenant=tenant_id, recipients=recipients)
                    except (KeyError, TypeError, ValueError):
                        logger.warning("Ignored malformed messenger notification")
                    except Exception:
                        logger.exception("Messenger notification dispatch interrupted")
                        hub.emit({"kind": "resync"})
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Messenger notification listener reconnecting: %s", type(exc).__name__)
        finally:
            hub.ready = False
            hub.emit({"kind": "disconnected"})
        await asyncio.sleep(2)


@asynccontextmanager
async def maintain_messenger_events(app):
    hub = app.state.messenger_events = MessengerEvents()
    database = app.state.db
    task = None
    if database.available:
        url = make_url(database.url)
        if url.get_backend_name() == "postgresql":
            dsn = url.set(drivername="postgresql").render_as_string(hide_password=False)
            task = asyncio.create_task(listen(database, hub, dsn))
    try:
        yield
    finally:
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
