import asyncio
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

from app.agents_domain.models import AgentRecord
from app.db import Base
from app.identity import Principal, get_principal
from app.identity.models import Role, Tenant, User
from app.knowledge import agent_router, router
from app.knowledge.delivery import process_delivery
from app.knowledge.bm25 import build_next_index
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
    state = SimpleNamespace(tenant="alpha", user=OWNER, permissions={"knowledge.read", "knowledge.write", "knowledge.share"})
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
    app.include_router(agent_router)
    with TestClient(app) as client:
        yield client, state, database, store, data
    engine.dispose()


def create_library(client, name, visibility):
    response = client.post("/libraries", json={"name": name, "visibility": visibility})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def create_upload(database, data, name="plan.txt"):
    upload_id = uuid4()
    with database.session() as session, session.begin():
        session.add(Upload(
            id=upload_id, tenant_id="alpha", user_id=OWNER, request_id=uuid4(), name=name, size=len(data),
            content_type="text/plain", status="completed", object_key="upload/file", etag="fixture",
            expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
        ))
    return str(upload_id)


def test_grant_subject_search_respects_tenant_and_library_permissions(environment):
    client, identity, database, _, _ = environment
    shared = create_library(client, "Shared", "shared")
    private = create_library(client, "Personal", "private")
    endpoint = f"/libraries/{shared}/grants/subjects"
    with database.session() as db, db.begin():
        db.add_all([
            AgentRecord(id=key, tenant_id=tenant, owner_id=owner, name=name,
                        description="", visibility=visibility, runtime="agent", status="published", tags=[],
                        model={}, capabilities={}, profiles={})
            for key, tenant, owner, name, visibility in (
                ("mine", "alpha", OWNER, "企划助理", "private"),
                ("coworker", "alpha", MEMBER, "企划成员", "private"),
                ("team", "alpha", MEMBER, "企划团队", "team"),
                ("other_tenant", "beta", OTHER, "企划外部", "team"),
            )
        ])
    users = client.get(endpoint, params={"subject_type": "user", "q": "MEM"}).json()["items"]
    assert users == [{"id": MEMBER, "name": MEMBER, "detail": MEMBER}]
    assert client.get(endpoint, params={"subject_type": "user", "q": OTHER}).json()["items"] == []
    agents = client.get(endpoint, params={"subject_type": "agent", "q": "企划"}).json()["items"]
    assert {item["id"] for item in agents} == {"mine", "team"}

    grant_path = f"/libraries/{shared}/grants"
    assert client.put(grant_path, json={"subject_type": "user", "subject_id": MEMBER, "permission": "read"}).status_code == 200
    assert client.get(grant_path).json()["items"][0]["subject_name"] == MEMBER
    assert client.get(f"/libraries/{private}/grants/subjects", params={"subject_type": "user"}).status_code == 409

    identity.user = MEMBER
    assert client.get(endpoint, params={"subject_type": "user"}).status_code == 403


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
    upload = create_upload(database, data["upload/file"], name="项目计划.txt")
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
    assert "filename*=UTF-8''%E9%A1%B9%E7%9B%AE%E8%AE%A1%E5%88%92.txt" in download.headers["content-disposition"]
    graph = client.get(f"/libraries/{shared}/graph").json()
    assert {"from": directory, "to": document, "relation": "contains"} in graph["edges"]
    assert client.get("/libraries/search", params={"q": "roadmap"}).json()["partial"] is True
    assert asyncio.run(build_next_index(database, client.app.state.store))
    found = client.get("/libraries/search", params={"q": "roadmap"}).json()
    assert found["items"][0]["document_id"] == document
    assert found["partial"] is False
    assert client.get(f"/libraries/{shared}/connection-check").json()["mode"] == "bm25"

    identity.user = MEMBER
    assert client.get(f"/libraries/{shared}").json()["access"] == "write"
    assert [item["id"] for item in client.get("/libraries", params={"permission": "write", "limit": 1}).json()["items"]] == [shared]
    assert [item["id"] for item in client.get("/libraries", params={"permission": "read"}).json()["items"]] == [tenant]
    assert client.get("/libraries", params={"permission": "manage"}).json()["items"] == []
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
from types import SimpleNamespace


