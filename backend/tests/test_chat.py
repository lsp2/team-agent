from dataclasses import replace
from datetime import timedelta
import io
import json
from types import SimpleNamespace
from uuid import uuid4

import httpx
from fastapi import Request
from fastapi.testclient import TestClient
from sqlalchemy import event

from app.agents_domain.models import AgentRecord
from app.chat import ChatSession, ChatTurn, complete_turn, router
from app.evolution.models import Direction, Experience, Revision, Term, Usage
from app.evolution.service import publish_revision
from app.identity.http import get_principal
from app.model_usage import ModelUsageEvent
from app.uploads.service import Upload, expire_batch, now
from app.skills_domain.builtins import connector_skill_id
from app.skills_domain.models import SkillBinding, SkillFile, SkillRecord
from test_platform_providers import make_client


def test_chat_agent_list_returns_visibility_for_accessible_agents(tmp_path):
    app, _, engine = make_client(tmp_path)
    app.include_router(router, prefix="/api/v1")
    base_principal = app.dependency_overrides[get_principal]

    def principal(request: Request):
        actor = base_principal(request)
        return replace(actor, permissions=actor.permissions | {"agents.create_team"})

    app.dependency_overrides[get_principal] = principal
    try:
        with TestClient(app) as api:
            for visibility in ("private", "team"):
                response = api.post("/api/v1/agents", json={
                    "name": visibility, "visibility": visibility, "status": "published", "direct": visibility == "team",
                })
                assert response.status_code == 201, response.text
            path = "/api/v1/conversations/agents"
            assert [agent["visibility"] for agent in api.get(path).json()["items"]] == ["private", "team"]
            reader_agents = api.get(path, headers={"x-test-user": "reader"}).json()["items"]
            assert [agent["visibility"] for agent in reader_agents] == ["team"]
    finally:
        engine.dispose()


