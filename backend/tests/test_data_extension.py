from io import BytesIO
import json
from zipfile import ZipFile

import pytest
from pydantic import ValidationError

from app.data_extension import releases
from app.data_extension.config import Catalog
from app.data_extension.releases import archive_catalog, package_catalog


@pytest.fixture(autouse=True)
def studio_assets(tmp_path, monkeypatch):
    if not (releases.STUDIO / "extension-studio.html").is_file():
        studio = tmp_path / "studio"
        studio.mkdir()
        (studio / "extension-studio.html").write_text("<!doctype html>")
        monkeypatch.setattr(releases, "STUDIO", studio)
    releases.package_revision.cache_clear()


def sample(**tool):
    return {
        "platforms": [{"id": "sales", "name": "Sales", "login_url": "https://sales.example/login"}],
        "tools": [{
            "id": "find", "platform_id": "sales", "name": "Find", "description": "Find sales items",
            "url": "https://sales.example/api/items", "parameters": ["q"], "fields": ["/items"],
            "dynamic_headers": ["x-client"], **tool,
        }],
    }


def test_package_contains_definitions_and_only_built_in_executable_assets():
    catalog = Catalog.model_validate(sample(script="return { items: data.items.slice(0, 5) };"))
    package = package_catalog(catalog, "1.0.3")
    with ZipFile(BytesIO(package)) as files:
        manifest = json.loads(files.read("manifest.json"))
        assert manifest["version"] == "1.0.3"
        assert manifest["minimum_chrome_version"] == "109"
        assert {"browser-page-headings.js", "browser-table-rows.js"} <= set(files.namelist())
        assert "cookies" not in manifest["permissions"]
        assert "host_permissions" not in manifest
        assert manifest["background"]["service_worker"] in files.namelist()
        assert "studio/extension-studio.html" in files.namelist()
        assert b'studio/extension-studio.html' in files.read("popup.html")
    assert archive_catalog(package, "1.0.3") == catalog


@pytest.mark.parametrize("changes", [
    {"headers": {"Authorization": "Bearer example"}},
    {"headers": {"Cookie": "sid=example"}},
    {"url": "https://other.example/api"},
    {"url": "https://sales.example/api?access_token=example"},
    {"method": "POST", "body": {"filters": {"password": "example"}}},
    {"parameters": ["session_id"]},
    {"fields": []},
])
def test_release_rejects_credentials_cross_origin_and_unbounded_results(changes):
    with pytest.raises(ValidationError):
        Catalog.model_validate(sample(**changes))


def test_archive_rejects_replaced_executable():
    catalog = Catalog.model_validate(sample())
    package = package_catalog(catalog, "1.0.3")
    from fastapi import HTTPException

    output = BytesIO()
    with ZipFile(BytesIO(package)) as original, ZipFile(output, "w") as changed:
        for name in original.namelist():
            changed.writestr(name, b"modified" if name == "background.js" else original.read(name))
    with pytest.raises(HTTPException) as error:
        archive_catalog(output.getvalue(), "1.0.3")
    assert error.value.status_code == 422


def unsigned_package(catalog, version):
    source = package_catalog(catalog, version)
    output = BytesIO()
    with ZipFile(BytesIO(source)) as original, ZipFile(output, "w") as generated:
        for name in original.namelist():
            content = original.read(name)
            if name == "tools.json":
                body = json.loads(content)
                body.pop("fingerprint")
                content = json.dumps(body)
            generated.writestr(name, content)
    return output.getvalue()


