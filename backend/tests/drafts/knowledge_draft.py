from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from io import BytesIO
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base
from app.identity import Principal, get_principal
from app.identity.models import Role, Tenant, User
from app.knowledge import router
from app.knowledge.delivery import process_delivery
from app.uploads.service import Upload

OWNER = "owner"
MEMBER = "member"
OTHER = "other"


class MemoryObject(BytesIO):
    def release_conn(self):
        pass

    def stream(self, size):
        while data := self.read(size):
            yield data


@pytest.fixture
def environment():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)

    @contextmanager
    def session():
        with factory() as value:
            yield value

    database = SimpleNamespace(available=True, session=session)
    state = SimpleNamespace(tenant="alpha", user=OWNER, permissions={"knowledge.read", "knowledge.write"})
    data = {"upload/file": b"roadmap and project details"}

    class Store:
        def get_object(self, bucket, key, **kwargs):
            assert bucket == "fixture"
            content = data[key]
            return MemoryObject(content[:kwargs.get("length") or len(content)])

    store = SimpleNamespace(available=True, bucket="fixture", _client=Store())
    with session() as db, db.begin():
        for tenant_id, users in (("alpha", [OWNER, MEMBER]), ("beta", [OTHER])):
            db.add(Tenant(id=tenant_id, name=tenant_id, enabled=True))
            db.add(Role(tenant_id=tenant_id, slug="developer", permissions=list(state.permissions)))
            for user_id in users:
                db.add(User(id=user_id, tenant_id=tenant_id, username=user_id, display_name=user_id,
                            role="developer", password_hash="fixture", enabled=True))
    app = FastAPI()
    app.state.db = database
    app.state.store = store
    app.state.kb = SimpleNamespace()
    app.dependency_overrides[get_principal] = lambda: Principal(
        state.tenant, state.user, frozenset(state.permissions), "developer", state.user, "test-session",
    )
    app.include_router(router)
    with TestClient(app) as client:
        yield client, state, database, store, data
    engine.dispose()


def create_library(client, name, visibility):
    response = client.post("/libraries", json={"name": name, "visibility": visibility})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def create_upload(database, data):
    upload_id = uuid4()
    with database.session() as session, session.begin():
        session.add(Upload(
            id=upload_id, tenant_id="alpha", user_id=OWNER, request_id=uuid4(), name="plan.txt", size=len(data),
            content_type="text/plain", status="completed", object_key="upload/file", etag="fixture",
            expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
        ))
    return str(upload_id)


def test_library_visibility_acl_directory_preview_and_search(environment):
    client, identity, database, _, data = environment
    private = create_library(client, "Private", "private")
    shared = create_library(client, "Shared", "shared")
    tenant = create_library(client, "Tenant", "tenant")
    assert set(item["id"] for item in client.get("/libraries").json()["items"]) == {private, shared, tenant}

    identity.user = MEMBER
    assert [item["id"] for item in client.get("/libraries").json()["items"]] == [tenant]
    assert client.get(f"/libraries/{shared}").status_code == 404
    assert client.post(f"/libraries/{tenant}/folders", json={"name": "blocked"}).status_code == 403
    identity.user = OWNER

    grant = {"subject_type": "user", "subject_id": MEMBER, "permission": "write"}
    assert client.put(f"/libraries/{shared}/grants", json=grant).status_code == 200
    assert client.put(f"/libraries/{private}/grants", json=grant).status_code == 409
    assert client.put(f"/libraries/{shared}/grants", json={**grant, "subject_id": OTHER}).status_code == 404

    directory = client.post(f"/libraries/{shared}/folders", json={"name": "Contracts"}).json()["id"]
    assert client.post(f"/libraries/{shared}/folders", json={"name": "Contracts"}).status_code == 409
    upload = create_upload(database, data["upload/file"])
    assert client.post(f"/libraries/{tenant}/documents", json={"upload_id": upload, "folder_id": directory}).status_code == 404
    attached = client.post(f"/libraries/{shared}/documents", json={"upload_id": upload, "folder_id": directory})
    assert attached.status_code == 201, attached.text
    document = attached.json()["id"]
    assert client.post(f"/libraries/{shared}/documents", json={"upload_id": upload, "folder_id": directory}).json()["id"] == document
    assert client.post(f"/libraries/{tenant}/documents", json={"upload_id": upload}).status_code == 409

    document_path = f"/libraries/{shared}/documents/{document}"
    assert client.get(f"{document_path}/preview").json()["text"] == data["upload/file"].decode()
    download = client.get(f"{document_path}/download")
    assert download.content == data["upload/file"]
    assert download.headers["content-disposition"].startswith("attachment;")
    graph = client.get(f"/libraries/{shared}/graph").json()
    assert {"from": directory, "to": document, "relation": "contains"} in graph["edges"]
    assert client.get("/libraries/search", params={"q": "roadmap"}).json()["items"][0]["document_id"] == document

    identity.user = MEMBER
    assert client.get(f"/libraries/{shared}").json()["access"] == "write"
    assert client.get(f"{document_path}/preview").status_code == 200
    assert client.get(f"/libraries/{shared}/grants").status_code == 403
    assert client.post(f"/libraries/{shared}/folders", json={"name": "Allowed", "parent_id": directory}).status_code == 201
    assert client.post(f"/libraries/{shared}/documents", json={"upload_id": upload}).status_code == 404

    identity.tenant, identity.user = "beta", OTHER
    assert client.get(f"{document_path}/download").status_code == 404
    assert client.get("/libraries/search", params={"q": "roadmap"}).json()["items"] == []

    identity.tenant, identity.user = "alpha", OWNER
    expiry = datetime.now(timezone.utc) + timedelta(hours=1)
    assert client.put(f"/libraries/{shared}/grants", json={**grant, "expires_at": expiry.isoformat()}).status_code == 200
    from app.knowledge.models import LibraryGrant
    with database.session() as db, db.begin():
        db.get(LibraryGrant, (shared, "user", MEMBER)).expires_at = datetime.now(timezone.utc) - timedelta(hours=1)
    identity.user = MEMBER
    assert client.get(f"/libraries/{shared}").status_code == 404
    assert client.get("/libraries/search", params={"q": "roadmap"}).json()["items"] == []


def test_library_delivery_is_durable_and_retries(environment):
    client, _, database, store, data = environment
    library = create_library(client, "Sync", "private")
    assert client.put(f"/libraries/{library}/sync-target", json={"destination": "team-workspace"}).status_code == 200
    upload = create_upload(database, data["upload/file"])
    attached = client.post(f"/libraries/{library}/documents", json={"upload_id": upload})
    assert attached.status_code == 201
    deliveries = f"/libraries/{library}/deliveries"
    job, = client.get(deliveries).json()["items"]
    assert job["status"] == "waiting"
    assert process_delivery(database, store, None) is False

    attempts = []

    def deliver(job_id, destination, document, stream):
        assert job_id == job["id"]
        assert destination == "team-workspace"
        assert b"".join(stream) == data["upload/file"]
        attempts.append(document.id)
        if len(attempts) == 1:
            raise RuntimeError("fixture network failure")

    client.app.state.knowledge_delivery = deliver
    assert process_delivery(database, store, deliver) is True
    failed, = client.get(deliveries).json()["items"]
    assert failed["status"] == "failed"
    assert failed["attempts"] == 1
    assert client.post(f"{deliveries}/{job['id']}/retry").status_code == 200
    assert process_delivery(database, store, deliver) is True
    assert process_delivery(database, store, deliver) is False
    sent, = client.get(deliveries).json()["items"]
    assert sent["status"] == "sent"
    assert sent["attempts"] == 2