def test_private_chat_streams_selected_model_and_rechecks_skill_binding(tmp_path):
    app, _, engine = make_client(tmp_path)
    ChatSession.__table__.create(engine)
    ChatTurn.__table__.create(engine)
    for table in (Direction, Experience, Revision, Term, Usage, SkillFile):
        table.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    calls = []
    upstream_status = 200
    raw_format = False
    upload_id, other_upload_id = uuid4(), uuid4()
    text_data = "附件正文".encode()

    class ObjectBody(io.BytesIO):
        def release_conn(self):
            pass

        def stream(self, size):
            while part := self.read(size):
                yield part

    def get_object(bucket, key, length=0):
        assert bucket == "test" and key == "upload/fixture"
        return ObjectBody(text_data[:length] if length else text_data)

    app.state.store = SimpleNamespace(available=True, bucket="test", _client=SimpleNamespace(get_object=get_object))
    Upload.__table__.create(engine)
    base_principal = app.dependency_overrides[get_principal]

    def upload_principal(request: Request):
        actor = base_principal(request)
        return replace(actor, permissions=actor.permissions | {"uploads.read", "uploads.write"})

    app.dependency_overrides[get_principal] = upload_principal

    def respond(request):
        payload = json.loads(request.content)
        if payload.get("stream") is False:
            return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "附件内容核对"}}]})
        calls.append(payload)
        if upstream_status != 200:
            return httpx.Response(upstream_status, json={"error": "upstream failure"})
        if raw_format:
            data = {"choices": [{"delta": {"content": "<｜DSML｜calls>synthetic invalid markup"}, "finish_reason": "stop"}]}
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                                  text="data: " + json.dumps(data) + "\n\ndata: [DONE]\n\n")
        return httpx.Response(
            200, headers={"Content-Type": "text/event-stream"},
            text='data: {"choices":[{"delta":{"content":"回答"},"finish_reason":null}]}\n\n'
                 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
                 'data: {"choices":[],"usage":{"prompt_tokens":320,"completion_tokens":20,"total_tokens":340,'
                 '"prompt_tokens_details":{"cached_tokens":64}}}\n\ndata: [DONE]\n\n',
        )

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    with TestClient(app, headers={"Authorization": "Bearer " + "x" * 43}) as api:
        provider = api.post("/api/v1/platform/providers", json={
            "provider": "compatible", "display_name": "Provider", "url": "https://models.example/v1",
            "models": [
                {"name": "default", "display_name": "Default", "kind": "llm", "enabled_by_default": True},
                {"name": "alternate", "display_name": "Alternate", "kind": "llm", "context_window": 8192},
                {"name": "embedding", "display_name": "Embedding", "kind": "embedding"},
            ],
        }).json()
        agent = api.post("/api/v1/agents", json={
            "name": "Assistant", "status": "published", "model": {"provider_id": provider["id"], "long_term_memory": True},
            "profiles": {"agents": "agent profile"},
            "capabilities": {"tools": ["skills.manage", "platform.files"]},
        }).json()
        with app.state.db.session() as db:
            experience = Experience(id=uuid4().hex, tenant_id="tenant-a", owner_id="owner",
                                    scope="private", agent_id=agent["id"])
            db.add(experience)
            publish_revision(db, experience, {
                "title": "消息检查", "trigger": "第一条消息", "guidance": "核对 <报告> 版本。",
                "exceptions": "", "verification": "", "evidence": "",
            }, {}, "owner")
            legacy_agent = db.get(AgentRecord, agent["id"])
            legacy_agent.profiles = {**legacy_agent.profiles, "soul": "legacy soul",
                                     "user": "legacy user", "memory": "legacy memory"}
            for upload, owner in ((upload_id, "owner"), (other_upload_id, "reader")):
                db.add(Upload(id=upload, tenant_id="tenant-a", user_id=owner, request_id=uuid4(),
                              name="附件.txt", size=len(text_data), status="completed",
                              content_type="text/plain", object_key="upload/fixture",
                              expires_at=now() + timedelta(hours=1)))
            db.add_all([
                SkillRecord(id="active", tenant_id="tenant-a", owner_id="owner", name="文件分析", description="梳理附件",
                            content="Analyze files", visibility="team"),
                SkillRecord(id="copy", tenant_id="tenant-a", owner_id="owner", name="文件分析", content="Personal copy",
                            copied_from="active"),
                SkillRecord(id="unbound", tenant_id="tenant-a", owner_id="owner", name="其他", content="Unbound"),
                SkillRecord(id="disabled", tenant_id="tenant-a", owner_id="owner", name="禁用", content="Disabled"),
            ])
            db.flush()
            db.add_all([
                SkillBinding(tenant_id="tenant-a", agent_id=agent["id"], skill_id="active"),
                SkillBinding(tenant_id="tenant-a", agent_id=agent["id"], skill_id="copy"),
                SkillBinding(tenant_id="tenant-a", agent_id=agent["id"], skill_id="disabled", enabled=False),
            ])
            db.commit()
        options_path = f"/api/v1/conversations/agents/{agent['id']}"
        options = api.get(options_path).json()
        system_skill = options["skills"].pop()
        system_id = connector_skill_id("tenant-a")
        assert system_skill["id"] == system_id and system_skill["is_builtin"]
        assert system_skill["source"] is None and system_skill["creator_username"] == "系统内置"
        assert system_skill["name"] == "连接器插件开发"
        assert {item["id"] for item in api.get(options_path, params={"include_system_skills": "false"}).json()["skills"]} == {"active", "copy"}
        assert options["skills"][0].pop("created_at")
        assert options["skills"] == [{
            "id": "active", "name": "文件分析", "description": "梳理附件", "source": "team",
            "is_builtin": False, "creator_username": None,
        }]
        assert [model["name"] for model in options["models"]] == ["default", "alternate"]
        assert options["models"][1]["context_window"] == 8192
        assert options["execution_levels"] == {
            "quick": {"initial_rounds": 10, "max_rounds": 20},
            "medium": {"initial_rounds": 20, "max_rounds": 50},
            "complex": {"initial_rounds": 30, "max_rounds": 200},
            "unlimited": {"initial_rounds": None, "max_rounds": None},
        }
        created = api.post("/api/v1/conversations", json={"agent_id": agent["id"]})
        assert created.status_code == 201, created.text
        endpoint = "/api/v1/conversations/" + created.json()["id"]
        assert api.get(endpoint, headers={"x-test-user": "reader"}).status_code == 404
        assert api.get(endpoint, headers={"x-test-user": "outsider"}).status_code == 404
        context = "/api/v1/platform/contexts/defaults"
        assert api.put(context + "/soul", json={"version": 0, "soul": "live soul"}).status_code == 200
        assert api.put(context, json={"version": 0, "user": "current user"}).status_code == 200
        assert api.put(context, json={"version": 0, "user": "other user"},
                       headers={"x-test-user": "reader"}).status_code == 200
        body = {"request_id": "fa30a283-d21b-49e4-a99a-866ab93bf350", "text": "第一条消息",
                "model": "alternate", "skill_ids": ["active", system_id], "upload_ids": [str(upload_id)]}
        assert api.post(endpoint + "/turns", json={**body, "upload_ids": [str(other_upload_id)]}).status_code == 422
        assert api.post(endpoint + "/turns", json={**body, "skill_ids": [connector_skill_id("tenant-b")]}).status_code == 422
        response = api.post(endpoint + "/turns", json=body)
        assert response.status_code == 200, response.text
        events = list(map(json.loads, response.iter_lines()))
        assert [line["type"] for line in events] == ["start", "trace", "trace", "delta", "context", "done"]
        usage = {"input_tokens": 320, "output_tokens": 20, "total_tokens": 340, "cached_tokens": 64,
                 "source": "provider", "max_tokens": 8192}
        assert events[-2]["context"] == usage
        turn = api.get(endpoint).json()["turns"][0]
        assert turn["answer"] == "回答"
        assert turn["context_usage"] == usage
        with app.state.db.session() as db:
            db.get(ChatTurn, turn["id"]).answer += "<｜｜DSML｜｜ calls>synthetic historical payload"
            db.commit()
        historical = api.get(endpoint).json()["turns"][0]
        assert historical["answer"] == "回答"
        assert "没有执行" in historical["failure_message"]
        assert [(step["title"], step["status"]) for step in turn["trace"]] == [("准备附件", "completed")]
        listing = "/api/v1/conversations"
        assert api.get(listing).json()["items"][0]["running"] is False
        assert api.get(listing).json()["items"][0]["title"] == "附件内容核对"
        assert api.get(listing).json()["items"][0]["unread_turn_id"] == turn["id"]
        read = endpoint + "/read"
        assert api.post(read, json={"turn_id": turn["id"]}, headers={"x-test-user": "reader"}).status_code == 404

        running_id = uuid4().hex
        with app.state.db.session() as db:
            db.add(ChatTurn(id=running_id, conversation_id=created.json()["id"], request_id=str(uuid4()),
                            text="background task", model="default", max_steps=8, skills=[], attachments=[]))
            db.commit()
        assert api.get(listing).json()["items"][0]["running"] is True
        complete_turn(app.state.db, running_id, "completed", "新结果", "background task")
        assert api.post(read, json={"turn_id": turn["id"]}).status_code == 204
        assert api.get(endpoint).json()["unread_turn_id"] == running_id
        assert api.post(read, json={"turn_id": running_id}).status_code == 204
        assert api.get(listing).json()["items"][0]["unread_turn_id"] is None
        assert "key" not in turn["files"][0]
        file_endpoint = f'{endpoint}/turns/{turn["id"]}/files/{upload_id}'
        assert api.get(file_endpoint).content == text_data
        assert api.get(file_endpoint, headers={"x-test-user": "reader"}).status_code == 404
        assert "附件正文" in calls[0]["messages"][-1]["content"]
        assert calls[0]["model"] == "alternate"
        assert {tool["function"]["name"] for tool in calls[0]["tools"]} == {
            "read_attachment", "list_conversation_attachments", "list_enabled_skills", "ask_user", "save_session_file",
            "list_personal_files", "read_personal_file", "download_personal_files", "operate_personal_files",
        }
        instructions = calls[0]["messages"][0]["content"]
        assert '<agent_context type="SOUL">live soul\n\n长期记忆处理规范\n- ' in instructions
        assert '<agent_context type="USER">current user</agent_context>' in instructions
        assert '<agent_context type="AGENT">agent profile</agent_context>' in instructions
        assert instructions.index("live soul") < instructions.index("current user") < instructions.index("agent profile")
        assert "legacy" not in instructions
        assert "other user" not in instructions
        assert instructions.count("agent profile") == 1
        assert instructions.index("agent profile") < instructions.index("Analyze files")
        assert f'<skill name="连接器插件开发" id="{system_id}">' in instructions
        assert instructions.index("agent profile") < instructions.index('<agent_context type="MEMORY">')
        assert "核对 &lt;报告&gt; 版本。" in instructions
        with app.state.db.session() as db:
            memory_usage = db.query(Usage).filter_by(run_id=turn["id"]).one()
            assert memory_usage.version == 1 and memory_usage.input_summary == body["text"]
            events = db.query(ModelUsageEvent).filter_by(turn_id=turn["id"]).all()
            assert len(events) == len(calls) + 1
            assert any(not event.estimated and event.total_tokens > 0 for event in events)


        assert api.post(endpoint + "/turns", json=body).status_code == 409
        assert len(calls) == 1
        assert api.post(endpoint + "/turns", json={
            **body, "request_id": "c97eeacd-e070-4bc3-bbd9-8d5c1c9dffd1", "model": "embedding",
        }).status_code == 422
        with app.state.db.session() as db:
            db.get(SkillBinding, ("tenant-a", agent["id"], "active")).enabled = False
            db.commit()
        assert {item["id"] for item in api.get(options_path).json()["skills"]} == {"copy", system_id}
        assert api.post(endpoint + "/turns", json={
            **body, "request_id": "c97eeacd-e070-4bc3-bbd9-8d5c1c9dffd1",
        }).status_code == 422
        assert len(calls) == 1
        upstream_status = 404
        failure = api.post(endpoint + "/turns", json={"request_id": str(uuid4()), "text": "新问题"})
        events = list(map(json.loads, failure.iter_lines()))
        assert [line["type"] for line in events] == ["start", "error"]
        assert "API 基础地址和模型标识" in events[-1]["message"]
        assert "upstream failure" not in events[-1]["message"]
        failed_turn = api.get(endpoint).json()["turns"][-1]
        assert failed_turn["status"] == "failed"
        assert failed_turn["failure_message"] == events[-1]["message"]
        assert calls[-1]["model"] == "default"
        assert {tool["function"]["name"] for tool in calls[-1]["tools"]} == {
            "list_conversation_attachments", "list_enabled_skills", "ask_user", "save_session_file",
            "list_personal_files", "read_personal_file", "download_personal_files", "operate_personal_files",
        }
        assert calls[-1]["messages"][-2]["content"] == "新结果"
        assert "synthetic historical payload" not in json.dumps(calls[-1]["messages"])
        assert "Analyze files" not in calls[-1]["messages"][0]["content"]

        upstream_status = 200
        raw_format = True
        malformed = api.post(endpoint + "/turns", json={
            "request_id": str(uuid4()), "text": "执行验证", "difficulty": "unlimited",
        })
        events = list(map(json.loads, malformed.iter_lines()))
        assert events[-1]["type"] == "error"
        assert "没有执行" in events[-1]["message"]
        assert "synthetic invalid markup" not in malformed.text
        run = api.get(endpoint).json()["turns"][-1]
        assert run["status"] == "failed" and run["failure_message"] == events[-1]["message"]
        with app.state.db.session() as db:
            assert db.get(ChatTurn, run["id"]).max_steps == 0
    engine.dispose()


