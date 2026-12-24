import os
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.agents_domain import AgentRecord, router
from app.expert_teams import Team
from app.evolution.models import Direction, Experience, LearningJob, Revision, Term, Usage
from app.identity import Principal, get_principal
from app.identity.models import Role, Tenant, User
from app.knowledge.models import Library, LibraryGrant
from app.skills_domain.models import SkillBinding, SkillRecord

from app.platform_domain import PlatformRecord
from app.sharing import Approval
from app.sharing_permissions import TEAM_PERMISSIONS

PREFIX = "/api/v1/agents"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENT_SECRET_KEY", "test-key-agent-domain")
    engine = create_engine(os.getenv("AGENTS_TEST_DATABASE_URL") or f"sqlite:///{tmp_path / 'agents.db'}")
    AgentRecord.__table__.create(engine, checkfirst=True)
    PlatformRecord.__table__.create(engine, checkfirst=True)
    User.metadata.create_all(engine, tables=[Tenant.__table__, Role.__table__, User.__table__])
    Library.__table__.create(engine, checkfirst=True)
    LibraryGrant.__table__.create(engine, checkfirst=True)
    SkillRecord.__table__.create(engine, checkfirst=True)
    SkillBinding.__table__.create(engine, checkfirst=True)
    Team.__table__.create(engine, checkfirst=True)
    Approval.__table__.create(engine, checkfirst=True)
    for model in (Direction, LearningJob, Experience, Revision, Term, Usage):
        model.__table__.create(engine, checkfirst=True)
    session = sessionmaker(engine, expire_on_commit=False)
    tenants = [uuid4().hex, uuid4().hex]
    actors = {name: uuid4().hex for name in ["a", "b", "c"]}
    app = FastAPI()
    app.state.db = SimpleNamespace(available=True, session=session)

    def principal(request: Request):
        user = request.headers.get("x-test-user", "a")
        return Principal(
            role="developer", display_name=user, session_id=user,
            tenant_id=tenants[user == "c"], user_id=actors[user],
            permissions=frozenset({"agents.read", "agents.write"} | (TEAM_PERMISSIONS.keys() if user == "a" else set())),
        )

    app.dependency_overrides[get_principal] = principal
    app.include_router(router, prefix="/api/v1")
    try:
        with TestClient(app) as test_client:
            yield test_client, session
    finally:
        with session.begin() as connection:
            connection.query(AgentRecord).filter(AgentRecord.tenant_id.in_(tenants)).delete()
        engine.dispose()


def test_model_providers_returns_current_tenant_defaults(client):
    api, session = client
    path = PREFIX + "/model-providers"
    assert api.get(path).json() == {"items": []}

    agent = api.post(PREFIX, json={"name": "provider probe"}).json()
    other_agent = api.post(PREFIX, headers={"x-test-user": "c"}, json={"name": "other tenant probe"}).json()
    with session.begin() as db:
        tenant = db.get(AgentRecord, agent["id"]).tenant_id
        other_tenant = db.get(AgentRecord, other_agent["id"]).tenant_id
        db.add_all([
            PlatformRecord(tenant_id=tenant, kind="provider", id="configured", data={
                "display_name": "Configured",
                "models": [{"display_name": "Default LLM", "kind": "llm", "enabled_by_default": True}],
            }),
            PlatformRecord(tenant_id=tenant, kind="provider", id="undeclared", data={
                "display_name": "No default",
                "models": [{"display_name": "Embedding model", "kind": "embedding", "enabled_by_default": True}],
            }),
            PlatformRecord(tenant_id=other_tenant, kind="provider", id="outside", data={"display_name": "Outside"}),
        ])

    response = api.get(path)
    assert response.status_code == 200
    assert response.json() == {"items": [
        {"id": "configured", "display_name": "Configured", "default_model": "Default LLM"},
        {"id": "undeclared", "display_name": "No default", "default_model": None},
    ]}


