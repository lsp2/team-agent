from types import SimpleNamespace
from uuid import uuid4

import httpx
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.agents_domain import router as agents
from app.db import Base
from app.expert_teams import router as teams
from app.identity import Principal, get_principal
from app.platform_domain import router as platform


def test_team_and_provider_workflow(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENT_SECRET_KEY", "test-c2-tenant-platform-encryption")
    engine = create_engine(f"sqlite:///{tmp_path / 'c2.db'}")
    Base.metadata.create_all(engine)
    app = FastAPI()
    app.state.db = SimpleNamespace(available=True, session=sessionmaker(engine, expire_on_commit=False))
    host = "https://model.example/v1"
    app.state.config = SimpleNamespace(platform_provider_url_allowlist="https://model.example")
    requests = []

    def upstream(request):
        requests.append(request)
        assert str(request.url) == host + "/models"
        assert request.headers["authorization"] == "Bearer provider-secret"
        return httpx.Response(200, json={"data": [{"id": "chat-model"}, {"id": "text-embedding"}]})

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    for router in (agents, teams, platform):
        app.include_router(router, prefix="/api/v1")

    def principal(request: Request):
        tenant = request.headers.get("x-test-tenant", "alpha")
        return Principal(tenant, tenant + "-owner", frozenset({"*"}), "owner", "Owner", uuid4().hex)

    app.dependency_overrides[get_principal] = principal
    with TestClient(app) as api:
        draft = api.post("/api/v1/agents", json={"name": "draft"}).json()
        expert = api.post("/api/v1/agents", json={"name": "expert", "status": "published"}).json()
        team_url = "/api/v1/expert-teams"
        assert api.post(team_url, json={"name": "team", "members": [draft["id"]]}).status_code == 422
        team = api.post(team_url, json={"name": "team", "members": [expert["id"]]}).json()
        assert team["members"] == [expert["id"]]
        other = {"x-test-tenant": "bravo"}
        assert api.get(team_url, headers=other).json()["items"] == []

        provider_url = "/api/v1/platform/providers"
        created = api.post(provider_url, json={"provider": "demo", "display_name": "Demo", "url": host, "api_key": "provider-secret"})
        assert created.status_code == 201, created.text
        assert "provider-secret" not in created.text
        path = provider_url + "/" + created.json()["id"]
        assert api.post(path + "/test").status_code == 200
        assert api.post(path + "/discover").json()["items"] == ["chat-model", "text-embedding"]
        synced = api.post(path + "/sync")
        assert synced.status_code == 200, synced.text
        assert [(model["name"], model["kind"]) for model in synced.json()["models"]] == [("chat-model", "llm")]
        assert len(requests) == 3
        assert api.get(path, headers=other).status_code == 404
        credentials_url = "/api/v1/platform/credentials"
        invalid = api.post(credentials_url, json={"name": "bad", "scope": "agent", "value": "hide", "agent_id": "absent"})
        assert invalid.status_code == 422
        valid = api.post(credentials_url, json={"name": "token", "scope": "agent", "value": "sensitive", "agent_id": expert["id"]})
        assert valid.status_code == 201 and "sensitive" not in valid.text