def test_refresh_disconnect_preserves_checkpoint_and_explicit_stop(tmp_path):
    import asyncio
    from time import monotonic, sleep

    app, _, engine = make_client(tmp_path)
    ChatSession.__table__.create(engine)
    ChatTurn.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    Upload.__table__.create(engine)
    app.state.store = None
    gates = [asyncio.Event() for _ in range(11)]
    calls = []

    class SlowReply(httpx.AsyncByteStream):
        def __init__(self, gate):
            self.gate = gate

        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'
            await self.gate.wait()
            yield b'data: {"choices":[{"delta":{"content":" answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'

    upstream = app.state.platform_http

    def respond(request):
        if json.loads(request.content).get("stream") is False:
            return httpx.Response(503)
        calls.append(request)
        headers = {"content-type": "text/event-stream"}
        messages = json.loads(request.content)["messages"]
        if messages[-1]["role"] == "tool":
            selected = json.loads(messages[-1]["content"])
            expected = {
                "choice-1": {"selection": "详细报告", "choice": 1},
                "choice-many": {"selections": ["简报", "详细报告"], "choices": [0, 1], "text": "附摘要"},
                "choice-text": {"selections": [], "choices": [], "text": "自定义报告"},
                "choice-parallel": {"selection": "详细报告", "choice": 1},
            }
            assert selected == expected[messages[-1]["tool_call_id"]]
            if messages[-1]["tool_call_id"] == "choice-parallel":
                assert messages[-2]["tool_call_id"] == "choice-batch"
                assert json.loads(messages[-2]["content"]) == {"answers": [
                    {"prompt": "选择报告格式", "selection": "简报", "choice": 0},
                    {"prompt": "补充说明", "choices": [], "selections": [], "text": "正文"},
                ]}
            delta = {"content": "继续生成详细报告"}
        elif messages[-1]["content"].startswith("test questionnaire"):
            mode = messages[-1]["content"].split()[-1]
            tool_id = {"many": "choice-many", "text": "choice-text"}.get(mode, "choice-1")
            question = {"prompt": "选择报告格式", "options": ["简报", "详细报告"]}
            if mode == "many":
                question.update(multiple=True, allow_text=True)
            if mode == "text":
                question.update(options=[], allow_text=True)
            assert "ask_user" in [tool["function"]["name"] for tool in json.loads(request.content)["tools"]]
            delta = {"content": "先确认格式 😀。\n\n", "tool_calls": [{"index": 0, "id": tool_id, "type": "function",
                                     "function": {"name": "ask_user", "arguments": json.dumps(question, ensure_ascii=False)}}]}
            if mode == "batch":
                delta["tool_calls"] = [
                    {"index": 0, "id": "choice-batch", "type": "function", "function": {"name": "ask_user",
                        "arguments": json.dumps({"questions": [question, {"prompt": "补充说明", "allow_text": True}]})}},
                    {"index": 1, "id": "choice-parallel", "type": "function", "function": {"name": "ask_user",
                        "arguments": json.dumps(question)}},
                ]
        else:
            return httpx.Response(200, headers=headers, stream=SlowReply(gates[len(calls) - 1]))
        event = {"choices": [{"delta": delta, "finish_reason": "tool_calls" if "tool_calls" in delta else "stop"}]}
        return httpx.Response(200, headers=headers, text=f"data: {json.dumps(event)}\n\ndata: [DONE]\n\n")

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(respond))

    def wait_for(api, url, predicate):
        deadline = monotonic() + 5
        while monotonic() < deadline:
            result = api.get(url).json()
            if predicate(result):
                return result
            sleep(0.05)
        raise AssertionError(result)

    try:
        with TestClient(app) as api:
            api.portal.call(upstream.aclose)
            provider = api.post("/api/v1/platform/providers", json={
                "provider": "compatible", "display_name": "Provider", "url": "https://models.example/v1",
                "models": [{"name": "default", "display_name": "Default", "kind": "llm", "enabled_by_default": True}],
            }).json()
            agent = api.post("/api/v1/agents", json={
                "name": "Agent", "status": "published", "model": {"provider_id": provider["id"]},
            }).json()
            session = api.post("/api/v1/conversations", json={"agent_id": agent["id"]}).json()
            endpoint = "/api/v1/conversations/" + session["id"]

            async def post_then_disconnect(text="test refresh"):
                disconnected = asyncio.Event()
                sent = False
                turn = None

                async def receive():
                    nonlocal sent
                    if not sent:
                        sent = True
                        body = json.dumps({"request_id": str(uuid4()), "text": text}).encode()
                        return {"type": "http.request", "body": body}
                    await disconnected.wait()
                    return {"type": "http.disconnect"}

                async def send(message):
                    nonlocal turn
                    if message["type"] == "http.response.start":
                        assert message["status"] == 200
                    elif message["type"] == "http.response.body" and message.get("body"):
                        update = json.loads(message["body"])
                        if update["type"] == "start":
                            turn = update["turn"]
                            disconnected.set()

                path = endpoint + "/turns"
                await app({"type": "http", "http_version": "1.1", "asgi": {"spec_version": "2.3"},
                           "method": "POST", "scheme": "http", "path": path, "raw_path": path.encode(),
                           "query_string": b"", "root_path": "", "headers": [(b"content-type", b"application/json")]},
                          receive, send)
                return turn["id"]

            from app.chat import AUTO_TITLE_LENGTH
            first_text = "请整理本周会议记录并提取所有待办事项和负责人"
            first = api.portal.call(post_then_disconnect, first_text)
            assert api.get(endpoint).json()["title"] == first_text[:AUTO_TITLE_LENGTH]
            first_url = f"{endpoint}/turns/{first}"
            partial = wait_for(api, first_url + "/state", lambda turn: turn.get("answer") == "partial")
            assert partial["status"] == "running"
            restored = api.get(endpoint).json()["turns"][-1]
            assert restored["id"] == first and restored["answer"] == "partial"
            assert api.get(first_url + "/state", headers={"x-test-user": "reader"}).status_code == 404
            api.portal.call(gates[0].set)
            finished = wait_for(api, first_url + "/state", lambda turn: turn.get("status") == "completed")
            assert finished["answer"] == "partial answer" and len(calls) == 1
            assert api.get(endpoint).json()["title"] == first_text[:AUTO_TITLE_LENGTH]

            second = api.portal.call(post_then_disconnect)
            second_url = f"{endpoint}/turns/{second}"
            assert api.post(second_url + "/stop", headers={"x-test-user": "reader"}).status_code == 404
            assert api.post(endpoint + "/stop", headers={"x-test-user": "reader"}).status_code == 404
            assert api.post(endpoint + "/stop").status_code == 204
            assert api.get(endpoint).json()["running"] is False
            stopped = wait_for(api, second_url + "/state",
                               lambda turn: turn.get("status") == "interrupted" and turn.get("answer") == "partial")
            assert stopped["answer"] == "partial" and not gates[1].is_set()
            assert len(calls) == 2

            third = api.portal.call(post_then_disconnect, "test questionnaire")
            third_url = f"{endpoint}/turns/{third}"
            pending = wait_for(api, third_url + "/state", lambda turn: bool(turn.get("questions")))
            question = pending["questions"][0]
            assert question["selected"] is None and pending["status"] == "running"
            assert question["options"] == ["简报", "详细报告"]
            assert pending["answer"] == "先确认格式 😀。\n\n"
            assert question["answer_offset"] == 11
            assert len(calls) == 3
            assert api.get(endpoint).json()["turns"][-1]["questions"][0] == question
            answer_url = f"{third_url}/questions/{question['id']}/answer"
            assert api.post(answer_url, json={"choice": 1}, headers={"x-test-user": "reader"}).status_code == 404
            assert api.post(answer_url, json={"choice": 4}).status_code == 422
            assert api.post(answer_url, json={"choices": [0, 1]}).status_code == 422
            assert api.post(answer_url, json={"text": "自填未启用"}).status_code == 422
            assert api.post(answer_url, json={"choice": 1}).status_code == 204
            assert api.post(answer_url, json={"choice": 1}).status_code == 204
            assert api.post(answer_url, json={"choice": 0}).status_code == 409
            resumed = wait_for(api, third_url + "/state", lambda turn: turn.get("status") == "completed")
            assert resumed["answer"] == "先确认格式 😀。\n\n继续生成详细报告"
            assert resumed["questions"][0]["answer_offset"] == question["answer_offset"]
            assert resumed["questions"][0]["selected"] == 1
            assert len(calls) == 4

            for mode, selection in (
                ("many", {"choices": [1, 0], "text": " 附摘要 "}),
                ("text", {"text": "自定义报告"}),
            ):
                turn_id = api.portal.call(post_then_disconnect, f"test questionnaire {mode}")
                path = f"{endpoint}/turns/{turn_id}"
                pending = wait_for(api, path + "/state", lambda turn: bool(turn.get("questions")))
                question = pending["questions"][0]
                assert question["allow_text"] and question["multiple"] == (mode == "many")
                answer_url = f"{path}/questions/{question['id']}/answer"
                assert api.post(answer_url, json={"choices": [3], "text": "无效"}).status_code == 422
                assert api.post(answer_url, json={"text": " "}).status_code == 422
                assert api.post(answer_url, json={"choices": [0, 0]}).status_code == 422
                assert api.post(answer_url, json=selection).status_code == 204
                assert api.post(answer_url, json=selection).status_code == 204
                saved = wait_for(api, path + "/state", lambda turn: turn.get("status") == "completed")["questions"][0]["answer"]
                assert saved == ({"choices": [0, 1], "text": "附摘要"} if mode == "many" else
                                 {"choices": [], "text": "自定义报告"})

            batch_turn = api.portal.call(post_then_disconnect, "test questionnaire batch")
            batch_path = f"{endpoint}/turns/{batch_turn}"
            pending = wait_for(api, batch_path + "/state", lambda turn: len(turn.get("questions", ())) == 3)
            questions = pending["questions"]
            assert len({q["batch_id"] for q in questions}) == 1
            batch_url = f"{batch_path}/questionnaires/{questions[0]['batch_id']}/answer"
            answers = {questions[0]["id"]: {"choices": [0]}, questions[1]["id"]: {"text": "正文"},
                       questions[2]["id"]: {"choices": [1]}}
            assert api.post(batch_url, json={"answers": {questions[0]["id"]: {"choices": [0]}}}).status_code == 422
            assert api.post(f"{batch_path}/questions/{questions[0]['id']}/answer", json={"choice": 0}).status_code == 404
            invalid = {**answers, questions[2]["id"]: {"choices": [5]}}
            assert api.post(batch_url, json={"answers": invalid}).status_code == 422
            assert not any(item.get("answer") for item in api.get(batch_path + "/state").json()["questions"])
            assert api.get(batch_path + "/state").json()["status"] == "running"
            assert len(calls) == 9
            assert api.post(batch_url, json={"answers": answers}).status_code == 204
            assert api.post(batch_url, json={"answers": answers}).status_code == 204
            resumed = wait_for(api, batch_path + "/state", lambda turn: turn.get("status") == "completed")
            assert all(item.get("answer") for item in resumed["questions"])
            assert len(calls) == 10

            fourth = api.portal.call(post_then_disconnect)
            wait_for(api, f"{endpoint}/turns/{fourth}/state", lambda turn: turn.get("answer") == "partial")
            assert api.delete(endpoint).status_code == 204
            assert api.get(endpoint).status_code == 404

            async def wait_for_cancellation():
                async with asyncio.timeout(4):
                    while app.state.chat_tasks:
                        await asyncio.sleep(0.05)

            api.portal.call(wait_for_cancellation)
            assert not gates[10].is_set()
            api.portal.call(app.state.platform_http.aclose)
    finally:
        engine.dispose()


