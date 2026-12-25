import httpx
import os
os.environ.setdefault("AGENT_SECRET_KEY", "platform-test-key")
from contextlib import contextmanager
from types import SimpleNamespace
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from app.data_extension.releases import DataCatalogRelease, DataRelease
from app.personal_files.entries import Entry
from app.agents_domain.models import AgentRecord
from app.agents_domain.routes import router as agents
from app.sharing import Approval
from app.identity import Principal, get_principal
from app.identity.models import Department, Role, Tenant, User
from app.messenger.models import GroupMembership
from app.skills_domain.models import SkillBinding, SkillRecord
from app.model_usage import ModelUsageEvent
from app.platform_domain import DEFAULT_SOUL, GLOBAL_SOUL_KEY, PlatformRecord, initialize_shared_soul, resolve_agent_model, router

def make_client(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.db'}")
    Entry.__table__.create(engine)
    from app.chat import ChatSessionTurn
    ChatSessionTurn.__table__.create(engine)
    PlatformRecord.__table__.create(engine)
    ModelUsageEvent.__table__.create(engine)
    DataRelease.__table__.create(engine)
    DataCatalogRelease.__table__.create(engine)
    AgentRecord.__table__.create(engine, checkfirst=True)
    Approval.__table__.create(engine, checkfirst=True)
    User.metadata.create_all(engine, tables=[Tenant.__table__, Department.__table__, Role.__table__, User.__table__])
    SkillRecord.__table__.create(engine, checkfirst=True)
    SkillBinding.__table__.create(engine, checkfirst=True)
    GroupMembership.__table__.create(engine, checkfirst=True)
    sessions = sessionmaker(engine, expire_on_commit=False)
    @contextmanager
    def session():
        with sessions() as value:
            yield value
    app = FastAPI()
    app.state.db = SimpleNamespace(available=True, session=session)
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

def test_provider_and_model_display_names_are_saved_from_identifiers(tmp_path):
    app, _, engine = make_client(tmp_path)
    path = "/api/v1/platform/providers"
    model = {"name": "  model-a  ", "kind": "llm", "context_window": 128000}
    payload = {"provider": "  gateway  ", "url": "https://models.example/v1", "models": [model]}
    try:
        with TestClient(app) as api:
            for invalid in ({**payload, "provider": "  "}, {**payload, "models": [{**model, "name": ""}]}):
                assert api.post(path, json=invalid).status_code == 422
            response = api.post(path, json=payload)
            assert response.status_code == 201, response.text
            created = response.json()
            assert created["display_name"] == "gateway"
            assert created["models"][0]["display_name"] == "model-a"
            assert created["models"][0]["context_window"] == 128000
            update = {**payload, "version": created["version"], "provider": "updated", "display_name": "",
                      "models": [{**model, "name": "model-b", "display_name": "   ", "context_window": None},
                                 {"name": "model-c", "kind": "llm", "display_name": "自定义名称"}]}
            saved = api.put(f"{path}/{created['id']}", json=update)
            assert saved.status_code == 200, saved.text
            with app.state.db.session() as db:
                data = db.get(PlatformRecord, ("tenant-a", "provider", created["id"])).data
                assert data["display_name"] == "updated"
                assert [item["display_name"] for item in data["models"]] == ["model-b", "自定义名称"]
                assert data["models"][0]["context_window"] is None
    finally:
        engine.dispose()


def test_provider_discovery_never_follows_redirect(tmp_path):
    app, requests, engine = make_client(tmp_path)
    try:
        with TestClient(app) as api:
            created = api.post('/api/v1/platform/providers', json={
                'provider': 'compatible', 'display_name': 'Compatible', 'url': 'https://models.example/v1', 'models': []})
            assert created.status_code == 201, created.text
            redirected = api.post(f"/api/v1/platform/providers/{created.json()['id']}/sync")
            assert redirected.status_code == 502
            assert [str(request.url) for request in requests] == ['https://models.example/v1/models']
    finally:
        import asyncio
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_agent_binding_resolves_the_current_platform_default(tmp_path):
    app, requests, engine = make_client(tmp_path)
    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="测试"))
        db.add(Role(tenant_id="tenant-a", slug="owner", permissions=[]))
        db.add(Department(id="hq", tenant_id="tenant-a", name="总部", code="HQ"))
        db.add(User(id="owner", tenant_id="tenant-a", department_id="hq", username="owner@example.com", display_name="智能体创建者",
                    password_hash="fixture", role="owner"))
        db.commit()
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
            with app.state.db.session() as db, db.begin():
                row = db.get(PlatformRecord, ("tenant-a", "provider", provider["id"]))
                row.data = {**row.data, "models": [{**model, "reasoning_display": "summary"} for model in row.data["models"]]}
            saved_provider = api.get("/api/v1/platform/providers/" + provider["id"])
            assert saved_provider.status_code == 200
            assert all("reasoning_display" not in model for model in saved_provider.json()["models"])
            assert api.get("/api/v1/agents/model-providers", headers={"x-test-user": "outsider"}).json() == {"items": []}
            assert api.get("/api/v1/agents/model-providers").json()["items"][0]["default_model"] == "Model A"

            payload = {"name": "Assigned", "description": "Referenced agent", "tags": ["Reports"], "model": {"provider_id": provider["id"], "name": "stale"}}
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
            assert updated.json()["agents"] == [{
                "id": agent_id, "name": "Assigned", "description": "Referenced agent", "visibility": "private",
                "status": "draft", "runtime": "agent", "tags": ["Reports"], "creator_username": "owner@example.com",
                "creator": {"username": "owner@example.com", "display_name": "智能体创建者", "role": "owner"},
            }]
            candidates = api.get("/api/v1/agents").json()["items"]
            assert candidates[0]["creator"] == updated.json()["agents"][0]["creator"]
            with app.state.db.session() as session:
                assert resolve_agent_model(request, session, session.get(AgentRecord, agent_id))[1] == "model-b"
            assert api.get("/api/v1/agents/" + agent_id).json()["version"] == created.json()["version"]
            assert not requests
    finally:
        import asyncio
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_soul_requires_platform_write_and_user_is_private(tmp_path):
    app, _, engine = make_client(tmp_path)
    endpoint = "/api/v1/platform/contexts/defaults"
    reader = {"x-test-user": "reader"}
    outsider = {"x-test-user": "outsider"}
    try:
        with TestClient(app) as api:
            blank = api.get(endpoint).json()
            assert blank["soul"]
            assert blank == {"version": 0, "soul": blank["soul"], "soul_version": 0, "user": ""}
            assert api.get(endpoint, headers=outsider).json() == blank
            assert api.put(endpoint, json={**blank, "soul": "替换"}).status_code == 422

            payload = {"version": 0, "user": "个人规则\n保留换行"}
            saved = api.put(endpoint, json=payload, headers=reader)
            assert saved.status_code == 200, saved.text
            assert saved.json() == {**blank, "version": 1, "user": payload["user"]}
            assert api.get(endpoint, headers=reader).json() == saved.json()
            assert api.get(endpoint).json() == blank
            assert api.get(endpoint, headers=outsider).json() == blank
            assert api.put(endpoint, json=payload, headers=reader).status_code == 409
            soul_endpoint = endpoint + "/soul"
            soul_payload = {"version": blank["soul_version"], "soul": "全局规则"}
            assert api.put(soul_endpoint, json=soul_payload, headers=reader).status_code == 403
            updated = api.put(soul_endpoint, json=soul_payload)
            assert updated.status_code == 200, updated.text
            assert updated.json() == {**blank, "soul": "全局规则", "soul_version": 1}
            assert api.put(soul_endpoint, json=soul_payload).status_code == 409
            assert api.get(endpoint, headers=reader).json() == {
                **saved.json(), "soul": "全局规则", "soul_version": 1,
            }
            assert api.get(endpoint, headers=outsider).json() == updated.json()
            assert api.put(soul_endpoint, json={"version": 1, "soul": "更新全局规则"}).json() == {
                **blank, "soul": "更新全局规则", "soul_version": 2,
            }
            assert api.put(soul_endpoint, json={"version": 1, "soul": "过时版本"}).status_code == 409
            assert api.get("/api/v1/platform/contexts").status_code == 200
    finally:
        import asyncio
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_agent_profile_exposes_only_agent_content(tmp_path):
    app, _, engine = make_client(tmp_path)
    try:
        with TestClient(app) as api:
            root = "/api/v1/agents"
            assert api.post(root, json={"name": "Invalid", "profiles": {"soul": "override"}}).status_code == 422
            first = api.post(root, json={"name": "First", "visibility": "private", "profiles": {"agents": "协作规则"}})
            assert first.status_code == 201, first.text
            assert first.json()["profiles"] == {"agents": "协作规则"}
            agent_id = first.json()["id"]
            with app.state.db.session() as session:
                row = session.get(AgentRecord, agent_id)
                row.profiles = {**row.profiles, "soul": "历史 SOUL", "user": "历史 USER", "memory": "历史 MEMORY"}
                session.commit()
            endpoint = root + "/" + agent_id
            assert api.get(endpoint).json()["profiles"] == {"agents": "协作规则"}
            assert api.put(endpoint, json={"version": 1, "profiles": {"memory": "override"}}).status_code == 422
            edited = api.put(endpoint, json={"version": 1, "profiles": {"agents": "新规则"}})
            assert edited.status_code == 200, edited.text
            assert edited.json()["profiles"] == {"agents": "新规则"}
    finally:
        import asyncio
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_global_soul_keeps_single_tenant_value_and_ignores_later_legacy_updates(tmp_path):
    app, _, engine = make_client(tmp_path)
    try:
        with app.state.db.session() as session:
            session.add(Tenant(id="tenant-a", name="Tenant A"))
            session.add(PlatformRecord(tenant_id="tenant-a", kind="context", id="settings",
                                       data={"soul": "已有 SOUL", "user": "旧租户文本"}))
            session.commit()
        with engine.begin() as connection:
            initialize_shared_soul(connection)
        with app.state.db.session() as session:
            legacy = session.get(PlatformRecord, ("tenant-a", "context", "settings"))
            legacy.data = {"soul": "更改过的旧 SOUL"}
            session.commit()
        with engine.begin() as connection:
            initialize_shared_soul(connection)
        with TestClient(app) as api:
            endpoint = "/api/v1/platform/contexts/defaults"
            assert api.get(endpoint).json() == {"soul": "已有 SOUL", "soul_version": 1, "user": "", "version": 0}
            assert api.get(endpoint, headers={"x-test-user": "outsider"}).json()["soul"] == "已有 SOUL"
    finally:
        import asyncio
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_upgrade_moves_only_verbatim_builtin_guidance_out_of_saved_soul(tmp_path):
    from app.platform_domain import _LEGACY_CONNECTOR_SOUL_GUIDANCE, _LEGACY_MEMORY_SOUL_GUIDANCE

    app, _, engine = make_client(tmp_path)
    custom = "自定义开头\n\n长期记忆：这里是管理员的备注。"
    with app.state.db.session() as db, db.begin():
        db.add(PlatformRecord(tenant_id=GLOBAL_SOUL_KEY[0], kind=GLOBAL_SOUL_KEY[1], id=GLOBAL_SOUL_KEY[2],
                              version=3, data={"soul": "\n\n".join((
                                  "自定义开头", _LEGACY_MEMORY_SOUL_GUIDANCE, _LEGACY_CONNECTOR_SOUL_GUIDANCE,
                                  "长期记忆：这里是管理员的备注。",
                              ))}))
    try:
        for _ in range(2):
            with engine.begin() as connection:
                initialize_shared_soul(connection)
        with app.state.db.session() as db:
            row = db.get(PlatformRecord, GLOBAL_SOUL_KEY)
            assert row.data["soul"] == custom
            assert row.version == 4
    finally:
        import asyncio
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_upgrade_does_not_publish_legacy_tenant_context_in_multitenant_deployments(tmp_path):
    app, _, engine = make_client(tmp_path)
    try:
        with app.state.db.session() as session:
            session.add_all([Tenant(id="tenant-a", name="Tenant A"), Tenant(id="tenant-b", name="Tenant B")])
            session.add(PlatformRecord(tenant_id="tenant-a", kind="context", id="settings",
                                       data={"soul": "仅限原租户的 SOUL"}))
            session.commit()
        with engine.begin() as connection:
            initialize_shared_soul(connection)
        with app.state.db.session() as session:
            assert session.get(PlatformRecord, GLOBAL_SOUL_KEY).data == {"soul": DEFAULT_SOUL}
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


