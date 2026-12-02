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

    class Knowledge:
        base = "https://knowledge.example"
        searches = []

        async def search(self, payload):
            self.searches.append(payload)
            return {"hits": [
                {"base_id": "other", "document_id": "outside", "text": "越权结果"},
                {"base_id": "bound", "document_id": "policy", "text": "命中知识片段"},
            ]}

    app.state.store = SimpleNamespace(available=True, bucket="test", _client=SimpleNamespace(
        get_object=lambda bucket, key, length: Download(raw[:length])))
    app.state.kb = Knowledge()
    upstream = []

    def model(request):
        upstream.append(json.loads(request.content))
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"},
                              text='data: {"choices":[{"delta":{"content":"答复"},"finish_reason":"stop"}]}\n\n'
                                   'data: [DONE]\n\n')

    app.state.platform_http = httpx.AsyncClient(transport=httpx.MockTransport(model))
    with TestClient(app, headers={"Authorization": "Bearer " + token}) as api:
        provider = api.post("/api/v1/platform/providers", json={
            "provider": "compatible", "display_name": "Provider", "url": "https://models.example/v1",
            "models": [{"name": "m", "display_name": "Model", "kind": "llm", "enabled_by_default": True}],
        })
        assert provider.status_code == 201, provider.text
        agent = api.post("/api/v1/agents", json={
            "name": "Assistant", "status": "published", "model": {"provider_id": provider.json()["id"]},
            "capabilities": {"knowledge_bases": ["bound"]},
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
