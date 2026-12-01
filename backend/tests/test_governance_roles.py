from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from app.identity import create_tenant, create_user, update_role
from app.main import create_app
from app.settings import Settings
from test_identity import database  # noqa: F401


ROLES = "/api/v1/governance/roles"
USERS = "/api/v1/governance/users"
PASSWORD = "test-only-role-password"


@pytest.fixture
def workspace(database):
    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        create_tenant(db, "other", "Other")
        update_role(db, "workspace", "viewer", {"agents.read", "legacy.flag"})
        for tenant, username, role in (
            ("workspace", "owner", "owner"),
            ("workspace", "admin", "admin"),
            ("workspace", "viewer", "viewer"),
            ("other", "owner", "owner"),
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


def roles(http):
    response = http.get(ROLES)
    assert response.status_code == 200
    return {item["slug"]: item for item in response.json()["items"]}


def patch(http, role, permissions):
    return http.patch(ROLES + "/" + role["slug"], headers={"If-Match": role["version"]},
                      json={"permissions": permissions})


def test_roles_are_tenant_scoped_and_active_sessions_use_persisted_permissions(workspace):
    owner, member, external = workspace("owner"), workspace("viewer"), workspace("owner", "other")
    catalog = owner.get(ROLES + "/permissions").json()["items"]
    assert "agents.read" in {item["id"] for item in catalog}
    assert {item for item in roles(owner)} == {"owner", "admin", "developer", "viewer"}
    assert member.get(ROLES).status_code == 403

    created = owner.post(ROLES, json={"slug": "reviewer", "permissions": ["agents.read"]})
    assert created.status_code == 201
    assert "reviewer" in owner.get(USERS + "/role-options").json()["items"]
    assert "reviewer" not in roles(external)
    assert patch(external, created.json(), []).status_code == 404
    assert owner.post(ROLES, json={"slug": "reviewer", "permissions": []}).status_code == 409

    viewer = roles(owner)["viewer"]
    assert member.get("/api/v1/agents").status_code == 200
    updated = patch(owner, viewer, ["legacy.flag"])
    assert updated.status_code == 200
    assert member.get("/api/v1/agents").status_code == 403
    assert member.get("/api/v1/auth/me").json()["permissions"] == ["legacy.flag"]
    assert patch(owner, updated.json(), ["invented.permission"]).status_code == 422
    assert patch(owner, viewer, []).status_code == 412
    assert owner.patch(ROLES + "/viewer", json={"permissions": []}).status_code == 428
    assert roles(owner)["viewer"]["permissions"] == ["legacy.flag"]
    assert patch(owner, updated.json(), ["agents.read", "legacy.flag"]).status_code == 200
    assert patch(owner, viewer, []).status_code == 412  # A -> B -> A still invalidates the old version.



def test_owner_wildcard_and_last_manager_are_checked_by_effective_permissions(workspace, database):
    owner, admin = workspace("owner"), workspace("admin")
    original = roles(owner)["owner"]
    assert original["permissions"] == ["*"]
    assert patch(owner, original, ["*"]).status_code == 200
    assert patch(admin, roles(admin)["owner"], ["identity.manage"]).status_code == 403
    assert owner.post(ROLES, json={"slug": "wild", "permissions": ["*"]}).status_code == 422

    assert patch(owner, roles(owner)["owner"], ["identity.manage"]).status_code == 200
    assert owner.get("/api/v1/agents").status_code == 403
    assert patch(owner, roles(owner)["admin"], ["identity.manage"]).status_code == 403
    assert patch(owner, roles(owner)["owner"], ["agents.read"]).status_code == 403
    assert patch(admin, roles(admin)["owner"], []).status_code == 200
    assert owner.get(ROLES).status_code == 403
    owner_id = owner.get("/api/v1/auth/me").json()["user_id"]
    assert admin.patch(USERS + "/" + owner_id, json={"enabled": False}).status_code == 409
    assert patch(admin, roles(admin)["admin"], []).status_code == 409
    assert patch(admin, roles(admin)["owner"], ["identity.manage"]).status_code == 200
    assert owner.get(ROLES).status_code == 200

    with database.session() as db:
        update_role(db, "workspace", "owner", {"*"})
        db.commit()
    assert owner.get("/api/v1/auth/me").json()["permissions"] == ["*"]


def test_concurrent_role_updates_with_same_version_have_one_winner(database, workspace):
    if database.engine.dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locks")
    first, second = workspace("owner"), workspace("admin")
    role = roles(first)["developer"]
    ready = Barrier(2)

    def change(http, permissions):
        ready.wait(timeout=10)
        return patch(http, role, permissions).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        one = pool.submit(change, first, ["agents.read"])
        two = pool.submit(change, second, ["uploads.read"])
        assert sorted([one.result(), two.result()]) == [200, 412]


def test_roles_authenticate_before_opening_unavailable_identity_database():
    http = TestClient(create_app(Settings(tenant="workspace")))
    for method, path, kwargs in (
        ("GET", ROLES, {}),
        ("GET", ROLES + "/permissions", {}),
        ("POST", ROLES, {"json": {"slug": "custom", "permissions": []}}),
        ("PATCH", ROLES + "/owner", {"json": {"permissions": []}}),
    ):
        assert http.request(method, path, **kwargs).status_code == 401
        assert http.request(method, path, headers={"Authorization": "Bearer " + "a" * 43}, **kwargs).status_code == 503
