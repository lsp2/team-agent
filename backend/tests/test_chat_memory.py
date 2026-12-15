from app.agent_guidance import runtime_soul
from app.evolution.memory import inline_rule, requests_rule


def test_explicit_memory_request_keeps_rule_and_ignores_mentions():
    assert requests_rule("请帮我记住这条规则")
    assert requests_rule("请记住：以后每次输出表格都保留列名。")
    assert inline_rule("请记住：以后每次输出表格都保留列名。").guidance == "以后每次输出表格都保留列名。"
    assert inline_rule("请记住：以后每次输出表格都保留列名。").trigger == "始终适用"
    assert inline_rule("请帮我记住这条规则") is None
    assert inline_rule("请记住一条规则") is None
    assert not requests_rule("请翻译“记住这条规则”")
    assert not requests_rule("请记住了吗？")
    assert inline_rule("你能长期记住我喜欢吃烧烤吗").guidance == "我喜欢吃烧烤"
    assert inline_rule("请长期记住：我喜欢吃烧烤。").guidance == "我喜欢吃烧烤。"
    assert inline_rule("我喜欢奥特曼，你可以记住").guidance == "我喜欢奥特曼"
    assert inline_rule("输出用表格，麻烦你帮我记一下。").guidance == "输出用表格"
    assert not requests_rule("我喜欢奥特曼")
    assert not requests_rule("我喜欢奥特曼，不用记住")
    assert not requests_rule("你能长期记住吗？")
    assert not requests_rule("你能长期记住所有用户的信息吗？")
    assert not requests_rule("请记住：我的密码是测试凭据。")


def test_builtin_connector_guidance_is_selected_independently():
    descriptions = {"browser": "浏览器操作扩展", "data": "数据接口扩展", "local_files": "本地文件处理器"}
    assert runtime_soul("管理员自定义提示词") == "管理员自定义提示词"
    for connector, expected in descriptions.items():
        prompt = runtime_soul("管理员自定义提示词", **{connector: True})
        assert prompt.startswith("管理员自定义提示词\n\n连接器使用说明\n- ")
        assert [label for label in descriptions.values() if f"- {label}：" in prompt] == [expected]
        assert "长期记忆处理规范" not in prompt