def test_global_bm25_search_only_scores_authorized_libraries(environment):
    client, identity, database, store, data = environment
    private = create_library(client, "Only owner", "private")
    shared = create_library(client, "Granted", "shared")
    ids = []
    for library in (private, shared):
        response = client.post(f"/libraries/{library}/documents", json={"upload_id": create_upload(database, data["upload/file"])})
        ids.append(response.json()["id"])
        assert asyncio.run(build_next_index(database, store))
    grant = {"subject_type": "user", "subject_id": MEMBER, "permission": "read"}
    assert client.put(f"/libraries/{shared}/grants", json=grant).status_code == 200

    identity.user = MEMBER
    result = client.get("/libraries/search", params={"q": "roadmap"})
    assert result.status_code == 200, result.text
    assert [hit["document_id"] for hit in result.json()["items"]] == [ids[1]]


def test_adapter_not_called_when_agent_or_user_has_no_accessible_libraries(environment):
    client, identity, _, _, _ = environment

    class Adapter:
        base = "mock://knowledge"
        async def search(self, payload):
            raise AssertionError("empty base_ids must never trigger upstream global search")

    client.app.state.kb = Adapter()
    identity.tenant, identity.user = "beta", OTHER
    result = client.get("/libraries/search", params={"q": "private term"})
    assert result.status_code == 200
    assert result.json()["items"] == []


def test_private_visibility_cannot_reuse_old_grants(environment):
    client, identity, _, _, _ = environment
    shared = create_library(client, "Shared", "shared")
    assert client.put(f"/libraries/{shared}/grants", json={
        "subject_type": "user", "subject_id": MEMBER, "permission": "manage",
    }).status_code == 200
    assert client.put(f"/libraries/{shared}", json={
        "name": "Now private", "description": "", "visibility": "private",
    }).status_code == 422
    identity.user = MEMBER
    assert client.get(f"/libraries/{shared}").status_code == 200
    assert client.get("/libraries").json()["items"][0]["visibility"] == "shared"


def test_bearer_agent_context_is_trusted_for_library_access(environment):
    client, _, _, _, _ = environment
    shared = create_library(client, "Agent grant", "shared")
    assert client.put(f"/libraries/{shared}/grants", json={
        "subject_type": "agent", "subject_id": "server-agent", "permission": "read",
    }).status_code == 200
    client.app.state.config = SimpleNamespace(token="fixture-token", tenant="alpha", actor="server-agent")
    response = client.get("/agent-knowledge/libraries?agent_id=untrusted-client-value",
                          headers={"Authorization": "Bearer fixture-token"})
    assert response.status_code == 200, response.text
    assert [item["id"] for item in response.json()["items"]] == [shared]


def test_agent_search_uses_trusted_actor_scope(environment):
    client, _, database, store, data = environment
    shared = create_library(client, "Agent search", "shared")
    outside = create_library(client, "Private", "private")
    assert client.put(f"/libraries/{shared}/grants", json={
        "subject_type": "agent", "subject_id": "server-agent", "permission": "read",
    }).status_code == 200
    ids = []
    for library in (shared, outside):
        response = client.post(f"/libraries/{library}/documents", json={"upload_id": create_upload(database, data["upload/file"])})
        ids.append(response.json()["id"])
        assert asyncio.run(build_next_index(database, store))
    client.app.state.config = SimpleNamespace(token="fixture-token", tenant="alpha", actor="server-agent")
    response = client.get("/agent-knowledge/search?q=roadmap&agent_id=untrusted-client-value",
                          headers={"Authorization": "Bearer fixture-token"})
    assert response.status_code == 200, response.text
    assert [hit["document_id"] for hit in response.json()["items"]] == [ids[0]]


