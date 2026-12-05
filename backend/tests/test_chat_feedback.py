from app.evolution.feedback import FeedbackInput, feedback_source
from pydantic import ValidationError
import pytest


def test_feedback_records_polarity_and_requires_reason():
    feedback = FeedbackInput(rating="bad", reason="  缺少退款条件  ")
    source = feedback_source("session", "turn", feedback)
    assert source["rating"] == "bad"
    assert source["name"] == "对话反馈 · 坏的回答"
    assert source["reason"] == "缺少退款条件"
    with pytest.raises(ValidationError):
        FeedbackInput(rating="good", reason="   ")


def test_feedback_queues_once_and_creates_private_candidates(tmp_path, monkeypatch):
    import asyncio
    import json
    from types import SimpleNamespace
    from uuid import uuid4

    from fastapi.testclient import TestClient

    from app.agents_domain.models import AgentRecord
    from app.chat import ChatSession, ChatTurn, router as conversations
    from app.evolution import worker
    from app.evolution.models import Direction, Experience, LearningJob, Revision
    from app.evolution.routes import router as evolution
    from app.identity import Principal
    from app.schemas import ChatResult
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    for model in (ChatSession, ChatTurn, Direction, Experience, Revision, LearningJob):
        model.__table__.create(engine)
    app.include_router(conversations)
    app.include_router(evolution)
    app.state.store = SimpleNamespace(available=False)
    actor = Principal("tenant-a", "owner", frozenset({"agents.read", "agents.write"}),
                      "owner", "owner", "session")
    monkeypatch.setattr(worker, "principal_for_account", lambda *_: actor)
    evaluations = []

    async def learn(payload):
        data = json.loads(payload.messages[1].content)["回答反馈"]
        evaluations.append(data)
        reason = data["反馈原因"]
        result = {"items": [{"title": reason, "trigger": "回答退款问题", "guidance": "写清退款条件和例外。",
                             "evidence": reason}]}
        return ChatResult.model_validate({"choices": [{"message": {"role": "assistant", "content": json.dumps(result)}}]})

    monkeypatch.setattr(worker, "resolve_agent_model_for_state", lambda *_: (SimpleNamespace(chat=learn), "test"))
    session_id, first_id, second_id, running_id = (uuid4().hex for _ in range(4))
    with app.state.db.session() as db, db.begin():
        db.add(AgentRecord(id="agent", tenant_id="tenant-a", owner_id="owner", name="客服", description="",
                          visibility="private", runtime="agent", tags=[], status="published",
                          model={}, capabilities={}, profiles={}))
        db.add(ChatSession(id=session_id, tenant_id="tenant-a", owner_id="owner", agent_id="agent",
                           agent_name="客服", title="退款"))
        for turn_id in (first_id, second_id, running_id):
            db.add(ChatTurn(id=turn_id, conversation_id=session_id, request_id=str(uuid4()), text="怎么退款？",
                            status="running" if turn_id == running_id else "completed",
                            answer="可以申请退款。", model="test", max_steps=8, skills=[], attachments=[]))

    with TestClient(app) as api:
        def path(turn_id):
            return f"/conversations/{session_id}/turns/{turn_id}/feedback"

        good = {"rating": "good", "reason": "清楚说明了申请方式"}
        bad = {"rating": "bad", "reason": "缺少退款条件"}
        response = api.post(path(first_id), json=good)
        assert response.status_code == 202, response.text
        assert api.post(path(first_id), json=good).json() == response.json()
        assert api.post(path(first_id), json=bad).status_code == 409
        assert api.post(path(second_id), json=bad, headers={"x-test-user": "reader"}).status_code == 404
        assert api.post(path(running_id), json=bad).status_code == 409
        assert api.post(path(second_id), json=bad).status_code == 202
        history = api.get(f"/conversations/{session_id}").json()["turns"]
        assert {row["feedback"]["rating"] for row in history if row["feedback"]} == {"good", "bad"}

        assert asyncio.run(worker.run_next(app.state))
        assert asyncio.run(worker.run_next(app.state))
        assert not asyncio.run(worker.run_next(app.state))
        assert {item["评价"] for item in evaluations} == {"好的回答", "坏的回答"}
        assert all(item["用户问题"] == "怎么退款？" and item["智能体回答"] == "可以申请退款。" for item in evaluations)
        result = api.get("/evolution/experiences?view=review").json()["items"]
        assert {item["source"]["reason"] for item in result} == {good["reason"], bad["reason"]}
        assert all(item["scope"] == "private" and not item["enabled"] for item in result)