def test_platform_memory_switches_are_tenant_scoped_and_versioned(tmp_path):
    app, _, engine = make_client(tmp_path)
    path = "/api/v1/platform/memory"
    outsider = {"x-test-user": "outsider"}
    try:
        with app.state.db.session() as db, db.begin():
            for id_, tenant, owner, visibility in (
                ("a", "tenant-a", "owner", "private"),
                ("b", "tenant-b", "outsider", "private"),
                ("template", "tenant-a", "owner", "private_template"),
            ):
                db.add(AgentRecord(id=id_, tenant_id=tenant, owner_id=owner, visibility=visibility,
                                   name=id_, description="", status="published", runtime="agent", tags=[],
                                   model={"provider_id": None, "long_term_memory": False}, profiles={}, capabilities={}))
        with TestClient(app) as api:
            from app.platform_domain import MEMORY_SOURCES, agent_memory_source_enabled, memory_source_enabled
            defaults = list(MEMORY_SOURCES)
            assert api.get(path).json() == {"enabled": True, "version": 0, "sources": defaults}
            disable = {"enabled": False, "version": 0, "sources": ["feedback", "task"]}
            assert api.put(path, json=disable, headers={"x-test-user": "reader"}).status_code == 403
            assert api.put(path, json=disable).json() == {"enabled": False, "version": 1, "sources": ["feedback", "task"]}
            assert api.put(path, json=disable).status_code == 409
            assert api.get(path, headers=outsider).json() == {"enabled": True, "version": 0, "sources": defaults}
            agents = api.get(path + "/agents", params={"q": "a", "limit": 1, "offset": 0}).json()
            assert agents["total"] == 1 and [item["id"] for item in agents["items"]] == ["a"]
            enable = {"enabled": True, "version": agents["items"][0]["version"]}
            assert api.put(path + "/agents/a", json=enable, headers=outsider).status_code == 404
            assert api.put(path + "/agents/a", json=enable, headers={"x-test-user": "reader"}).status_code == 403
            assert api.put(path + "/agents/template", json=enable).status_code == 404
            assert api.put(path + "/agents/a", json=enable).json()["enabled"] is True
            assert api.put(path + "/agents/a", json=enable).status_code == 409
            assert api.get("/api/v1/agents/a").json()["model"]["long_term_memory"] is True
            assert api.get(path).json()["enabled"] is False
            assert api.get(path + "/agents", params={"enabled": False}).json()["total"] == 0
            assert api.get(path + "/agents", params={"visibility": "team"}).json()["total"] == 0
            # Legacy switch-only clients preserve the source selection.
            assert api.put(path, json={"enabled": True, "version": 1}).json() == {
                "enabled": True, "version": 2, "sources": ["feedback", "task"]}
            assert api.put(path, json={"enabled": True, "sources": ["unknown"], "version": 2}).status_code == 422
            with app.state.db.session() as db:
                agent = db.get(AgentRecord, "a")
                assert agent_memory_source_enabled(db, agent, "feedback")
                assert not agent_memory_source_enabled(db, agent, "explicit")
                assert memory_source_enabled(db, "tenant-b", "explicit")
            assert api.put(path, json={"enabled": False, "version": 2}).status_code == 200
            with app.state.db.session() as db:
                assert not memory_source_enabled(db, "tenant-a", "feedback")

    finally:
        engine.dispose()
