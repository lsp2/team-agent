from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.identity import create_tenant, create_user
from app.main import create_app
from app.settings import Settings
from test_identity import database  # noqa: F401


ROLES = "/api/v1/governance/roles"
USERS = "/api/v1/governance/users"
AUDIT = "/api/v1/governance/audit"
PASSWORD = "test-only-audit-password"


@pytest.fixture
def workspace(database):
    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        create_tenant(db, "other", "Other")
        for tenant, username, role in (
            ("workspace", "admin", "admin"),
            ("workspace", "viewer", "viewer"),
            ("other", "admin", "admin"),
        ):
            create_user(db, tenant, username, username, PASSWORD, role)
        db.commit()

    def sign_in(username, tenant="workspace"):
        http = TestClient(app)
        assert http.post("/api/v1/auth/login", json={
            "tenant_id": tenant, "username": username, "password": PASSWORD,
        }).status_code == 200
        return http

    return sign_in


def role_of(http, slug):
    return next(item for item in http.get(ROLES).json()["items"] if item["slug"] == slug)


def test_role_permission_changes_record_actor_time_and_details(workspace):
    admin = workspace("admin")
    created = admin.post(ROLES, json={"slug": "reviewer", "permissions": ["agents.read"]})
    assert created.status_code == 201
    updated = admin.patch(ROLES + "/reviewer", headers={"If-Match": created.json()["version"]},
                          json={"permissions": ["agents.read", "uploads.read"]})
    assert updated.status_code == 200
    assert admin.delete(ROLES + "/reviewer", headers={"If-Match": updated.json()["version"]}).status_code == 204

    page = admin.get(AUDIT).json()
    items = page["items"]
    assert [item["action"] for item in items] == ["role.delete", "role.update", "role.create"]
    assert [item["kind"] for item in items] == ["删除", "变更", "新增"]
    assert all(item["target_type"] == "role" and item["target_name"] == "reviewer" for item in items)
    assert all(item["actor"]["username"] == "admin" and item["actor"]["role"] == "admin" for item in items)
    assert all(item["created_at"] for item in items)
    assert items[2]["changes"] == {"permissions": ["agents.read"]}
    assert items[1]["changes"] == {"added": ["uploads.read"], "removed": []}
    assert items[0]["changes"] == {"permissions": ["agents.read", "uploads.read"]}
    assert [item["domains"] for item in items] == [["智能体", "文件"], ["文件"], ["智能体"]]
    assert page["permissions"] == {"agents.read": "查看智能体", "uploads.read": "查看上传文件"}
    catalog = {item["code"]: item for item in page["actions"]}
    assert catalog["role.update"] == {"code": "role.update", "label": "修改角色权限", "domain": "治理与安全"}
    assert catalog["agent.update"]["domain"] == "智能体"


def test_user_role_status_and_deletion_are_recorded(workspace):
    admin = workspace("admin")
    created = admin.post(USERS, json={"username": "new@example.test", "display_name": "New", "role": "viewer"})
    assert created.status_code == 201
    user_id = created.json()["id"]
    assert admin.patch(USERS + "/" + user_id, json={"role": "developer"}).status_code == 200
    assert admin.patch(USERS + "/" + user_id, json={"display_name": "Renamed"}).status_code == 200
    assert admin.patch(USERS + "/" + user_id, json={"enabled": False}).status_code == 200
    assert admin.delete(USERS + "/" + user_id).status_code == 204

    items = admin.get(AUDIT).json()["items"]
    assert [item["action"] for item in items] == ["user.delete", "user.status", "user.role", "user.create"]
    assert [item["kind"] for item in items] == ["删除", "变更", "变更", "新增"]
    assert all(item["target_type"] == "user" and item["target_name"] == "new@example.test" for item in items)
    assert all(item["domains"] == ["治理与安全"] for item in items)
    assert items[3]["changes"] == {"role": "viewer"}
    assert items[2]["changes"] == {"from": "viewer", "to": "developer"}
    assert items[1]["changes"] == {"enabled": False}
    assert items[0]["changes"] == {"role": "developer"}