def test_conversation_menu_updates_and_deletes_only_owned_sessions(tmp_path):
    app, _, engine = make_client(tmp_path)
    engine.dispose()

    @event.listens_for(engine, "connect")
    def enforce_foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    ChatSession.__table__.create(engine)
    ChatTurn.__table__.create(engine)
    Upload.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    path = "/api/v1/conversations"
    try:
        with TestClient(app) as api:
            agent = api.post("/api/v1/agents", json={"name": "Assistant", "status": "published"}).json()
            first = api.post(path, json={"agent_id": agent["id"]}).json()
            second = api.post(path, json={"agent_id": agent["id"]}).json()
            endpoint = f"{path}/{first['id']}"
            assert api.patch(endpoint, json={"title": "  "}).status_code == 422
            for user in ("reader", "outsider"):
                headers = {"x-test-user": user}
                assert api.patch(endpoint, json={"pinned": True}, headers=headers).status_code == 404
                assert api.delete(endpoint, headers=headers).status_code == 404

            renamed = api.patch(endpoint, json={"title": "  产品讨论  ", "pinned": True})
            assert renamed.status_code == 200, renamed.text
            assert renamed.json()["title"] == "产品讨论"
            assert renamed.json()["pinned"] is True
            assert [item["id"] for item in api.get(path).json()["items"]] == [first["id"], second["id"]]
            assert api.get(path, params={"search": "产品"}).json()["items"][0]["id"] == first["id"]
            assert api.get(endpoint).json()["title"] == "产品讨论"

            assert api.patch(endpoint, json={"pinned": False}).json()["pinned"] is False
            assert [item["id"] for item in api.get(path).json()["items"]] == [second["id"], first["id"]]

            turn_id = uuid4().hex
            generated_id, upload_id = uuid4(), uuid4()
            generated_key = f"chat-generated/{first['id']}/{turn_id}/{generated_id}"
            with app.state.db.session() as db:
                attachments = [
                    {"id": str(file_id), "name": "报告.txt", "size": 1, "content_type": "text/plain", "key": key}
                    for file_id, key in ((generated_id, generated_key), (upload_id, "uploads/source"))
                ]
                db.add(ChatTurn(id=turn_id, conversation_id=first["id"], request_id=str(uuid4()),
                                text="任务", model="default", max_steps=1, skills=[], attachments=attachments))
                for file_id, key in ((generated_id, generated_key), (upload_id, "uploads/source")):
                    db.add(Upload(id=file_id, tenant_id="tenant-a", user_id="owner", request_id=uuid4(),
                                  name="报告.txt", size=1, status="completed", content_type="text/plain",
                                  object_key=key, expires_at=now() + timedelta(hours=1)))
                db.commit()
            assert api.get(endpoint).json()["running"] is True
            assert api.delete(endpoint).status_code == 204
            assert api.get(endpoint).status_code == 404
            assert [item["id"] for item in api.get(path).json()["items"]] == [second["id"]]

            removed = []
            store = SimpleNamespace(available=True, bucket="test",
                                    _client=SimpleNamespace(remove_object=lambda bucket, key: removed.append((bucket, key))))
            assert expire_batch(app.state.db, store) == 0
            assert removed == []
            from app.personal_files.entries import Entry

            with app.state.db.session() as db:
                assert db.get(ChatTurn, turn_id) is None
                assert db.get(Upload, upload_id).status == "completed"
                assert db.get(Upload, generated_id).status == "completed"
                attached = db.query(Entry).filter(Entry.upload_id.in_([generated_id, upload_id])).all()
                assert len(attached) == 2 and attached[0].parent_id == attached[1].parent_id
    finally:
        engine.dispose()