def test_visibility_template_copy_and_secret(client):
    api, session = client
    private = api.post(PREFIX, json={"name": "private"}).json()
    template = api.post(PREFIX, json={
        "name": "template", "visibility": "private_template", "status": "published",
        "model": {"provider": "demo", "api_key": "hidden-value"},
        "capabilities": {"tools": ["calculator"]}, "profiles": {"agents": "Personality"},
    })
    assert template.status_code == 201, template.text
    source = template.json()
    assert source["can_request_team_template"] and source["can_create_team_template"]
    assert source["model"]["api_key_configured"]
    assert "hidden-value" not in template.text
    with session() as conn:
        stored = conn.scalar(select(AgentRecord).where(AgentRecord.id == source["id"]))
        assert stored.model_secret and "hidden-value" not in stored.model_secret

    teammate = {"x-test-user": "b"}
    outsider = {"x-test-user": "c"}
    assert api.get(f"{PREFIX}/{source['id']}", headers=teammate).status_code == 404
    published = api.post(f"{PREFIX}/{source['id']}/publish-template", json={"version": 1, "direct": True})
    assert published.status_code == 201, published.text
    source = published.json()
    assert [item["id"] for item in api.get(PREFIX, headers=teammate).json()["items"]] == [source["id"]]
    assert api.get(f"{PREFIX}/{private['id']}", headers=teammate).status_code == 404
    assert api.get(f"{PREFIX}/{source['id']}", headers=outsider).status_code == 404
    assert api.get(PREFIX, headers=outsider).json()["items"] == []
    assert api.put(f"{PREFIX}/{source['id']}", json={"version": 1, "name": "no"}, headers=teammate).status_code == 403
    copy_path = f"{PREFIX}/{source['id']}/instantiate"
    assert api.post(copy_path, json={"version": 2, "name": "copy"}, headers=teammate).status_code == 409
    result = api.post(copy_path, json={"version": 1, "name": "copy"}, headers=teammate)
    assert result.status_code == 201, result.text
    copied = result.json()
    assert copied["profiles"]["agents"] == "Personality"
    assert copied["capabilities"]["tools"] == ["calculator"]
    assert copied["status"] == "published" and copied["visibility"] == "private"
    assert not copied["model"]["api_key_configured"]
    updated = api.put(f"{PREFIX}/{source['id']}", json={"version": 1, "description": "Updated draft"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["delete_mode"] == "direct"
    assert api.delete(f"{PREFIX}/{source['id']}", params={"version": updated.json()["version"]}).status_code == 204
    assert api.get(f"{PREFIX}/{source['id']}").status_code == 404
    assert api.get(f"{PREFIX}/{copied['id']}", headers=teammate).status_code == 200


def test_concurrent_edits_and_stale_delete(client):
    api, _ = client
    record = api.post(PREFIX, json={"name": "initial"}).json()
    path = f"{PREFIX}/{record['id']}"

    def update(name):
        return api.put(path, json={"version": record["version"], "name": name})

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(update, ["first", "second"]))
    assert sorted(response.status_code for response in responses) == [200, 409]
    winner = next(response.json() for response in responses if response.status_code == 200)
    assert api.get(path).json()["name"] == winner["name"]
    assert api.delete(path, params={"version": record["version"]}).status_code == 409
    assert api.delete(path, params={"version": winner["version"]}).status_code == 204


def test_toolset_configuration_preserves_legacy_tools_and_drops_missing_knowledge(client):
    api, session = client
    record = api.post(PREFIX, json={
        "name": "toolsets", "visibility": "template", "status": "published",
        "capabilities": {
            "tools": ["calculator", "legacy_custom_tool"],
            "skills": ["skill-a"], "mcp": ["server-a"], "knowledge_bases": ["kb-a"],
        },
    }).json()
    path = f"{PREFIX}/{record['id']}"
    response = api.put(path, json={
        "version": record["version"],
        "capabilities": {"tools": ["platform.files", "documents.process", "legacy_custom_tool"]},
    })
    assert response.status_code == 200, response.text
    updated = response.json()["capabilities"]
    assert updated == {
        "tools": ["platform.files", "documents.process", "legacy_custom_tool"],
        "skills": ["skill-a"], "mcp": ["server-a"], "knowledge_bases": [],
    }
    with session() as conn:
        stored = conn.scalar(select(AgentRecord).where(AgentRecord.id == record["id"]))
        assert stored.capabilities == updated
    assert api.get(path).json()["capabilities"] == updated

    copy_response = api.post(f"{path}/instantiate", json={
        "version": 2, "name": "toolsets copy",
    })
    assert copy_response.status_code == 201, copy_response.text
    assert copy_response.json()["capabilities"] == updated


def test_agent_tag_limits_and_legacy_edit_compatibility(client):
    api, session = client
    valid = ["标签", "中" * 16, "three", "four", "five"]
    created = api.post(PREFIX, json={"name": "Tagged", "tags": valid})
    assert created.status_code == 201, created.text
    agent = created.json()
    path = PREFIX + "/" + agent["id"]
    assert api.post(PREFIX, json={"name": "Too many", "tags": valid + ["six"]}).status_code == 422
    assert api.post(PREFIX, json={"name": "Too long", "tags": ["中" * 17]}).status_code == 422
    assert api.put(path, json={"version": agent["version"], "tags": valid + ["six"]}).status_code == 422
    assert api.put(path, json={"version": agent["version"], "tags": ["中" * 17]}).status_code == 422

    legacy = ["中" * 17, *valid]
    with session.begin() as db:
        db.get(AgentRecord, agent["id"]).tags = legacy
    unchanged = api.put(path, json={"version": agent["version"], "name": "Renamed", "tags": legacy})
    assert unchanged.status_code == 200, unchanged.text
    current = unchanged.json()
    assert current["tags"] == legacy
    assert api.put(path, json={"version": current["version"], "tags": legacy[:-1] + ["new"]}).status_code == 422
    copied = api.post(path + "/save-template", json={"version": current["version"]})
    assert copied.status_code == 422
    reduced = api.put(path, json={"version": current["version"], "tags": valid})
    assert reduced.status_code == 200 and reduced.json()["tags"] == valid
