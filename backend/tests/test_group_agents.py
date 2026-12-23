from contextlib import contextmanager
from types import SimpleNamespace
from uuid import uuid4
import asyncio

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.db import Base
from app.identity import get_principal, Principal
from app.identity.models import Department
from app.identity.service import create_tenant, create_user
from app.messenger.membership import sync_memberships
from app.messenger.models import Message
from app.messenger.routes import router
from app.messenger.group_agents import router as groups, GroupTask
from app.messenger import group_worker
from app.platform_domain import PlatformRecord
from app.skills_domain.models import SkillRecord, SkillFile


def test_group_agent_queue_collaboration_and_resources(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'group-agents.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)

    @contextmanager
    def session():
        with sessions() as db:
            yield db

    app = FastAPI()
    app.state.db = SimpleNamespace(available=True, session=session)
    app.state.store = None
    app.include_router(router, prefix="/api/v1")
    app.include_router(groups, prefix="/api/v1")
    with sessions.begin() as db:
        create_tenant(db, "workspace", "Workspace")
        root = db.scalar(select(Department).where(Department.tenant_id == "workspace"))
        admin = create_user(db, "workspace", "admin", "Admin", "password123", "admin", root.id)
        root.manager_user_id = admin.id
        dept = Department(id=uuid4().hex, tenant_id="workspace", name="Other", code="other", parent_id=root.id)
        db.add(dept)
        db.flush()
        member = create_user(db, "workspace", "member", "Member", "password123", "owner", root.id)
        outsider = create_user(db, "workspace", "other", "Other", "password123", "owner", dept.id)
        dept.manager_user_id = outsider.id
        db.add(PlatformRecord(tenant_id="workspace", kind="provider", id="model", data={"name": "Provider"}))
        skill = SkillRecord(id=uuid4().hex, tenant_id="workspace", owner_id=admin.id, name="分析技能", description="test", content="skill", visibility="team")
        db.add(skill)
        db.flush()
        db.add(SkillFile(skill_id=skill.id, path="scripts/test.py", data=b"print(1)", size=8))
        sync_memberships(db, "workspace")
        root_id, dept_id, skill_id = root.id, dept.id, skill.id
        admin_id, member_id, other_id = admin.id, member.id, outsider.id

    def principal(request: Request):
        id_ = request.headers.get("x-test-user", admin_id)
        return Principal(tenant_id="workspace", user_id=id_, role="admin" if id_ == admin_id else "owner",
                         display_name="Test", session_id="fixture", permissions=frozenset({"*"}) if id_ == admin_id else frozenset())
    app.dependency_overrides[get_principal] = principal
    base = "/api/v1/messenger/groups/" + root_id
    member_headers = {"x-test-user": member_id}
    msg_path = "/api/v1/messenger/conversations/group:" + root_id + "/messages"
    monkeypatch.setattr(group_worker, "resolve_agent_model_for_state", lambda *_: (SimpleNamespace(), "fake"))
    with TestClient(app) as api:
        copy = api.post(base + "/skills/" + skill_id)
        assert copy.status_code == 200, copy.text
        copied = copy.json()["id"]
        assert api.post(base + "/skills/" + skill_id).json()["id"] == copied
        with sessions() as db:
            assert db.get(SkillFile, (copied, "scripts/test.py")).data == b"print(1)"
        parent = api.put(base + "/agents/new", json={"name": "协调者", "provider_id": "model", "tools": ["agents.delegate"], "tags": ["协调"]})
        assert parent.status_code == 200, parent.text
        lead = parent.json()["id"]
        initial = api.get(base + "/agents/" + lead).json()
        assert initial["tags"] == ["协调"]
        updated = api.put(base + "/agents/" + lead, json={"name": "协调者", "provider_id": "model",
            "tools": ["agents.delegate"], "tags": ["协调", "报告"], "version": initial["version"]})
        assert updated.status_code == 200, updated.text
        assert updated.json()["version"] == initial["version"] + 1
        assert api.put(base + "/agents/" + lead, json={"name": "旧", "provider_id": "model",
            "version": initial["version"]}).status_code == 409
        assert api.get(base + "/agents/" + lead, headers=member_headers).status_code == 403
        assert api.get(base + "/libraries", params={"agent_id": lead}).status_code == 200
        child = api.put(base + "/agents/new", json={"name": "专家", "provider_id": "model"})
        assert child.status_code == 200, child.text
        expert = child.json()["id"]
        assert api.put(base + "/agents/new", json={"name": "禁止", "provider_id": "model"}, headers=member_headers).status_code == 403
        assert api.get("/api/v1/messenger/groups/" + dept_id + "/agents", headers=member_headers).status_code == 404
        request_id = str(uuid4())
        headers = {**member_headers, "Authorization": "Bearer " + "a" * 43}
        data = {"client_id": request_id, "text": "分析资料", "agent_ids": [lead]}
        sent = api.post(msg_path, json=data, headers=headers)
        assert sent.status_code == 201, sent.text
        assert sent.json()["text"].startswith("@协调者")
        assert api.post(msg_path, json=data, headers=headers).status_code == 201
        tasks = api.get(base + "/tasks", headers=member_headers).json()["items"]
        assert len(tasks) == 1
        task_id = tasks[0]["id"]

        async def fake_run(service, model, messages, attachments, tools_enabled, *args, **kwargs):
            if kwargs.get("mcp_tools", {}).get("delegate_group_agent"):
                yield "delta", "开始协作"
                yield "trace", {"id": "delegate", "kind": "tool", "title": "委托", "status": "running"}
                result = await kwargs["invoke_mcp"](kwargs["mcp_tools"]["delegate_group_agent"], {"agent_id": expert, "instruction": "分析数据"})
                assert result["status"] == "completed", result
                yield "trace", {"id": "delegate", "kind": "tool", "title": "委托", "status": "completed"}
                yield "delta", "已汇总"
            else:
                yield "delta", "专家结果"
        monkeypatch.setattr(group_worker, "run_agent", fake_run)
        assert group_worker.claim(app.state.db)[0] == task_id
        assert group_worker.claim(app.state.db) is None
        asyncio.run(group_worker.execute(app.state, task_id))
        response = api.get(base + "/tasks", headers=member_headers).json()["items"]
        assert len(response) == 2
        assert all(t["status"] == "completed" for t in response), response
        assert response[0]["parent_id"] == task_id
        messages = api.get(msg_path, headers=member_headers).json()["items"]
        assert [m["text"] for m in messages[1:]] == ["开始协作", "专家结果", "已汇总"]
        assert api.get(base + "/tasks/" + task_id, headers=member_headers).json()["trace"][0]["status"] == "completed"
        assert api.get(base + "/tasks/" + task_id, headers=member_headers).json()["answer"].endswith("已汇总")
        assert api.delete(base + "/skills/" + copied).status_code == 204
        assert api.get(base + "/skills").json()["items"] == []
    engine.dispose()
