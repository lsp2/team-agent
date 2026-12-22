import asyncio
from io import BytesIO
from types import SimpleNamespace

import pytest


@pytest.mark.parametrize("kind", ["word", "excel", "powerpoint"])
def test_office_creates_and_edits_actual_files_through_mcp(kind):
    from app.office_writes import OFFICE_WRITE_INPUTS, build_office_file

    name = {
        "word": "计划.docx", "excel": "计划.xlsx", "powerpoint": "计划.pptx",
    }[kind]
    first_payload, edit_payload = {
        "word": ({"paragraphs": ["原计划"], "blocks": [{"kind": "heading", "text": "计划标题"}]}, {"replacements": [{"find": "原计划", "replace": "新计划"}]}),
        "excel": ({"writes": [{"sheet": "预算", "start_cell": "A1", "rows": [["原计划"]]}]},
                  {"writes": [{"sheet": "预算", "start_cell": "A1", "rows": [["新计划"]]}]}),
        "powerpoint": ({"slides": [{"title": "原计划", "body": "发布版本"}]},
                       {"replacements": [{"slide": 1, "find": "原计划", "replace": "新计划"}]}),
    }[kind]
    schema, _, _ = OFFICE_WRITE_INPUTS["office_write_" + kind]

    class Body(BytesIO):
        def release_conn(self):
            pass

    async def run():
        first = await build_office_file(None, None, schema(name=name, **first_payload))
        if kind == "word":
            from docx import Document
            original = Document(BytesIO(first))
            assert original.paragraphs[1].style.name == "Normal"
            assert str(original.paragraphs[1].runs[0].font.color.rgb) == "000000"
            paragraph = original.paragraphs[0]
            paragraph.runs[0].text = "原"
            paragraph.add_run("计划").bold = True
            saved = BytesIO()
            original.save(saved)
            first = saved.getvalue()
        store = SimpleNamespace(available=True, bucket="test", _client=SimpleNamespace(get_object=lambda *args, **kwargs: Body(first)))
        edited = await build_office_file(store, {"size": len(first), "name": name, "key": "original"},
                                        schema(name=name, source_file_id="e5c4d45a-caa7-4fb9-a135-bbc6cfcac0bd", **edit_payload))
        return first, edited

    first, edited = asyncio.run(run())
    if kind == "word":
        from docx import Document

        def text(data):
            return "\n".join(p.text for p in Document(BytesIO(data)).paragraphs)
    elif kind == "excel":
        from openpyxl import load_workbook

        def text(data):
            workbook = load_workbook(BytesIO(data), read_only=True)
            try:
                return workbook["预算"]["A1"].value
            finally:
                workbook.close()
    else:
        from pptx import Presentation

        def text(data):
            return "\n".join(shape.text for slide in Presentation(BytesIO(data)).slides
                             for shape in slide.shapes if shape.has_text_frame)

    assert "原计划" in text(first)
    assert "新计划" in text(edited)


def test_word_creates_table_without_row_layout():
    from docx import Document
    from app.office_writes import WordWrite, build_office_file

    args = WordWrite.model_validate({"blocks": [{"kind": "table", "rows": [["姓名", "张三"]]}],
                                    "name": "test-tbl.docx"})
    result = asyncio.run(build_office_file(None, None, args))
    table = Document(BytesIO(result)).tables[0]
    assert [cell.text for cell in table.rows[0].cells] == ["姓名", "张三"]
    assert table.rows[0]._tr.xpath("./w:trPr/w:tblHeader")


