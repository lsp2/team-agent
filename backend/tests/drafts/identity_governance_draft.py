from fastapi.testclient import TestClient

from app.identity import create_tenant, create_user
from app.main import create_app
from app.settings import Settings
from test_identity import database  # noqa: F401


def test_governance_mutations_are_tenant_scoped_and_visible_to_active_sessions(database):
    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        create_tenant(db, "other", "Other")
        create_user(db, "workspace", "owner", "Owner", "test-only-password", "owner")
        create_user(db, "other", "owner", "Other owner", "test-only-password", "owner")
        db.commit()

    def signed_in(user, tenant="workspace"):
        client = TestClient(app, base_url="https://example.test")
        assert client.post("/api/v1/auth/login", json={
            "tenant_id": tenant, "username": user, "password": "test-only-password",
        }).status_code == 200
        return client

    owner = signed_in("owner")
    other = signed_in("owner", "other")
    api = "/api/v1/governance"
    assert {item["id"] for item in owner.get(api + "/tenants").json()["items"]} == {"workspace", "other"}
    assert [item["id"] for item in other.get(api + "/tenants").json()["items"]] == ["other"]

    role = owner.post(api + "/roles", json={"slug": "reviewer", "permissions": ["agents.read"]})
    assert role.status_code == 201
    user = owner.post(api + "/users", json={
        "username": "reviewer", "display_name": "Reviewer", "password": "test-only-password", "role": "reviewer",
    })
    assert user.status_code == 201
    user_id = user.json()["id"]
    member = signed_in("reviewer")
    assert member.get("/api/v1/agents").status_code == 200
    assert member.get(api + "/users").status_code == 403
    assert other.patch(api + "/users/" + user_id, json={"enabled": False}).status_code == 404
    assert owner.patch(api + "/roles/reviewer", json={"permissions": []}).status_code == 200
    assert member.get("/api/v1/agents").status_code == 403
    assert owner.patch(api + "/users/" + user_id, json={"enabled": False}).status_code == 200
    assert member.get("/api/v1/auth/me").status_code == 401

    account = owner.post(api + "/accounts", json={"name": "agent-reader", "role": "viewer"})
    assert account.status_code == 201
    record = account.json()
    token = record["token"]
    service = TestClient(app, headers={"Authorization": f"Bearer {token}"})
    assert service.get("/api/v1/agents").status_code == 200
    assert token not in owner.get(api + "/accounts").text
    assert owner.delete(api + "/accounts/" + record["id"]).status_code == 204
    assert service.get("/api/v1/agents").status_code == 401

    request = owner.post(api + "/approvals", json={"title": "发布运营助手", "target": "智能体", "reason": "评审请求"})
    assert request.status_code == 201
    approval_id = request.json()["id"]
    assert other.patch(api + "/approvals/" + approval_id, json={"status": "approved"}).status_code == 404
    assert owner.patch(api + "/approvals/" + approval_id, json={"status": "approved"}).status_code == 200
    assert owner.patch(api + "/approvals/" + approval_id, json={"status": "rejected"}).status_code == 409

    audit = owner.get(api + "/audit").json()["items"]
    assert {"user.create", "role.update", "account.revoke", "approval.approve"} <= {item["action"] for item in audit}
    assert token not in str(audit)
    assert "test-only-password" not in str(audit)