def test_context_estimate_counts_text_and_excludes_image_bytes():
    from app.chat_usage import estimated_context_usage

    content = [{"type": "text", "text": "分析图片和历史讨论"}]
    tools = [{"type": "function", "function": {"name": "inspect", "parameters": {}}}]
    prompt = [{"role": "user", "content": content}]
    text_only = estimated_context_usage(prompt, tools, 12)
    image = {"type": "image_url", "image_url": {"url": "data:image/png;base64," + ("a" * 10000)}}
    multimodal = estimated_context_usage([{"role": "user", "content": [*content, image]}], tools, 12)
    assert multimodal == text_only
    assert multimodal["source"] == "estimated"
    assert multimodal["output_tokens"] == 3
    assert multimodal["input_tokens"] > estimated_context_usage(prompt, [], 12)["input_tokens"]


def test_retry_reuses_original_input_without_adding_a_user_message(tmp_path):
    app, _, engine = make_client(tmp_path)
    ChatSession.__table__.create(engine)
    ChatTurn.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    app.state.store = SimpleNamespace()
    prompts = []

    def reply(request):
        payload = json.loads(request.content)
        if payload.get("stream") is False:
            return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "重试会话"}}]})
        prompts.append(payload)
        data = {"choices": [{"delta": {"content": f"回复 {len(prompts)}"}, "finish_reason": "stop"}]}
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                              text="data: " + json.dumps(data) + "\n\ndata: [DONE]\n\n")

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(reply))
    try:
        with TestClient(app) as api:
            provider = api.post("/api/v1/platform/providers", json={
                "provider": "compatible", "display_name": "Provider", "url": "https://models.example/v1",
                "models": [
                    {"name": "default", "display_name": "Default", "kind": "llm", "enabled_by_default": True},
                    {"name": "alternate", "display_name": "Alternate", "kind": "llm"},
                ],
            }).json()
            agent = api.post("/api/v1/agents", json={
                "name": "Assistant", "status": "published", "model": {"provider_id": provider["id"]},
            }).json()
            conversation = api.post("/api/v1/conversations", json={"agent_id": agent["id"]}).json()
            root = f'/api/v1/conversations/{conversation["id"]}'
            for text, model in [("原始消息", "alternate"), ("后续消息", "default")]:
                assert api.post(root + "/turns", json={"request_id": str(uuid4()), "text": text,
                                                       "model": model, "difficulty": "complex"}).status_code == 200
            first, later = api.get(root).json()["turns"]
            retry = f'{root}/turns/{first["id"]}/retry'
            assert api.post(retry, json={"request_id": str(uuid4())}, headers={"x-test-user": "reader"}).status_code == 404
            request = {"request_id": str(uuid4())}
            result = api.post(retry, json=request)
            assert result.status_code == 200, result.text
            assert api.post(retry, json=request).status_code == 409
            again, unchanged = api.get(root).json()["turns"]
            assert unchanged["id"] == later["id"]
            assert again["root_id"] == first["id"] and again["id"] != first["id"]
            assert again["answer"] == "回复 3"
            assert prompts[-1]["model"] == "alternate"
            with app.state.db.session() as db:
                assert db.get(ChatTurn, again["id"]).run_input["difficulty"] == "complex"
            assert [message["content"] for message in prompts[-1]["messages"] if message["role"] != "system"] == ["原始消息"]
            assert api.post(root + "/turns", json={"request_id": str(uuid4()), "text": "继续"}).status_code == 200
            assert [message["content"] for message in prompts[-1]["messages"] if message["role"] != "system"] == [
                "原始消息", "回复 3", "后续消息", "回复 2", "继续",
            ]
    finally:
        engine.dispose()