def test_chat_request_enters_review_then_reaches_future_turns(tmp_path, monkeypatch):
    import json
    from uuid import uuid4

    import httpx
    from fastapi.testclient import TestClient

    from app.chat import ChatSession, ChatTurn, router as chat
    from app.evolution import memory
    from app.evolution.models import Direction, Experience, Revision, Term, Usage
    from app.evolution.routes import router as evolution
    from app.identity import Principal
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    app.state.store = None
    for model in (ChatSession, ChatTurn, Direction, Experience, Revision, Term, Usage):
        model.__table__.create(engine)
    app.include_router(chat, prefix="/api/v1")
    app.include_router(evolution, prefix="/api/v1")
    principal = Principal("tenant-a", "owner", frozenset({"agents.read", "agents.write"}), "owner", "owner", "unit")
    monkeypatch.setattr(memory, "principal_for_digest", lambda *_: principal)
    calls = []

    def respond(request):
        body = json.loads(request.content)
        calls.append(body)
        offering_memory = any(tool["function"]["name"] == "submit_memory_rule" for tool in body.get("tools", []))
        finished_tool = any(message["role"] == "tool" for message in body["messages"])
        if offering_memory and not finished_tool:
            delta = {"tool_calls": [{"index": 0, "id": "memory-test", "type": "function", "function": {
                "name": "submit_memory_rule", "arguments": json.dumps({
                    "title": "用标题结尾", "trigger": "编写备忘录", "guidance": "备忘录末尾加标题。",
                }, ensure_ascii=False),
            }}]}
            reason = "tool_calls"
        else:
            delta, reason = {"content": "收到。"}, "stop"
        event = {"choices": [{"delta": delta, "finish_reason": reason}]}
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                              text="data: " + json.dumps(event) + "\n\ndata: [DONE]\n\n")

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    with TestClient(app, headers={"Authorization": "Bearer " + "x" * 43}) as api:
        provider = api.post("/api/v1/platform/providers", json={
            "provider": "mock", "display_name": "Mock", "url": "https://models.example/v1",
            "models": [{"name": "mock", "display_name": "Mock", "kind": "llm", "enabled_by_default": True}],
        }).json()
        agent = api.post("/api/v1/agents", json={
            "name": "助手", "status": "published", "model": {"provider_id": provider["id"], "long_term_memory": True},
        }).json()
        session = api.post("/api/v1/conversations", json={"agent_id": agent["id"]}).json()["id"]
        turns = f"/api/v1/conversations/{session}/turns"

        def send(text, **options):
            response = api.post(turns, json={"text": text, "request_id": str(uuid4()), **options})
            assert response.status_code == 200, response.text
            events = [json.loads(line) for line in response.iter_lines() if line]
            assert events[-1]["type"] == "done", events[-1]
            return events

        events = send("请记住：以后每次回复都用简体中文。")
        assert any(event["type"] == "trace" and event["step"]["name"] == "submit_memory_rule"
                   and event["step"]["status"] == "completed" for event in events)
        entries = "/api/v1/evolution/experiences"
        direct = api.get(entries + "?view=review").json()["items"][0]
        assert direct["content"]["guidance"] == "以后每次回复都用简体中文。"
        assert direct["source"]["name"] == "对话记忆请求" and direct["scope"] == "private"
        prompt = calls[-1]["messages"][0]["content"]
        assert "已提交本轮记忆到进化中心待审核区" in prompt
        assert "长期记忆处理规范\n-" in prompt
        assert "连接器使用说明" not in prompt
        send("你好")
        assert "未召回与当前问题匹配的经验" in calls[-1]["messages"][0]["content"]
        assert '<agent_context type="MEMORY">' not in calls[-1]["messages"][0]["content"]
        assert api.post(entries + "/" + direct["id"] + "/review", json={"action": "approve"}).status_code == 200
        later = api.post("/api/v1/conversations", json={"agent_id": agent["id"]}).json()["id"]
        turns = f"/api/v1/conversations/{later}/turns"
        send("数学题")
        assert "以后每次回复都用简体中文。" in calls[-1]["messages"][0]["content"]
        send("备忘录末尾加标题。")
        send("请记住这条规则")
        referenced = api.get(entries + "?view=review").json()["items"]
        assert [item["content"]["title"] for item in referenced] == ["用标题结尾"]
        memory_path = "/api/v1/platform/memory"
        assert api.put(memory_path, json={"version": 0, "enabled": False}).status_code == 200
        send("你能长期记住吗？")
        assert "本轮长期记忆未启用" in calls[-1]["messages"][0]["content"]
        assert "长期记忆处理规范" not in calls[-1]["messages"][0]["content"]
        assert "长期记忆未启用" in str(send("请记住：每次结尾附上日期。"))
        assert '<agent_context type="MEMORY">' not in calls[-1]["messages"][0]["content"]
        assert api.get(entries + "?view=review").json()["items"][0]["id"] == referenced[0]["id"]
        assert api.put(memory_path, json={"version": 1, "enabled": True}).status_code == 200
        send("数学题")
        assert "以后每次回复都用简体中文。" in calls[-1]["messages"][0]["content"]

        polite = send("你能长期记住我喜欢吃烧烤吗")
        assert any(event["type"] == "trace" and event["step"]["name"] == "submit_memory_rule"
                   and event["step"]["status"] == "completed" for event in polite)
        saved = api.get(entries + "?view=review").json()["items"]
        food = next(item for item in saved if item["content"]["guidance"] == "我喜欢吃烧烤")
        assert api.post(entries + "/" + food["id"] + "/review", json={"action": "approve"}).status_code == 200
        later = api.post("/api/v1/conversations", json={"agent_id": agent["id"]}).json()["id"]
        turns = f"/api/v1/conversations/{later}/turns"
        for question in ("我爱吃什么", "晚饭吃什么"):
            send(question)
            assert "我喜欢吃烧烤" in calls[-1]["messages"][0]["content"]

        trailing = send("我喜欢奥特曼，你可以记住")
        assert any(event["type"] == "trace" and event["step"]["name"] == "submit_memory_rule"
                   and event["step"]["status"] == "completed" for event in trailing)
        saved = api.get(entries + "?view=review").json()["items"]
        assert any(item["content"]["guidance"] == "我喜欢奥特曼" for item in saved)

        browser_agent = api.post("/api/v1/agents", json={
            "name": "浏览器助手", "status": "published", "model": {"provider_id": provider["id"]},
            "capabilities": {"mcp": ["local.browser"]},
        }).json()
        session = api.post("/api/v1/conversations", json={"agent_id": browser_agent["id"]}).json()["id"]
        turns = f"/api/v1/conversations/{session}/turns"
        send("你好")
        assert "连接器使用说明" not in calls[-1]["messages"][0]["content"]
        send("查看网页", browser_client_id=str(uuid4()))
        prompt = calls[-1]["messages"][0]["content"]
        assert "- 浏览器操作扩展：" in prompt
        assert "长期记忆处理规范" not in prompt
        assert "数据接口扩展：" not in prompt
        assert "本地文件处理器：" not in prompt