def test_chat_publishes_office_artifacts_and_rechecks_write_access(tmp_path, monkeypatch):
    from dataclasses import replace
    import json
    from uuid import uuid4

    import httpx
    from docx import Document
    from fastapi import Request
    from fastapi.testclient import TestClient
    from app import chat
    from app.identity import Principal, get_principal
    from app.uploads.service import Upload
    from test_chat_files import MemoryObjects
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    app.include_router(chat.router, prefix="/api/v1")
    for table in (chat.ChatSession, chat.ChatTurn, Upload):
        table.__table__.create(engine)
    store = MemoryObjects()
    original_get = store.get_object

    def get_object(bucket, key, *, length=0):
        body = original_get(bucket, key, length=length or len(store.objects[key]))
        body.stream = lambda size: iter(lambda: body.read(size), b"")
        return body

    store.get_object = get_object
    app.state.store = SimpleNamespace(available=True, bucket="test", _client=store)
    can_write = True
    base_principal = app.dependency_overrides[get_principal]

    def fixture_principal(request: Request):
        principal = base_principal(request)
        permissions = {"uploads.read", "uploads.write"} if can_write else {"uploads.read"}
        return replace(principal, permissions=principal.permissions | permissions)

    app.dependency_overrides[get_principal] = fixture_principal

    def live_principal(db, digest):
        permissions = {"agents.read", "uploads.read", "uploads.write"} if can_write else {"agents.read", "uploads.read"}
        return Principal(tenant_id="tenant-a", user_id="owner", permissions=frozenset(permissions),
                         role="owner", display_name="Owner", session_id="fixture")

    monkeypatch.setattr(chat, "principal_for_digest", live_principal)
    source_file_id = None
    revoke = False
    completions = []

    def upstream(request):
        nonlocal can_write
        body = json.loads(request.content)
        message = body["messages"][-1]
        options = {tool["function"]["name"] for tool in body["tools"]}
        choice = {"delta": {"content": "处理完成"}, "finish_reason": "stop"}
        if message["role"] == "tool":
            completions.append(json.loads(message["content"]))
        elif "office_write_word" in options:
            args = {"name": "计划.docx", "paragraphs": ["初版"], "layout": {"page_number": "page"}}
            if source_file_id:
                args = {"name": "计划更新.docx", "source_file_id": source_file_id,
                        "replacements": [{"find": "初版", "replace": "更新版"}]}
            if revoke:
                can_write = False
            choice = {"delta": {"tool_calls": [{"index": 0, "id": "office-1", "type": "function",
                      "function": {"name": "office_write_word", "arguments": json.dumps(args)}}]},
                      "finish_reason": "tool_calls"}
        return httpx.Response(200, text=f"data: {json.dumps({'choices': [choice]})}\n\ndata: [DONE]\n\n",
                              headers={"content-type": "text/event-stream"})

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    try:
        with TestClient(app, headers={"Authorization": "Bearer " + "x" * 43}) as api:
            provider = api.post("/api/v1/platform/providers", json={
                "provider": "compatible", "display_name": "Provider", "url": "https://models.example/v1",
                "models": [{"name": "default", "display_name": "Default", "kind": "llm", "enabled_by_default": True}],
            }).json()
            agent = api.post("/api/v1/agents", json={
                "name": "Agent", "status": "published", "model": {"provider_id": provider["id"]},
                "capabilities": {"tools": ["office.read"]},
            }).json()
            session = api.post("/api/v1/conversations", json={"agent_id": agent["id"]}).json()["id"]
            endpoint = f"/api/v1/conversations/{session}/turns"

            def send():
                response = api.post(endpoint, json={"request_id": str(uuid4()), "text": "处理计划", "max_steps": 2})
                assert response.status_code == 200, response.text
                return [json.loads(line) for line in response.iter_lines()]

            first = send()
            source_file_id = next(item["file"]["id"] for item in first if item["type"] == "file")
            first_url = f"{endpoint}/{first[0]['turn']['id']}/files/{source_file_id}"
            second = send()
            edited = next(item["file"] for item in second if item["type"] == "file")
            second_url = f"{endpoint}/{second[0]['turn']['id']}/files/{edited['id']}"
            original = Document(BytesIO(api.get(first_url).content))
            assert original.paragraphs[0].text == "初版"
            assert original.sections[0].footer._element.xpath(".//w:fldSimple")
            assert Document(BytesIO(api.get(second_url).content)).paragraphs[0].text == "更新版"
            assert edited["origin"] == "generated" and store.writes == 2

            revoke = True
            assert [event for event in send() if event["type"] == "file"] == []
            assert completions[-1]["error"] == "当前账号无权在会话中保存文件"
            assert store.writes == 2
    finally:
        engine.dispose()
