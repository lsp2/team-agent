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
    app = create_app(Settings(tenant="workspace", default_user_password="test-only-password"))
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
            "username": "archivist", "display_name": "Archivist", "role": "archive-reader",
        }).status_code == 201
    assert signed_in("workspace", "archivist").get("/api/v1/documents/legacy").status_code == 200
    assert signed_in("other", "archivist").get("/api/v1/documents/legacy").status_code == 404


def test_governance_and_resource_lists_include_authorized_user_display_details(database):
    from io import BytesIO
    from zipfile import ZipFile

    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        create_tenant(db, "other", "Other")
        create_user(db, "workspace", "creator", "Display Name", "test-only-password", "admin")
        create_user(db, "workspace", "approver", "Approval Reviewer", "test-only-password", "admin")
        create_user(db, "workspace", "reader", "Reader", "test-only-password", "viewer")
        create_user(db, "other", "reader", "Other Reader", "test-only-password", "viewer")
        db.commit()

    def signed_in(tenant, username):
        client = TestClient(app)
        response = client.post("/api/v1/auth/login", json={
            "tenant_id": tenant, "username": username, "password": "test-only-password",
        })
        assert response.status_code == 200, response.text
        return client

    creator = signed_in("workspace", "creator")
    approver = signed_in("workspace", "approver")
    creator_identity = {"username": "creator", "display_name": "Display Name", "role": "admin"}
    reviewer_identity = {"username": "approver", "display_name": "Approval Reviewer", "role": "admin"}
    assert creator.get("/api/v1/auth/me").json()["username"] == "creator"
    agent = creator.post("/api/v1/agents", json={"name": "Agent", "visibility": "team"})
    assert agent.status_code == 201, agent.text
    approval = creator.get("/api/v1/approvals?status=pending").json()["items"][0]
    assert approval["applicant_user"] == creator_identity
    assert approval["reviewer_user"] is None
    decided = approver.patch("/api/v1/approvals/" + approval["id"], json={
        "status": "approved", "version": approval["version"],
    })
    assert decided.status_code == 200, decided.text
    assert decided.json()["reviewer_user"] == reviewer_identity
    approval_detail = creator.get("/api/v1/approvals/" + approval["id"]).json()
    assert approval_detail["applicant_user"] == creator_identity
    assert approval_detail["reviewer_user"] == reviewer_identity
    team = creator.post("/api/v1/expert-teams", json={
        "name": "Team", "visibility": "tenant", "direct": True, "members": [agent.json()["id"]],
    })
    assert team.status_code == 201, team.text
    library = creator.post("/api/v1/libraries", json={"name": "Library", "visibility": "tenant"})
    assert library.status_code == 201, library.text
    archive = BytesIO()
    with ZipFile(archive, "w") as bundle:
        bundle.writestr("SKILL.md", "# Skill\nExample skill.")
    skill = creator.post("/api/v1/skills/import/zip?filename=skill.zip", content=archive.getvalue())
    assert skill.status_code == 201, skill.text
    assert creator.post("/api/v1/skills/" + skill.json()["id"] + "/publish").status_code == 200

    member = signed_in("workspace", "reader")
    outsider = signed_in("other", "reader")
    for path in ("/agents", "/skills", "/libraries", "/expert-teams"):
        items = member.get("/api/v1" + path).json()["items"]
        assert [row["creator_username"] for row in items] == ["creator"]
        assert [row["creator"] for row in items] == [creator_identity]
        assert outsider.get("/api/v1" + path).json()["items"] == []
    assert outsider.get("/api/v1/approvals/" + approval["id"]).status_code == 404