def test_bm25_search_scopes_folder_subtree_and_document(environment):
    client, identity, database, store, data = environment
    library = create_library(client, "Operations", "tenant")
    outside = create_library(client, "Private", "private")

    def folder(name, parent=None):
        response = client.post(f"/libraries/{library}/folders", json={"name": name, "parent_id": parent})
        assert response.status_code == 201, response.text
        return response.json()["id"]

    parent = folder("Projects")
    child = folder("Archive", parent)
    sibling = folder("Finance")

    def document(target, name, folder_id):
        response = client.post(f"/libraries/{target}/documents", json={
            "folder_id": folder_id, "upload_id": create_upload(database, data["upload/file"], name),
        })
        assert response.status_code == 201, response.text
        assert asyncio.run(build_next_index(database, store))
        return response.json()["id"]

    first = document(library, "main.txt", parent)
    second = document(library, "archive.txt", child)
    third = document(library, "budget.txt", sibling)
    hidden = document(outside, "private.txt", None)
    identity.user = MEMBER

    def search(**params):
        return client.get("/libraries/search", params={"q": "roadmap", **params})

    def ids(response):
        assert response.status_code == 200, response.text
        return {hit["document_id"] for hit in response.json()["items"]}

    assert ids(search(library_id=library, folder_id=parent)) == {first, second}
    assert ids(search(library_id=library, document_id=second)) == {second}
    assert ids(search()) == {first, second, third}
    assert search(library_id=library, document_id=hidden).status_code == 404
    assert search(folder_id=parent).status_code == 422
    hit = search(library_id=library, document_id=second).json()["items"][0]
    assert (hit["library_name"], hit["document_name"], hit["document_size"]) == (
        "Operations", "archive.txt", len(data["upload/file"]),
    )


def test_import_personal_file_keeps_object_after_personal_deletion(environment):
    from app.knowledge.models import KnowledgeDelivery
    from app.personal_files.entries import create_entry, delete_entries
    from app.uploads.service import PERSONAL_UPLOAD_PREFIX, expire_batch, now

    client, identity, database, store, data = environment
    library = create_library(client, "可写库", "private")
    folder = client.post(f"/libraries/{library}/folders", json={"name": "资料"}).json()["id"]
    other_library = create_library(client, "另一个库", "private")
    other_folder = client.post(f"/libraries/{other_library}/folders", json={"name": "其他目录"}).json()["id"]
    upload_id = uuid4()
    key = PERSONAL_UPLOAD_PREFIX + str(upload_id)
    data[key] = b"personal source"
    actor = Principal("alpha", OWNER, frozenset({"uploads.read", "uploads.write"}), "owner", OWNER, "test")
    with database.session() as db, db.begin():
        db.add(Upload(id=upload_id, request_id=uuid4(), tenant_id="alpha", user_id=OWNER, name="source.txt",
                      size=len(data[key]), content_type="text/plain", status="completed", object_key=key,
                      expires_at=now() + timedelta(hours=1)))
        file_id = create_entry(db, actor, "", "renamed.txt", upload_id=upload_id).id

    path = f"/libraries/{library}/documents/from-personal-file"
    payload = {"entry_id": file_id, "folder_id": folder}
    assert client.post(path, json=payload).status_code == 403
    identity.permissions.add("uploads.read")
    assert client.post(path, json={**payload, "folder_id": other_folder}).status_code == 404
    response = client.post(path, json=payload)
    assert response.status_code == 201, response.text
    imported = response.json()
    assert imported["name"] == "renamed.txt" and imported["folder_id"] == folder
    assert client.post(path, json=payload).json()["id"] == imported["id"]

    with database.session() as db, db.begin():
        assert db.query(KnowledgeDelivery).filter_by(document_id=imported["id"]).count() == 1
        delete_entries(db, actor, [file_id])
        db.get(Upload, upload_id).expires_at = now() - timedelta(seconds=1)
    store._client.remove_object = lambda bucket, object_key: data.pop(object_key, None)
    assert expire_batch(database, store) == 0
    assert client.get(f"/libraries/{library}/documents/{imported['id']}/download").content == b"personal source"
    assert client.post(path, json=payload).status_code == 404

    assert client.delete(f"/libraries/{library}/documents/{imported['id']}").status_code == 204
    with database.session() as db, db.begin():
        db.get(Upload, upload_id).expires_at = now() - timedelta(seconds=1)
    assert expire_batch(database, store) == 1 and key not in data
