from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest
from pydantic import TypeAdapter, ValidationError

from app.automation.schedule import Schedule, next_run


def local(year, month, day, hour=0, minute=0, second=0):
    return datetime(year, month, day, hour, minute, second, tzinfo=ZoneInfo("Asia/Shanghai"))


def schedule(**data):
    return TypeAdapter(Schedule).validate_python(data)


@pytest.mark.parametrize(("configuration", "after", "expected"), [
    ({"kind": "periodic", "period": "day", "time": "09:00"}, local(2026, 12, 5, 9), local(2026, 12, 6, 9)),
    ({"kind": "periodic", "period": "week", "time": "09:00", "weekday": 1},
     local(2026, 12, 5), local(2026, 12, 7, 9)),
    ({"kind": "periodic", "period": "month", "time": "09:00", "day": 31},
     local(2026, 4, 1), local(2026, 5, 31, 9)),
    ({"kind": "periodic", "period": "year", "time": "09:00", "day": 29, "month": 2},
     local(2028, 3, 1), local(2032, 2, 29, 9)),
    ({"kind": "interval", "every": 2, "unit": "second"}, local(2026, 12, 5), local(2026, 12, 5, second=2)),
    ({"kind": "interval", "every": 5, "unit": "minute", "weekdays": [1, 2, 3, 4, 5]},
     local(2026, 12, 4, 23, 59), local(2026, 12, 7)),
    ({"kind": "once", "date": "2026-12-06", "time": "09:00"}, local(2026, 12, 5), local(2026, 12, 6, 9)),
    ({"kind": "once", "date": "2026-12-06", "time": "09:00"}, local(2026, 12, 6, 9), None),
])
def test_next_run(configuration, after, expected):
    result = next_run(schedule(**configuration), "Asia/Shanghai", after.astimezone(timezone.utc))
    assert result == expected
    assert result is None or result.tzinfo is timezone.utc


@pytest.mark.parametrize("configuration", [
    {"kind": "periodic", "period": "week", "time": "09:00"},
    {"kind": "periodic", "period": "year", "time": "09:00", "day": 30, "month": 2},
    {"kind": "interval", "every": 0, "unit": "hour"},
    {"kind": "interval", "every": 1, "unit": "hour", "weekdays": [8]},
    {"kind": "once", "date": "2026-12-05", "time": "09:00+08:00"},
])
def test_invalid_schedule(configuration):
    with pytest.raises(ValidationError):
        schedule(**configuration)


