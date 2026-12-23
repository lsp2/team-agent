from contextlib import contextmanager
from types import SimpleNamespace
from uuid import uuid4
import asyncio
import json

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
from app.messenger import group_worker, shares
from app.evolution.routes import router as evolution
from app.evolution import worker as learning_worker
from app.evolution.models import LearningJob, Experience, Revision, Usage
from app.evolution.service import recall
from app.evolution.group_learning import group_material
from app.agents_domain.models import AgentRecord, now
from app.identity.http import principal_for_account
from app.personal_files.entries import Entry, create_entry
from app.uploads.service import Upload, UPLOAD_TTL
from app.messenger.group_agents import group_scope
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
    app.include_router(evolution, prefix="/api/v1")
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
                         display_name="Test", session_id="fixture", permissions=frozenset({"*"}) if id_ == admin_id else frozenset({"agents.read", "agents.write", "uploads.read", "uploads.write"}))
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
            "tools": ["agents.delegate"], "tags": ["协调", "报告"], "version": initial["version"], "memory_enabled": True})
        assert updated.status_code == 200, updated.text
        assert updated.json()["version"] == initial["version"] + 1
        assert api.put(base + "/agents/" + lead, json={"name": "旧", "provider_id": "model",
            "version": initial["version"]}).status_code == 409
        assert api.get(base + "/agents/" + lead, headers=member_headers).status_code == 403
        assert api.get(base + "/libraries", params={"agent_id": lead}).status_code == 200
        child = api.put(base + "/agents/new", json={"name": "专家", "provider_id": "model"})
        assert child.status_code == 200, child.text
        expert = child.json()["id"]
        from app.knowledge.models import Library, LibraryGrant
        from app.messenger.models import DepartmentGuest
        library_id = uuid4().hex
        with sessions.begin() as db:
            db.add(Library(id=library_id, tenant_id="workspace", created_by=admin_id, name="受限库",
                description="", visibility="shared", status="active"))
            db.add(LibraryGrant(library_id=library_id, subject_type="agent", subject_id=lead, permission="read", created_by=admin_id))
            original = db.get(AgentRecord, lead)
            original.capabilities = {**original.capabilities, "knowledge_bases": [library_id]}
        copy_path = base + "/agents/" + lead + "/copy"
        assert api.post(copy_path, json={"target_group_id": dept_id}).status_code == 404
        assert api.post(copy_path, json={"target_group_id": root_id}, headers=member_headers).status_code == 403
        with sessions.begin() as db:
            db.add(DepartmentGuest(tenant_id="workspace", department_id=dept_id, user_id=admin_id))
            sync_memberships(db, "workspace", [admin_id])
        agent_copy = api.post(copy_path, json={"target_group_id": dept_id})
        assert agent_copy.status_code == 201, agent_copy.text
        duplicate = agent_copy.json()["agent"]
        assert duplicate["id"] != lead and duplicate["name"] == "协调者-副本"
        assert duplicate["tags"] == ["协调", "报告"] and duplicate["knowledge_bases"] == [library_id]
        assert duplicate["memory_enabled"] and agent_copy.json()["pending_knowledge"] == 1
        with sessions() as db:
            assert db.get(AgentRecord, duplicate["id"]).owner_id == dept_id
            assert db.get(LibraryGrant, (library_id, "agent", duplicate["id"])) is None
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
                proposal = await kwargs["invoke_mcp"](kwargs["mcp_tools"]["submit_group_experience"], {
                    "title": "确认分析结论", "trigger": "始终适用", "guidance": "汇总前核对专家结论", "evidence": "专家结果"})
                assert proposal["status"] == "pending", proposal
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
        review_path = "/api/v1/evolution/experiences"
        pending = api.get(review_path, params={"scope": "group", "view": "review"}).json()["items"]
        assert len(pending) == 1 and pending[0]["scope"] == "group" and pending[0]["status"] == "pending"
        experience_id = pending[0]["id"]
        assert api.get(review_path, params={"scope": "group"}).json()["items"] == []
        assert api.post(review_path + "/" + experience_id + "/review", json={"action": "approve"}, headers=member_headers).status_code == 403
        assert api.post(review_path + "/" + experience_id + "/review", json={"action": "approve"}).status_code == 200
        assert api.get(review_path, params={"scope": "group"}, headers=member_headers).json()["items"][0]["enabled"]
        with sessions.begin() as db:
            learning = db.scalar(select(LearningJob).where(LearningJob.agent_id == lead))
            assert learning is not None and learning.source["kind"] == "group_feedback"
            person = principal_for_account(db, "workspace", member_id)
            material = group_material(db, person, learning.source, include_text=True)
            assert "专家结果" in material["group_feedback"]["协作结果"]
            memory = recall(db, person, db.get(AgentRecord, lead), "报告", "group", uuid4().hex, root_id, allow_personal=False)
            assert "汇总前核对专家结论" in memory
        class LearningModel:
            async def chat(self, payload):
                content = {"items": [{"title": "协作结果核实", "trigger": "撰写报告时", "guidance": "使用经过核实的专家意见", "evidence": "专家结果"}]}
                return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(content, ensure_ascii=False)))])
        monkeypatch.setattr(learning_worker, "resolve_agent_model_for_state", lambda *_: (LearningModel(), "fake"))
        app.state.store = SimpleNamespace(available=True)
        assert asyncio.run(learning_worker.run_next(app.state))
        assert any(item["content"]["title"] == "协作结果核实" for item in api.get(review_path,
            params={"scope": "group", "view": "review"}).json()["items"])
        assert api.delete(review_path + "/" + experience_id).status_code == 204
        with sessions() as db:
            assert db.get(Experience, experience_id) is None
            assert db.scalar(select(Revision).where(Revision.experience_id == experience_id)) is None
            assert db.scalar(select(Usage).where(Usage.experience_id == experience_id)) is None

        with sessions.begin() as db:
            group_space = group_scope("workspace", root_id)
            folder = create_entry(db, group_space, "", "报告目录")
            upload_id = uuid4()
            db.add(Upload(id=upload_id, request_id=upload_id, tenant_id="workspace", user_id=group_space.user_id,
                name="报告.md", size=4, content_type="text/markdown", status="completed", object_key="personal-uploads/test",
                expires_at=now() + UPLOAD_TTL))
            db.flush()
            create_entry(db, group_space, folder.id, "报告.md", upload_id=upload_id)
            folder_id = folder.id
        copies = []
        monkeypatch.setattr(shares, "copy_object", lambda store, source, target: copies.append((source, target)) or "etag")
        export = {"entry_id": folder_id, "folder_id": None, "request_id": str(uuid4())}
        result = api.post(base + "/files/export", json=export, headers=member_headers)
        assert result.status_code == 200, result.text
        assert api.post(base + "/files/export", json=export, headers=member_headers).json() == result.json()
        assert len(copies) == 1
        with sessions() as db:
            root = db.get(Entry, result.json()["id"])
            assert root.owner_id == member_id and root.name == "报告目录"
            child_file = db.scalar(select(Entry).where(Entry.parent_id == root.id))
            assert child_file.name == "报告.md" and db.get(Upload, child_file.upload_id).user_id == member_id

        assert api.delete(base + "/skills/" + copied).status_code == 204
        assert api.get(base + "/skills").json()["items"] == []
    engine.dispose()
