from io import BytesIO
from types import SimpleNamespace

import pytest
from openpyxl import Workbook

from app.chat_attachments import prepare_attachment


def prepare(name, media, data, *, vision=False):
    class ObjectBody(BytesIO):
        def release_conn(self):
            pass

    sdk = SimpleNamespace(get_object=lambda bucket, key, length: ObjectBody(data[:length]))
    store = SimpleNamespace(available=True, bucket="test", _client=sdk)
    return prepare_attachment(store, {"id": "file-id", "name": name, "content_type": media,
                                     "key": "f", "size": len(data)}, vision, 24000, 4000000)


def test_reads_spreadsheet_and_utf16_csv():
    file = BytesIO()
    book = Workbook()
    book.active.title = "预算"
    book.active.append(["项目", "金额"])
    book.active.append(["材料", 42])
    book.save(file)
    result = prepare("预算.xlsx", "application/octet-stream", file.getvalue())
    assert "预算" in result.text and "材料\t42" in result.text
    result = prepare("导出.csv", "text/csv", "名称,金额\n材料,42".encode("utf-16"))
    assert "材料,42" in result.text


def test_only_supported_vision_models_receive_recognized_image():
    png = b"\x89PNG\r\n\x1a\n" + b"image data"
    result = prepare("截图.png", "image/png", png, vision=True)
    assert result.image.startswith("data:image/png;base64,")
    assert not prepare("截图.png", "image/png", png).image
    assert not prepare("截图.png", "image/png", b"unrecognized", vision=True).image


@pytest.mark.parametrize("summary", [None, "供应商摘要"])
@pytest.mark.parametrize("after_full_budget", [False, True])
def test_agent_streams_tool_events_and_displays_returned_reasoning(summary, after_full_budget, monkeypatch):
    import asyncio
    import json

    import httpx
    from app.chat_attachments import AttachmentContent
    from app import chat_runtime
    from app.chat_runtime import run_agent
    from app.providers import ModelProvider

    if after_full_budget:
        monkeypatch.setattr(chat_runtime, "MAX_REASONING_DISPLAY", 0)
        monkeypatch.setattr(chat_runtime, "MAX_REASONING_EXCERPT_PER_STEP", 10)
    requests = []

    def upstream(request):
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            reasoning = {"reasoning_content": "vendor reasoning"}
            if summary is not None:
                reasoning["reasoning_summary"] = summary
            chunks = [
                {"delta": reasoning},
                {"delta": {"tool_calls": [{"index": 0, "id": "read-1", "type": "function",
                                          "function": {"name": "read_attachment", "arguments": '{"num'}}]}},
                {"delta": {"tool_calls": [{"index": 0, "function": {"arguments": 'ber":1}'}}]},
                 "finish_reason": "tool_calls"},
            ]
        else:
            chunks = [{"delta": {"content": "结果 42"}, "finish_reason": "stop"}]
        events = [f"data: {json.dumps({'choices': [chunk]})}\n\n" for chunk in chunks]
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text="".join(events) + "data: [DONE]\n\n")

    async def collect():
        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
            service = ModelProvider(client, "https://models.example", "")
            attachments = [AttachmentContent("a", "预算.xlsx", "已读取", text="金额 42")]
            return [event async for event in run_agent(service, "tool-model",
                    [{"role": "user", "content": "请查附件"}], attachments, True, 2)]

    result = asyncio.run(collect())
    assert ("delta", "结果 42") in result
    steps = [step for kind, step in result if kind == "trace"]
    assert [(step["kind"], step["status"]) for step in steps] == [
        ("reasoning", "running"), ("reasoning", "completed"), ("tool", "running"), ("tool", "completed"),
    ]
    for step in steps[:2]:
        expected = summary or "vendor reasoning"
        assert step["detail"] == (expected[:10] if after_full_budget else expected)
        assert step["truncated"] == (after_full_budget and len(expected) > 10)
        assert step["detail_kind"] == ("summary" if summary else "reasoning")
    assert steps[1]["duration_ms"] >= 0
    assert requests[1]["tool_choice"] == "none"
    assert requests[1]["messages"][-2]["reasoning_content"] == "vendor reasoning"
    answer = requests[1]["messages"][-1]
    assert answer["tool_call_id"] == "read-1"
    assert json.loads(answer["content"])["text"] == "金额 42"


