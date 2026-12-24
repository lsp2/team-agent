from contextlib import contextmanager
from types import SimpleNamespace
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db import Base
from app.identity import Principal, get_principal
from app.identity.models import Department, Tenant
from app.identity.service import create_tenant, create_user
from app.messenger.membership import sync_memberships
from app.messenger.models import Message, ShareSnapshot
from app.messenger.routes import router


def test_group_history_starts_at_membership_and_paginates(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'messenger.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)

    @contextmanager
    def session():
        with sessions() as db:
            yield db

    app = FastAPI()
    app.state.db = SimpleNamespace(available=True, session=session)
    app.include_router(router, prefix="/api/v1")
    def get_object(bucket, key, length=0):
        assert key == "message-shares/preview"
        return SimpleNamespace(stream=lambda _: iter([b"file content"]), close=lambda: None, release_conn=lambda: None)
    app.state.store = SimpleNamespace(available=True, bucket="test", _client=SimpleNamespace(get_object=get_object))
    with sessions.begin() as db:
        create_tenant(db, "workspace", "Workspace")
        from sqlalchemy import select
        root = db.scalar(select(Department).where(Department.tenant_id == "workspace"))
        admin = create_user(db, "workspace", "admin", "Admin", "password123", "admin", root.id)
        root.manager_user_id = admin.id
        one = Department(id=uuid4().hex, tenant_id="workspace", name="One", code="one", parent_id=root.id)
        two = Department(id=uuid4().hex, tenant_id="workspace", name="Two", code="two", parent_id=root.id)
        db.add_all([one, two])
        db.flush()
        old = Message(tenant_id="workspace", conversation_id="group:" + root.id, sender_id=admin.id,
                      sender_name="Admin", client_id=str(uuid4()), text="old", share_kind="file", share_name="old.txt")
        db.add(old)
        db.flush()
        old_id = old.id
        member = create_user(db, "workspace", "member", "Member", "password123", "owner", one.id)
        guest = create_user(db, "workspace", "guest", "Guest", "password123", "owner", two.id)
        one.manager_user_id = admin.id
        sync_memberships(db, "workspace")
        root_id, one_id, two_id = root.id, one.id, two.id
        admin_id, member_id, guest_id = admin.id, member.id, guest.id

    def principal(request: Request):
        return Principal(tenant_id="workspace", user_id=request.headers.get("x-test-user", admin_id),
                         role="admin", display_name="Test", session_id="fixture", permissions=frozenset({"*"}))

    app.dependency_overrides[get_principal] = principal
    base = "/api/v1/messenger"
    root_path = base + "/conversations/group:" + root_id
    one_path = base + "/conversations/group:" + one_id
    member_headers = {"x-test-user": member_id}
    guest_headers = {"x-test-user": guest_id}
    try:
        with TestClient(app) as api:
            listing = api.get(base + "/conversations", headers=member_headers).json()
            assert listing["unread"] == 0
            assert listing["items"][0]["last"] is None
            assert api.get(root_path + "/messages", headers=member_headers).json()["items"] == []
            assert api.post(base + f"/messages/{old_id}/save", json={}, headers=member_headers).status_code == 404
            assert api.get(base + f"/messages/{old_id}/file", headers=member_headers).status_code == 404
            for index in range(25):
                response = api.post(root_path + "/messages", json={"client_id": str(uuid4()), "text": str(index)})
                assert response.status_code == 201, response.text
            page = api.get(root_path + "/messages", headers=member_headers).json()
            assert [item["text"] for item in page["items"]] == [str(index) for index in range(5, 25)]
            older = api.get(root_path + "/messages", params={"before": page["before"]}, headers=member_headers).json()
            assert [item["text"] for item in older["items"]] == [str(index) for index in range(5)]
            assert older["before"] is None
            listing = api.get(base + "/conversations", headers=member_headers).json()
            assert listing["unread"] == 25
            previous_id, latest_id = [item["id"] for item in page["items"][-2:]]
            for message_id, unread in ((previous_id, 1), (latest_id, 0), (previous_id, 0)):
                assert api.post(root_path + "/read", json={"message_id": message_id}, headers=member_headers).status_code == 204
                listing = api.get(base + "/conversations", headers=member_headers).json()
                assert listing["items"][0]["unread"] == listing["unread"] == unread

            assert api.post(one_path + "/messages", json={"client_id": str(uuid4()), "text": "before invite"}).status_code == 201
            assert api.post(one_path + "/members", json={"user_id": guest_id}).status_code == 204
            assert api.get(one_path + "/messages", headers=guest_headers).json()["items"] == []
            assert api.post(one_path + "/messages", json={"client_id": str(uuid4()), "text": "during invite"}).status_code == 201
            assert len(api.get(one_path + "/messages", headers=guest_headers).json()["items"]) == 1
            with sessions.begin() as db:
                file_message = Message(tenant_id="workspace", conversation_id="group:" + one_id,
                    sender_id=uuid4().hex, sender_name="Agent", sender_is_agent=True, client_id=str(uuid4()),
                    share_kind="file", share_name="preview.txt", share_size=12, share_content_type="text/plain")
                db.add(file_message)
                db.flush()
                shared_id = file_message.id
                db.add(ShareSnapshot(message_id=shared_id, data={"key": "message-shares/preview", "name": "preview.txt", "size": 12, "content_type": "text/plain"}))
            last = api.get(one_path + "/messages", headers=guest_headers).json()["items"][-1]
            assert last["sender_is_agent"] and last["share"]["kind"] == "file"
            preview = api.get(base + f"/messages/{shared_id}/file", headers=guest_headers)
            assert preview.status_code == 200 and preview.content == b"file content"
            assert api.delete(one_path + "/members/" + guest_id).status_code == 204
            assert api.get(base + f"/messages/{shared_id}/file", headers=guest_headers).status_code == 404
            assert api.get(one_path + "/messages", headers=guest_headers).status_code == 404
            assert api.post(one_path + "/members", json={"user_id": guest_id}).status_code == 204
            assert api.get(one_path + "/messages", headers=guest_headers).json()["items"] == []

            with sessions.begin() as db:
                from app.identity.models import User
                current = db.get(User, member_id)
                current.department_id = two_id
                sync_memberships(db, "workspace", [member_id])
            assert api.get(one_path + "/messages", headers=member_headers).status_code == 404
            assert api.get(root_path + "/messages", headers=member_headers).json()["items"] == page["items"]
    finally:
        engine.dispose()
