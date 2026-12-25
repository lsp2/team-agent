import asyncio
import json
from dataclasses import replace
from datetime import timedelta

from fastapi import HTTPException, Request
from fastapi.testclient import TestClient
import httpx
import pytest

from app.agents_domain.models import now
from app.collaboration import Board, router, step
from app.collaboration_worker import claim, execute, parse_plan, save_step_result
from app.expert_teams import Team, router as teams
from app.identity import get_principal
from app.identity.models import Department, Role, Tenant, User
from test_platform_providers import make_client

PATH = "/api/v1/collaboration"


def test_team_board_schedules_parent_and_child_using_owned_permissions(tmp_path):
    app, _, engine = make_client(tmp_path)
    from app.skills_domain.models import SkillFile
    SkillFile.__table__.create(engine)
    Board.__table__.create(engine)
    Team.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    app.include_router(teams, prefix="/api/v1")
    test_principal = app.dependency_overrides[get_principal]

    def principal(request: Request):
        actor = test_principal(request)
        if actor.user_id == "owner":
            return replace(actor, username="owner", display_name="任务创建者")
        return actor

    app.dependency_overrides[get_principal] = principal
    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="测试"))
        db.add(Role(tenant_id="tenant-a", slug="owner", permissions=["agents.read", "agents.write"]))
        db.add(Department(id="department-a", tenant_id="tenant-a", name="测试部门", code="test"))
        db.add(User(id="owner", tenant_id="tenant-a", username="owner", display_name="测试",
                    password_hash="fixture", role="owner", department_id="department-a"))
        db.commit()

    calls = []
    agents = {}
    slow_started = asyncio.Event()
    slow_cancelled = asyncio.Event()

    async def model(request):
        messages = json.loads(request.content)["messages"]
        calls.append(messages)
        if "保持运行" in messages[1]["content"]:
            slow_started.set()
            try:
                await asyncio.Future()
            finally:
                slow_cancelled.set()
        if "仅返回 JSON 数组" in messages[0]["content"]:
            assert "负责检查项编写" in messages[1]["content"]
            assert "负责最终验收" in messages[1]["content"]
            reply = json.dumps([
                {"title": "准备", "instruction": "准备检查项", "agent_id": agents["specialist"]},
                {"title": "验收", "instruction": "依据检查项验收", "parent": 0},
            ])
        elif "父任务结果" in messages[1]["content"]:
            assert "检查项已完成" in messages[1]["content"]
            reply = "验收完成"
        else:
            reply = "检查项已完成"
        if json.loads(request.content).get("stream"):
            data = json.dumps({"choices": [{"delta": {"content": reply}, "finish_reason": "stop"}]})
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                  text=f"data: {data}\n\ndata: [DONE]\n\n")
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
            for name, description in (
                ("coordinator", "负责任务分工"), ("executor", "负责最终验收"), ("specialist", "负责检查项编写"),
            ):
                response = api.post("/api/v1/agents", json={
                    "name": name, "description": description, "status": "published", "model": {"provider_id": provider["id"]},
                })
                assert response.status_code == 201, response.text
                agents[name] = response.json()["id"]
            team_response = api.post("/api/v1/expert-teams", json={"name": "测试专家团", "concurrency": 2, "members": list(agents.values())})
            assert team_response.status_code == 201, team_response.text
            team = team_response.json()["id"]
            assert "concurrency" not in team_response.json()
            with app.state.db.session() as db, db.begin():
                legacy = db.get(Team, team)
                legacy.definition = {**legacy.definition, "concurrency": 1}
            options = api.get(PATH + "/options").json()
            assert options["teams"][0]["id"] == team
            candidate = next(item for item in options["agents"] if item["id"] == agents["specialist"])
            assert candidate["tags"] == []
            assert candidate["visibility"] == "private"
            assert candidate["creator"]["display_name"] == "测试"
            assert api.get(PATH + "/options", headers={"x-test-user": "reader"}).json()["teams"] == []

            payload = dict(name="协作任务", max_parallel=2, team_id=team, agent_ids=[], coordinator_id=agents["coordinator"],
                           executor_id=agents["executor"], background="项目背景", goal="给出结论", constraints="保留依据",
                           acceptance="可复查", auto_dispatch=True, auto_advance=False)
            assert api.post(PATH, json={**payload, "agent_ids": list(agents.values())}).status_code == 422
            assert api.post(PATH, json={**payload, "executor_id": "not-a-member"}).status_code == 422
            response = api.post(PATH, json=payload)
            assert response.status_code == 201, response.text
            record = response.json()
            assert record["state"] == "queued"
            assert record["creator_username"] == "owner"
            assert record["started_at"] is None
            board_id = record["id"]
            matching = api.get(PATH, params={"q": " 作任 ", "lanes": "triage"}).json()
            assert matching["has_active"] and matching["items"][0]["lane"] == "triage"
            assert matching["items"][0]["id"] == board_id
            assert matching["items"][0]["creator"]["display_name"] == "任务创建者"
            hidden = api.get(PATH, params={"q": "作任", "lanes": "completed"}).json()
            assert hidden["items"] == [] and hidden["has_active"]
            assert api.get(PATH, params={"q": "%"}).json()["items"] == []
            assert api.get(PATH, params={"lanes": "invalid"}).status_code == 422
            assert api.get(PATH, headers={"x-test-user": "reader"}).json()["items"] == []
            path = PATH + "/" + board_id
            assert api.get(path, headers={"x-test-user": "reader"}).status_code == 404
            asyncio.run(process(board_id))
            planned = api.get(path).json()
            assert [item["agent_id"] for item in planned["steps"]] == [agents["specialist"], agents["executor"]]
            assert planned["creator"]["display_name"] == "任务创建者"
            assert planned["creator"]["username"] == "owner"
            assert planned["started_at"] is not None
            assert api.get(PATH).json()["items"][0]["started_at"] == planned["started_at"]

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
            assert final["started_at"] == planned["started_at"]
            assert all(word in calls[-1][1]["content"] for word in ("项目背景", "给出结论", "保留依据", "可复查"))
            assert final["steps"][1]["output"] == "验收完成"
            finished = api.get(PATH, params=[("lanes", "completed"), ("lanes", "running")]).json()
            assert not finished["has_active"]
            assert finished["items"][0]["lane"] == "completed"
            assert "output" not in finished["items"][0]["steps"][1]

            # A failed second delivery must not erase the step's first upload on manual retry.
            retry = api.post(PATH, json={**payload, "auto_dispatch": False}).json()
            retry_path = PATH + "/" + retry["id"]
            asyncio.run(process(retry["id"]))
            previous = {"id": "one", "entry_id": "entry-one", "name": "already.docx", "size": 100}
            with app.state.db.session() as db, db.begin():
                row = db.get(Board, retry["id"])
                row.state = "failed"
                row.steps = [{**row.steps[0], "state": "failed", "artifacts": [previous],
                              "error": "第 99 节不存在", "tools": [{"name": "office_write_word", "status": "running"}]},
                             row.steps[1]]
                retry_version = row.version
            assert api.post(retry_path + "/steps/0/actions", json={
                "action": "run", "version": retry_version}).status_code == 200
            asyncio.run(process(retry["id"]))
            retried = api.get(retry_path).json()
            assert retried["steps"][0]["artifacts"] == [previous]
            assert retried["steps"][0]["state"] == "completed"
            assert "already.docx" in calls[-1][1]["content"] and "第 99 节不存在" in calls[-1][1]["content"]

            manual = api.post(PATH, json={**payload, "auto_dispatch": False, "auto_triage": False}).json()
            manual_id = manual["id"]
            manual_path = PATH + "/" + manual_id
            assert manual["phase"] == "triage" and manual["state"] == "queued"
            assert "auto_triage" not in manual["definition"]
            asyncio.run(process(manual_id))
            manual = api.get(manual_path).json()
            assert manual["state"] == "waiting"
            assert all(item["state"] == "pending" for item in manual["steps"])
            assert claim(app.state.db) is None
            with app.state.db.session() as db:
                row = db.get(Board, manual_id)
                row.state = "waiting"
                row.steps = [step("准备", "保持运行", agents["coordinator"]),
                             step("独立步骤", "独立完成", agents["executor"]),
                             step("验收", "检查父任务", agents["executor"], 0)]
                db.commit()
            assert api.post(manual_path + "/steps/2/actions", json={"action": "run", "version": manual["version"]}).status_code == 409
            paused_board = api.post(manual_path + "/actions", json={"action": "pause", "version": manual["version"]}).json()
            assert paused_board["state"] == "paused"
            assert claim(app.state.db) is None
            resumed_board = api.post(manual_path + "/actions", json={"action": "resume", "version": paused_board["version"]}).json()
            queued = api.post(manual_path + "/actions", json={"action": "advance", "version": resumed_board["version"]}).json()
            assert queued["state"] == "queued"
            paused_queue = api.post(manual_path + "/actions", json={"action": "pause", "version": queued["version"]}).json()
            assert paused_queue["state"] == "paused" and claim(app.state.db) is None
            requeued = api.post(manual_path + "/actions", json={"action": "resume", "version": paused_queue["version"]}).json()
            assert requeued["state"] == "queued"

            async def pause_running_step():
                work = asyncio.create_task(process(manual_id))
                try:
                    await asyncio.wait_for(slow_started.wait(), 3)
                    async with asyncio.timeout(3):
                        while True:
                            running = (await asyncio.to_thread(api.get, manual_path)).json()
                            if running["steps"][1]["state"] == "completed":
                                break
                            await asyncio.sleep(0.02)
                    assert running["steps"][0]["state"] == "running"
                    assert running["steps"][1]["output"] == "检查项已完成"
                    response = await asyncio.to_thread(api.post, manual_path + "/steps/0/actions",
                                                       json={"action": "pause", "version": running["version"]})
                    assert response.status_code == 200, response.text
                    await asyncio.wait_for(slow_cancelled.wait(), 4)
                    await work
                finally:
                    if not work.done():
                        work.cancel()
                        await asyncio.gather(work, return_exceptions=True)

            asyncio.run(pause_running_step())
            stopped = api.get(manual_path).json()
            assert [item["state"] for item in stopped["steps"]] == ["paused", "completed", "pending"]
            assert stopped["steps"][0]["output"] is None
            assert stopped["steps"][1]["output"]
            adjust = {"action": "assign", "version": stopped["version"], "agent_id": agents["executor"], "instruction": "手工调整"}
            assert api.post(manual_path + "/steps/0/actions", json=adjust,
                            headers={"x-test-user": "reader"}).status_code == 404
            edited = api.post(manual_path + "/steps/0/actions", json=adjust).json()
            assert edited["steps"][0]["instruction"] == "手工调整"
            assert edited["steps"][0]["agent_id"] == agents["executor"]
            assert api.post(manual_path + "/steps/0/actions", json={"action": "run", "version": edited["version"]}).status_code == 200
            asyncio.run(process(manual_id))
            result = api.get(manual_path).json()
            assert [item["state"] for item in result["steps"]] == ["completed", "completed", "pending"]
            assert claim(app.state.db) is None
            assert "手工调整" in calls[-1][1]["content"]
            assert api.post(manual_path + "/steps/2/actions", json={"action": "run", "version": result["version"]}).status_code == 200
            asyncio.run(process(manual_id))
            assert api.get(manual_path).json()["state"] == "completed"

            assert api.get(manual_path).json()["candidate_names"] == {
                id_: name for name, id_ in agents.items()
            }
            slow_started = asyncio.Event()
            slow_cancelled = asyncio.Event()
            direct = {**payload, "auto_dispatch": False, "auto_triage": False}
            old = api.post(PATH, json={**direct, "goal": "保持运行"}).json()
            reset_path = PATH + "/" + old["id"]
            assert old["phase"] == "triage" and old["steps"] == []

            async def restart_running_board():
                async with httpx.AsyncClient(transport=httpx.MockTransport(model)) as client:
                    app.state.platform_http = client
                    job = claim(app.state.db)
                    assert job and job[0] == old["id"]
                    work = asyncio.create_task(execute(app.state, *job))
                    try:
                        await asyncio.wait_for(slow_started.wait(), 3)
                        running = (await asyncio.to_thread(api.get, reset_path)).json()
                        assert running["phase"] == "triage" and running["busy"] and running["steps"] == []
                        path = reset_path + "/restart"
                        updated = {**direct, "name": "新协作", "version": running["version"]}
                        assert (await asyncio.to_thread(
                            api.post, path, json=updated, headers={"x-test-user": "reader"},
                        )).status_code == 404
                        assert (await asyncio.to_thread(
                            api.post, path, json={**updated, "version": old["version"]},
                        )).status_code == 409
                        response = await asyncio.to_thread(api.post, path, json=updated)
                        assert response.status_code == 200, response.text
                        restarted = response.json()
                        assert restarted["id"] == old["id"]
                        assert not restarted["busy"] and restarted["steps"] == [] and restarted["phase"] == "triage"
                        assert restarted["definition"]["name"] == "新协作"
                        assert restarted["state"] == "queued"
                        assert running["started_at"] and restarted["started_at"] is None
                        assert restarted["creator_username"] == old["creator_username"]
                        await asyncio.to_thread(save_step_result, app.state.db, *job, (0, "旧执行的结果", None))
                        await asyncio.wait_for(slow_cancelled.wait(), 4)
                        await work
                        assert (await asyncio.to_thread(api.get, reset_path)).json()["steps"] == []
                    finally:
                        if not work.done():
                            work.cancel()
                            await asyncio.gather(work, return_exceptions=True)

            asyncio.run(restart_running_board())
            asyncio.run(process(old["id"]))
            replanned = api.get(reset_path).json()
            assert replanned["state"] == "waiting"
            assert all(item["state"] == "pending" for item in replanned["steps"])
            reset = api.post(reset_path + "/restart", json={
                **direct, "auto_advance": True, "version": replanned["version"],
            }).json()
            assert reset["phase"] == "triage" and reset["steps"] == []
            asyncio.run(process(old["id"]))
            replanned = api.get(reset_path).json()
            assert replanned["state"] == "waiting"
            assert [item["title"] for item in replanned["steps"]] == ["准备", "验收"]
            assert claim(app.state.db) is None
            assert api.post(reset_path + "/steps/0/actions", json={"action": "run", "version": replanned["version"]}).status_code == 200
            asyncio.run(process(old["id"]))
            advancing = api.get(reset_path).json()
            assert advancing["phase"] == "execute_children" and advancing["state"] == "queued"
            asyncio.run(process(old["id"]))
            assert api.get(reset_path).json()["state"] == "completed"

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
        parse_plan('[{"title":"环","instruction":"执行","parent":0}]', ["agent"], "agent")
    with pytest.raises(HTTPException, match="任务计划无效"):
        parse_plan('[{"title":"越界","instruction":"执行","agent_id":"unknown"}]', ["agent"], "agent")