def test_agent_can_call_skill_tool_without_attachments():
    import asyncio
    import json
    import httpx

    from app.chat_runtime import run_agent
    from app.providers import ModelProvider

    calls = []

    def upstream(request):
        body = json.loads(request.content)
        calls.append(body)
        if len(calls) == 1:
            choice = {"delta": {"tool_calls": [{"index": 0, "id": "skills-1", "type": "function",
                                               "function": {"name": "list_enabled_skills", "arguments": "{}"}}]},
                      "finish_reason": "tool_calls"}
        else:
            choice = {"delta": {"content": "已启用报表分析"}, "finish_reason": "stop"}
        event = json.dumps({"choices": [choice]})
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=f"data: {event}\n\ndata: [DONE]\n\n")

    async def collect():
        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
            model = ModelProvider(client, "https://models.example", "")
            return [event async for event in run_agent(model, "example", [{"role": "system", "content": "Agent"}],
                    [], True, 2, session_files=[], skill_names=["报表分析"])]

    events = asyncio.run(collect())
    assert {tool["function"]["name"] for tool in calls[0]["tools"]} == {
        "list_conversation_attachments", "list_enabled_skills",
    }
    assert json.loads(calls[1]["messages"][-1]["content"]) == {"skills": ["报表分析"]}
    assert ("delta", "已启用报表分析") in events
    assert any(kind == "trace" and step["title"] == "查看已启用技能" and step["status"] == "completed"
               for kind, step in events)


def test_quick_budget_extends_when_tools_keep_producing_new_results(monkeypatch):
    import asyncio
    import json

    from app import chat_runtime

    requests = []

    async def model(_, __, messages, options):
        requests.append((list(messages), options))
        step = len(requests)
        if step <= 12:
            yield {"tool_calls": [{"index": 0, "id": f"query-{step}", "type": "function",
                "function": {"name": "search_knowledge", "arguments": json.dumps({"query": f"topic-{step}"})}}]}, "tool_calls"
        else:
            yield {"content": "十二次检索已汇总。"}, "stop"

    async def knowledge(query, library_id=None):
        return {"items": [query]}

    async def collect():
        return [event async for event in chat_runtime.run_agent(None, "model",
            [{"role": "system", "content": "test"}, {"role": "user", "content": "检索多个问题"}],
            [], False, None, difficulty="quick", knowledge=knowledge)]

    monkeypatch.setattr(chat_runtime, "model_deltas", model)
    updates = asyncio.run(collect())
    assert len(requests) == 13
    assert any(kind == "trace" and value["title"] == "自动延长执行" for kind, value in updates)
    assert ("delta", "十二次检索已汇总。") in updates


def test_budget_stops_repeated_calls_and_still_returns_an_answer(monkeypatch):
    import asyncio

    from app import chat_runtime

    requests = []

    async def model(_, __, messages, options):
        requests.append((list(messages), options))
        yield {"tool_calls": [{"index": 0, "id": f"skills-{len(requests)}", "type": "function",
            "function": {"name": "list_enabled_skills", "arguments": "{}"}}]}, "tool_calls"

    async def collect():
        return [event async for event in chat_runtime.run_agent(None, "model",
            [{"role": "system", "content": "test"}, {"role": "user", "content": "查看技能"}],
            [], False, None, difficulty="quick", skill_names=["技能"])]

    monkeypatch.setattr(chat_runtime, "model_deltas", model)
    updates = asyncio.run(collect())
    assert len(requests) == 11
    assert requests[-1][1]["tool_choice"] == "none"
    assert "整理最终答复" in requests[-1][0][0]["content"]
    assert any(kind == "failure" and "未能完成" in value for kind, value in updates)