def test_workspace_selection_persists_and_requires_owned_folder(tmp_path):
    from app.personal_files.routes import router as files_router
    from app.personal_files.sources import conversation_folder
    from app.personal_files.entries import list_entries

    app, _, engine = make_client(tmp_path)
    for table in (Upload.__table__, ChatSession.__table__, ChatTurn.__table__):
        table.create(engine)
    app.include_router(router, prefix="/api/v1")
    app.include_router(files_router, prefix="/api/v1")
    base_principal = app.dependency_overrides[get_principal]

    def principal(request: Request):
        actor = base_principal(request)
        return replace(actor, permissions=actor.permissions | {"uploads.read", "uploads.write"})

    app.dependency_overrides[get_principal] = principal
    try:
        with TestClient(app) as api:
            agent = api.post("/api/v1/agents", json={"name": "Assistant", "status": "published"}).json()
            folder_path = "/api/v1/personal-files/folders"
            folder = api.post(folder_path, json={"name": "Project"}).json()
            outsider = api.post(folder_path, json={"name": "Other"}, headers={"x-test-user": "reader"}).json()
            path = "/api/v1/conversations"
            assert api.post(path, json={"agent_id": agent["id"], "workspace_folder_id": outsider["id"]}).status_code == 404
            session = api.post(path, json={"agent_id": agent["id"], "workspace_folder_id": folder["id"]}).json()
            endpoint = path + "/" + session["id"]
            assert api.get(endpoint).json()["workspace_folder_id"] == folder["id"]
            listing = "/api/v1/personal-files/conversations/" + session["id"]
            assert api.get(listing).json()["folder"]["id"] == folder["id"]
            assert api.patch(endpoint, json={"workspace_folder_id": outsider["id"]}).status_code == 404
            assert api.patch(endpoint, json={"workspace_folder_id": None}).status_code == 200
            assert api.get(listing).json()["folder"] is None
            assert api.patch(endpoint, json={"workspace_folder_id": folder["id"]}).status_code == 200
            from app.identity import Principal
            actor = Principal("tenant-a", "owner", frozenset({"uploads.read", "uploads.write"}), "owner", "Owner", "session")
            with app.state.db.session() as db, db.begin():
                row = db.get(ChatSession, session["id"])
                upload = Upload(id=uuid4(), request_id=uuid4(), tenant_id=actor.tenant_id, user_id=actor.user_id,
                                name="report.txt", size=3, content_type="text/plain", status="completed",
                                object_key="fixture", expires_at=now() + timedelta(hours=1))
                db.add(upload)
                db.flush()
                assert conversation_folder(db, actor, row, [upload.id]).id == folder["id"]
                assert list_entries(db, actor, folder["id"])["items"][0]["name"] == "report.txt"
            assert api.get(listing).json()["items"][0]["name"] == "report.txt"
    finally:
        engine.dispose()


