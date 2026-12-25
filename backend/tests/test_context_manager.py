import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

from app.context_manager import Scope, plan, count, ContextLimit
from app.chat_runtime import run_agent
from app.providers import ModelProvider
from app.schemas import Chat

def msg(role, content):
    return {"role": role, "content": content}

def test_layers_budget_and_current_instruction():
    messages = [msg("system", 'rules<agent_context type="MEMORY"><experience>rule</experience></agent_context>'),
                msg("user", "old" * 6000), msg("assistant", "old answer"),
                msg("user", "列出问题"), msg("assistant", "1. A\n2. B"), msg("user", "第二个呢")]
    small = plan(Scope("chat", history=4), 8192, messages, {})
    assert small.messages[-3:] == messages[-3:] and len(small.messages) == 4
    assert small.stats["history"] <= 2048 and small.stats["memory"] > 0
    assert small.stats["input"] <= 6144 and small.stats["reserve"] == 1229 and "max_tokens" not in small.options
    large = plan(Scope("chat", history=4), 32768, messages, {})
    assert large.stats["reserve"] == 4916 and messages[1]["content"].startswith("old")
    with pytest.raises(ContextLimit):
        plan(Scope("group"), 1024, [messages[0], msg("user", "不能丢" * 1000)], {})

def test_protocol_and_isolation():
    request = [msg("system", "policy"), msg("user", "write once")]
    for i in range(4):
        request += [{"role": "assistant", "content": "", "reasoning_content": "hidden",
                     "tool_calls": [{"id": str(i), "type": "function",
                                     "function": {"name": "save_session_file", "arguments": '{"secret":"unsafe"}'}}]},
                    {"role": "tool", "tool_call_id": str(i), "content": json.dumps({"id": "file-"+str(i), "content": "x"*8000})}]
    result = plan(Scope("automation"), 8192, request, {})
    assert result.stats["input"] <= result.stats["limit"]
    assert result.messages[-2:] == request[-2:]
    assert "file-0" in str(result.messages) and "unsafe" not in str(result.messages[:-2])
    assert result.stats["compressed"] and result.stats["history"] == 0
    assert count([{"type":"image_url","image_url":{"url":"data:image/png;base64,"+"A"*500000}}]) > 500

def test_length_no_partial_calls():
    calls = []
    async def transport(request):
        calls.append(json.loads(request.content))
        chunk = {"choices":[{"delta":{"content":"half"},"finish_reason":"length"}]}
        return httpx.Response(200, text="data: "+json.dumps(chunk)+"\n\ndata: [DONE]\n\n", headers={"content-type":"text/event-stream"})
    async def execute():
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            service = ModelProvider(client, "http://local", "")
            service.context = Scope("chat")
            with pytest.raises(HTTPException, match="截断"):
                async for _ in run_agent(service,"m",[msg("system","s"),msg("user","u")],[],False):
                    pass
    asyncio.run(execute())
    assert len(calls)==1

@pytest.mark.parametrize("stream", [True,False])
def test_overflow_retries_once_for_explicit_limit_only(stream):
    calls = []
    async def transport(request):
        calls.append(json.loads(request.content))
        if len(calls)==1:
            return httpx.Response(400, json={"error":{"code":"context_length_exceeded"}})
        if stream:
            return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', headers={"content-type":"text/event-stream"})
        return httpx.Response(200,json={"choices":[{"message":msg("assistant","OK")}]})
    async def execute():
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            service = ModelProvider(client,"http://local","")
            service.context = Scope("chat", history=2)
            messages=[msg("system","s"),msg("user","old"*500),msg("assistant","ok"),msg("user","keep")]
            if stream:
                assert ("delta","OK") in [item async for item in run_agent(service,"m",messages,[],False)]
            else:
                assert (await service.chat(Chat(model="m",messages=messages))).choices[0].message.content=="OK"
    asyncio.run(execute())
    assert len(calls)==2 and calls[1]["messages"][-1]["content"]=="keep"
    assert len(str(calls[1])) < len(str(calls[0]))


@pytest.mark.parametrize("mode", ["enforce", "shadow"])
def test_memory_rechecked_and_revoked_before_send(mode):
    from app.context_manager import prepare_request
    messages = [msg("system", 'policy<agent_context type="MEMORY"><experience>private</experience></agent_context>'),
                msg("user", "question")]
    service = SimpleNamespace(context=Scope("chat", guard=lambda: False, mode=mode))
    result = asyncio.run(prepare_request(service, "m", messages, {}))
    assert result.messages[0]["content"] == "policy"
    assert "private" in messages[0]["content"] and result.stats["provisional"]
    assert result.stats["mode"] == mode


@pytest.mark.parametrize("code,expected", [("context_length_exceeded", 2), ("invalid_request", 1)])
def test_retry_ceiling(code, expected):
    sent = []
    async def transport(request):
        sent.append(json.loads(request.content))
        return httpx.Response(400, json={"error": {"code": code}})

    async def execute():
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            service = ModelProvider(client, "http://local", "")
            service.context = Scope("group")
            with pytest.raises(HTTPException):
                await service.chat(Chat(model="m", messages=[msg("user", "only once")]))
    asyncio.run(execute())
    assert len(sent) == expected

def test_reserve_is_not_a_generation_cap():
    request = [msg("user", "write")]
    result = plan(Scope("group"), 300000, request, {})
    assert result.stats["reserve"] == 8192 and "max_tokens" not in result.options
    explicit = plan(Scope("group"), 300000, request, {"max_tokens": 32000})
    assert explicit.options["max_tokens"] == explicit.stats["reserve"] == 32000
    assert explicit.stats["limit"] == 238000
    assert plan(Scope("group"), 300000, request, {}, retry=True).options["max_tokens"] == 4096


def test_truncated_stream_keeps_trailing_usage_and_never_executes():
    records = []
    class Meter:
        async def record(self, started, usage):
            records.append((self.context_plan, usage))

    async def transport(request):
        assert "max_tokens" not in json.loads(request.content)
        events = [
            {"choices": [{"delta": {"reasoning_content": "plan"}}]},
            {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": "{"}}]},
                          "finish_reason": "length"}]},
            {"choices": [], "usage": {"prompt_tokens": 18000, "completion_tokens": 10500,
                          "completion_tokens_details": {"reasoning_tokens": 10490}}},
        ]
        return httpx.Response(200, text="".join("data: "+json.dumps(e)+"\n\n" for e in events)+"data: [DONE]\n\n",
                              headers={"content-type": "text/event-stream"})

    async def execute():
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            service = ModelProvider(client,"http://local","")
            service.context = Scope("group")
            service.context_windows = {"m": 300000}
            service.usage_meter = Meter()
            with pytest.raises(HTTPException, match="截断"):
                async for _ in run_agent(service, "m", [msg("user", "test")], [], False):
                    pass
    asyncio.run(execute())
    assert len(records) == 1
    stats, usage = records[0]
    assert stats["finish_reason"] == "length" and stats["max_tokens"] is None
    assert usage["source"] == "provider" and usage["output_tokens"] == 10500 and usage["reasoning_tokens"] == 10490