def test_tool_timeout_reserves_a_final_reply(monkeypatch):
    import asyncio

    from app import chat_runtime

    requests = []

    async def model(_, __, messages, options):
        requests.append((list(messages), options))
        if len(requests) == 1:
            yield {"tool_calls": [{"index": 0, "id": "lookup", "type": "function",
                "function": {"name": "list_knowledge_libraries", "arguments": "{}"}}]}, "tool_calls"
        else:
            yield {"content": "这次检索未完成，暂时无法确认知识库。"}, "stop"

    async def knowledge():
        await asyncio.sleep(5)

    async def collect():
        loop = asyncio.get_running_loop()
        deadline = loop.time() + chat_runtime.FINAL_RESPONSE_RESERVE + 0.15
        return [event async for event in chat_runtime.run_agent(None, "model",
            [{"role": "system", "content": "test"}], [], False, difficulty="complex",
            remaining=lambda: deadline - loop.time(), knowledge=knowledge)]

    monkeypatch.setattr(chat_runtime, "model_deltas", model)
    updates = asyncio.run(collect())
    assert requests[-1][1]["tool_choice"] == "none"
    assert '"error"' in requests[-1][0][-1]["content"]
    assert ("delta", "这次检索未完成，暂时无法确认知识库。") in updates


def test_raw_tool_markup_is_never_streamed_or_executed(monkeypatch):
    import asyncio

    from app import chat_runtime

    requests = []
    attempted_actions = []

    async def model(_, __, messages, options):
        requests.append((messages, options))
        if len(requests) == 1:
            yield {"content": "已定位页面。<｜"}, ""
            yield {"content": "｜DSM"}, ""
            yield {"content": "L｜｜ calls>synthetic-sensitive-field"}, "stop"
        else:
            yield {"content": "下一步需要在浏览器完成验证。"}, "stop"

    async def browser(action):
        attempted_actions.append(action)
        return {"tabs": []}

    monkeypatch.setattr(chat_runtime, "model_deltas", model)

    async def collect():
        return [event async for event in chat_runtime.run_agent(None, "model",
            [{"role": "system", "content": "test"}, {"role": "user", "content": "查看网页"}],
            [], False, browser=browser)]

    events = asyncio.run(collect())
    assert [text for kind, text in events if kind == "delta"] == ["已定位页面。", "下一步需要在浏览器完成验证。"]
    assert requests[1][1]["tool_choice"] == "none"
    assert not attempted_actions
    assert "synthetic-sensitive-field" not in str(events)


def test_repeated_tool_markup_ends_with_safe_reply(monkeypatch):
    import asyncio

    from app import chat_runtime

    calls = 0

    async def model(*_):
        nonlocal calls
        calls += 1
        yield {"content": "<|DSML|function_calls>raw payload"}, "stop"

    monkeypatch.setattr(chat_runtime, "model_deltas", model)

    async def collect():
        return [event async for event in chat_runtime.run_agent(None, "model",
            [{"role": "user", "content": "查看网页"}], [], False)]

    events = asyncio.run(collect())
    assert calls == 2
    assert any(kind == "failure" and "没有执行" in text for kind, text in events)
    assert "raw payload" not in str(events)


def test_unlimited_allows_the_model_to_continue_past_200_tool_rounds(monkeypatch):
    import asyncio

    from app import chat_runtime

    rounds = 0

    async def model(_, __, ___, options):
        nonlocal rounds
        rounds += 1
        assert options.get("tool_choice") != "none"
        if rounds <= 205:
            yield {"tool_calls": [{"index": 0, "id": f"repeat-{rounds}", "type": "function",
                "function": {"name": "list_enabled_skills", "arguments": "{}"}}]}, "tool_calls"
        else:
            yield {"content": "处理完毕。"}, "stop"

    monkeypatch.setattr(chat_runtime, "model_deltas", model)

    async def collect():
        return [event async for event in chat_runtime.run_agent(None, "model",
            [{"role": "user", "content": "继续处理"}], [], False,
            difficulty="unlimited", skill_names=["同一结果"])]

    events = asyncio.run(collect())
    assert rounds == 206
    assert ("delta", "处理完毕。") in events
    assert not any(kind == "failure" for kind, _ in events)


def test_final_timeout_returns_a_recoverable_message(monkeypatch):
    import asyncio
    from app import chat_runtime

    async def model(*_args):
        if False:
            yield None
        raise TimeoutError

    async def collect():
        return [event async for event in chat_runtime.run_agent(None, "model",
            [{"role": "system", "content": "test"}], [], False,
            remaining=lambda: 200, skill_names=["技能"])]

    monkeypatch.setattr(chat_runtime, "model_deltas", model)
    events = asyncio.run(collect())
    assert any(kind == "delta" and "已保留本轮执行记录" in value for kind, value in events)
    assert events[-1] == ("failure", "最终答复超时，可从已有进度继续执行。")