def test_rejected_changes_leave_no_audit_record(workspace):
    admin = workspace("admin")
    assert admin.patch(ROLES + "/viewer", headers={"If-Match": '"stale"'}, json={"permissions": ["agents.read"]}).status_code == 412
    assert admin.patch(ROLES + "/viewer", json={"permissions": ["agents.read"]}).status_code == 428
    assert admin.patch(ROLES + "/admin", headers={"If-Match": '"0"'}, json={"permissions": ["agents.read"]}).status_code == 403
    assert admin.post(ROLES, json={"slug": "viewer", "permissions": []}).status_code == 409
    assert admin.post(ROLES, json={"slug": "custom", "permissions": ["invented.permission"]}).status_code == 422
    assert admin.delete(ROLES + "/admin", headers={"If-Match": '"0"'}).status_code == 409
    assert admin.get(AUDIT).json()["items"] == []


def test_audit_requires_permission_and_stays_within_the_tenant(workspace):
    admin, viewer, external = workspace("admin"), workspace("viewer"), workspace("admin", "other")
    assert admin.post(ROLES, json={"slug": "reviewer", "permissions": ["agents.read"]}).status_code == 201
    assert viewer.get(AUDIT).status_code == 403
    assert TestClient(admin.app).get(AUDIT).status_code == 401
    assert external.get(AUDIT).json()["items"] == []
    assert external.get(AUDIT).json()["permissions"] == {}

    catalog = {item["id"]: item for item in admin.get(ROLES + "/permissions").json()["items"]}
    assert catalog["identity.audit"] == {"id": "identity.audit", "group": "治理与安全", "label": "查看安全审计",
                                         "can_grant": True}
    current = role_of(admin, "viewer")
    assert admin.patch(ROLES + "/viewer", headers={"If-Match": current["version"]},
                       json={"permissions": ["agents.read", "identity.audit"]}).status_code == 200
    assert [item["action"] for item in viewer.get(AUDIT).json()["items"]] == ["role.update", "role.create"]
    assert viewer.get(AUDIT, params={"action": "role.create"}).json()["items"][0]["target_name"] == "reviewer"


def test_audit_paginates_by_cursor_and_filters_by_action(workspace):
    admin = workspace("admin")
    for index in range(3):
        assert admin.post(ROLES, json={"slug": f"role{index}", "permissions": []}).status_code == 201
    first = admin.get(AUDIT, params={"limit": 2}).json()
    assert len(first["items"]) == 2 and first["next_cursor"]
    second = admin.get(AUDIT, params={"limit": 2, "before": first["next_cursor"]}).json()
    assert len(second["items"]) == 1 and second["next_cursor"] is None
    assert {item["target_name"] for item in first["items"] + second["items"]} == {"role0", "role1", "role2"}
    assert len(admin.get(AUDIT, params={"action": "role.create"}).json()["items"]) == 3
    assert admin.get(AUDIT, params={"action": "role.delete"}).json()["items"] == []
    assert admin.get(AUDIT, params={"before": "not-a-cursor"}).status_code == 422
    assert admin.get(AUDIT, params={"action": "not a code"}).status_code == 422