def test_publisher_can_upload_studio_package_and_download_published_catalog(tmp_path):
    from dataclasses import replace

    from fastapi import Request
    from fastapi.testclient import TestClient

    from app.identity import get_principal
    from app.identity.models import Tenant
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    app.include_router(releases.router, prefix="/api/v1")
    app.state.config = None
    principal = app.dependency_overrides[get_principal]

    def publisher(request: Request):
        actor = principal(request)
        return replace(actor, permissions=actor.permissions | {"connectors.browser.publish", "uploads.write"}) if actor.user_id == "owner" else actor

    app.dependency_overrides[get_principal] = publisher
    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="A"))
        db.commit()

    root = "/api/v1/connectors/data-extension"
    catalog = Catalog.model_validate(sample())
    first_version = releases.next_release_number(releases.BUILTIN_PATCH)
    package = unsigned_package(catalog, first_version)
    try:
        with TestClient(app) as client:
            assert client.get(root).json()["version"] == releases.BUILTIN
            with ZipFile(BytesIO(client.get(root + "/download").content)) as archive:
                assert json.loads(archive.read("tools.json"))["starter"] is True
            endpoint = root + "/releases?version=" + first_version
            assert client.post(endpoint, content=package, headers={"x-test-user": "reader"}).status_code == 403
            response = client.post(endpoint, content=package)
            assert response.status_code == 201, response.text
            assert response.json()["tool_count"] == 1
            assert response.json()["next_version"] == releases.next_release_number(releases.version_order(first_version))
            assert client.get(root, headers={"x-test-user": "outsider"}).json()["version"] == releases.BUILTIN
            content = client.get(root + "/download").content
            assert archive_catalog(content, first_version) == catalog
            with ZipFile(BytesIO(content)) as archive:
                assert json.loads(archive.read("tools.json"))["fingerprint"] == response.json()["fingerprint"]
            items = client.get("/api/v1/agents/local-connectors").json()["items"]
            assert items[-1]["id"] == "local.data" and items[-1]["tools"] == ["Find"]
            other = client.get("/api/v1/agents/local-connectors", headers={"x-test-user": "outsider"}).json()["items"]
            assert next(item for item in other if item["id"] == "local.data")["tools"] == []

            remote = root + "/catalog.json"
            reader = {"x-test-user": "reader"}
            current = client.get(remote, headers=reader)
            assert current.headers["cache-control"] == "private, no-store"
            assert current.json()["catalog"] == catalog.model_dump(mode="json")
            assert not current.json()["can_publish"]
            assert client.get(remote, headers={"x-test-user": "outsider"}).json()["catalog"] is None
            params = {"tenant_id": "tenant-a", "user_id": "owner", "revision": current.json()["revision"]}
            changed = sample()
            changed["tools"][0]["name"] = "New tool name"
            assert client.put(remote, json=changed, params=params, headers=reader).status_code == 403
            assert client.put(remote, json=changed, params={**params, "user_id": "other"}).status_code == 409
            assert client.put(remote, json=sample(headers={"Authorization": "Bearer fixture"}), params=params).status_code == 422
            published = client.put(remote, json=changed, params=params)
            assert published.status_code == 200, published.text
            assert published.json()["catalog"]["tools"][0]["name"] == "New tool name"
            assert client.put(remote, json=changed, params=params).json()["revision"] == published.json()["revision"]
            assert client.put(remote, json=sample(), params=params).status_code == 409
            assert client.get(remote, headers=reader).json()["revision"] == published.json()["revision"]
            items = client.get("/api/v1/agents/local-connectors").json()["items"]
            assert items[-1]["tools"] == ["New tool name"]
    finally:
        engine.dispose()


