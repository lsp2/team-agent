from contextlib import contextmanager
from io import BytesIO
from zipfile import ZipFile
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
from app.messenger import group_worker, group_planning, shares
from app.evolution.routes import router as evolution
from app.evolution import worker as learning_worker
from app.evolution.models import LearningJob, Experience, Revision, Usage
from app.evolution.service import recall
from app.evolution.group_learning import group_material
from app.agents_domain.models import AgentRecord, now
from app.agents_domain.routes import router as agents
from app.skills_domain.routes import router as skill_routes
from app.identity.http import principal_for_account
from app.personal_files.entries import Entry, create_entry
from app.uploads.service import Upload, UPLOAD_TTL
from app.messenger.group_agents import group_scope
from app.platform_domain import PlatformRecord, router as platform_routes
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
    app.include_router(agents, prefix="/api/v1")
    app.include_router(skill_routes, prefix="/api/v1")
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
        group_skills = api.get(base + "/skills?limit=12", headers=member_headers).json()
        assert group_skills["total"] == 1
        card = group_skills["items"][0]
        assert card["id"] == copied and card["from_skillhub"] and card["creator"]["display_name"] == "Admin"
        assert not card["can_delete"] and card["created_at"]
        detail = api.get(base + "/skills/" + copied, headers=member_headers).json()
        assert detail["content"] == "skill"
        assert {file["path"] for file in detail["files"]} == {"SKILL.md", "scripts/test.py"}
        downloads = (
            api.get(base + "/skills/" + copied + "/download", headers=member_headers),
            api.get("/api/v1/skills/" + skill_id + "/download"),
        )
        for download in downloads:
            assert download.status_code == 200, download.text
            assert download.headers["content-type"] == "application/zip"
            with ZipFile(BytesIO(download.content)) as package:
                assert package.namelist() == ["SKILL.md", "scripts/test.py"]
                assert package.read("SKILL.md") == b"skill"
                assert package.read("scripts/test.py") == b"print(1)"
        assert api.get(base + "/skills/" + skill_id + "/download?hub=true", headers=member_headers).status_code == 403
        hub_card = api.get(base + "/skills?hub=true&limit=12").json()["items"][0]
        assert hub_card["id"] == skill_id and hub_card["is_added"]
        assert api.get(base + "/skills?hub=true", headers=member_headers).status_code == 403
        assert api.get(base + "/skills/" + skill_id + "?hub=true", headers=member_headers).status_code == 403
        assert api.get(base + "/skills/" + skill_id, headers=member_headers).status_code == 404

        with sessions() as db:
            assert db.get(SkillFile, (copied, "scripts/test.py")).data == b"print(1)"
        parent = api.put(base + "/agents/new", json={"name": "协调者", "provider_id": "model", "tools": ["agents.delegate"], "tags": ["协调"]})
        assert parent.status_code == 200, parent.text
        lead = parent.json()["id"]
        roster = base + "/skills/" + copied + "/agents"
        available = api.get(roster, headers=member_headers).json()
        assert available["total"] == 1 and available["items"][0]["id"] == lead
        assert available["items"][0]["visibility"] == "group"
        assert available["items"][0]["status"] == "published"
        assert available["items"][0]["creator"] is None and "owner_id" not in available["items"][0]
        assert api.get(base + "/skills/" + skill_id + "/agents?hub=true", headers=member_headers).status_code == 403
        assert available["items"][0]["group_name"] == root.name
        assert api.get(base + "/skills/" + skill_id + "/agents?hub=true").json()["total"] == 0
        assert api.get(base + "/skills?hub=true&limit=12").json()["items"][0]["bound_agents"] == 0
        assert api.get("/api/v1/skills/" + skill_id + "/agents").json()["total"] == 0
        assert api.get("/api/v1/skills?library=hub").json()["items"][0]["bound_agents"] == 0
        assert api.get(base + "/skills/" + skill_id + "/agents").status_code == 404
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
        library_id, public_id, private_id, missing_id = (uuid4().hex for _ in range(4))
        with sessions.begin() as db:
            db.add(Library(id=library_id, tenant_id="workspace", created_by=admin_id, name="受限库",
                description="", visibility="shared", status="active"))
            db.add(Library(id=public_id, tenant_id="workspace", created_by=admin_id, name="公共库",
                description="", visibility="tenant", status="active"))
            db.add(Library(id=private_id, tenant_id="workspace", created_by=admin_id, name="个人库",
                description="", visibility="private", status="active"))
            db.add(LibraryGrant(library_id=library_id, subject_type="agent", subject_id=lead, permission="read", created_by=admin_id))
            original = db.get(AgentRecord, lead)
            original.capabilities = {**original.capabilities, "knowledge_bases": [library_id, public_id, missing_id]}
        assert api.get(base + "/agents/" + lead).json()["knowledge_bases"] == [library_id, public_id]
        agents_path = "/api/v1/agents"
        personal = api.post(agents_path, json={"name": "个人智能体", "visibility": "private",
            "capabilities": {"knowledge_bases": [public_id, private_id, missing_id]}})
        assert personal.status_code == 201, personal.text
        personal_agent = personal.json()
        assert personal_agent["capabilities"]["knowledge_bases"] == [public_id, private_id]
        options = api.get(agents_path + "/knowledge-options", params={"visibility": "team"})
        assert options.status_code == 200 and private_id not in {item["id"] for item in options.json()["items"]}
        published = api.post(agents_path + "/" + personal_agent["id"] + "/share",
            json={"name": personal_agent["name"], "version": personal_agent["version"]})
        assert published.status_code == 201, published.text
        assert published.json()["capabilities"]["knowledge_bases"] == [public_id]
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
        assert duplicate["tags"] == ["协调", "报告"] and duplicate["knowledge_bases"] == [public_id]
        assert duplicate["memory_enabled"] and agent_copy.json()["removed_knowledge"] == 2
        with sessions() as db:
            assert db.get(AgentRecord, duplicate["id"]).owner_id == dept_id
            assert db.get(LibraryGrant, (library_id, "agent", duplicate["id"])) is None
        with sessions.begin() as db:
            db.get(LibraryGrant, (library_id, "agent", lead)).permission = "revoked"
        current = api.get(base + "/agents/" + lead).json()
        assert current["knowledge_bases"] == [public_id]
        saved = api.put(base + "/agents/" + lead, json={
            "name": current["name"], "provider_id": "model", "tools": current["tools"], "tags": current["tags"],
            "memory_enabled": True, "version": current["version"], "knowledge_bases": [library_id, public_id],
        })
        assert saved.status_code == 200, saved.text
        with sessions() as db:
            assert db.get(AgentRecord, lead).capabilities["knowledge_bases"] == [public_id]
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
            if "子任务成果" in messages[-1]["content"] and "专家结果" in messages[-1]["content"]:
                proposal = await kwargs["invoke_mcp"](kwargs["mcp_tools"]["submit_group_experience"], {
                    "title": "确认分析结论", "trigger": "始终适用", "guidance": "汇总前核对专家结论", "evidence": "专家结果"})
                assert proposal["status"] == "pending", proposal
                yield "delta", "已汇总"
            elif kwargs.get("mcp_tools", {}).get("delegate_group_agent"):
                yield "delta", "开始协作"
                yield "trace", {"id": "delegate", "kind": "tool", "name": "delegate_group_agent", "title": "委托", "status": "running"}
                await kwargs["invoke_mcp"](kwargs["mcp_tools"]["delegate_group_agent"], {"agent_id": expert, "instruction": "分析数据"})
                raise AssertionError("delegation must suspend the parent")
            else:
                yield "delta", "专家结果"
        monkeypatch.setattr(group_worker, "run_agent", fake_run)
        assert group_worker.claim(app.state.db)[0] == task_id
        assert group_worker.claim(app.state.db) is None
        asyncio.run(group_worker.execute(app.state, task_id))
        child_id = group_worker.claim(app.state.db)[0]
        assert child_id != task_id
        asyncio.run(group_worker.execute(app.state, child_id))
        assert group_worker.claim(app.state.db)[0] == task_id
        asyncio.run(group_worker.execute(app.state, task_id))
        response = api.get(base + "/tasks", headers=member_headers).json()["items"]
        assert len(response) == 2
        assert all(t["status"] == "completed" for t in response), response
        assert response[0]["parent_id"] == task_id
        messages = api.get(msg_path, headers=member_headers).json()["items"]
        assert [m["text"] for m in messages[1:]] == ["开始协作", "@专家 分析数据", "专家结果", "已汇总"]
        assert messages[2]["sender_id"] == lead and messages[2]["sender_is_agent"]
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
        pending = api.get(review_path, params={"scope": "group", "view": "review"}).json()["items"]
        learned = next(item for item in pending if item["content"]["title"] == "协作结果核实")
        assert api.put(review_path + "/" + experience_id + "/candidate", json={
            "title": "待审核的新版本", "trigger": "报告时", "guidance": "核对内容"}).status_code == 200
        batch = review_path + "/review/batch-delete"
        assert api.post(batch, json={"ids": [experience_id, learned["id"]]}, headers=member_headers).status_code == 403
        assert api.post(batch, json={"ids": [experience_id, learned["id"]]}).status_code == 204
        with sessions() as db:
            assert db.get(Experience, learned["id"]) is None
            published = db.get(Experience, experience_id)
            assert published.version == 1 and published.enabled and published.draft is None
            assert db.get(Revision, (experience_id, 1)) is not None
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

        # Explicit multi-agent mentions create one coordinator plan, not duplicate independent answers.
        multi = api.post(msg_path, json={"client_id": str(uuid4()), "text": "共同完成报告", "agent_ids": [lead, expert]}, headers=headers)
        assert multi.status_code == 201, multi.text
        root = api.get(base + "/tasks?roots_only=true", headers=member_headers).json()["items"][0]
        assert root["phase"] == "planning"
        root_id2 = root["id"]
        from app.messenger.group_context import capture_active, progress_snapshot
        def progress_for(actor_id, target):
            with sessions() as db:
                actor = principal_for_account(db, "workspace", actor_id)
                before = multi.json()["id"] + 1
                ids = capture_active(db, actor, root_id, before, [target])
                follow = SimpleNamespace(parent_id=None, group_id=root_id, message_id=before,
                                         run_input={"active_roots": ids})
                return progress_snapshot(db, actor, follow)

        assert progress_for(member_id, expert)[0]["状态"] == "已接收，排队中"
        assert not progress_for(admin_id, lead)

        async def fake_plan(*args):
            return -1, json.dumps([
                {"title": "专业分析", "instruction": "分析材料", "agent_id": expert, "parent": None},
                {"title": "整理提纲", "instruction": "制作提纲", "agent_id": lead, "parent": None},
                {"title": "核验结果", "instruction": "核验专家结论", "agent_id": lead, "parent": 0},
            ], ensure_ascii=False), None
        monkeypatch.setattr(group_planning, "prepare_plan", lambda state, id_: (SimpleNamespace(), "fake", "", "", [lead, expert], [lead, expert], lead))
        monkeypatch.setattr(group_planning, "ask_model", fake_plan)

        async def fake_step(service, model, messages, attachments, tools_enabled, *args, **kwargs):
            assert "最近群聊消息" not in str(messages)
            assert not service.context.history
            prompt = messages[-1]["content"]
            if "前置步骤实际成果" in prompt:
                assert "专家分析成果" in prompt
                yield "delta", "核验成果"
            elif "计划步骤已全部结束" in prompt:
                assert "专家分析成果" in prompt and "提纲成果" in prompt and "核验成果" in prompt
                yield "delta", "综合报告"
            elif "本步骤：分析材料" in prompt:
                yield "delta", "专家分析成果"
            else:
                yield "delta", "提纲成果"
        monkeypatch.setattr(group_worker, "run_agent", fake_step)
        assert group_worker.claim(app.state.db)[0] == root_id2
        assert progress_for(member_id, lead)[0]["状态"] == "正在规划"
        asyncio.run(group_worker.execute(app.state, root_id2))
        progress = progress_for(member_id, expert)[0]
        assert progress["已完成步骤/总数"] == "0/3" and progress["目标"] == "共同完成报告"
        graph = api.get(base + "/tasks/" + root_id2, headers=member_headers).json()
        assert graph["status"] == "waiting"
        assignment = api.get(msg_path, headers=member_headers).json()["items"][-1]
        assert assignment["text"] == "@专家 分析材料" and assignment["sender_id"] == lead
        nodes = {row["title"]: row for row in graph["collaboration"]}
        assert nodes["专业分析"]["status"] == nodes["整理提纲"]["status"] == "queued"
        assert nodes["核验结果"]["status"] == "pending"
        assert nodes["核验结果"]["dependency_id"] == nodes["专业分析"]["id"]
        queue = api.get(base + "/task-queue", headers=member_headers).json()["agents"]
        by_agent = {agent["id"]: agent["tasks"] for agent in queue}
        assert {task["id"] for task in by_agent[lead]} == {root_id2, nodes["整理提纲"]["id"], nodes["核验结果"]["id"]}
        assert [task["id"] for task in by_agent[expert]] == [nodes["专业分析"]["id"]]
        assert all("trace" not in task and "answer" not in task for agent in queue for task in agent["tasks"])
        assert api.get(base + "/task-queue/" + lead + "/history", headers=member_headers).json()["items"][0]["id"] == task_id


        first = group_worker.claim(app.state.db)[0]
        second = group_worker.claim(app.state.db)[0]
        assert {first, second} == {nodes["专业分析"]["id"], nodes["整理提纲"]["id"]}
        assert group_worker.claim(app.state.db) is None
        asyncio.run(group_worker.execute(app.state, nodes["专业分析"]["id"]))
        # The dependent step is ready but cannot run while its assigned agent is busy.
        assert group_worker.claim(app.state.db) is None
        asyncio.run(group_worker.execute(app.state, nodes["整理提纲"]["id"]))
        assert group_worker.claim(app.state.db)[0] == nodes["核验结果"]["id"]
        asyncio.run(group_worker.execute(app.state, nodes["核验结果"]["id"]))
        assert group_worker.claim(app.state.db)[0] == root_id2
        asyncio.run(group_worker.execute(app.state, root_id2))
        graph = api.get(base + "/tasks/" + root_id2, headers=member_headers).json()
        assert graph["status"] == "completed" and "综合报告" in graph["answer"]
        assert all(row["status"] == "completed" for row in graph["collaboration"])
        queue = api.get(base + "/task-queue", headers=member_headers).json()["agents"]
        assert all(not agent["tasks"] for agent in queue)
        history = api.get(base + "/task-queue/" + lead + "/history?limit=1", headers=member_headers).json()
        assert len(history["items"]) == 1 and history["next_offset"] == 1
        next_history = api.get(base + "/task-queue/" + lead + "/history?limit=1&offset=1", headers=member_headers).json()
        assert next_history["items"][0]["id"] != history["items"][0]["id"]
        assert all(task["status"] == "completed" for task in [*history["items"], *next_history["items"]])
        assert api.get("/api/v1/messenger/groups/" + dept_id + "/task-queue", headers=member_headers).status_code == 404

        # Questions are normal group messages; waiting releases the worker and late replies resume the same task.
        # Interleaved unrelated messages must never enter either the model prompt or learning material.
        assert api.post(msg_path, json={"client_id": str(uuid4()), "text": "闲聊隔离标记"}).status_code == 201
        seen = []
        async def fake_question(service, model, messages, attachments, tools_enabled, *args, **kwargs):
            if "用户答复" in messages[-1]["content"]:
                assert "B" in messages[-1]["content"]
                assert "独立任务" not in str(messages) and "闲聊隔离标记" not in str(messages)
                yield "delta", "根据答复"
                partial = api.get(msg_path, headers=headers).json()["items"][-1]
                assert partial["text"] != "根据答复"
                seen.append(partial["id"])
                yield "delta", "已完成"
            else:
                yield "trace", {"id": "ask", "kind": "tool", "name": "ask_user", "title": "提问", "status": "running"}
                await kwargs["ask_user"]([SimpleNamespace(prompt="请选择范围", options=["A", "B"], multiple=False, allow_text=True)])
        monkeypatch.setattr(group_worker, "run_agent", fake_question)
        asked = api.post(msg_path, json={"client_id": str(uuid4()), "text": "需要确认", "agent_ids": [expert]}, headers=headers)
        assert asked.status_code == 201
        question_id = group_worker.claim(app.state.db)[0]
        asyncio.run(group_worker.execute(app.state, question_id))
        waiting = api.get(base + "/tasks/" + question_id, headers=headers).json()
        assert waiting["status"] == "awaiting_reply" and "请选择范围" in waiting["question"]
        assert group_worker.claim(app.state.db) is None
        page = api.get(msg_path, headers=headers).json()["items"]
        prompt = next(row for row in page if "请选择范围" in row["text"])
        # An ordinary @ can see the prior task, but cannot answer it or inherit execution state.
        from app.context_manager import prepare_request
        for sender, visible in ((headers, True), ({"Authorization": headers["Authorization"]}, False)):
            follow = api.post(msg_path, headers=sender, json={"client_id": str(uuid4()),
                              "text": "你听见了吗", "agent_ids": [expert]})
            assert follow.status_code == 201, follow.text
            check = group_worker.claim(app.state.db)[0]
            service, model, messages, *_ = group_worker.prepare(app.state, check)
            request = asyncio.run(prepare_request(service, model, messages, {}))
            assert ("需要确认" in str(request.messages)) == visible
            assert ("等待发起人答复" in str(request.messages)) == visible
            assert "请选择范围" not in str(request.messages)
            assert request.messages[-1]["content"] == "你听见了吗"
            assert request.stats["active_tasks"] == int(visible)
            group_worker.finish(app.state.db, check, "completed")
        assert prompt["text"].startswith("@" + waiting["initiator_name"])
        assert prompt["question"]["task_id"] == question_id
        assert not api.get(msg_path).json()["items"][-1].get("question")
        reply = {"text": "B", "agent_ids": [expert], "reply_task_id": question_id, "reply_to": prompt["id"]}
        assert api.post(msg_path, json={**reply, "client_id": str(uuid4())}, headers={"Authorization": headers["Authorization"]}).status_code == 409
        assert api.post(msg_path, json={**reply, "client_id": str(uuid4()), "reply_to": prompt["id"]-1}, headers=headers).status_code == 409
        with sessions.begin() as db:
            db.get(GroupTask, question_id).lease_until = now() - UPLOAD_TTL
        group_worker.recover_waiting(app.state.db)
        assert api.get(base + "/tasks/" + question_id, headers=headers).json()["status"] == "timed_out"
        # An ordinary mention is independent even when the same agent has an expired question.
        assert api.post(msg_path, json={"client_id": str(uuid4()), "text": "独立任务", "agent_ids": [expert]}, headers=headers).status_code == 201
        independent = group_worker.claim(app.state.db)[0]
        assert independent != question_id
        group_worker.finish(app.state.db, independent, "completed")
        answer = api.post(msg_path, json={**reply, "client_id": str(uuid4())}, headers=headers)
        assert answer.status_code == 201, answer.text
        assert api.post(msg_path, json={**reply, "client_id": str(uuid4())}, headers=headers).status_code == 409
        assert api.post(base + "/tasks/" + question_id + "/stop?question_id=" + str(prompt["id"]), headers=headers).status_code == 409
        assert group_worker.claim(app.state.db)[0] == question_id
        asyncio.run(group_worker.execute(app.state, question_id))
        final = api.get(base + "/tasks/" + question_id, headers=headers).json()
        assert final["status"] == "completed" and "根据答复已完成" in final["answer"]
        page = api.get(msg_path, headers=headers).json()["items"]
        assert page[-1]["text"] == "根据答复已完成" and seen[0] < page[-1]["id"]
        assert not any(m["text"] == "根据答复" for m in page)
        assert not next(row for row in page if row["id"] == prompt["id"]).get("question")
        assert group_worker.claim(app.state.db) is None
        with sessions.begin() as db:
            actor = principal_for_account(db, "workspace", member_id)
            material = group_material(db, actor, {"task_id": question_id, "group_id": root_id}, include_text=True)
            assert "闲聊隔离标记" not in str(material) and "独立任务" not in str(material)
            assert "请选择范围" in str(material) and "B" in str(material)
        follow = api.post(msg_path, json={"client_id": str(uuid4()), "text": "具体说说", "agent_ids": [expert]}, headers=headers)
        assert follow.status_code == 201
        continued = group_worker.claim(app.state.db)[0]
        service, _, prompt, *_ = group_worker.prepare(app.state, continued)
        assert service.context.history and "根据答复已完成" in str(prompt)
        assert "闲聊隔离标记" not in str(prompt) and str(prompt).count("具体说说") == 1
        group_worker.finish(app.state.db, continued, "completed")
        # A delegated member can also ask; its caller waits without occupying a worker slot.
        async def delegated_question(service, model, messages, attachments, tools_enabled, *args, **kwargs):
            if "子任务成果" in messages[-1]["content"] and "专家确认完成" in messages[-1]["content"]:
                yield "delta", "协调者汇总完成"
            elif kwargs.get("mcp_tools", {}).get("delegate_group_agent"):
                yield "trace", {"id": "delegate-question", "kind": "tool", "name": "delegate_group_agent", "title": "委托", "status": "running"}
                await kwargs["invoke_mcp"](kwargs["mcp_tools"]["delegate_group_agent"], {"agent_id": expert, "instruction": "询问具体范围"})
            elif "用户答复" in messages[-1]["content"]:
                yield "delta", "专家确认完成"
            else:
                await kwargs["ask_user"]([SimpleNamespace(prompt="确认目标", options=[], multiple=False, allow_text=True)])
        monkeypatch.setattr(group_worker, "run_agent", delegated_question)
        assert api.post(msg_path, json={"client_id": str(uuid4()), "text": "请协调完成", "agent_ids": [lead]}, headers=headers).status_code == 201
        parent_id = group_worker.claim(app.state.db)[0]
        asyncio.run(group_worker.execute(app.state, parent_id))
        detail = api.get(base + "/tasks/" + parent_id, headers=headers).json()
        assert detail["status"] == "waiting_child"
        child = next(row for row in detail["collaboration"] if row["id"] != parent_id)
        assert child["status"] == "queued"
        assert group_worker.claim(app.state.db)[0] == child["id"]
        asyncio.run(group_worker.execute(app.state, child["id"]))
        assert api.get(base + "/tasks/" + child["id"], headers=headers).json()["status"] == "awaiting_reply"
        assert group_worker.claim(app.state.db) is None
        with sessions.begin() as db:
            db.get(GroupTask, child["id"]).lease_until = now() - UPLOAD_TTL
        group_worker.recover_waiting(app.state.db)
        assert api.get(base + "/tasks/" + parent_id, headers=headers).json()["status"] == "timed_out"
        assert all(not a["tasks"] for a in api.get(base + "/task-queue", headers=headers).json()["agents"])
        prompt = api.get(msg_path, headers=headers).json()["items"][-1]
        assert prompt["question"]["timed_out"]
        assert api.post(msg_path, json={"client_id": str(uuid4()), "text": "目标已确认", "agent_ids": [expert],
            "reply_task_id": child["id"], "reply_to": prompt["id"]}, headers=headers).status_code == 201
        assert group_worker.claim(app.state.db)[0] == child["id"]
        asyncio.run(group_worker.execute(app.state, child["id"]))
        assert group_worker.claim(app.state.db)[0] == parent_id
        asyncio.run(group_worker.execute(app.state, parent_id))
        detail = api.get(base + "/tasks/" + parent_id, headers=headers).json()
        assert detail["status"] == "completed" and "协调者汇总完成" in detail["answer"]
        # Reproduce a legacy multi-agent plan with a completed sibling, expired question and blocked step.
        assert api.post(msg_path, json={"client_id": str(uuid4()), "text": "协作清理", "agent_ids": [lead, expert]}, headers=headers).status_code == 201
        root = group_worker.claim(app.state.db)[0]
        asyncio.run(group_worker.execute(app.state, root))
        graph = api.get(base + "/tasks/" + root, headers=headers).json()
        nodes = {item["title"]: item["id"] for item in graph["collaboration"]}
        with sessions.begin() as db:
            done = db.get(GroupTask, nodes["整理提纲"])
            done.status, done.finished_at = "completed", now()
            old = db.get(GroupTask, nodes["专业分析"])
            old.status = "timed_out"
            old.run_input = {**old.run_input, "question": "是否继续"}
            msg = group_worker.bot_message(db, old, "是否继续\n\n请再次 @专家 回复。")
            mid = msg.id
        group_worker.recover_waiting(app.state.db)
        group_worker.recover_waiting(app.state.db)
        graph = api.get(base + "/tasks/" + root, headers=headers).json()
        assert graph["status"] == "timed_out"
        assert {n["status"] for n in graph["collaboration"] if n["id"] != nodes["整理提纲"]} == {"timed_out"}
        assert api.get(msg_path, headers=headers).json()["items"][-1]["question"]["message_id"] == mid
        assert api.post(base + "/tasks/" + nodes["专业分析"] + "/stop?question_id=" + str(mid), headers=headers).status_code == 204
        graph = api.get(base + "/tasks/" + root, headers=headers).json()
        assert all(n["status"] == ("completed" if n["id"] == nodes["整理提纲"] else "stopped") for n in graph["collaboration"])
        assert not api.get(msg_path, headers=headers).json()["items"][-1].get("question")
        # Switching off feedback and task sources leaves ordinary feedback usable and blocks extraction.
        from app.chat import ChatSession, ChatTurn
        from app.evolution.feedback import FeedbackInput, queue_feedback
        from app.evolution.group_learning import queue_group_learning, submit_group_experience
        from fastapi import HTTPException
        import pytest
        with sessions.begin() as db:
            member_actor = principal_for_account(db, "workspace", member_id)
            personal = AgentRecord(id=uuid4().hex, tenant_id="workspace", owner_id=member_id,
                visibility="private", name="个人助手", description="", runtime="agent", tags=[], status="published",
                model={"long_term_memory": True}, capabilities={}, profiles={})
            db.add(personal)
            session_id = uuid4().hex
            conversation = ChatSession(id=session_id, tenant_id="workspace", owner_id=member_id,
                agent_id=personal.id, agent_name=personal.name, title="反馈测试")
            db.add(conversation)
            turn_ids = [uuid4().hex, uuid4().hex]
            for turn_id in turn_ids:
                db.add(ChatTurn(id=turn_id, conversation_id=session_id, request_id=str(uuid4()), text="问题",
                    answer="已完成", status="completed", model="test", max_steps=8, skills=[], attachments=[]))
            db.flush()
            feedback = FeedbackInput(rating="good", reason="准确说明步骤")
            job_id = queue_feedback(db, member_actor, session_id, turn_ids[0], feedback)["job_id"]
            assert job_id
            db.add(PlatformRecord(tenant_id="workspace", kind="memory", id="service",
                data={"enabled": True, "sources": ["explicit", "correction", "learning"]}))
            db.flush()
            saved = queue_feedback(db, member_actor, session_id, turn_ids[1], feedback)
            assert saved["job_id"] is None and saved["rating"] == "good"
            assert queue_feedback(db, member_actor, session_id, turn_ids[1], feedback) == saved
            with pytest.raises(HTTPException, match="用户反馈记忆来源已停用"):
                learning_worker.authorize(db, db.get(LearningJob, job_id))
            group_task = db.get(GroupTask, parent_id)
            lead_agent = db.get(AgentRecord, lead)
            task_count = db.query(LearningJob).count()
            queue_group_learning(db, group_task, lead_agent)
            assert db.query(LearningJob).count() == task_count
            with pytest.raises(HTTPException, match="当前记忆来源"):
                submit_group_experience(db, member_actor, group_task, lead_agent, {
                    "title": "停用测试", "trigger": "测试", "guidance": "不应写入"})
        with sessions.begin() as db:
            db.get(SkillRecord, skill_id).content = "updated in SkillHub"
            db.get(SkillFile, (skill_id, "scripts/test.py")).data = b"print(2)"
        assert api.get(base + "/skills/" + copied).json()["content"] == "skill"
        assert api.delete("/api/v1/skills/" + skill_id).status_code == 204
        assert api.get(base + "/skills/" + copied).json()["content"] == "skill"
        with sessions() as db:
            assert db.get(SkillFile, (copied, "scripts/test.py")).data == b"print(1)"
        assert api.delete(base + "/skills/" + copied).status_code == 204
        assert api.get(base + "/skills").json()["items"] == []
    engine.dispose()


