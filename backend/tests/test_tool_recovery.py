"""Exercise tool recovery without contacting a supplier or a live workspace."""
import asyncio
from io import BytesIO
import json
from types import SimpleNamespace

from docx import Document
from docx.oxml.ns import qn
from fastapi import HTTPException
import pytest

from app.agents_domain.models import now  # noqa: F401 - initialize domain routes before runtime
from app import board_runtime, chat_runtime
from app.office_tools import mcp_office_call, OfficeError


def call(name, args):
    return {"tool_calls": [{"index": 0, "id": "operation", "type": "function",
                            "function": {"name": name, "arguments": json.dumps(args)}}]}


def board(monkeypatch, model):
    monkeypatch.setattr(chat_runtime, "model_deltas", model)
    monkeypatch.setattr(board_runtime.StepRuntime, "prepare", lambda self, prompt: (
        None, "test", "instructions", [], {"write_office": self.write_office}))
    return asyncio.run(board_runtime.execute_step(SimpleNamespace(store=None), "board", "claim", 0, "writer", "写作"))


def test_board_recovers_word_layout_and_publishes_once(monkeypatch):
    published, replies = [], []
    args = {"name": "接力.docx", "cover": {"title": "接力"}, "toc": True,
            "blocks": [{"kind": "heading", "text": "第一章", "east_asian_font": "黑体"},
                       {"kind": "paragraph", "text": "测试正文", "east_asian_font": "宋体"}]}

    async def model(_, __, messages, options):
        if messages[-1]["role"] == "tool":
            replies.append(json.loads(messages[-1]["content"]))
        if not replies:
            yield call("office_write_word", {**args, "section_edits": [{"section": 99, "start_page": 1}]}), "tool_calls"
        elif len(replies) == 1:
            yield call("office_write_word", args), "tool_calls"
        else:
            yield {"content": "第一章已交付"}, "stop"

    def publish(self, args, tool, data):
        published.append(data)
        return {"id": "new-doc", "name": args.name, "size": len(data)}

    monkeypatch.setattr(board_runtime.StepRuntime, "publish", publish)
    _, answer, error, trace = board(monkeypatch, model)
    assert not error and answer == "第一章已交付", (error, replies)
    assert "99" in replies[0]["error"] and replies[0]["hint"]
    assert [item["status"] for item in trace] == ["failed", "completed"]
    assert trace[0]["input"]["section_edits"][0]["section"] == 99
    assert trace[1]["output"]["id"] == "new-doc"
    assert len(published) == 1
    doc = Document(BytesIO(published[0]))
    assert [p.runs[0]._r.rPr.rFonts.get(qn("w:eastAsia")) for p in doc.paragraphs[-2:]] == ["黑体", "宋体"]


@pytest.mark.parametrize("code,attempts", [(422, 3), (403, 1), (409, 1)])
def test_failed_board_never_replays_denied_or_unbounded_writes(monkeypatch, code, attempts):
    calls = []

    async def model(_, __, messages, options):
        assert len(calls) < 5
        yield call("office_write_word", {"name": "a.docx", "paragraphs": ["a"]}), "tool_calls"

    async def fail(*args):
        calls.append(1)
        raise HTTPException(code, "无法排版")

    monkeypatch.setattr(board_runtime, "build_office_file", fail)
    _, answer, error, trace = board(monkeypatch, model)
    assert not answer and "无法排版" in error and len(calls) == attempts
    assert len(trace) == attempts and all(t["status"] == "failed" for t in trace)


def test_board_cannot_claim_success_after_failed_delivery(monkeypatch):
    async def model(_, __, messages, options):
        if messages[-1]["role"] == "tool":
            yield {"content": "已完成"}, "stop"
        else:
            yield call("office_write_word", {"name": "a.docx", "blocks": [{"kind": "bad"}]}), "tool_calls"

    _, answer, error, trace = board(monkeypatch, model)
    assert not answer and "blocks" in error and trace[0]["output"]["fields"]


