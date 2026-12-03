from datetime import timedelta
from io import BytesIO
import json
from types import SimpleNamespace
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from app.chat import ChatSession, ChatTurn, router
from app.identity.http import get_principal, token_digest
from app.identity.models import LoginSession, Role, Tenant, User
from app.knowledge.models import Library, LibraryDocument
from app.uploads.service import Upload, now
from test_platform_providers import make_client


def test_chat_uses_session_file_and_authorized_library_references(tmp_path):
    app, _, engine = make_client(tmp_path)
    for model in (ChatSession, ChatTurn, LoginSession, Upload, Library, LibraryDocument):
        model.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    del app.dependency_overrides[get_principal]

    file_id = uuid4()
    token = "x" * 43
    raw = "会话文件正文".encode()
    permissions = ["agents.read", "agents.write", "platform.read", "platform.write",
                   "uploads.read", "uploads.write", "knowledge.read"]
    with app.state.db.session() as db:
        db.add(Tenant(id="tenant-a", name="Tenant"))
        db.flush()
        db.add(Role(tenant_id="tenant-a", slug="owner", permissions=permissions))
        db.flush()
        db.add(User(id="owner", tenant_id="tenant-a", username="owner", display_name="Owner",
                    password_hash="unused", role="owner"))
        db.flush()
        db.add(LoginSession(id="login", tenant_id="tenant-a", user_id="owner",
                            token_digest=token_digest(token), expires_at=now() + timedelta(hours=1)))
        db.add(Upload(id=file_id, tenant_id="tenant-a", user_id="owner", request_id=uuid4(),
                      name="会议.txt", size=len(raw), status="completed", content_type="text/plain",
                      object_key="sample", expires_at=now() + timedelta(hours=1)))
        db.add_all([
            Library(id="bound", tenant_id="tenant-a", created_by="owner", name="规章", visibility="tenant"),
            Library(id="other", tenant_id="tenant-a", created_by="owner", name="其他", visibility="tenant"),
        ])
        db.flush()
        db.add(LibraryDocument(id="policy", library_id="bound", name="政策.txt", size=6,
                               object_key="policy", content_type="text/plain", upload_id=str(uuid4()), uploaded_by="owner"))
        db.commit()

    class Download(BytesIO):
        def release_conn(self):
            pass

        def stream(self, size):
            while part := self.read(size):
                yield part

    class Knowledge:
        base = "https://knowledge.example"
        searches = []

        async def search(self, payload):
            self.searches.append(payload)
            return {"hits": [
                {"base_id": "other", "document_id": "outside", "text": "越权结果"},
                {"base_id": "bound", "document_id": "policy", "text": "命中知识片段"},
            ]}

    objects = {"sample": raw}

    def put_object(bucket, key, stream, length, *, content_type):
        objects[key] = stream.read(length)
        return SimpleNamespace(etag="saved")

    app.state.store = SimpleNamespace(available=True, bucket="test", _client=SimpleNamespace(
        put_object=put_object,
        get_object=lambda bucket, key, length=0: Download(objects[key][:length] if length else objects[key]),
    ))
    app.state.kb = Knowledge()
    upstream = []

    def model(request):
        body = json.loads(request.content)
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
            "capabilities": {"knowledge_bases": ["bound"], "tools": ["platform.files"]},
        })
        assert agent.status_code == 201, agent.text
        agent_id = agent.json()["id"]
        options = api.get("/api/v1/conversations/agents/" + agent_id)
        assert options.json()["libraries"] == [{"id": "bound", "name": "规章"}]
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
        assert app.state.kb.searches[0].base_ids == ["bound"]
        content = upstream[-1]["messages"][-1]["content"]
        assert "命中知识片段" in content and "越权结果" not in content
        assert "会话文件正文" in content
        turns = api.get(endpoint).json()["turns"]
        assert turns[-1]["libraries"] == [{"id": "bound", "name": "规章"}]
        assert turns[-1]["files"][0]["id"] == str(file_id)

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