def test_audit_filters_by_kind_domain_and_time_range(workspace):
    admin = workspace("admin")
    created = admin.post(ROLES, json={"slug": "reviewer", "permissions": ["agents.read"]}).json()
    updated = admin.patch(ROLES + "/reviewer", headers={"If-Match": created["version"]},
                          json={"permissions": ["uploads.read"]}).json()
    assert admin.delete(ROLES + "/reviewer", headers={"If-Match": updated["version"]}).status_code == 204

    assert [item["kind"] for item in admin.get(AUDIT, params={"kind": "新增"}).json()["items"]] == ["新增"]
    assert [item["action"] for item in admin.get(AUDIT, params={"kind": "变更"}).json()["items"]] == ["role.update"]
    assert [item["action"] for item in admin.get(AUDIT, params={"kind": "删除"}).json()["items"]] == ["role.delete"]
    assert admin.get(AUDIT, params={"kind": "归档"}).status_code == 422

    assert {item["action"] for item in admin.get(AUDIT, params={"domain": "智能体"}).json()["items"]} == {
        "role.create", "role.update"}
    assert {item["action"] for item in admin.get(AUDIT, params={"domain": "文件"}).json()["items"]} == {
        "role.update", "role.delete"}
    assert admin.get(AUDIT, params={"domain": "文档"}).json()["items"] == []
    assert admin.get(AUDIT, params={"domain": "不存在"}).status_code == 422
    assert {"智能体", "文件", "治理与安全"} <= set(admin.get(AUDIT).json()["domains"])

    moment = datetime.now(timezone.utc)
    later = (moment + timedelta(hours=1)).isoformat()
    earlier = (moment - timedelta(hours=1)).isoformat()
    assert len(admin.get(AUDIT, params={"start": earlier}).json()["items"]) == 3
    assert len(admin.get(AUDIT, params={"end": later}).json()["items"]) == 3
    assert admin.get(AUDIT, params={"start": later}).json()["items"] == []
    assert admin.get(AUDIT, params={"end": earlier}).json()["items"] == []
    assert admin.get(AUDIT, params={"start": "2026-13-40"}).status_code == 422


def test_audit_policy_filters_new_events_and_preserves_policy_changes(workspace):
    admin, viewer, external = workspace("admin"), workspace("viewer"), workspace("admin", "other")
    path = "/api/v1/platform/audit-policy"
    default = admin.get(path).json()
    assert default["enabled"] and default["version"] == 0
    assert default["kinds"] == default["available_kinds"] == ["新增", "变更", "删除"]
    assert default["domains"] == default["available_domains"] == admin.get(AUDIT).json()["domains"]

    assert admin.post(ROLES, json={"slug": "historical", "permissions": []}).status_code == 201
    selection = {"enabled": True, "kinds": ["新增"], "domains": ["智能体"], "version": 0}
    assert viewer.put(path, json=selection).status_code == 403
    assert admin.put(path, json={**selection, "kinds": ["归档"]}).status_code == 422
    assert admin.put(path, json={**selection, "domains": ["未知"]}).status_code == 422
    assert admin.put(path, json=selection).json()["version"] == 1
    assert admin.put(path, json=selection).status_code == 409

    team = admin.post(ROLES, json={"slug": "mixed", "permissions": ["agents.read", "uploads.read"]}).json()
    assert admin.post(ROLES, json={"slug": "files", "permissions": ["uploads.read"]}).status_code == 201
    assert admin.patch(ROLES + "/mixed", headers={"If-Match": team["version"]},
                       json={"permissions": ["uploads.read"]}).status_code == 200
    assert [item["target_name"] for item in admin.get(AUDIT, params={"action": "role.create"}).json()["items"]] == [
        "mixed", "historical",
    ]
    assert admin.get(AUDIT, params={"action": "role.update"}).json()["items"] == []

    paused = admin.put(path, json={**selection, "enabled": False, "version": 1}).json()
    assert paused["kinds"] == ["新增"] and paused["domains"] == ["智能体"]
    assert admin.post(ROLES, json={"slug": "paused", "permissions": ["agents.read"]}).status_code == 201
    assert external.get(path).json() == default
    assert external.post(ROLES, json={"slug": "other-tenant", "permissions": []}).status_code == 201
    assert len(external.get(AUDIT).json()["items"]) == 1

    assert admin.put(path, json={**selection, "version": paused["version"]}).status_code == 200
    assert admin.post(ROLES, json={"slug": "resumed", "permissions": ["agents.read"]}).status_code == 201
    policy_events = admin.get(AUDIT, params={"action": "platform.audit_policy"}).json()["items"]
    assert [event["changes"]["current"]["enabled"] for event in policy_events] == [True, False, True]
    assert [item["target_name"] for item in admin.get(AUDIT, params={"action": "role.create"}).json()["items"]] == [
        "resumed", "mixed", "historical",
    ]
