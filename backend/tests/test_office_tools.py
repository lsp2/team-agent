import asyncio
from io import BytesIO
from types import SimpleNamespace

import pytest

from app import chat_runtime


def object_store(raw):
    class Body(BytesIO):
        def release_conn(self):
            pass

    client = SimpleNamespace(get_object=lambda bucket, key, length: Body(raw[:length]))
    return SimpleNamespace(available=True, bucket="test", _client=client)


@pytest.mark.parametrize("suffix", ["docx", "xlsx", "pptx"])
def test_office_reads_uploaded_content_through_mcp(suffix):
    from docx import Document
    from openpyxl import Workbook
    from pptx import Presentation

    from app.office_tools import execute_office_tool

    file = BytesIO()
    if suffix == "docx":
        doc = Document()
        doc.add_heading("采购", 1)
        doc.add_paragraph("预算 42 万")
        doc.add_table(rows=1, cols=1).cell(0, 0).text = "合同表格"
        doc.save(file)
        tool, arguments, expected = "office_read_word", {}, ["采购", "预算 42 万", "合同表格"]
    elif suffix == "xlsx":
        book = Workbook()
        book.active.title = "销售"
        book.active.append(["金额", 42, "=B1+1"])
        book.save(file)
        tool = "office_read_excel"
        arguments, expected = {"sheet": "销售", "range": "A1:C1"}, ["金额", "42", "=B1+1"]
    else:
        deck = Presentation()
        deck.slides.add_slide(deck.slide_layouts[5]).shapes.title.text = "第一页"
        slide = deck.slides.add_slide(deck.slide_layouts[5])
        slide.shapes.title.text = "第二页"
        slide.notes_slide.notes_text_frame.text = "仅演讲者可见"
        deck.save(file)
        tool = "office_read_powerpoint"
        arguments, expected = {"slide": 2, "notes": True}, ["第二页", "仅演讲者可见"]

    raw = file.getvalue()
    result = asyncio.run(execute_office_tool(
        object_store(raw), {"name": f"材料.{suffix}", "size": len(raw), "key": "file"}, tool, arguments,
    ))
    assert "error" not in result, result
    assert all(value in result["text"] for value in expected)
    assert result["name"] == f"材料.{suffix}"
    if suffix == "pptx":
        assert "第一页" not in result["text"]
    if suffix == "xlsx":
        preview = asyncio.run(execute_office_tool(
            object_store(raw), {"name": "材料.xlsx", "size": len(raw), "key": "file"}, tool, {}, preview=True,
        ))
        assert "销售!A1:H16" in preview["text"]
        assert "金额\t42" in preview["text"]


def test_office_tools_are_independent_of_existing_attachment_tools():
    assert "office_read_word" in chat_runtime.TOOL_TITLES
    assert chat_runtime.TOOL_TITLES["read_attachment"] != chat_runtime.TOOL_TITLES["office_read_word"]


