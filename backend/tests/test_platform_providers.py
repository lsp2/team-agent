import httpx
import os
os.environ.setdefault("AGENT_SECRET_KEY", "platform-test-key")
from contextlib import contextmanager
from types import SimpleNamespace
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from app.sharing import Approval
from app.agents_domain.models import AgentRecord
from app.agents_domain.routes import router as agents
from app.identity import Principal, get_principal
from app.identity.models import Role, Tenant, User
from app.skills_domain.models import SkillBinding, SkillRecord
from app.platform_domain import PlatformRecord, resolve_agent_model, router

def make_client(tmp_path, allowlist='https://models.example'):
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.db'}")
    PlatformRecord.__table__.create(engine)
    AgentRecord.__table__.create(engine, checkfirst=True)
    Approval.__table__.create(engine, checkfirst=True)
    User.metadata.create_all(engine, tables=[Tenant.__table__, Role.__table__, User.__table__])
    SkillRecord.__table__.create(engine, checkfirst=True)
    SkillBinding.__table__.create(engine, checkfirst=True)
    sessions = sessionmaker(engine, expire_on_commit=False)
    @contextmanager
    def session():
        with sessions() as value:
            yield value
    app = FastAPI()
    app.state.db = SimpleNamespace(available=True, session=session)
    app.state.config = SimpleNamespace(platform_provider_url_allowlist=allowlist)
    requests = []
    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(
        lambda request: (requests.append(request) or httpx.Response(302, headers={'location': 'http://127.0.0.1/secret'}))
    ), follow_redirects=True)
    def principal(request: Request):
        actor = request.headers.get('x-test-user', 'owner')
        permissions = {'platform.read'} if actor == 'reader' else {'platform.read', 'platform.write'}
        permissions |= {'agents.read', 'agents.write'}
        return Principal(role='owner', display_name=actor, session_id=actor,
                         tenant_id='tenant-b' if actor == 'outsider' else 'tenant-a',
                         user_id=actor, permissions=frozenset(permissions))
    app.dependency_overrides[get_principal] = principal
    app.include_router(router, prefix='/api/v1')
    app.include_router(agents, prefix='/api/v1')
    return app, requests, engine

def test_provider_list_redacts_api_key_and_is_tenant_scoped(tmp_path):
    app, _, engine = make_client(tmp_path)
    try:
        with TestClient(app) as api:
            created = api.post('/api/v1/platform/providers', json={
                'provider': 'compatible', 'display_name': 'Compatible', 'url': 'https://models.example/v1',
                'api_key': 'secret-value', 'models': []})
            assert created.status_code == 201, created.text
            invalid = api.post('/api/v1/platform/providers', json={
                'provider': 'compatible', 'display_name': 'Invalid',
                'url': 'https://models.example/v1/chat/completions/',
            })
            assert invalid.status_code == 422
            assert 'secret-value' not in created.text
            assert created.json()['changes'][0]['action'] == 'created'
            assert api.get('/api/v1/platform/providers').json()['items'][0]['api_key_configured'] is True
            assert api.get('/api/v1/platform/providers', headers={'x-test-user': 'outsider'}).json()['items'] == []
            assert api.get('/api/v1/platform/providers', headers={'x-test-user': 'reader'}).status_code == 200
            assert api.post('/api/v1/platform/providers', json={
                'provider': 'denied', 'display_name': 'Denied', 'url': 'https://models.example/v1', 'models': []
            }, headers={'x-test-user': 'reader'}).status_code == 403
            update = {'provider': 'compatible', 'display_name': 'Changed', 'url': 'https://models.example/v1',
                      'models': [], 'version': created.json()['version']}
            updated = api.put(f"/api/v1/platform/providers/{created.json()['id']}", json=update)
            assert updated.status_code == 200, updated.text
            assert updated.json()['changes'][0]['action'] == 'edited'
            assert api.put(f"/api/v1/platform/providers/{created.json()['id']}", json=update).status_code == 409
    finally:
        engine.dispose()