def test_data_job_is_claimed_only_by_matching_extension_and_rechecks_agent_binding(tmp_path):
    from datetime import datetime, timezone
    from uuid import uuid4

    from fastapi.testclient import TestClient

    from app.agents_domain.models import AgentRecord
    from app.browser_extension import jobs as browser
    from app.chat import ChatSession, ChatTurn
    from app.data_extension.jobs import DataAction, PrivateDataCatalog, check_data_job, configured_data_tools
    from app.identity.models import Tenant
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    app.include_router(browser.router, prefix="/api/v1")
    for table in (ChatSession, ChatTurn, browser.BrowserJob):
        table.__table__.create(engine)
    client_id = str(uuid4())
    session_id, turn_id = uuid4().hex, uuid4().hex
    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="A"))
        db.flush()
        catalog = Catalog.model_validate(sample(parameters=["q", {"name": "limit", "type": "integer", "required": True}]))
        db.add(releases.DataRelease(tenant_id="tenant-a", patch=1, catalog=catalog.model_dump(mode="json"),
                                    description="", published_at=datetime.now(timezone.utc)))
        db.add(AgentRecord(id="agent", tenant_id="tenant-a", owner_id="owner", name="Agent", description="", visibility="private",
                           runtime="user", tags=[], status="published", model={}, capabilities={"mcp": ["local.data"]}, profiles={}))
        db.add(ChatSession(id=session_id, tenant_id="tenant-a", owner_id="owner", agent_id="agent", agent_name="Agent"))
        db.add(ChatTurn(id=turn_id, conversation_id=session_id, request_id=str(uuid4()), text="test", model="fixture", max_steps=2,
                        skills=[], attachments=[]))
        db.flush()
        tool = configured_data_tools(db, "tenant-a")["mcp_browserdata__find"]
        schema = tool.definition["function"]["parameters"]
        assert schema["properties"]["limit"] == {"type": "integer"}
        assert schema["required"] == ["limit"]
        assert schema["properties"]["q"]["type"] == "string"

        class Owner:
            tenant_id = "tenant-a"
            user_id = "owner"

        command = DataAction(catalog=tool.connector.fingerprint, tool_id=tool.name, arguments={"q": "A", "limit": 10})
        first = browser.add_job(db, Owner, client_id, session_id, turn_id, command, "data")
        db.commit()

    root = "/api/v1/connectors/browser-extension/jobs"
    claim = {"client_id": client_id, "data_connector": True}
    result = {"client_id": client_id, "result": {"text": "{\"/items\":[]}", "name": "Find"}}
    try:
        with TestClient(app) as client:
            assert client.post(root + "/claim", json={"client_id": client_id}).status_code == 204
            assert client.post(root + "/claim", json=claim, headers={"x-test-user": "other"}).status_code == 204
            assert client.post(root + "/claim", json=claim).json()["id"] == first
            endpoint = root + "/" + first
            assert client.post(endpoint + "/finish", json=result).status_code == 409
            assert client.post(endpoint + "/authorize", json={"client_id": client_id}).json()["account"] == ["tenant-a", "owner"]
            assert client.post(endpoint + "/finish", json=result).status_code == 204
            local = PrivateDataCatalog.model_validate({
                "revision": "a" * 64,
                "tools": [{"id": "local", "name": "Local", "description": "Local fixture"}],
            })
            with app.state.db.session() as db:
                turn = db.get(ChatTurn, turn_id)
                turn.run_input = {"private_data_catalog": local.model_dump(mode="json"), "data_client_id": client_id}
                private_tools = configured_data_tools(db, "tenant-a", local)
                local_action = DataAction(catalog=local.revision, tool_id=private_tools["mcp_browserdata__local"].name, arguments={})
                local_job = browser.add_job(db, Owner, client_id, session_id, turn_id, local_action, "data")
                db.commit()
            assert client.post(root + "/claim", json=claim).json()["id"] == local_job
            assert client.post(f"{root}/{local_job}/authorize", json={"client_id": client_id}).status_code == 200
            with app.state.db.session() as db:
                actor = type("Actor", (), {"tenant_id": "tenant-a", "user_id": "owner", "allows": lambda *_: True})()
                with pytest.raises(releases.HTTPException, match="本机工具配置或浏览器连接已变更"):
                    check_data_job(db, actor, session_id, turn_id, local_action.model_dump(), str(uuid4()))
                db.get(ChatTurn, turn_id).run_input = None
                db.commit()
            with app.state.db.session() as db:
                assert db.get(browser.BrowserJob, first).result["text"] == result["result"]["text"]
                second = browser.add_job(db, Owner, client_id, session_id, turn_id, command, "data")
                db.commit()
            assert client.post(root + "/claim", json=claim).json()["id"] == second
            with app.state.db.session() as db:
                db.get(AgentRecord, "agent").capabilities = {"mcp": []}
                db.commit()
            assert client.post(f"{root}/{second}/authorize", json={"client_id": client_id}).status_code == 403
    finally:
        engine.dispose()


