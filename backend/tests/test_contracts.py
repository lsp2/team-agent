import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.settings import Settings


def make_client(handler=None, **changes):
    settings = dict(model_url="https://model.invalid/v1", kb_url="https://kb.invalid",
                    model_key="model-secret", kb_key="kb-secret", token="test-token")
    settings.update(changes)
    transport = httpx.MockTransport(handler) if handler else None
    return TestClient(create_app(Settings(**settings), transport), headers={
        "Authorization": "Bearer test-token"})


def test_catalog_and_plugin():
    with make_client() as client:
        catalog = client.get("/api/v1/modules").json()
        ids = [item["id"] for item in catalog]
        assert len(ids) == len(set(ids))
        assert {"workflow", "business", "tasks", "automation", "collaboration"} <= set(ids)
        assert client.get("/api/v1/modules/unknown").status_code == 404
        assert client.get("/api/v1/connectors/local").json()["enabled"] is False
        assert client.get("/api/v1/health").headers["x-request-id"]


@pytest.mark.parametrize(("method","route","body","path","result"), [
    ("GET","/models",None,"/v1/models",{"data":[{"id":"sample"}]}),
    ("POST","/chat",{"model":"m","messages":[{"role":"user","content":"hello"}]},
     "/v1/chat/completions",{"choices":[{"message":{"role":"assistant","content":"ok"}}]}),
    ("POST","/embeddings",{"model":"e","input":["a"]},"/v1/embeddings",{"data":[{"embedding":[0.25]}]}),
    ("GET","/knowledge/health",None,"/health",{"status":"ok"}),
    ("GET","/knowledge/bases",None,"/bases",{"items":[]}),
    ("GET","/knowledge/bases/a/documents",None,"/bases/a/documents",{"items":[]}),
    ("POST","/knowledge/bases/a/documents",{"name":"notes","content":"hello"},
     "/bases/a/documents",{"id":"doc1"}),
    ("DELETE","/knowledge/bases/a/documents/doc1",None,"/bases/a/documents/doc1",None),
    ("POST","/knowledge/search",{"query":"hello","base_ids":["a"],"limit":2},"/search",{"hits":[]}),
])
def test_upstream_contract(method, route, body, path, result):
    import json
    def respond(request):
        assert request.url.path == path
        assert request.method == method
        key = "model-secret" if request.url.host == "model.invalid" else "kb-secret"
        assert request.headers["authorization"] == "Bearer " + key
        if body:
            assert json.loads(request.content) == body
        return httpx.Response(204) if result is None else httpx.Response(200, json=result)
    with make_client(respond) as client:
        response = client.request(method, "/api/v1" + route, json=body)
        assert response.status_code == (204 if result is None else 200)
        if result is not None:
            assert response.json() == result


def test_integration_guard_and_unconfigured_service():
    with make_client(model_url="") as client:
        assert client.get("/api/v1/models", headers={"authorization":"Bearer bad"}).status_code == 401
        assert client.get("/api/v1/models").status_code == 503
    with make_client(token="") as client:
        assert client.get("/api/v1/models").status_code == 503


@pytest.mark.parametrize(("failure","status"), [("timeout",504),("denied",502),("protocol",502)])
def test_upstream_failures(failure, status):
    def respond(request):
        if failure == "timeout":
            raise httpx.ReadTimeout("upstream secret")
        if failure == "denied":
            return httpx.Response(401, text="upstream secret")
        return httpx.Response(200, json={"invalid":"upstream secret"})
    with make_client(respond) as client:
        response = client.get("/api/v1/models")
        assert response.status_code == status
        assert "upstream secret" not in response.text


def test_path_validation_and_context():
    with make_client() as client:
        assert client.get("/api/v1/knowledge/bases/%3F/documents").status_code == 422
        result = client.get("/api/v1/health", headers={"X-Request-Id":"from-caller",
                            "X-Tenant-Id":"untrusted"})
        assert result.headers["x-request-id"] == "from-caller"


def test_storage_falls_back_without_configuration():
    with make_client() as client:
        assert client.get("/api/v1/storage/status").json() == {"database": False, "object_store": False}
        modules = {item["id"]: item for item in client.get("/api/v1/modules").json()}
        assert len(modules) == 24 and modules["personal-files"]["title"] == "个人文件"
        created = client.post("/api/v1/documents", json={"name": "说明", "content": "正文"})
        assert created.status_code == 401
        assert client.get("/api/v1/documents").status_code == 401
