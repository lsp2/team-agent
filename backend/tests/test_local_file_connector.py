import asyncio
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

from fastapi.testclient import TestClient

from app.browser_extension.jobs import BrowserJob, now, router
from app.local_file_extension import jobs
from test_platform_providers import make_client


def test_local_file_job_claim_and_completion_are_scoped(tmp_path, monkeypatch):
    app, _, engine = make_client(tmp_path)
    BrowserJob.__table__.create(engine)
    from app.messenger.group_agents import GroupTask
    GroupTask.__table__.create(engine)
    jobs.LocalFileProcessingRecord.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    job_id, client_id = uuid4().hex, str(uuid4())
    checked = []

    def usable_turn(db, actor, session, turn, *, connector):
        checked.append((actor.tenant_id, session, turn, connector))
        return SimpleNamespace(run_input={"local_file_client_id": client_id})

    monkeypatch.setattr(jobs, "usable_turn", usable_turn)
    base = "/api/v1/connectors/browser-extension/jobs"
    try:
        with app.state.db.session() as db, db.begin():
            db.add(BrowserJob(
                id=job_id, tenant_id="tenant-a", user_id="owner", session_id="session", turn_id="turn",
                client_id=client_id, kind="local_file", command=jobs.LocalFileAction(
                    tool="local_file_manage", arguments={"operation": "roots"}, summary="查看授权目录",
                ).model_dump(), status="queued", expires_at=now() + timedelta(minutes=1),
            ))
        with TestClient(app) as api:
            assert api.post(base + "/claim", json={"client_id": client_id}).status_code == 204
            local = {"client_id": client_id, "local_file_connector": True}
            assert api.post(base + "/claim", json=local, headers={"x-test-user": "outsider"}).status_code == 204
            assert api.post(base + "/claim", json=local).json()["id"] == job_id
            finish = base + "/" + job_id + "/finish"
            assert api.post(finish, json={"client_id": client_id, "result": {"text": "fake"}}).status_code == 409
            authorize = base + "/" + job_id + "/authorize"
            assert api.post(authorize, json={"client_id": str(uuid4())}).status_code == 404
            response = api.post(authorize, json={"client_id": client_id}).json()
            assert response["account"] == ["tenant-a", "owner"]
            assert response["job_id"] == job_id
            assert response["action"] == "local_file"
            assert api.post(finish, json={"client_id": client_id, "result": {"text": "directory list"}}).status_code == 204
        assert checked == [("tenant-a", "session", "turn", jobs.CONNECTOR)] * 4
    finally:
        engine.dispose()


def test_enabled_local_file_tools_reach_model_and_return_an_answer(monkeypatch):
    from app import chat_runtime

    calls = []

    async def model(_, __, messages, options):
        calls.append(list(messages))
        assert {tool["function"]["name"] for tool in options["tools"]} == set(jobs.TOOLS)
        if len(calls) == 1:
            yield {"tool_calls": [{"index": 0, "id": "roots", "type": "function",
                "function": {"name": "local_file_manage", "arguments": '{"operation":"roots"}'}}]}, "tool_calls"
        else:
            yield {"content": "已查询本机目录。"}, "stop"

    async def invoke(tool, args):
        assert tool is jobs.TOOLS["local_file_manage"] and args == {"operation": "roots"}
        return {"text": "目录已授权"}

    async def collect():
        return [event async for event in chat_runtime.run_agent(
            None, "model", [{"role": "system", "content": "test"}, {"role": "user", "content": "查看目录"}],
            [], False, None, mcp_tools=jobs.TOOLS, invoke_mcp=invoke)]

    monkeypatch.setattr(chat_runtime, "model_deltas", model)
    updates = asyncio.run(collect())
    assert "目录已授权" in calls[-1][-1]["content"]
    assert ("delta", "已查询本机目录。") in updates