def test_chat_office_capability_and_live_permission(tmp_path):
    from datetime import timedelta
    import json
    from uuid import uuid4

    import httpx
    from fastapi.testclient import TestClient
    from docx import Document

    from app.chat import ChatSession, ChatTurn, router
    from app.identity.http import get_principal, token_digest
    from app.identity.models import AuditEvent, LoginSession, Department, Role, Tenant, User
    from app.uploads.service import Upload, now
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    for model in (ChatSession, ChatTurn, LoginSession, Upload, AuditEvent):
        model.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    del app.dependency_overrides[get_principal]
    token = "x" * 43
    file_id = uuid4()
    file = BytesIO()
    word = Document()
    word.add_heading("预算", 1)
    word.add_paragraph("测试文件正文 392")
    word.save(file)
    raw = file.getvalue()
    app.state.store = object_store(raw)
    permissions = ["agents.read", "agents.write", "platform.read", "platform.write", "uploads.read", "uploads.write"]

    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="Tenant"))
        db.flush()
        db.add(Role(tenant_id="tenant-a", slug="owner", permissions=permissions))
        db.flush()
        db.add(Department(id="root", tenant_id="tenant-a", name="Root", code="HQ", manager_user_id="owner"))
        db.add(User(id="owner", department_id="root", tenant_id="tenant-a", username="owner", display_name="Owner",
                    password_hash="unused", role="owner"))
        db.flush()
        db.add(LoginSession(id="login", tenant_id="tenant-a", user_id="owner",
                            token_digest=token_digest(token), expires_at=now() + timedelta(hours=1)))
        db.add(Upload(id=file_id, tenant_id="tenant-a", user_id="owner", request_id=uuid4(),
                      name="材料.docx", size=len(raw), status="completed", content_type="application/octet-stream",
                      object_key="sample", expires_at=now() + timedelta(hours=1)))
        db.commit()

    requests = []
    call_office, revoke_during_call = False, False

    def upstream(request):
        body = json.loads(request.content)
        if json.loads(request.content).get("stream") is False:
            return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "材料阅读"}}]})
        requests.append(body)
        choice = {"delta": {"content": "回答"}, "finish_reason": "stop"}
        if call_office and body["messages"][-1]["role"] != "tool":
            if revoke_during_call:
                with app.state.db.session() as db:
                    db.get(Role, ("tenant-a", "owner")).permissions = [p for p in permissions if p != "uploads.read"]
                    db.commit()
            choice = {
                "delta": {"tool_calls": [{
                    "index": 0, "id": "office1", "type": "function",
                    "function": {"name": "office_read_word",
                                 "arguments": json.dumps({"attachment_id": str(file_id), "section": "预算"})},
                }]},
                "finish_reason": "tool_calls",
            }
        payload = json.dumps({"choices": [choice]}, ensure_ascii=False)
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                              text=f"data: {payload}\n\ndata: [DONE]\n\n")

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    with TestClient(app, headers={"Authorization": "Bearer " + token}) as api:
        provider = api.post("/api/v1/platform/providers", json={
            "provider": "compatible", "display_name": "Provider", "url": "https://models.example/v1",
            "models": [{"name": "default", "display_name": "Default", "kind": "llm", "enabled_by_default": True}],
        })
        assert provider.status_code == 201, provider.text
        for enabled in (False, True):
            agent = api.post("/api/v1/agents", json={
                "name": "Assistant", "status": "published", "model": {"provider_id": provider.json()["id"]},
                "capabilities": {"tools": ["office.read"] if enabled else []},
            })
            assert agent.status_code == 201, agent.text
            session = api.post("/api/v1/conversations", json={"agent_id": agent.json()["id"]})
            assert session.status_code == 201, session.text
            endpoint = f"/api/v1/conversations/{session.json()['id']}/turns"
            response = api.post(endpoint, json={"request_id": str(uuid4()), "text": "读一下",
                                                "upload_ids": [str(file_id)], "max_steps": 2})
            assert response.status_code == 200, response.text
            assert '"done"' in response.text, response.text
            tool_names = {item["function"]["name"] for item in requests[-1]["tools"]}
            assert ("office_read_word" in tool_names) is enabled
            assert ("测试文件正文 392" in requests[-1]["messages"][-1]["content"]) is enabled

        call_office = True
        response = api.post(endpoint, json={"request_id": str(uuid4()), "text": "读取预算章节", "max_steps": 2})
        assert response.status_code == 200, response.text
        assert '"done"' in response.text, response.text
        result = json.loads(requests[-1]["messages"][-1]["content"])
        assert result["location"] == "预算" and "测试文件正文 392" in result["text"]
        assert "材料.docx · 预算" in response.text
        step = next(item["step"] for item in map(json.loads, response.iter_lines())
                    if item.get("step", {}).get("name") == "office_read_word"
                    and item["step"]["status"] == "completed")
        assert step["input"]["section"] == "预算"
        assert step["output"]["location"] == "预算"

        revoke_during_call = True
        response = api.post(endpoint, json={"request_id": str(uuid4()), "text": "读刚才的预算", "max_steps": 2})
        assert response.status_code == 200, response.text
        assert '"done"' in response.text, response.text
        first_request = requests[-2]
        assert str(file_id) in first_request["messages"][0]["content"]
        assert all("测试文件正文 392" not in msg["content"] for msg in first_request["messages"])
        result = json.loads(requests[-1]["messages"][-1]["content"])
        assert result == {"error": "当前账号没有读取 Office 附件的权限"}
