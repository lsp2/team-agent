import asyncio
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from uuid import uuid4
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from app.chat import ChatSession, ChatTurn
from app.custom_connectors import configured_tools, call_tool
from app.db import Database
from app.identity import create_tenant, create_user
from app.identity.http import COOKIE, token_digest
from app.main import create_app
from app.settings import Settings
from test_identity import database  # noqa: F401


BASE = "/api/v1/connectors/custom"
AGENTS = "/api/v1/agents"
PASSWORD = "test-custom-connector-password"


@pytest.fixture
def accounts(database, tmp_path):
    repo = Path(__file__).resolve().parents[2]
    package = tmp_path / "example.zip"
    subprocess.run([sys.executable, str(repo / "scripts/package-connector-example.py"),
                    "http://testserver", str(package)], check=True)
    app = create_app(Settings(tenant="first"))
    app.state.db = database
    with database.session() as db:
        for tenant in ("first", "second"):
            create_tenant(db, tenant, tenant)
            create_user(db, tenant, "admin", "测试管理员", PASSWORD, "admin")
        create_user(db, "first", "reader", "观察者", PASSWORD, "viewer")
        db.commit()
    with database.engine.begin() as connection:
        Database._seed_connector_skill(connection)
        Database._seed_connector_skill(connection)

    def login(tenant, username):
        client = TestClient(app)
        assert client.post("/api/v1/auth/login", json={"tenant_id": tenant, "username": username,
                                                        "password": PASSWORD}).status_code == 200
        return client
    return login, package.read_bytes()


def publish(client, package, **fields):
    return client.post(BASE, files={"package": ("example.zip", package, "application/zip")},
                       data={"name": "示例", "description": "测试", "version": "1.0.0", **fields})


def new_version(content, version):
    output = BytesIO()
    with ZipFile(BytesIO(content)) as source, ZipFile(output, "w") as target:
        for name in source.namelist():
            data = source.read(name)
            if name in {"manifest.json", "team-agent-connector.json"}:
                fields = json.loads(data)
                fields["version"] = version
                if name == "team-agent-connector.json":
                    fields["build_id"] = uuid4().hex
                data = json.dumps(fields)
            target.writestr(name, data)
    return output.getvalue()


def test_release_bindings_removal_is_tenant_scoped(accounts):
    login, package = accounts
    admin, reader, outside = login("first", "admin"), login("first", "reader"), login("second", "admin")
    assert publish(reader, package).status_code == 403
    assert publish(admin, package, version="1.0.1").status_code == 422
    assert publish(admin, package).status_code == 201
    assert publish(outside, package).status_code == 201
    assert reader.get(BASE + "/example_echo/download").content == package
    assert reader.delete(BASE + "/example_echo", params={"version": "1.0.0"}).status_code == 403
    connector = "custom.example_echo"
    assert connector in {item["id"] for item in reader.get(AGENTS + "/local-connectors").json()["items"]}
    assert admin.get("/api/v1/skills", params={"filter": "builtin"}).json()["items"][0]["name"] == "连接器插件开发"

    def create(client, visibility):
        response = client.post(AGENTS, json={"name": "绑定测试", "visibility": visibility,
                                            "capabilities": {"mcp": ["local.browser", connector]}})
        assert response.status_code == 201, response.text
        return response.json()

    agent = create(admin, "private")
    template = create(admin, "private_template")
    other_agent = create(outside, "private")
    updated = new_version(package, "1.0.1")
    assert publish(admin, package, target="example_echo").status_code == 409
    assert publish(admin, updated, target="wrong_id", version="1.0.1").status_code == 422
    assert publish(admin, updated, target="example_echo", version="1.0.1").status_code == 201
    assert admin.get(f"{AGENTS}/{agent['id']}").json()["capabilities"]["mcp"] == ["local.browser", connector]
    assert admin.delete(BASE + "/example_echo", params={"version": "1.0.0"}).status_code == 409
    assert admin.delete(BASE + "/example_echo", params={"version": "1.0.1"}).status_code == 204
    for item in (agent, template):
        row = admin.get(f"{AGENTS}/{item['id']}").json()
        assert row["capabilities"]["mcp"] == ["local.browser"]
        assert row["version"] == item["version"] + 1
        assert admin.put(f"{AGENTS}/{item['id']}", json={
            "version": row["version"], "capabilities": {"mcp": [connector]},
        }).status_code == 409
    assert connector in outside.get(f"{AGENTS}/{other_agent['id']}").json()["capabilities"]["mcp"]
    assert reader.get(BASE + "/example_echo/download").status_code == 404
    assert publish(admin, package).status_code == 409
    assert any(event["action"] == "connector.delete" for event in admin.get("/api/v1/governance/audit").json()["items"])


def test_browser_job_scope_finish_and_revocation(accounts, database):
    login, package = accounts
    admin = login("first", "admin")
    login_details = admin.get("/api/v1/auth/me").json()
    owner = login_details["user_id"]
    assert publish(admin, package).status_code == 201
    connector = "custom.example_echo"
    agent = admin.post(AGENTS, json={"name": "调用测试", "visibility": "private",
                                    "capabilities": {"mcp": [connector]}}).json()
    session_id, turn_id, client_id = uuid4().hex, uuid4().hex, uuid4()
    with database.session() as db, db.begin():
        db.add(ChatSession(id=session_id, tenant_id="first", owner_id=owner, agent_id=agent["id"], agent_name="调用测试"))
        db.flush()
        db.add(ChatTurn(id=turn_id, conversation_id=session_id, request_id=str(uuid4()),
                        text="测试", model="mock", max_steps=10, skills=[], attachments=[]))

    with database.session() as db:
        entry = next(iter(configured_tools(db, "first", [connector]).values()))
    digest = token_digest(admin.cookies[COOKIE])

    async def run(delete_while_running):
        task = asyncio.create_task(call_tool(database, digest, client_id, session_id, turn_id, entry, {"text": "hello"}))
        scope = {"client_id": str(client_id), "scope": ["first", owner]}
        claim = await asyncio.to_thread(admin.post, BASE + "/jobs/claim", json=scope)
        assert claim.status_code == 200, claim.text
        job = claim.json()
        assert (job["slug"], job["tool"], job["arguments"]) == ("example_echo", "echo", {"text": "hello"})
        result = {"client_id": str(client_id), "text": "hello"}
        if delete_while_running:
            assert admin.delete(BASE + "/example_echo", params={"version": "1.0.0"}).status_code == 204
        response = admin.post(BASE + "/jobs/" + job["id"] + "/finish", json=result)
        assert response.status_code == (403 if delete_while_running else 204)
        expected = {"error": "当前智能体已停用此连接器"} if delete_while_running else {"text": "hello"}
        assert await asyncio.wait_for(task, timeout=3) == expected

    assert admin.post(BASE + "/jobs/claim", json={"client_id": str(client_id),
                                                 "scope": ["second", owner]}).status_code == 403
    asyncio.run(run(False))
    asyncio.run(run(True))
