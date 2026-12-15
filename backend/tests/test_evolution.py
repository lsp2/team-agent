from types import SimpleNamespace

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.evolution.models import Direction, Experience, Revision, Term, Usage
from app.evolution.service import publish_revision, recall
from app.platform_domain import PlatformRecord


def actor(user, tenant="alpha"):
    return SimpleNamespace(tenant_id=tenant, user_id=user, allows=lambda key: True)


def test_recall_is_scoped_and_tracks_actual_version():
    engine = create_engine("sqlite://")
    for model in (Direction, Experience, Revision, Term, Usage, PlatformRecord):
        model.__table__.create(engine)
    agent = SimpleNamespace(id="report", tenant_id="alpha", visibility="team", model={"long_term_memory": True})
    with Session(engine) as db, db.begin():
        for id_, tenant, owner, scope in (
            ("personal", "alpha", "a", "private"), ("team", "alpha", "a", "team"),
            ("outside", "beta", "b", "team"),
        ):
            item = Experience(id=id_, tenant_id=tenant, owner_id=owner, agent_id=agent.id, scope=scope)
            db.add(item)
            publish_revision(db, item, {"title": "月度报表", "trigger": "生成月度报表", "guidance": id_,
                                        "exceptions": "", "verification": "", "evidence": ""}, {}, owner)
        db.flush()
        assert "personal" in recall(db, actor("a"), agent, "月度报表", "chat", "first", "session")
        second = recall(db, actor("b"), agent, "月度报表", "chat", "second", "session")
        assert "team" in second and "personal" not in second and "outside" not in second
        assert "personal" not in recall(db, actor("a"), agent, "月度报表", "automation", "job", "task", allow_personal=False)
        agent.model["long_term_memory"] = False
        assert not recall(db, actor("a"), agent, "月度报表", "automation", "disabled-agent", "task")
        agent.model["long_term_memory"] = True
        db.add(PlatformRecord(tenant_id="alpha", kind="memory", id="service", data={"enabled": False}))
        db.flush()
        assert not recall(db, actor("a"), agent, "月度报表", "automation", "disabled-tenant", "task")
        db.get(PlatformRecord, ("alpha", "memory", "service")).data = {"enabled": True}
        db.get(Experience, "team").enabled = False
        assert not recall(db, actor("b"), agent, "月度报表", "chat", "third", "session")
        assert {(row.experience_id, row.version) for row in db.query(Usage)} == {("personal", 1), ("team", 1)}


def test_learning_review_team_release_and_rollback(tmp_path, monkeypatch):
    import asyncio
    from datetime import timedelta
    from uuid import uuid4

    from fastapi.testclient import TestClient

    from app.agents_domain.models import AgentRecord, now
    from app.evolution.models import LearningJob
    from app.evolution.routes import router
    from app.evolution import worker
    from app.identity import Principal, get_principal
    from app.schemas import ChatResult
    from app.uploads.service import Upload
    from test_chat_files import MemoryObjects
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    for model in (Direction, LearningJob, Experience, Revision, Term, Usage, Upload):
        model.__table__.create(engine)
    app.include_router(router)
    principal = Principal("tenant-a", "owner", frozenset({"*"}), "admin", "owner", "session")
    request_actor = SimpleNamespace(principal=principal)
    app.dependency_overrides[get_principal] = lambda: request_actor.principal
    monkeypatch.setattr(worker, "principal_for_account", lambda db, tenant, owner: principal)
    objects = MemoryObjects()
    original = "月度报表应包含审核日期。"
    objects.objects["uploads/sop"] = original.encode()
    app.state.store = SimpleNamespace(available=True, _client=objects, bucket="test")
    proposal = {"title": "月度报表", "trigger": "生成月度报表", "guidance": "核对审核日期。",
                "evidence": original}
    supplied = []

    async def mock_chat(payload):
        import json
        supplied.append(payload.messages[-1].content)
        return ChatResult.model_validate({"choices": [{"message": {"role": "assistant", "content": json.dumps({
            "items": [proposal, {**proposal, "title": "unsupported", "evidence": "没有对应原文"}],
        })}}]})

    monkeypatch.setattr(worker, "resolve_agent_model_for_state", lambda *_: (SimpleNamespace(chat=mock_chat), "test"))
    upload_id = uuid4()
    with app.state.db.session() as db, db.begin():
        db.add(AgentRecord(id="report", tenant_id="tenant-a", owner_id="owner", name="运营", description="",
                          visibility="team", status="published", runtime="agent", tags=[],
                          model={"long_term_memory": True}, capabilities={}, profiles={}))
        db.add(Upload(id=upload_id, request_id=uuid4(), tenant_id="tenant-a", user_id="owner", name="规范.txt",
                      size=len(original.encode()), content_type="text/plain", object_key="uploads/sop",
                      status="completed", expires_at=now() + timedelta(hours=1)))

    with TestClient(app) as api:
        payload = {"agent_id": "report", "kind": "upload", "source_id": str(upload_id)}
        queued = api.post("/evolution/learning", json=payload)
        assert queued.status_code == 202, queued.text
        assert api.post("/evolution/learning", json=payload).json()["id"] == queued.json()["id"]
        assert asyncio.run(worker.run_next(app.state)) and "月度报表" in supplied[0]
        assert api.get("/evolution/learning").json()["items"][0]["candidate_count"] == 1
        records = api.get("/evolution/experiences?view=review&status=pending").json()["items"]
        assert len(records) == 1
        path = "/evolution/experiences/" + records[0]["id"]
        assert api.post(path + "/review", json={"action": "approve"}).status_code == 200
        assert api.put(path + "/candidate", json={**proposal, "guidance": "记录审核日期。"}).status_code == 200
        assert api.post(path + "/review", json={"action": "approve"}).status_code == 200
        assert api.post(path + "/versions/1/restore").status_code == 200
        assert api.get(path + "/versions").json()["items"][1]["active"] is True
        team_path = api.post(path + "/team", json={"agent_id": "report", "content": {**proposal, "evidence": ""},
                                                 "source_note": "公开月报规范"}).json()["id"]
        assert api.post("/evolution/experiences/" + team_path + "/review",
                        json={"action": "approve"}).status_code == 200
        first = api.get("/evolution/experiences", params={"limit": 1}).json()
        assert len(first["items"]) == 1 and first["next_offset"] == 1
        remaining = api.get("/evolution/experiences", params={"limit": 60, "offset": first["next_offset"]}).json()
        assert len(remaining["items"]) == 1 and remaining["next_offset"] is None
        assert first["items"][0]["id"] != remaining["items"][0]["id"]
        request_actor.principal = Principal("tenant-a", "member", frozenset({"agents.read", "agents.write"}),
                                            "member", "member", "session")
        assert api.get(path + "/versions").status_code == 404
        response = api.get("/evolution/experiences").json()
        assert [item["scope"] for item in response["items"]] == ["team"]
        assert "规范.txt" not in str(response) and original not in str(response)
        assert api.patch("/evolution/experiences/" + team_path, json={"enabled": False}).status_code == 403

    with app.state.db.session() as db, db.begin():
        db.get(Upload, upload_id).status = "expired"
    with app.state.db.session() as db, db.begin():
        memory = recall(db, principal, db.get(AgentRecord, "report"), "月度报表", "chat", "run", "session")
        assert "核对审核日期" in memory
        assert {row.experience_id for row in db.query(Usage)} == {team_path}