def test_login_preserves_spa_route_and_accepts_a_same_origin_post_probe():
    data = sample()
    platform = data["platforms"][0] | {
        "login_url": "https://sales.example/#/auth/login",
        "probe": {"url": "https://sales.example/api/account", "method": "POST", "body": {"limit": 1}},
    }
    data["platforms"] = [platform]
    definition = Catalog.model_validate(data).platforms[0]
    assert str(definition.login_url).endswith("/#/auth/login")
    assert definition.probe.method == "POST" and definition.probe.body == {"limit": 1}
    with pytest.raises(ValidationError):
        Catalog.model_validate(data | {"platforms": [platform | {"login_url": "https://sales.example/#/auth/login?access_token=example"}]})
    with pytest.raises(ValidationError):
        Catalog.model_validate(data | {"platforms": [platform | {"probe": platform["probe"] | {"body": {"code2fa": "example"}}}]})


def test_draft_model_uses_an_independent_provider_and_rejects_executable_source(monkeypatch):
    from types import SimpleNamespace

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.identity.http import get_principal

    calls = []
    result = {"id": "read_assets", "name": "Read assets", "description": "Read business table", "browser_script": "table_rows"}

    class Provider:
        def __init__(self, client, base, key):
            calls.append((base, key))

        async def chat(self, payload):
            calls.append(payload)
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(result)))])

    monkeypatch.setattr(releases, "ModelProvider", Provider)
    app = FastAPI()
    app.include_router(releases.router)
    app.state.skills_client = None
    app.state.config = SimpleNamespace(browser_script_model_url="https://draft.example/v1",
                                       browser_script_model_key="fixture", browser_script_model_name="draft-model")
    app.dependency_overrides[get_principal] = lambda: SimpleNamespace(allows=lambda permission: permission in {"agents.read", "agents.write"})
    with TestClient(app) as client:
        response = client.post("/connectors/data-extension/script-draft", json={"task": "Read the asset list"})
        assert response.status_code == 200
        assert response.json() == result
        assert calls[0] == ("https://draft.example/v1", "fixture")
        assert calls[1].model == "draft-model"
        result["script"] = "return document.cookie"
        assert client.post("/connectors/data-extension/script-draft", json={"task": "Read assets"}).status_code == 422


def test_browser_script_catalog_is_read_only_and_capability_is_independent():
    from app.data_extension.config import CONNECTOR, SCRIPT_CONNECTOR
    from app.data_extension.jobs import PrivateDataCatalog, configured_data_tools

    body = sample()
    entry = {**body["tools"][0], "id": "page_title", "browser_script": "page_headings",
             "url": "https://sales.example/#/assets", "fields": ["/title"], "parameters": [], "dynamic_headers": []}
    catalog = Catalog.model_validate({**body, "tools": [*body["tools"], entry]})
    assert catalog.tools[1].browser_script == "page_headings"
    for changes in ({"browser_script": "any_javascript"}, {"script": "return 1"},
                    {"url": "https://other.example/#/assets"}, {"method": "POST"},
                    {"url": "https://sales.example/#/assets?token=fixture"}):
        with pytest.raises(ValidationError):
            Catalog.model_validate({**body, "tools": [{**entry, **changes}]})

    local = PrivateDataCatalog.model_validate({
        "revision": "a" * 64, "tools": [
            {"id": "find", "name": "Find", "description": "HTTP query"},
            {"id": "page_title", "name": "Title", "description": "Read page", "browser_script": True},
        ],
    })
    assert set(configured_data_tools(None, "tenant-a", local, {CONNECTOR})) == {"mcp_browserdata__find"}
    tools = configured_data_tools(None, "tenant-a", local, {SCRIPT_CONNECTOR})
    assert list(tools) == ["mcp_browserscript__page_title"]
    assert tools["mcp_browserscript__page_title"].connector.key == SCRIPT_CONNECTOR


def test_bundled_upgrade_keeps_existing_catalog_and_allocates_next_version():
    from types import SimpleNamespace

    existing = SimpleNamespace(patch=1, catalog=Catalog.model_validate(sample()).model_dump(mode="json"))
    version = releases.BUILTIN
    assert releases.release_version(None) == version
    assert releases.release_version(existing) == version
    assert releases.catalog_from(existing).tools[0].id == "find"
    next_version = releases.next_release_number(releases.BUILTIN_PATCH)
    assert releases.expected_version(existing, next_version) == releases.BUILTIN_PATCH + 1
    catalog = releases.catalog_from(existing)
    upgraded = package_catalog(catalog, releases.release_version(existing))
    assert archive_catalog(upgraded, version) == catalog
    with ZipFile(BytesIO(upgraded)) as archive:
        bundle = json.loads(archive.read("tools.json"))
        assert bundle["platforms"][0]["name"] == "Sales"
        assert bundle["tools"][0]["name"] == "Find"
        assert bundle["fingerprint"] == releases.fingerprint(catalog, version)
        assert bundle["package_revision"] == releases.package_revision()