def test_branch_reuses_fixed_history_and_survives_source_deletion(tmp_path):
    from app.chat import ChatSessionTurn, FileReference, conversation_context, read_session_references
    from app.identity import Principal
    from sqlalchemy import func, select

    app, _, engine = make_client(tmp_path)
    for table in (Upload.__table__, ChatSession.__table__, ChatTurn.__table__):
        table.create(engine)
    app.include_router(router, prefix="/api/v1")
    base_principal = app.dependency_overrides[get_principal]

    def principal(request: Request):
        actor = base_principal(request)
        return replace(actor, permissions=actor.permissions | {"uploads.read", "uploads.write"})

    app.dependency_overrides[get_principal] = principal
    raw = b"shared output"
    file_id = uuid4()

    class Body(io.BytesIO):
        def stream(self, size):
            while block := self.read(size):
                yield block

        def release_conn(self):
            pass

    app.state.store = SimpleNamespace(available=True, bucket="test", _client=SimpleNamespace(
        get_object=lambda *args, **kwargs: Body(raw),
    ))
    actor = Principal("tenant-a", "owner", frozenset({"agents.read", "uploads.read", "uploads.write"}), "owner", "Owner", "session")
    try:
        with TestClient(app) as api:
            path = "/api/v1/conversations"
            agent = api.post("/api/v1/agents", json={"name": "Agent", "status": "published"}).json()
            source = api.post(path, json={"agent_id": agent["id"]}).json()["id"]
            instant = now() - timedelta(minutes=10)
            with app.state.db.session() as db, db.begin():
                rows = []
                for index in range(35):
                    row = ChatTurn(id=uuid4().hex, conversation_id=source, request_id=str(uuid4()),
                                   created_at=instant + timedelta(seconds=index), status="completed",
                                   text=f"Question {index}", answer=f"Answer {index}", model="model",
                                   max_steps=10, skills=[], attachments=[])
                    rows.append(row)
                    db.add(row)
                db.flush()
                old_reply = ChatTurn(id=uuid4().hex, conversation_id=source, request_id=str(uuid4()),
                                     created_at=instant + timedelta(seconds=40), status="completed", retry_of=rows[3].id,
                                     text=rows[3].text, answer="Old retry", model="model", max_steps=10,
                                     skills=[], attachments=[])
                db.add(old_reply)
                selected = rows[32]
                selected.status = "interrupted"
                selected.stop_requested = True
                key = f"chat-generated/{source}/{selected.id}/{file_id}"
                db.add(Upload(id=file_id, request_id=file_id, tenant_id=actor.tenant_id, user_id=actor.user_id,
                              name="report.txt", size=len(raw), content_type="text/plain",
                              status="completed", object_key=key, expires_at=now() + timedelta(hours=1)))
                selected.attachments = [{"id": str(file_id), "name": "report.txt", "size": len(raw),
                                         "content_type": "text/plain", "key": key, "origin": "generated"}]
                selected_id, old_reply_id, original_id = selected.id, old_reply.id, rows[3].id
            endpoint = f"{path}/{source}/turns/{selected_id}/branch"
            payload = {"request_id": str(uuid4())}
            assert api.post(endpoint, json=payload, headers={"x-test-user": "outsider"}).status_code == 404
            response = api.post(endpoint, json=payload)
            assert response.status_code == 201, response.text
            branch = response.json()
            bid = branch["id"]
            assert branch["branch_from_id"] == source and branch["workspace_folder_id"] is None
            assert api.post(endpoint, json=payload).json()["id"] == bid
            complete_turn(app.state.db, selected_id, "interrupted", "late worker update", "question")
            assert api.get(f"{path}/{bid}").json()["turns"][-1]["answer"] == "Answer 32"
            fork_before = api.post(f"{path}/{bid}/turns/{old_reply_id}/branch", json={"request_id": str(uuid4())})
            assert fork_before.status_code == 201, fork_before.text
            earlier = fork_before.json()["id"]
            assert len(api.get(f"{path}/{earlier}").json()["turns"]) == 4
            assert api.get(f"{path}/{earlier}/turns/{selected_id}/files/{file_id}").status_code == 404
            with app.state.db.session() as db, db.begin():
                assert db.scalar(select(func.count()).select_from(ChatTurn).where(ChatTurn.conversation_id == bid)) == 0
                assert db.scalar(select(func.count()).select_from(ChatSessionTurn).where(ChatSessionTurn.session_id == bid)) == 33
                db.add(ChatTurn(id=uuid4().hex, conversation_id=source, request_id=str(uuid4()),
                                created_at=instant + timedelta(seconds=45), status="completed", retry_of=original_id,
                                text="Question 3", answer="New retry", model="model", max_steps=10,
                                skills=[], attachments=[]))
            page = api.get(f"{path}/{bid}").json()
            assert page["before"] and len(page["turns"]) == 30
            assert page["turns"][-1]["id"] == selected_id
            old_page = api.get(f"{path}/{bid}", params={"before": page["before"]}).json()
            all_turns = old_page["turns"] + page["turns"]
            assert len(all_turns) == 33 and all(turn["inherited"] for turn in all_turns)
            assert all_turns[3]["id"] == old_reply_id
            assert all_turns[3]["answer"] == "Old retry"
            assert api.delete(f"{path}/{source}").status_code == 204
            assert api.get(f"{path}/{source}").status_code == 404
            assert not any(item["id"] == source for item in api.get(path).json()["items"])
            preview = api.get(f"{path}/{bid}/turns/{selected_id}/files/{file_id}")
            assert preview.status_code == 200 and preview.content == raw
            with app.state.db.session() as db, db.begin():
                assert db.get(ChatSession, source).deleted_at is not None
                context = conversation_context(db, bid)
                assert context[-1] == {"role": "assistant", "content": "Answer 32"}
                files = read_session_references(db, actor, bid, [FileReference(turn_id=selected_id, file_id=file_id)])
                assert files[0]["id"] == str(file_id)
                local = ChatTurn(id=uuid4().hex, conversation_id=bid, request_id=str(uuid4()), status="completed",
                                 text="Branch question", answer="Branch answer", model="model", max_steps=10,
                                 skills=[], attachments=[])
                db.add(local)
                db.flush()
                local_id = local.id
            assert api.get(f"{path}/{bid}").json()["turns"][-1]["id"] == local_id
            # Five-turn UI pages cross the local/branch boundary without repeating retries.
            params = {"limit": 5}
            expected = [turn["id"] for turn in all_turns] + [local_id]
            while expected:
                batch = api.get(f"{path}/{bid}", params=params).json()
                assert [turn["id"] for turn in batch["turns"]] == expected[-5:]
                del expected[-5:]
                assert bool(batch["before"]) == bool(expected)
                params["before"] = batch["before"]
            for invalid in (0, 31):
                assert api.get(f"{path}/{bid}", params={"limit": invalid}).status_code == 422
            nested = api.post(f"{path}/{bid}/turns/{local_id}/branch", json={"request_id": str(uuid4())})
            assert nested.status_code == 201, nested.text
            child = nested.json()["id"]
            assert api.delete(f"{path}/{bid}").status_code == 204
            assert api.get(f"{path}/{child}").json()["turns"][-1]["answer"] == "Branch answer"
            assert api.get(f"{path}/{child}/turns/{selected_id}/files/{file_id}").content == raw
            assert api.delete(f"{path}/{child}").status_code == 204
            assert api.get(f"{path}/{earlier}").json()["turns"][-1]["answer"] == "Old retry"
            with app.state.db.session() as db:
                assert db.get(ChatSession, source).deleted_at is not None
            assert api.delete(f"{path}/{earlier}").status_code == 204
            with app.state.db.session() as db:
                assert db.get(ChatSession, source) is None and db.get(ChatSession, bid) is None
                assert db.get(ChatTurn, selected_id) is None
                assert db.get(Upload, file_id) is not None
    finally:
        engine.dispose()