def test_explicit_group_memory_only_uses_background_learning_as_fallback(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'group-memory.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    state = SimpleNamespace(db=SimpleNamespace(available=True, session=sessions), store=None)
    with sessions.begin() as db:
        create_tenant(db, "workspace", "Workspace")
        group = db.scalar(select(Department).where(Department.tenant_id == "workspace"))
        user = create_user(db, "workspace", "admin", "Admin", "password123", "admin", group.id)
        group.manager_user_id = user.id
        sync_memberships(db, "workspace")
        agent = AgentRecord(id=uuid4().hex, tenant_id="workspace", owner_id=group.id, visibility="group",
            name="协调者", description="", runtime="agent", tags=[], status="published",
            model={"long_term_memory": True}, capabilities={}, profiles={})
        db.add(agent)

    monkeypatch.setattr(group_worker, "resolve_agent_model_for_state", lambda *_: (SimpleNamespace(), "fake"))

    def run_request(proposal):
        async def run_model(*args, **kwargs):
            if proposal is not None:
                tool = kwargs["mcp_tools"]["submit_group_experience"]
                result = await kwargs["invoke_mcp"](tool, proposal)
                assert ("error" in result) == (not proposal)
            yield "delta", "已处理"

        monkeypatch.setattr(group_worker, "run_agent", run_model)
        task_id = uuid4().hex
        with sessions.begin() as db:
            instruction = "记住，子智能体已经在群里回复时，不要重复转述。"
            msg = Message(tenant_id="workspace", conversation_id="group:" + group.id, sender_id=user.id,
                sender_name="Admin", client_id=str(uuid4()), text=instruction)
            db.add(msg)
            db.flush()
            db.add(GroupTask(id=task_id, root_id=task_id, tenant_id="workspace", group_id=group.id,
                agent_id=agent.id, agent_name=agent.name, initiator=user.id, initiator_name="Admin",
                message_id=msg.id, instruction=instruction))
        assert group_worker.claim(state.db)[0] == task_id
        asyncio.run(group_worker.execute(state, task_id))
        with sessions() as db:
            task = db.get(GroupTask, task_id)
            assert task.status == "completed", task.error
            return db.scalar(select(LearningJob).where(LearningJob.source["task_id"].as_string() == task_id))

    rule = {"title": "避免重复回复", "trigger": "子智能体已回复", "guidance": "不要再次转述"}
    assert run_request(rule) is None
    assert run_request(rule) is None  # Reusing an existing candidate also satisfies the request.
    with sessions() as db:
        pending = db.scalars(select(Experience).where(Experience.scope == "group")).all()
        assert len(pending) == 1 and pending[0].status == "pending"
    assert run_request({}).status == "queued"
    assert run_request(None).status == "queued"


def test_provider_group_references_follow_membership(tmp_path):
    from app.messenger.models import DepartmentGuest

    engine = create_engine(f"sqlite:///{tmp_path / 'references.db'}")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    app = FastAPI()
    app.state.db = SimpleNamespace(available=True, session=sessions)
    app.include_router(platform_routes, prefix="/api/v1")
    with sessions.begin() as db:
        create_tenant(db, "t", "Test")
        root = db.scalar(select(Department).where(Department.tenant_id == "t"))
        member = create_user(db, "t", "member", "Member", "password123", "owner", root.id)
        db.add(Department(id="guest", tenant_id="t", name="研发部", code="dev", parent_id=root.id))
        db.add(PlatformRecord(tenant_id="t", kind="provider", id="model", data={
            "provider": "compatible", "display_name": "Provider", "url": "https://example.com", "changes": [],
        }))
        for key, owner, visibility, status in [
            ("direct", member.id, "private", "published"), ("bot", "guest", "group", "published"),
            ("inactive", "guest", "group", "draft"),
        ]:
            db.add(AgentRecord(id=key, tenant_id="t", owner_id=owner, name="Same", visibility=visibility,
                               description="", status=status, runtime="agent", tags=[], capabilities={},
                               model={"provider_id": "model"}, profiles={}))
    app.dependency_overrides[get_principal] = lambda: Principal(
        tenant_id="t", user_id=member.id, role="owner", display_name="Member", session_id="fixture",
        permissions=frozenset({"agents.read", "platform.read"}))
    with TestClient(app) as api:
        def check(visible):
            expected = {"direct", "bot"} if visible else {"direct"}
            providers = api.get("/api/v1/platform/providers").json()["items"][0]["agents"]
            assert {item["id"] for item in providers} == expected
            if visible:
                bot = next(item for item in providers if item["id"] == "bot")
                assert bot["group_name"] == "研发部" and bot["creator"] is None
        check(False)
        with sessions.begin() as db:
            db.add(DepartmentGuest(tenant_id="t", department_id="guest", user_id=member.id))
            sync_memberships(db, "t", [member.id])
        check(True)
        with sessions.begin() as db:
            db.delete(db.get(DepartmentGuest, ("guest", member.id)))
            sync_memberships(db, "t", [member.id])
        check(False)
    engine.dispose()
