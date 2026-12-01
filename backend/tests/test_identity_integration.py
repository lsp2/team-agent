from datetime import datetime, timezone

from fastapi.testclient import TestClient

from app.db import Document
from app.identity import create_tenant, create_user
from app.main import create_app
from app.settings import Settings
from test_identity import database  # noqa: F401


class MemoryStore:
    available = True

    def __init__(self):
        self.objects = {"documents/legacy.txt": "旧文档"}

    def put_text(self, key, content):
        self.objects[key] = content
        return len(content.encode())

    def get_text(self, key):
        return self.objects[key]


def test_protected_routers_and_tenant_documents(database):
    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    app.state.store = MemoryStore()
    with database.session() as db:
        for tenant in ("workspace", "other"):
            create_tenant(db, tenant, tenant)
            for role in ("admin", "viewer"):
                create_user(db, tenant, role, role, "test-only-password", role)
        db.add(Document(
            id="legacy", name="旧文档", object_key="documents/legacy.txt", size=9,
            created_at=datetime.now(timezone.utc),
        ))
        db.commit()

    def signed_in(tenant, username):
        http = TestClient(app, base_url="https://example.test")
        assert http.post("/api/v1/auth/login", json={
            "tenant_id": tenant, "username": username, "password": "test-only-password",
        }).status_code == 200
        return http

    anonymous = TestClient(app)
    assert anonymous.get("/api/v1/health").status_code == 200
    assert anonymous.get("/api/v1/documents").status_code == 401
    assert anonymous.get("/api/v1/agents").status_code == 401
    assert anonymous.post("/api/v1/uploads", json={}).status_code == 401

    workspace_admin = signed_in("workspace", "admin")
    assert workspace_admin.get("/api/v1/documents/legacy").json()["content"] == "旧文档"
    assert workspace_admin.get("/api/v1/agents").json() == {"items": []}
    result = workspace_admin.post("/api/v1/documents", json={"name": "租户文档", "content": "正文"})
    assert result.status_code == 201
    created_id = result.json()["id"]
    assert f"tenants/workspace/documents/{created_id}.txt" in app.state.store.objects

    workspace_viewer = signed_in("workspace", "viewer")
    assert workspace_viewer.get(f"/api/v1/documents/{created_id}").json()["content"] == "正文"
    assert workspace_viewer.get("/api/v1/documents/legacy").status_code == 404
    assert workspace_viewer.post("/api/v1/documents", json={"name": "禁止", "content": "正文"}).status_code == 403

    other_admin = signed_in("other", "admin")
    assert other_admin.get("/api/v1/documents").json()["items"] == []
    assert other_admin.get(f"/api/v1/documents/{created_id}").status_code == 404
    assert other_admin.get("/api/v1/documents/legacy").status_code == 404

    endpoints = "/api/v1/governance"
    for admin in (workspace_admin, other_admin):
        assert admin.post(endpoints + "/roles", json={
            "slug": "archive-reader", "permissions": ["documents.read", "documents.legacy"],
        }).status_code == 201
        assert admin.post(endpoints + "/users", json={
            "username": "archivist", "display_name": "Archivist",
            "password": "test-only-password", "role": "archive-reader",
        }).status_code == 201
    assert signed_in("workspace", "archivist").get("/api/v1/documents/legacy").status_code == 200
    assert signed_in("other", "archivist").get("/api/v1/documents/legacy").status_code == 404
