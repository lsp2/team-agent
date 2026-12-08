import asyncio
import json
from datetime import timedelta

from fastapi import HTTPException
from fastapi.testclient import TestClient
import httpx
import pytest

from app.agents_domain.models import now
from app.collaboration import Board, router
from app.collaboration_worker import claim, execute, parse_plan
from app.expert_teams import Team, router as teams
from app.identity.models import Role, Tenant, User
from test_platform_providers import make_client

PATH = "/api/v1/collaboration"


def test_team_board_schedules_parent_and_child_using_owned_permissions(tmp_path):
    app, _, engine = make_client(tmp_path)
    Board.__table__.create(engine)
    Team.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    app.include_router(teams, prefix="/api/v1")
    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="测试"))
        db.add(Role(tenant_id="tenant-a", slug="owner", permissions=["agents.read", "agents.write"]))
        db.add(User(id="owner", tenant_id="tenant-a", username="owner", display_name="测试",
                    password_hash="fixture", role="owner"))
        db.commit()

    calls = []
    agents = {}

    async def model(request):
        messages = json.loads(request.content)["messages"]
        calls.append(messages)
        if "仅返回 JSON 数组" in messages[0]["content"]:
            reply = json.dumps([
                {"title": "准备", "instruction": "准备检查项", "agent_id": agents["executor"]},
                {"title": "验收", "instruction": "依据检查项验收", "parent": 0},
            ])
        elif "父任务结果" in messages[1]["content"]:
            assert "检查项已完成" in messages[1]["content"]
            reply = "验收完成"
        else:
            reply = "检查项已完成"
        return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": reply}}]})

    async def process(expected):
        async with httpx.AsyncClient(transport=httpx.MockTransport(model)) as client:
            app.state.platform_http = client
            job = claim(app.state.db)
            assert job and job[0] == expected
            assert claim(app.state.db) is None
            await execute(app.state, *job)

    try:
        with TestClient(app) as api:
            provider = api.post("/api/v1/platform/providers", json={
                "provider": "compatible", "display_name": "测试供应商", "url": "https://model.example/v1",
                "models": [{"name": "default", "display_name": "默认", "kind": "llm", "enabled_by_default": True}],
            }).json()
            for name in ("coordinator", "executor"):
                response = api.post("/api/v1/agents", json={
                    "name": name, "status": "published", "model": {"provider_id": provider["id"]},
                })
                assert response.status_code == 201, response.text
                agents[name] = response.json()["id"]
            team_response = api.post("/api/v1/expert-teams", json={"name": "测试专家团", "members": list(agents.values())})
            assert team_response.status_code == 201, team_response.text
            team = team_response.json()["id"]
            assert api.get(PATH + "/options").json()["teams"][0]["id"] == team
            assert api.get(PATH + "/options", headers={"x-test-user": "reader"}).json()["teams"] == []

            payload = dict(name="协作任务", max_parallel=2, team_id=team, agent_ids=[], coordinator_id=agents["coordinator"],
                           executor_id=agents["executor"], background="项目背景", goal="给出结论", constraints="保留依据",
                           acceptance="可复查", auto_dispatch=True, auto_triage=True, auto_advance=False)
            assert api.post(PATH, json={**payload, "agent_ids": list(agents.values())}).status_code == 422
            assert api.post(PATH, json={**payload, "executor_id": "not-a-member"}).status_code == 422
            response = api.post(PATH, json=payload)
            assert response.status_code == 201, response.text
            record = response.json()
            assert record["state"] == "queued"
            board_id = record["id"]
            assert api.get(PATH, headers={"x-test-user": "reader"}).json()["items"] == []
            path = PATH + "/" + board_id
            assert api.get(path, headers={"x-test-user": "reader"}).status_code == 404
            asyncio.run(process(board_id))
            assert api.get(path).json()["steps"][0]["agent_id"] == agents["coordinator"]

            asyncio.run(process(board_id))
            waiting = api.get(path).json()
            assert waiting["state"] == "waiting"
            assert [item["state"] for item in waiting["steps"]] == ["completed", "pending"]
            assert claim(app.state.db) is None
            assert api.post(path + "/actions", json={"action": "advance", "version": record["version"]}).status_code == 409
            assert api.post(path + "/actions", json={"action": "advance", "version": waiting["version"]}).status_code == 200
            asyncio.run(process(board_id))
            final = api.get(path).json()
            assert final["state"] == "completed"
            assert all(word in calls[-1][1]["content"] for word in ("项目背景", "给出结论", "保留依据", "可复查"))
            assert final["steps"][1]["output"] == "验收完成"
            assert "output" not in api.get(PATH).json()["items"][0]["steps"][1]

            response = api.post(PATH, json={**payload, "team_id": None, "agent_ids": list(agents.values())})
            next_board = response.json()["id"]
            assert claim(app.state.db)[0] == next_board
            with app.state.db.session() as db:
                db.get(Board, next_board).lease_until = now() - timedelta(seconds=1)
                db.commit()
            assert claim(app.state.db) is None
            assert api.get(PATH + "/" + next_board).json()["state"] == "failed"
    finally:
        engine.dispose()


def test_triage_rejects_invalid_dependencies_and_non_member_assignments():
    with pytest.raises(HTTPException, match="任务计划无效"):
        parse_plan('[{"title":"环","instruction":"执行","parent":0}]', ["agent"], "agent", "agent")
    with pytest.raises(HTTPException, match="任务计划无效"):
        parse_plan('[{"title":"越界","instruction":"执行","agent_id":"unknown"}]', ["agent"], "agent", "agent")
