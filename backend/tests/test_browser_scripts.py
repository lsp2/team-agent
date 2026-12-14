from dataclasses import replace
from io import BytesIO
import json
from uuid import uuid4
from zipfile import ZipFile

from fastapi import Request
from fastapi.testclient import TestClient

from app.agents_domain.models import AgentRecord
from app.browser_extension.jobs import BrowserJob, add_job, router as jobs
from app.browser_scripts import catalog
from app.browser_scripts.jobs import ScriptAction, configured_tools, tool_definition
from app.chat import ChatSession, ChatTurn
from app.data_extension.releases import ASSETS as DATA_ASSETS
from app.identity.http import get_principal
from app.identity.models import Tenant
from test_platform_providers import make_client


def test_standalone_package_isolated_from_data_extension(tmp_path, monkeypatch):
    studio = tmp_path / "dist"
    studio.mkdir()
    (studio / "browser-script-studio.html").write_text("<!doctype html>", encoding="utf-8")
    monkeypatch.setattr(catalog, "STUDIO", studio)
    catalog.package_revision.cache_clear()
    try:
        with ZipFile(BytesIO(catalog.package(None))) as package:
            manifest = json.loads(package.read("manifest.json"))
            assert manifest["key"] != json.loads((DATA_ASSETS / "manifest.json").read_text(encoding="utf-8"))["key"]
            assert manifest["name"] == "浏览器远程执行扩展"
            assert manifest["minimum_chrome_version"] == "109"
            assert {"browser-page-headings.js", "browser-table-rows.js", "studio/browser-script-studio.html"} <= set(package.namelist())
        assert catalog.read_release(catalog.package(None), catalog.MANIFEST["version"]) == catalog.Catalog()
    finally:
        catalog.package_revision.cache_clear()


def test_script_catalog_and_jobs_are_account_and_connector_scoped(tmp_path, monkeypatch):
    studio = tmp_path / "dist"
    studio.mkdir()
    (studio / "browser-script-studio.html").write_text("<!doctype html>", encoding="utf-8")
    monkeypatch.setattr(catalog, "STUDIO", studio)
    catalog.package_revision.cache_clear()
    app, _, engine = make_client(tmp_path)
    app.include_router(catalog.router, prefix="/api/v1")
    app.include_router(jobs, prefix="/api/v1")
    original = app.dependency_overrides[get_principal]

    def principal(request: Request):
        actor = original(request)
        if actor.user_id == "owner":
            return replace(actor, permissions=actor.permissions | {"connectors.browser.publish", "uploads.write"})
        return actor

    app.dependency_overrides[get_principal] = principal
    for model in (ChatSession, ChatTurn, BrowserJob):
        model.__table__.create(engine)
    client_id, session_id, turn_id = str(uuid4()), uuid4().hex, uuid4().hex
    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="Tenant A"))
        db.flush()
        db.add(AgentRecord(id="agent", tenant_id="tenant-a", owner_id="owner", name="Agent", description="", visibility="private",
                           runtime="user", tags=[], status="published", model={}, capabilities={"mcp": [catalog.CONNECTOR]}, profiles={}))
        db.add(ChatSession(id=session_id, tenant_id="tenant-a", owner_id="owner", agent_id="agent", agent_name="Agent"))
        db.add(ChatTurn(id=turn_id, conversation_id=session_id, request_id=str(uuid4()), text="test", model="fixture", max_steps=2,
                        skills=[], attachments=[], run_input={"script_client_id": client_id}))
        db.commit()

    root = "/api/v1/connectors/browser-scripts/catalog"
    tools = [{"id": "assets", "name": "Assets", "description": "Read assets", "script": "table_rows",
              "page_url": "https://business.example/#/assets"}]
    tools.append({"id": "search", "name": "Search", "description": "Search assets", "script": "custom",
                  "page_url": "https://business.example/#/assets",
                  "program": {"source": "return (await api.get({q: args.keyword})).items",
                              "parameters": {"keyword": "Search term"}, "endpoint": "/api/search"}})
    try:
        with TestClient(app) as client:
            account = ["tenant-a", "owner"]
            response = client.put(root, json={"tools": tools, "revision": None, "account": account})
            assert response.status_code == 200, response.text
            published = response.json()
            assert client.put(root, json={"tools": tools, "revision": None, "account": account}).status_code == 409
            assert client.get(root, headers={"x-test-user": "outsider"}).json()["tools"] == []
            assert client.put(root, json={"tools": tools, "revision": published["revision"], "account": account}, headers={"x-test-user": "reader"}).status_code == 403
            assert client.put(root, json={"tools": [{**tools[0], "script": "arbitrary_source"}],
                                         "revision": published["revision"], "account": account}).status_code == 422
            assert client.put(root, json={"tools": tools, "revision": published["revision"],
                                          "account": ["tenant-b", "owner"]}).status_code == 409
            with app.state.db.session() as db, db.begin():
                class Actor:
                    tenant_id = "tenant-a"
                    user_id = "owner"

                entry = configured_tools(db, "tenant-a")["mcp_browserscript__assets"]
                command = ScriptAction(revision=entry.revision, tool_id=entry.tool.id, script=entry.tool.script,
                                       page_url=str(entry.tool.page_url), table_number=1)
                job_id = add_job(db, Actor, client_id, session_id, turn_id, command, "script")

                custom = configured_tools(db, "tenant-a")["mcp_browserscript__search"]
                assert tool_definition(custom.tool)["function"]["parameters"]["required"] == ["keyword"]
                assert custom.tool.program.source == tools[1]["program"]["source"]
                with ZipFile(BytesIO(catalog.package(catalog.latest(db, "tenant-a")))) as archive:
                    assert json.loads(archive.read("tools.json"))["tools"][1]["program"]["parameters"] == {"keyword": "Search term"}

            queue = "/api/v1/connectors/browser-extension/jobs"
            assert client.post(queue + "/claim", json={"client_id": client_id}).status_code == 204
            assert client.post(queue + "/claim", json={"client_id": client_id, "data_connector": True}).status_code == 204
            claimed = client.post(queue + "/claim", json={"client_id": client_id, "script_connector": True})
            assert claimed.json()["id"] == job_id
            endpoint = queue + "/" + job_id
            assert client.post(endpoint + "/authorize", json={"client_id": client_id}).status_code == 404
            assert client.post(endpoint + "/authorize", json={"client_id": client_id, "script_connector": True}).json()["script"] == "table_rows"
            assert client.post(endpoint + "/finish", json={"client_id": client_id, "result": {"text": "{}"}}).status_code == 204
    finally:
        catalog.package_revision.cache_clear()
        engine.dispose()