def test_tool_fields_accept_types_and_aliases_while_upgrading_legacy_definitions():
    legacy = Catalog.model_validate(sample()).tools[0]
    assert legacy.parameters[0].name == "q"
    assert legacy.parameters[0].type == "string"
    assert legacy.fields[0].pointer == "/items"

    tool = Catalog.model_validate(sample(
        parameters=[{"name": "limit", "type": "number", "default": 10},
                    {"name": "enabled", "type": "boolean", "default": False}],
        fields=[{"pointer": "/data/items", "name": "条目"}],
    )).tools[0]
    assert tool.parameters[0].input_schema() == {"type": "number", "default": 10}
    assert tool.parameters[1].accepts(False) and not tool.parameters[1].accepts("false")
    assert tool.fields[0].name == "条目"
    with pytest.raises(ValidationError):
        Catalog.model_validate(sample(parameters=[{"name": "limit", "type": "number", "default": True}]))


def test_explicit_login_definition_contains_field_names_only():
    definition = sample()
    platform = definition["platforms"][0]
    platform.update(
        api_login={
            "url": "https://sales.example/api/login", "username_field": "email",
            "password_field": "password", "code_field": "otp", "token_pointer": "/access_token",
        },
        probe_url="https://sales.example/api/me",
        probe_success={"pointer": "/active", "value": True},
    )
    catalog = Catalog.model_validate(definition)
    assert catalog.platforms[0].api_login.username_field == "email"
    fields = {"url": "https://sales.example/api/login", "fields": [
        {"name": "workspace", "label": "工作区"},
        {"name": "pin", "label": "口令", "secret": True, "required": False},
    ]}
    previous = platform["api_login"]
    platform["api_login"] = fields
    flexible = Catalog.model_validate(definition)
    assert archive_catalog(package_catalog(flexible, "1.0.8"), "1.0.8") == flexible
    platform["api_login"] = previous
    assert archive_catalog(package_catalog(catalog, "1.0.6"), "1.0.6") == catalog
    for changes in ({"password": "private"}, {"url": "https://other.example/login"}, {"url": "https://sales.example/api/me"}):
        original = platform["api_login"]
        platform["api_login"] = {**original, **changes}
        with pytest.raises(ValidationError):
            Catalog.model_validate(definition)
        platform["api_login"] = original
    definition["tools"][0]["url"] = "https://sales.example/api/login?alias=true"
    with pytest.raises(ValidationError):
        Catalog.model_validate(definition)


def test_post_body_parameters_publish_with_scalar_schema_and_reject_unsafe_paths():
    parameter = {
        "name": "min_price", "type": "number", "required": True,
        "description": "最低价格", "body_pointer": "/filters/minPrice",
    }
    catalog = Catalog.model_validate(sample(method="POST", body={"filters": {"onlyStocked": True}}, parameters=[parameter]))
    tool = catalog.tools[0]
    assert tool.parameters[0].input_schema() == {"type": "number", "description": "最低价格"}
    assert tool.parameters[0].body_path == ("filters", "minPrice")
    assert archive_catalog(package_catalog(catalog, releases.BUILTIN), releases.BUILTIN) == catalog
    with pytest.raises(ValidationError, match="仅 POST"):
        Catalog.model_validate(sample(parameters=[parameter]))
    with pytest.raises(ValidationError, match="正文参数路径"):
        Catalog.model_validate(sample(method="POST", parameters=[parameter, {
            "name": "other", "body_pointer": "/filters",
        }]))
    for bad_path in ("/filters/token", "/filters/__proto__", "/filters/"):
        with pytest.raises(ValidationError, match="正文参数路径"):
            Catalog.model_validate(sample(method="POST", parameters=[parameter | {"body_pointer": bad_path}]))