def test_automation_api_executes_with_bound_skills_and_revokes_access(tmp_path):
    import asyncio
    from dataclasses import replace
    import json
    from types import SimpleNamespace

    import httpx
    from fastapi import Request
    from fastapi.testclient import TestClient

    from app.automation import runner
    from app.automation.routes import router
    from app.automation.tasks import AutomationRun, AutomationTask
    from app.identity import get_principal
    from app.identity.models import Department, Role, Tenant, User
    from app.personal_files.routes import router as files_router
    from app.settings import Settings
    from app.uploads.service import Upload
    from app.skills_domain.models import SkillBinding, SkillFile, SkillRecord
    from test_chat_files import MemoryObjects
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    app.state.config = Settings()
    app.include_router(router, prefix="/api/v1")
    app.include_router(files_router, prefix="/api/v1")
    for table in (Department.__table__, SkillFile.__table__, AutomationTask.__table__, AutomationRun.__table__, Upload.__table__):
        table.create(engine)
    normal_principal = app.dependency_overrides[get_principal]

    def principal(request: Request):
        actor = normal_principal(request)
        if actor.user_id == "reader":
            return replace(actor, permissions=frozenset({"agents.read"}))
        if request.headers.get("x-test-no-files") == "true":
            return actor
        return replace(actor, permissions=actor.permissions | {"uploads.read", "uploads.write"})

    app.dependency_overrides[get_principal] = principal
    skill_id = "a" * 32
    unbound_skill_id = "b" * 32
    calls = []
    app.state.store = SimpleNamespace(available=True, bucket="test", _client=MemoryObjects())

    def model(request):
        calls.append(json.loads(request.content))
        if calls[-1]["messages"][-1]["role"] == "tool":
            assert json.loads(calls[-1]["messages"][-1]["content"])["name"] == "摘要.md"
            delta = {"content": "生成的后台结果"}
        else:
            assert any(item["function"]["name"] == "save_session_file" for item in calls[-1]["tools"])
            delta = {"tool_calls": [{"index": 0, "id": "call-file", "type": "function", "function": {
                "name": "save_session_file", "arguments": json.dumps({"name": "摘要.md", "content": "实际生成文件"}),
            }}]}
        data = json.dumps({"choices": [{"delta": delta}]})
        return httpx.Response(200, text=f"data: {data}\n\ndata: [DONE]\n\n",
                              headers={"content-type": "text/event-stream"})

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(model))
    path = "/api/v1/automation"
    try:
        with app.state.db.session() as db, db.begin():
            db.add(Tenant(id="tenant-a", name="A"))
            db.add(Role(tenant_id="tenant-a", slug="owner", permissions=["agents.read", "agents.write", "uploads.read", "uploads.write"]))
            db.add(Department(id="root", tenant_id="tenant-a", name="Root", code="root", manager_user_id="owner"))
            db.add(User(id="owner", tenant_id="tenant-a", username="owner", password_hash="unused",
                        display_name="Owner", role="owner", department_id="root"))
            db.add_all([SkillRecord(id=id_, tenant_id="tenant-a", owner_id="owner", name=id_, content="技能测试文本")
                        for id_ in (skill_id, unbound_skill_id)])
        with TestClient(app) as api:
            provider = api.post("/api/v1/platform/providers", json={
                "provider": "compatible", "display_name": "Local", "url": "https://models.example/v1",
                "models": [{"name": "model", "display_name": "Model", "kind": "llm", "enabled_by_default": True}],
            }).json()
            agent = api.post("/api/v1/agents", json={
                "name": "后台智能体", "status": "published", "model": {"provider_id": provider["id"]},
                "capabilities": {"skills": [skill_id], "tools": ["platform.files"]},
            }).json()
            data = {"agent_id": agent["id"], "name": "汇总", "description": "输出摘要", "skill_ids": [skill_id],
                    "schedule": {"kind": "periodic", "period": "day", "time": "09:00"}}
            assert api.get(path + "/agents").json()["items"] == []
            candidates = api.get(path + "/agents", params={"candidates": True}).json()["items"]
            assert [item["id"] for item in candidates] == [agent["id"]]
            assert api.post(path + "/tasks", json=data, headers={"x-test-user": "reader"}).status_code == 403
            assert api.post(path + "/tasks", json={**data, "skill_ids": [unbound_skill_id]}).status_code == 422
            response = api.post(path + "/tasks", json=data)
            assert response.status_code == 201, response.text
            task = response.json()
            resource = path + "/tasks/" + task["id"]
            assert [item["id"] for item in api.get(path + "/agents").json()["items"]] == [agent["id"]]
            assert api.get(path + "/agents", headers={"x-test-user": "outsider"}).json()["items"] == []
            assert api.get(resource, headers={"x-test-user": "outsider"}).status_code == 404
            assert api.get(resource, headers={"x-test-user": "reader"}).status_code == 404
            assert api.put(resource, json={"name": "新汇总"}).json()["name"] == "新汇总"
            assert api.post(resource + "/operation", json={"action": "run"}).json()["queued"]
            job = runner.claim_run(app.state.db)
            assert job is not None and job.task_id == task["id"]
            from app.chat_files import SaveFileInput
            validated = runner.save_run_artifact(app.state, job, SaveFileInput(name="trial.md", content="draft", validate_only=True))
            assert validated["validated"] and not validated["saved"]
            assert app.state.store._client.writes == 0
            assert runner.claim_run(app.state.db) is None
            assert api.post(resource + "/operation", json={"action": "delete"}).status_code == 409
            asyncio.run(runner.execute_run(app.state, job))
            run = api.get(resource).json()["runs"][0]
            assert run["status"] == "completed", run
            assert run["output"] == "生成的后台结果"
            assert run["file_folder_id"]
            assert list(app.state.store._client.objects.values()) == ["实际生成文件".encode()]
            assert "技能测试文本" in calls[0]["messages"][0]["content"]
            assert "输出摘要" in calls[0]["messages"][-1]["content"]
            assert api.get(resource).json()["task"]["next_run_at"] == task["next_run_at"]

            assert api.post(resource + "/operation", json={"action": "run"}).status_code == 200
            with app.state.db.session() as db, db.begin():
                db.get(SkillBinding, ("tenant-a", agent["id"], skill_id)).enabled = False
            job = runner.claim_run(app.state.db)
            asyncio.run(runner.execute_run(app.state, job))
            detail = api.get(resource).json()
            assert detail["runs"][0]["status"] == "failed"
            assert detail["task"]["enabled"] is False
            assert len(calls) == 2

            # A deletion snapshot must cover all pages, exclude running jobs, and
            # distinguish explicitly confirmed directories from retained files.
            from app.agents_domain.models import now
            from app.personal_files.entries import Entry, create_entry
            from app.personal_files.sources import automation_origin
            from app.identity.http import principal_for_account

            failed_id = detail["runs"][0]["id"]
            active_id = "c" * 32
            with app.state.db.session() as db, db.begin():
                actor = principal_for_account(db, "tenant-a", "owner")
                preserved = create_entry(db, actor, "", "保留目录", origin=automation_origin(failed_id))
                preserved_id = preserved.id
                db.add(AutomationRun(id=active_id, task_id=task["id"], trigger="manual", status="running",
                                     scheduled_at=now(), started_at=now()))
                db.get(AutomationTask, task["id"]).active_run_id = active_id
            page = api.get(resource + "/runs", params={"limit": 1}).json()
            assert page["total"] == 3 and page["deletable_total"] == 2 and len(page["items"]) == 1
            second = api.get(resource + "/runs", params={"limit": 1, "offset": 1}).json()
            assert second["items"][0]["id"] != page["items"][0]["id"]
            plan = api.post(resource + "/runs/deletion-plan", json={"ids": None}).json()["items"]
            assert {item["id"] for item in plan} == {run["id"], failed_id}
            assert any(item["folder_id"] == preserved_id for item in plan)
            items = [{"id": run["id"], "folder_id": run["file_folder_id"]},
                     {"id": failed_id, "folder_id": None}, {"id": active_id, "folder_id": None}]
            assert api.post(resource + "/runs/delete", json={"items": items},
                            headers={"x-test-user": "reader"}).status_code == 403
            assert api.post(resource + "/runs/delete", json={"items": items},
                            headers={"x-test-no-files": "true"}).status_code == 403
            assert api.post(resource + "/runs/delete", json={"items": items},
                            headers={"x-test-user": "outsider"}).status_code == 404
            assert api.post(resource + "/runs/delete", json={"items": items}).json() == {
                "deleted": 2, "folders_deleted": 1, "skipped": 1,
            }
            assert api.get(resource + "/runs").json()["total"] == 1
            with app.state.db.session() as db, db.begin():
                assert db.get(Entry, preserved_id).deleted_at is None
                assert db.get(Entry, run["file_folder_id"]).deleted_at is not None
                from sqlalchemy import select
                child = db.scalar(select(Entry).where(Entry.parent_id == run["file_folder_id"]))
                assert child.deleted_at is not None
                assert db.get(Upload, child.upload_id).status == "deleting"
                assert db.get(AutomationRun, active_id) is not None
                db.get(AutomationTask, task["id"]).active_run_id = None
            assert api.get(path + "/agents").json()["items"][0]["id"] == agent["id"]
            assert api.post(resource + "/operation", json={"action": "delete"}).json()["deleted"]
            assert api.get(path + "/agents").json()["items"] == []
    finally:
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_chat_can_create_an_owned_task_through_configured_toolset(tmp_path, monkeypatch):
    import asyncio
    import json
    from uuid import uuid4

    import httpx
    from fastapi.testclient import TestClient

    from app.automation import tools
    from app.automation.routes import router
    from app.automation.tasks import AutomationRun, AutomationTask
    from app.chat import ChatSession, ChatTurn, router as chat_router
    from app.identity import Principal
    from app.settings import Settings
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    app.state.config = Settings()
    for table in (AutomationTask.__table__, AutomationRun.__table__, ChatSession.__table__, ChatTurn.__table__):
        table.create(engine)
    app.state.store = None
    app.include_router(chat_router, prefix="/api/v1")
    app.include_router(router, prefix="/api/v1")
    principal = Principal(tenant_id="tenant-a", user_id="owner", display_name="Owner", session_id="fixture",
                          role="owner", permissions=frozenset({"agents.read", "agents.write"}))
    monkeypatch.setattr(tools, "principal_for_digest", lambda db, digest: principal)
    scheduled = {"name": "定时汇总", "description": "总结会议纪要", "skill_ids": [],
                 "schedule": {"kind": "interval", "every": 30, "unit": "second", "weekdays": [1, 5]}}

    def model(request):
        body = json.loads(request.content)
        if body["messages"][-1]["role"] == "tool":
            assert json.loads(body["messages"][-1]["content"])["task"]["name"] == scheduled["name"]
            delta = {"content": "已创建"}
        else:
            assert any(tool["function"]["name"] == "create_scheduled_task" for tool in body["tools"])
            delta = {"tool_calls": [{"index": 0, "id": "call-create", "type": "function", "function": {
                "name": "create_scheduled_task", "arguments": json.dumps(scheduled),
            }}]}
        data = json.dumps({"choices": [{"delta": delta}]})
        return httpx.Response(200, text=f"data: {data}\n\ndata: [DONE]\n\n",
                              headers={"content-type": "text/event-stream"})

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(model))
    try:
        with TestClient(app, headers={"Authorization": "Bearer " + "x" * 43}) as api:
            provider = api.post("/api/v1/platform/providers", json={
                "provider": "compatible", "display_name": "Local", "url": "https://models.example/v1",
                "models": [{"name": "model", "display_name": "Model", "kind": "llm", "enabled_by_default": True}],
            }).json()
            agent = api.post("/api/v1/agents", json={
                "name": "有任务工具的智能体", "status": "published", "model": {"provider_id": provider["id"]},
                "capabilities": {"tools": [tools.AUTOMATION_TOOLSET]},
            }).json()
            conversation = api.post("/api/v1/conversations", json={"agent_id": agent["id"]}).json()["id"]
            response = api.post(f"/api/v1/conversations/{conversation}/turns", json={
                "request_id": str(uuid4()), "text": "创建一个定时任务",
            })
            assert response.status_code == 200, response.text
            updates = [json.loads(line) for line in response.iter_lines()]
            assert updates[-1]["type"] == "done", updates
            tasks = api.get("/api/v1/automation/tasks", params={"agent_id": agent["id"]}).json()["items"]
            assert len(tasks) == 1
            assert tasks[0]["schedule"] == scheduled["schedule"]
    finally:
        asyncio.run(app.state.platform_http.aclose())
        engine.dispose()