def test_provider_discovery_requires_allowlist_and_never_follows_redirect(tmp_path):
    app, requests, engine = make_client(tmp_path, allowlist='')
    try:
        with TestClient(app) as api:
            created = api.post('/api/v1/platform/providers', json={
                'provider': 'compatible', 'display_name': 'Compatible', 'url': 'https://models.example/v1', 'models': []})
            assert created.status_code == 201, created.text
            response = api.post(f"/api/v1/platform/providers/{created.json()['id']}/sync")
            assert response.status_code == 400
            assert requests == []
            app.state.config.platform_provider_url_allowlist = 'https://models.example'
            redirected = api.post(f"/api/v1/platform/providers/{created.json()['id']}/sync")
            assert redirected.status_code == 502
            assert len(requests) == 1
    finally:
        import asyncio
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_agent_binding_resolves_the_current_platform_default(tmp_path):
    app, requests, engine = make_client(tmp_path)
    try:
        with TestClient(app) as api:
            provider_payload = {
                "provider": "compatible", "display_name": "Compatible", "url": "https://models.example/v1",
                "models": [
                    {"name": "model-a", "display_name": "Model A", "kind": "llm", "enabled_by_default": True},
                    {"name": "model-b", "display_name": "Model B", "kind": "llm"},
                ],
            }
            provider_response = api.post("/api/v1/platform/providers", json=provider_payload)
            assert provider_response.status_code == 201, provider_response.text
            provider = provider_response.json()
            assert api.get("/api/v1/agents/model-providers", headers={"x-test-user": "outsider"}).json() == {"items": []}
            assert api.get("/api/v1/agents/model-providers").json()["items"][0]["default_model"] == "Model A"

            payload = {"name": "Assigned", "model": {"provider_id": provider["id"], "name": "stale"}}
            assert api.post("/api/v1/agents", json=payload, headers={"x-test-user": "outsider"}).status_code == 422
            created = api.post("/api/v1/agents", json=payload)
            assert created.status_code == 201, created.text
            assert created.json()["model"]["name"] == ""
            agent_id = created.json()["id"]
            request = SimpleNamespace(app=app)
            with app.state.db.session() as session:
                service, default = resolve_agent_model(request, session, session.get(AgentRecord, agent_id))
                assert service.base == "https://models.example/v1"
                assert default == "model-a"

            provider_payload["models"][1]["enabled_by_default"] = True
            endpoint = "/api/v1/platform/providers/" + provider["id"]
            assert api.put(endpoint, json={**provider_payload, "version": provider["version"]}).status_code == 422
            provider_payload["models"][0]["enabled_by_default"] = False
            updated = api.put(endpoint, json={**provider_payload, "version": provider["version"]})
            assert updated.status_code == 200, updated.text
            assert updated.json()["agents"] == [{"name": "Assigned", "id": agent_id}]
            with app.state.db.session() as session:
                assert resolve_agent_model(request, session, session.get(AgentRecord, agent_id))[1] == "model-b"
            assert api.get("/api/v1/agents/" + agent_id).json()["version"] == created.json()["version"]
            assert not requests
    finally:
        import asyncio
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_platform_context_is_tenant_scoped_and_rejects_stale_writes(tmp_path):
    app, _, engine = make_client(tmp_path)
    endpoint = "/api/v1/platform/contexts/defaults"
    try:
        with TestClient(app) as api:
            blank = {"version": 0, "soul": "", "user": "", "memory": "", "agents": ""}
            assert api.get(endpoint).json() == blank
            payload = {**blank, "soul": "平台约定\n保留换行", "user": "用户规则", "memory": "记忆", "agents": "协作"}
            assert api.put(endpoint, json=payload, headers={"x-test-user": "reader"}).status_code == 403
            saved = api.put(endpoint, json=payload)
            assert saved.status_code == 200
            assert saved.json() == {**payload, "version": 1}
            assert api.get(endpoint, headers={"x-test-user": "reader"}).json() == saved.json()
            assert api.get(endpoint, headers={"x-test-user": "outsider"}).json() == blank
            assert api.put(endpoint, json=payload).status_code == 409
            assert api.put(endpoint, json={**saved.json(), "soul": ""}).json()["version"] == 2
            assert api.get("/api/v1/platform/contexts").status_code == 200
    finally:
        import asyncio
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_test_model_calls_selected_operation_without_saving_model(tmp_path):
    import asyncio
    import json

    app, _, engine = make_client(tmp_path)
    asyncio.run(app.state.platform_http.aclose())
    calls = []

    def respond(request):
        calls.append((request.url.path, json.loads(request.content)))
        if request.url.path == "/v1/chat/completions":
            return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "OK"}}]})
        return httpx.Response(200, json={"data": [{"embedding": [0.1]}]})

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    try:
        with TestClient(app) as api:
            provider = api.post("/api/v1/platform/providers", json={
                "provider": "compatible", "display_name": "Provider", "url": "https://models.example/v1",
            }).json()
            url = f"/api/v1/platform/providers/{provider['id']}/models/test"
            model = {"name": "draft-llm", "kind": "llm"}
            assert api.post(url, json=model, headers={"x-test-user": "reader"}).status_code == 403
            assert api.post(url, json=model, headers={"x-test-user": "outsider"}).status_code == 404
            assert api.post(url, json=model).status_code == 200
            assert api.post(url, json={"name": "draft-vector", "kind": "embedding"}).status_code == 200
            assert [(path, body["model"]) for path, body in calls] == [
                ("/v1/chat/completions", "draft-llm"), ("/v1/embeddings", "draft-vector"),
            ]
            assert calls[0][1]["max_tokens"] == 8
            stored = api.get(f"/api/v1/platform/providers/{provider['id']}").json()
            assert stored["models"] == []
            assert stored["version"] == provider["version"]
    finally:
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()
