import asyncio
import json
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.chat import ChatJob, ChatSession, ChatTurn, NewTurn, RetryTurn, TurnFeed, conversation_context, generate_turn, now, reserve_turn, router
from app.chat_queue import claim_job, prepare_job, snapshot, stream_job
from app.identity.http import principal_for_digest
from app.identity.models import Department, LoginSession, Role, Tenant, User
from test_platform_providers import make_client


def test_waiting_turn_is_claimed_once_and_permission_is_rechecked(tmp_path):
    app, _, engine = make_client(tmp_path)
    for model in (LoginSession, ChatSession, ChatTurn, ChatJob):
        model.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    app.state.chat_queue_enabled = True
    app.state.store = None
    digest = "a" * 64
    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="测试"))
        db.add(Role(tenant_id="tenant-a", slug="owner", permissions=["agents.read", "agents.write"]))
        db.add(Department(id="root", tenant_id="tenant-a", name="Root", code="HQ", manager_user_id="owner"))
        db.add(User(id="owner", department_id="root", tenant_id="tenant-a", username="owner", display_name="测试", password_hash="fixture", role="owner"))
        db.add(LoginSession(id="login", tenant_id="tenant-a", user_id="owner", token_digest=digest,
                            expires_at=now() + timedelta(hours=1)))
        db.commit()
        actor = principal_for_digest(db, digest)

    async def generate(job):
        def respond(request):
            return httpx.Response(
                200, headers={"Content-Type": "text/event-stream"},
                text='data: {"choices":[{"delta":{"reasoning_content":"模型返回的推理正文"}}]}\n\n'
                     'data: {"choices":[{"delta":{"content":"排队后完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            )
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as model_client:
            app.state.platform_http = model_client
            payload, reservation, _ = prepare_job(app, *job)
            await generate_turn(app.state.db, app.state.store, payload, reservation, TurnFeed(), managed_lease=True)

    try:
        with TestClient(app) as api:
            provider = api.post("/api/v1/platform/providers", json={
                "provider": "compatible", "display_name": "测试模型", "url": "https://models.example/v1",
                "models": [{"name": "default", "display_name": "默认", "kind": "llm",
                            "enabled_by_default": True}],
            }).json()
            agent = api.post("/api/v1/agents", json={"name": "助手", "status": "published",
                                 "model": {"provider_id": provider["id"]}}).json()
            session = api.post("/api/v1/conversations", json={"agent_id": agent["id"]}).json()

            def enqueue():
                return reserve_turn(SimpleNamespace(app=app), actor, session["id"],
                                    NewTurn(request_id=uuid4(), text="你好"), enqueue=True, authorization_digest=digest)

            turn = enqueue()
            assert snapshot(app.state.db, turn["id"], digest)["queued"]
            with app.state.db.session() as db:
                assert db.get(ChatTurn, turn["id"]).started_at is None
            with pytest.raises(HTTPException, match="正在生成"):
                enqueue()
            job = claim_job(app.state.db)
            assert job[0] == turn["id"]
            assert not snapshot(app.state.db, turn["id"])["queued"]
            assert claim_job(app.state.db) is None
            asyncio.run(generate(job))
            completed = snapshot(app.state.db, turn["id"])
            assert completed["status"] == "completed"
            assert "排队后完成" in completed["answer"]
            reasoning = next(step for step in completed["trace"] if step["kind"] == "reasoning")
            assert reasoning["detail"] == "模型返回的推理正文"
            assert reasoning["detail_kind"] == "reasoning"
            with app.state.db.session() as db:
                saved = db.get(ChatTurn, turn["id"])
                assert saved.created_at <= saved.started_at <= saved.finished_at
                context = conversation_context(db, session["id"])
                assert any(message["content"] == "排队后完成" for message in context)
                assert all("模型返回的推理正文" not in message["content"] for message in context)

            async def replay():
                return [json.loads(chunk) async for chunk in stream_job(app.state.db, turn, digest) if chunk.strip()]

            events = asyncio.run(replay())
            assert [item["type"] for item in events] == ["start", "snapshot", "done"]
            assert events[1]["turn"]["answer"] == completed["answer"]

            active = enqueue()
            job = claim_job(app.state.db)
            path = f"/api/v1/conversations/{session['id']}/turns/{active['id']}/supplements"
            request = {"request_id": str(uuid4()), "text": "改用简短中文"}
            requests = []

            async def with_supplement():
                async def respond(upstream):
                    messages = json.loads(upstream.content)["messages"]
                    requests.append(messages)
                    if len(requests) == 1:
                        sent = await asyncio.to_thread(api.post, path, json=request)
                        assert sent.status_code == 201, sent.text
                        duplicate = await asyncio.to_thread(api.post, path, json=request)
                        assert duplicate.json() == sent.json()
                        result = "初稿"
                    else:
                        assert messages[-1] == {"role": "user", "content": request["text"]}
                        result = "好。"
                    return httpx.Response(
                        200, headers={"Content-Type": "text/event-stream"},
                        text="data: " + json.dumps({"choices": [{"delta": {"content": result},
                                                                  "finish_reason": "stop"}]}) + "\n\ndata: [DONE]\n\n",
                    )

                async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as model_client:
                    app.state.platform_http = model_client
                    payload, reservation, _ = prepare_job(app, *job)
                    await generate_turn(app.state.db, app.state.store, payload, reservation, TurnFeed(), managed_lease=True)

            asyncio.run(with_supplement())
            continued = snapshot(app.state.db, active["id"])
            assert len(requests) == 2 and continued["status"] == "completed"
            assert continued["answer"] == "初稿\n\n好。"
            assert [{key: item[key] for key in ("id", "text")} for item in continued["supplements"]] == [
                {"id": request["request_id"], "text": request["text"]}]
            assert continued["supplements"][0]["answer_offset"] == 0
            assert api.post(path, json={**request, "request_id": str(uuid4())}).status_code == 409
            with app.state.db.session() as db:
                assert {"role": "user", "content": request["text"]} in conversation_context(db, session["id"])

            cancelled = enqueue()
            assert api.post(f"/api/v1/conversations/{session['id']}/stop").status_code == 204
            assert snapshot(app.state.db, cancelled["id"])["stopped_by_user"]
            assert claim_job(app.state.db) is None

            with app.state.db.session() as db, db.begin():
                previous = db.get(ChatTurn, cancelled["id"])
                previous.answer = "已保存的部分答复"
                previous.run_trace = [{"id": "operation", "kind": "tool", "title": "检查资料", "status": "completed"}]
            resumed = reserve_turn(SimpleNamespace(app=app), actor, session["id"],
                                   RetryTurn(request_id=uuid4(), continue_reply=True), retry_id=cancelled["id"],
                                   enqueue=True, authorization_digest=digest)
            job = claim_job(app.state.db)
            assert job[0] == resumed["id"] and resumed["root_id"] == cancelled["id"] and resumed["id"] != cancelled["id"]
            assert resumed["text"] == cancelled["text"] and resumed["answer"] == "已保存的部分答复"

            async def resume():
                def respond(request):
                    messages = json.loads(request.content)["messages"]
                    assert any("检查资料" in message["content"] and "已保存的部分答复" in message["content"]
                               for message in messages)
                    return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                          text='data: {"choices":[{"delta":{"content":"继续完成"}}]}\n\ndata: [DONE]\n\n')
                async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as model_client:
                    app.state.platform_http = model_client
                    payload, reservation, _ = prepare_job(app, *job)
                    await generate_turn(app.state.db, app.state.store, payload, reservation, TurnFeed(), managed_lease=True)

            asyncio.run(resume())
            assert snapshot(app.state.db, resumed["id"])["answer"] == "已保存的部分答复\n\n继续完成"
            transcript = api.get(f"/api/v1/conversations/{session['id']}").json()["turns"]
            assert len([item for item in transcript if item["root_id"] == cancelled["id"]]) == 1
            assert snapshot(app.state.db, cancelled["id"])["status"] == "interrupted"

            turn = enqueue()
            job = claim_job(app.state.db)
            assert job[0] == turn["id"]
            with app.state.db.session() as db:
                db.get(LoginSession, "login").revoked_at = now()
                db.commit()
            with pytest.raises(HTTPException) as forbidden:
                prepare_job(app, *job)
            assert forbidden.value.status_code == 401
    finally:
        engine.dispose()
