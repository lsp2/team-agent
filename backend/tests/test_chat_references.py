from datetime import timedelta
from io import BytesIO
import json
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.chat import ChatSession, ChatTurn, require_chat_library, router
from app.identity import Principal
from app.identity.http import get_principal, token_digest
from app.identity.models import AuditEvent, LoginSession, Department, Role, Tenant, User
from app.knowledge.models import Library, LibraryDocument, LibraryGrant
from app.knowledge.routes import router as knowledge_router
from app.knowledge.bm25 import IndexEntry, Passage, Posting, replace_document_index
from app.personal_files.routes import router as files_router
from app.uploads.service import Upload, now
from test_platform_providers import make_client


def test_chat_uses_session_file_and_authorized_library_references(tmp_path):
    app, _, engine = make_client(tmp_path)
    for model in (ChatSession, ChatTurn, LoginSession, Upload, Library, LibraryGrant, LibraryDocument, IndexEntry, Passage, Posting, AuditEvent):
        model.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    app.include_router(knowledge_router, prefix="/api/v1")
    app.include_router(files_router, prefix="/api/v1")
    del app.dependency_overrides[get_principal]

    file_id = uuid4()
    token = "x" * 43
    raw = "会话文件正文".encode()
    permissions = ["agents.read", "agents.write", "platform.read", "platform.write",
                   "uploads.read", "uploads.write", "knowledge.read", "knowledge.write"]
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
                      name="会议.txt", size=len(raw), status="completed", content_type="text/plain",
                      object_key="sample", expires_at=now() + timedelta(hours=1)))
        db.add_all([
            Library(id="bound", tenant_id="tenant-a", created_by="owner", name="规章", visibility="shared"),
            Library(id="unmentioned", tenant_id="tenant-a", created_by="owner", name="未引用", visibility="tenant"),
            Library(id="other", tenant_id="tenant-a", created_by="owner", name="其他", visibility="tenant"),
        ])
        db.flush()
        db.add(LibraryDocument(id="policy", library_id="bound", name="政策.txt", size=6,
                               object_key="policy", content_type="text/plain", upload_id=str(uuid4()), uploaded_by="owner"))
        db.add(LibraryDocument(id="unmentioned-doc", library_id="unmentioned", name="未引用.txt", size=6,
                               object_key="unmentioned", content_type="text/plain", upload_id=str(uuid4()), uploaded_by="owner"))
        db.add(LibraryDocument(id="outside", library_id="other", name="外部.txt", size=6, object_key="outside",
                               content_type="text/plain", upload_id=str(uuid4()), uploaded_by="owner"))
        db.flush()
        replace_document_index(db, "policy", "规章规定：命中知识片段")
        replace_document_index(db, "unmentioned-doc", "规章规定：未引用的知识片段")
        replace_document_index(db, "outside", "规章规定：越权结果")
        db.commit()

    class Download(BytesIO):
        def release_conn(self):
            pass

        def stream(self, size):
            while part := self.read(size):
                yield part

    objects = {"sample": raw}

    def put_object(bucket, key, stream, length, *, content_type):
        objects[key] = stream.read(length)
        return SimpleNamespace(etag="saved")

    app.state.store = SimpleNamespace(available=True, bucket="test", _client=SimpleNamespace(
        put_object=put_object,
        get_object=lambda bucket, key, length=0: Download(objects[key][:length] if length else objects[key]),
    ))
    upstream = []

    def model(request):
        body = json.loads(request.content)
        if body.get("stream") is False:
            return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "Title"}}]})
        upstream.append(body)
        command = body["messages"][-1]
        choice = {"delta": {"content": "答复"}, "finish_reason": "stop"}
        if command["role"] == "user" and command["content"] == "保存报告":
            assert any(tool["function"]["name"] == "save_session_file" for tool in body["tools"])
            args = json.dumps({"name": "报告.md", "content": "# 报告正文"}, ensure_ascii=False)
            choice = {"delta": {"tool_calls": [{
                "index": 0, "id": "save-1", "type": "function",
                "function": {"name": "save_session_file", "arguments": args},
            }]}, "finish_reason": "tool_calls"}
        if command["role"] == "user" and command["content"].startswith("列出知识库"):
            choice = {"delta": {"tool_calls": [
                {"index": 0, "id": "knowledge-list", "type": "function",
                 "function": {"name": "list_knowledge_libraries", "arguments": "{}"}},
                {"index": 1, "id": "knowledge-search", "type": "function",
                 "function": {"name": "search_knowledge", "arguments": '{"query":"规章规定","library_id":"bound"}'}},
                {"index": 2, "id": "knowledge-denied", "type": "function",
                 "function": {"name": "search_knowledge", "arguments": '{"query":"规章规定","library_id":"unmentioned"}'}},
            ]}, "finish_reason": "tool_calls"}
        data = json.dumps({"choices": [choice]}, ensure_ascii=False)
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                              text=f"data: {data}\n\ndata: [DONE]\n\n")

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(model))
    with TestClient(app, headers={"Authorization": "Bearer " + token}) as api:
        provider = api.post("/api/v1/platform/providers", json={
            "provider": "compatible", "display_name": "Provider", "url": "https://models.example/v1",
            "models": [{"name": "m", "display_name": "Model", "kind": "llm", "enabled_by_default": True}],
        })
        assert provider.status_code == 201, provider.text
        agent = api.post("/api/v1/agents", json={
            "name": "Assistant", "status": "published", "model": {"provider_id": provider.json()["id"]},
            "capabilities": {"knowledge_bases": ["bound", "unmentioned"], "tools": ["platform.files", "knowledge.search"]},
        })
        assert agent.status_code == 201, agent.text
        agent_id = agent.json()["id"]
        options = api.get("/api/v1/conversations/agents/" + agent_id)
        assert {item["id"] for item in options.json()["libraries"]} == {"bound", "unmentioned"}
        one, two = [api.post("/api/v1/conversations", json={"agent_id": agent_id}).json()["id"] for _ in range(2)]
        endpoint = "/api/v1/conversations/" + one
        first = api.post(endpoint + "/turns", json={"request_id": str(uuid4()), "text": "上传附件",
                                                     "upload_ids": [str(file_id)]})
        assert '"done"' in first.text, first.text
        turn_id = json.loads(first.text.splitlines()[0])["turn"]["id"]
        reference = {"turn_id": turn_id, "file_id": str(file_id)}
        assert api.post(f"/api/v1/conversations/{two}/turns", json={
            "request_id": str(uuid4()), "text": "越权", "file_references": [reference],
        }).status_code == 404
        assert api.post(endpoint + "/turns", json={
            "request_id": str(uuid4()), "text": "越权", "library_ids": ["other"],
        }).status_code == 403
        result = api.post(endpoint + "/turns", json={"request_id": str(uuid4()), "text": "请结合规章回答",
                                                   "file_references": [reference], "library_ids": ["bound"]})
        assert '"done"' in result.text, result.text
        content = upstream[-1]["messages"][-1]["content"]
        assert "命中知识片段" in content and "越权结果" not in content and "未引用的知识片段" not in content
        assert "会话文件正文" in content
        turns = api.get(endpoint).json()["turns"]
        assert turns[-1]["libraries"] == [{"id": "bound", "name": "规章"}]
        assert turns[-1]["files"][0]["id"] == str(file_id)

        mentions = api.get("/api/v1/personal-files/mentions", params={"q": "会议"}).json()["items"]
        assert len(mentions) == 1 and mentions[0]["location"].startswith("根目录 / Assistant-")
        personal_id = mentions[0]["id"]
        personal_reply = api.post(f"/api/v1/conversations/{two}/turns", json={
            "request_id": str(uuid4()), "personal_file_ids": [personal_id],
        })
        assert '"done"' in personal_reply.text, personal_reply.text
        assert "会话文件正文" in upstream[-1]["messages"][-1]["content"]
        personal_turn = json.loads(personal_reply.text.splitlines()[0])["turn"]["id"]
        personal_url = f"/api/v1/conversations/{two}/turns/{personal_turn}/files/{file_id}"
        assert api.get(personal_url).content == raw
        assert api.get(f"/api/v1/personal-files/conversations/{two}").json()["folder"] is None
        retry = api.post(f"/api/v1/conversations/{two}/turns/{personal_turn}/retry", json={
            "request_id": str(uuid4()),
        })
        assert json.loads(retry.text.splitlines()[-1])["type"] == "done"

        ordinary = api.post(endpoint + "/turns", json={
            "request_id": str(uuid4()), "text": "请检索规章规定",
        })
        assert '"done"' in ordinary.text, ordinary.text
        assert "knowledge-auto" not in ordinary.text
        content = upstream[-1]["messages"][-1]["content"]
        assert content == "请检索规章规定"
        assert {"list_knowledge_libraries", "search_knowledge"}.isdisjoint(
            tool["function"]["name"] for tool in upstream[-1]["tools"]
        )

        tool_run = api.post(endpoint + "/turns", json={
            "request_id": str(uuid4()), "text": "列出知识库", "library_ids": ["bound"],
        })
        assert '"done"' in tool_run.text, tool_run.text
        tool_results = {message["tool_call_id"]: json.loads(message["content"])
                        for message in upstream[-1]["messages"] if message["role"] == "tool"}
        assert tool_results["knowledge-list"] == {"libraries": [{"id": "bound", "name": "规章"}]}
        assert "命中知识片段" in tool_results["knowledge-search"]["items"][0]["text"]
        assert "error" in tool_results["knowledge-denied"]

        saved = api.post(endpoint + "/turns", json={"request_id": str(uuid4()), "text": "保存报告", "max_steps": 2})
        assert '"done"' in saved.text, saved.text
        events = [json.loads(line) for line in saved.text.splitlines() if line]
        generated = next(event["file"] for event in events if event["type"] == "file")
        assert generated["name"] == "报告.md" and generated["origin"] == "generated"
        new_turn_id = events[0]["turn"]["id"]
        path = f"{endpoint}/turns/{new_turn_id}/files/{generated['id']}"
        downloaded = api.get(path)
        assert downloaded.content == "# 报告正文".encode()
        assert api.get(path.replace(one, two)).status_code == 404
        reopened = api.get(endpoint).json()["turns"][-1]
        assert reopened["files"] == [generated]
        followup = api.post(endpoint + "/turns", json={
            "request_id": str(uuid4()), "text": "引用刚生成的报告",
            "file_references": [{"turn_id": new_turn_id, "file_id": generated["id"]}],
        })
        assert '"done"' in followup.text, followup.text
        assert "# 报告正文" in upstream[-1]["messages"][-1]["content"]

        grant_endpoint = "/api/v1/libraries/bound/grants"
        assert api.put(grant_endpoint, json={"subject_type": "agent", "subject_id": agent_id,
                                             "permission": "read"}).status_code == 200
        assert api.delete(grant_endpoint + "/agent/" + agent_id).status_code == 204
        assert api.get(grant_endpoint).json()["items"] == []
        assert api.get("/api/v1/conversations/agents/" + agent_id).json()["libraries"] == [{"id": "unmentioned", "name": "未引用"}]
        assert api.post(endpoint + "/turns", json={"request_id": str(uuid4()), "text": "已撤权",
                                                    "library_ids": ["bound"]}).status_code == 403

        assert api.post("/api/v1/personal-files/delete", json={"ids": [personal_id]}).status_code == 200
        assert api.get(personal_url).status_code == 404
        assert api.post(f"/api/v1/conversations/{two}/turns", json={
            "request_id": str(uuid4()), "personal_file_ids": [personal_id],
        }).status_code == 404