def test_due_tasks_preserve_weekday_and_do_not_repeat_expired_run(tmp_path, monkeypatch):
    from contextlib import contextmanager
    from datetime import timedelta
    from types import SimpleNamespace

    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from app.automation import runner
    from app.automation.schedule import utc
    from app.automation.tasks import AutomationRun, AutomationTask

    engine = create_engine(f"sqlite:///{tmp_path / 'schedules.db'}")
    for table in (AutomationTask.__table__, AutomationRun.__table__):
        table.create(engine)

    @contextmanager
    def session():
        with Session(engine) as db:
            yield db

    database = SimpleNamespace(session=session)
    saturday = local(2026, 12, 5, 10)
    friday = saturday - timedelta(days=1)
    monday = local(2026, 12, 7)
    clock = saturday
    monkeypatch.setattr(runner, "now", lambda: utc(clock))
    fields = {"tenant_id": "tenant", "owner_id": "owner", "agent_id": "agent", "agent_name": "Agent",
              "name": "Automate", "description": "Run", "timezone": "Asia/Shanghai", "skill_ids": []}
    try:
        with session() as db, db.begin():
            interval = {"kind": "interval", "every": 5, "unit": "minute", "weekdays": [1, 2, 3, 4, 5]}
            once = {"kind": "once", "date": "2026-12-05", "time": "09:00"}
            db.add(AutomationTask(id="interval", schedule=interval, next_run_at=utc(friday), **fields))
            db.add(AutomationTask(id="once", schedule=once, next_run_at=utc(saturday - timedelta(hours=1)), **fields))
        assert runner.claim_run(database) is None
        with session() as db:
            assert utc(db.get(AutomationTask, "interval").next_run_at) == monday
        job = runner.claim_run(database)
        assert job.task_id == "once"
        assert runner.claim_run(database) is None

        clock = saturday + timedelta(seconds=runner.LEASE_SECONDS + 1)
        assert runner.claim_run(database) is None
        with session() as db:
            assert db.get(AutomationRun, job.run_id).status == "interrupted"
            assert db.get(AutomationTask, "once").next_run_at is None
        assert runner.claim_run(database) is None

        clock = monday
        job = runner.claim_run(database)
        assert job.task_id == "interval"
        with session() as db:
            assert db.get(AutomationRun, job.run_id).trigger == "schedule"
            assert utc(db.get(AutomationTask, "interval").next_run_at) == monday + timedelta(minutes=5)
    finally:
        engine.dispose()