def test_trace_preview_does_not_mutate_model_data_or_log_secrets(monkeypatch):
    raw = {"q": "大纲", "nested": {"apiKey": "private1"}}
    result = {"items": [{"name": "接力.docx", "token": "private2"}],
              "url": "https://example.org/a?key=private3", "text": "Authorization: Bearer private4"}

    async def model(_, __, messages, options):
        if messages[-1]["role"] == "tool":
            assert json.loads(messages[-1]["content"]) == result
            yield {"content": "ok"}, "stop"
        else:
            yield call("list_personal_files", raw), "tool_calls"

    async def files(name, args):
        assert json.loads(args) == raw
        return result

    async def run():
        return [v async for k, v in chat_runtime.run_agent(None, "test", [{"role": "user", "content": "查询"}], [], False, personal_files=files)
                if k == "trace"]

    monkeypatch.setattr(chat_runtime, "model_deltas", model)
    trace = asyncio.run(run())
    assert trace[0]["input"]["q"] == "大纲"
    assert trace[-1]["output"]["items"][0]["name"] == "接力.docx"
    assert "private" not in json.dumps(trace)


def test_mcp_cause_preserved_without_host_paths_or_secrets():
    async def fail(*args):
        return SimpleNamespace(is_error=True, content=[SimpleNamespace(
            type="text", text="Error: invalid font /tmp/agent-office-xxx/example.docx token=private")])

    with pytest.raises(OfficeError) as error:
        asyncio.run(mcp_office_call(SimpleNamespace(call_tool=fail), "app_word_layout", "attachment.docx"))
    detail = str(error.value)
    assert "invalid font" in detail and "/tmp" not in detail and "private" not in detail


@pytest.mark.parametrize("second", [{"name": "b.docx"}, {"name": "a.docx", "validate_only": True}])
def test_other_file_or_dry_run_cannot_resolve_failed_delivery(monkeypatch, second):
    async def model(_, __, messages, options):
        index = sum(m["role"] == "tool" for m in messages)
        if index == 0:
            yield call("office_write_word", {"name": "a.docx", "blocks": [{"kind": "bad"}]}), "tool_calls"
        elif index == 1:
            yield call("office_write_word", second), "tool_calls"
        else:
            yield {"content": "已完成"}, "stop"

    async def write(self, name, args):
        return {"name": args.name, "validated": True} if args.validate_only else {"name": args.name, "id": "b"}

    monkeypatch.setattr(board_runtime.StepRuntime, "write_office", write)
    _, answer, error, trace = board(monkeypatch, model)
    assert not answer and "blocks" in error


def test_previews_are_bounded_and_browser_snapshot_is_not_retained():
    from app.tool_trace import browser_preview, TracePreview

    preview = TracePreview()
    for _ in range(16):
        assert preview.preview({"text": "a" * 6000})["已截断"]
    assert "原因" in preview.preview({"a": 1})
    result = browser_preview({"outcome": "changed", "copied": "private", "page": {
        "id": 8, "title": "首页", "path": "/private", "text": "private", "targets": [{"label": "private"}]}})
    assert result["page"]["target_count"] == 1 and result["outcome"] == "changed"
    assert "private" not in json.dumps(result)


def test_script_failure_keeps_exit_and_stderr_and_redacts_args(monkeypatch):
    args = {"path": "scripts/demo.py", "skill_id": "demo", "args": ["--token", "private-abc"], "stdin": "private-text"}
    result = {"exit_code": 1, "stdout": "a" * 12000, "stderr": "ValueError: invalid", "truncated": False}

    async def model(_, __, messages, options):
        if messages[-1]["role"] == "tool":
            assert json.loads(messages[-1]["content"]) == result
            yield {"content": "failed"}, "stop"
        else:
            yield call("run_skill_script", args), "tool_calls"

    async def skill(name, inputs):
        assert inputs.args == args["args"]
        return result

    async def run():
        return [v async for k, v in chat_runtime.run_agent(None, "test", [{"role": "user", "content": "run"}],
                [], False, skill_operation=skill, run_skill_enabled=True) if k == "trace"]

    monkeypatch.setattr(chat_runtime, "model_deltas", model)
    trace = asyncio.run(run())
    assert trace[-1]["status"] == "failed"
    assert "private" not in json.dumps(trace)
    assert trace[-1]["output"]["exit_code"] == 1
    assert trace[-1]["output"]["stderr"] == "ValueError: invalid"
    assert trace[-1]["output"]["truncated"]