def test_chat_knowledge_still_enforces_personal_and_shared_access(tmp_path):
    app, _, engine = make_client(tmp_path)
    for model in (Library, LibraryGrant):
        model.__table__.create(engine)
    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="Tenant"))
        db.flush()
        db.add_all([
            Library(id="personal", tenant_id="tenant-a", created_by="owner", name="个人", visibility="private"),
            Library(id="shared", tenant_id="tenant-a", created_by="owner", name="共享", visibility="shared"),
        ])
        db.commit()
        owner = Principal("tenant-a", "owner", frozenset({"knowledge.read"}), "owner", "Owner", "login")
        peer = Principal("tenant-a", "peer", frozenset({"knowledge.read"}), "owner", "Peer", "login")
        agent = SimpleNamespace(id="agent", owner_id="owner", visibility="private",
                                capabilities={"knowledge_bases": ["personal", "shared"]})
        assert require_chat_library(db, owner, agent, "personal").id == "personal"
        agent.visibility = "team"
        with pytest.raises(HTTPException, match="未获"):
            require_chat_library(db, owner, agent, "personal")
        with pytest.raises(HTTPException, match="不存在"):
            require_chat_library(db, peer, agent, "shared")
        assert require_chat_library(db, owner, agent, "shared").id == "shared"
        agent.owner_id = "peer"
        with pytest.raises(HTTPException, match="未获"):
            require_chat_library(db, owner, agent, "shared")
    import asyncio
    asyncio.run(app.state.platform_http.aclose())
    engine.dispose()
