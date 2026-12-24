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
            ("workspace", "second", "admin"),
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


def roles(http):
    response = http.get(ROLES)
    assert response.status_code == 200
    return {item["slug"]: item for item in response.json()["items"]}


def patch(http, role, permissions):
    return http.patch(ROLES + "/" + role["slug"], headers={"If-Match": role["version"]},
                      json={"permissions": permissions})


def test_tenant_directory_returns_only_the_authenticated_tenant(workspace):
    endpoint = "/api/v1/governance/tenants"
    admin = workspace("admin")
    response = admin.get(endpoint, params={"limit": 12, "offset": 0})
    assert response.status_code == 200
    assert response.json() == {"items": [{"id": "workspace", "name": "Workspace", "enabled": True}], "total": 1}
    assert admin.get(endpoint, params={"limit": 12, "offset": 12}).json() == {"items": [], "total": 1}
    external = workspace("admin", "other")
    assert external.get(endpoint).json()["items"] == [{"id": "other", "name": "Other", "enabled": True}]
    assert workspace("viewer").get(endpoint).status_code == 403


def test_roles_are_tenant_scoped_and_active_sessions_use_persisted_permissions(workspace):
    owner, member, external = workspace("admin"), workspace("viewer"), workspace("admin", "other")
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



def test_administrator_has_all_permissions_and_user_role_can_receive_team_permissions(workspace):
    user, admin = workspace("owner"), workspace("admin")
    assert user.get(ROLES).status_code == 403
    current = roles(admin)
    assert current["admin"]["permissions"] == ["*"]
    assert not current["admin"]["can_edit"]
    assert patch(admin, current["admin"], ["agents.read"]).status_code == 403
    updated = patch(admin, current["owner"], ["agents.read", "agents.write", "agents.share", "agents.edit_team", "approvals.review"])
    assert updated.status_code == 200, updated.text
    assert set(user.get("/api/v1/auth/me").json()["permissions"]) == {"agents.read", "agents.write", "agents.share", "agents.edit_team", "approvals.review"}
    assert patch(admin, updated.json(), ["*"]).status_code == 422
    assert admin.post(ROLES, json={"slug": "wild", "permissions": ["*"]}).status_code == 422
    agent = user.post("/api/v1/agents", json={"name": "Shared", "visibility": "team"})
    assert agent.status_code == 201, agent.text
    approval = user.get("/api/v1/approvals").json()["items"][0]
    assert user.patch("/api/v1/approvals/" + approval["id"],
                      json={"status": "approved", "version": approval["version"]}).status_code == 200


def test_direct_creation_is_a_separate_assignable_permission(workspace):
    user, admin = workspace("owner"), workspace("admin")
    permissions = ["agents.read", "agents.write", "agents.create_team", "teams.create_team"]
    assert patch(admin, roles(admin)["owner"], permissions).status_code == 200
    root = "/api/v1"
    personal = user.post(root + "/agents", json={"name": "Personal", "visibility": "private"}).json()
    assert personal["can_create_team"] and not personal["can_share"]
    agent = user.post(root + "/agents/" + personal["id"] + "/share",
                      json={"name": "Team copy", "version": personal["version"], "direct": True})
    assert agent.status_code == 201 and agent.json()["status"] == "published"

    template = user.post(root + "/agents", json={"name": "Template", "visibility": "private_template"}).json()
    instantiate = root + "/agents/" + template["id"] + "/instantiate"
    payload = {"name": "From template", "version": template["version"], "visibility": "team"}
    assert user.post(instantiate, json=payload).status_code == 403
    instance = user.post(instantiate, json={**payload, "direct": True})
    assert instance.status_code == 201 and instance.json()["status"] == "published"

    personal_team = user.post(root + "/expert-teams", json={
        "name": "Personal team", "members": [agent.json()["id"]],
    }).json()
    assert personal_team["can_create_team"] and not personal_team["can_share"]
    share = root + "/expert-teams/" + personal_team["id"] + "/share"
    copy = user.post(share, json={
        "name": "Team experts", "members": [agent.json()["id"]], "version": personal_team["version"], "direct": True,
    })
    assert copy.status_code == 201 and copy.json()["status"] == "published"
    assert user.get(root + "/approvals").json()["items"] == []



def test_concurrent_role_updates_with_same_version_have_one_winner(database, workspace):
    if database.engine.dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locks")
    first, second = workspace("second"), workspace("admin")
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


def test_sharing_role_migration_preserves_administrator_access_and_runs_once(database):
    from app.db import Database
    from app.identity.models import Role, User

    if database.engine.dialect.name != "postgresql":
        pytest.skip("Production role migration targets PostgreSQL")
    with database.session() as db:
        create_tenant(db, "legacy", "Legacy")
        legacy = create_user(db, "legacy", "admin", "Legacy admin", PASSWORD, "owner")
        ordinary = create_user(db, "legacy", "another", "Legacy user", PASSWORD, "owner")
        db.get(Role, ("legacy", "owner")).permissions = ["*"]
        db.get(Role, ("legacy", "admin")).permissions = ["identity.manage", "agents.write"]
        db.get(Role, ("legacy", "developer")).permissions = ["agents.write", "agents.create_template"]
        db.commit()
        admin_id, user_id = legacy.id, ordinary.id

    with database.engine.begin() as connection:
        Database._migrate_sharing_roles(connection)
        Database._migrate_template_permissions(connection)

    with database.session() as db:
        assert db.get(User, admin_id).role == "admin"
        assert db.get(User, user_id).role == "owner"
        assert db.get(Role, ("legacy", "admin")).permissions == ["*"]
        developer = db.get(Role, ("legacy", "developer")).permissions
        assert "agents.edit_team" in developer
        assert "agents.request_team_template" in developer
        assert "agents.create_team_template" not in developer
        assert "agents.create_template" not in developer
        assert "agents.edit_team" not in db.get(Role, ("legacy", "owner")).permissions
        update_role(db, "legacy", "developer", {"agents.read"})
        db.commit()

    with database.engine.begin() as connection:
        Database._migrate_sharing_roles(connection)
        Database._migrate_template_permissions(connection)
    with database.session() as db:
        assert db.get(Role, ("legacy", "developer")).permissions == ["agents.read"]

def test_upgrade_withdraws_obsolete_unshare_requests_and_retires_only_their_permissions(database):
    from app.db import Database
    from app.identity.models import Role, RoleRevision
    from app.sharing import Approval

    if database.engine.dialect.name != "postgresql":
        pytest.skip("Production role migration targets PostgreSQL")
    with database.session() as db:
        create_tenant(db, "legacy", "Legacy")
        previous = {"agents.unshare_team", "teams.unshare_team", "agents.unshare_template", "knowledge.unshare_team"}
        update_role(db, "legacy", "developer", previous)
        approvals = [
            Approval(id=kind, tenant_id="legacy", kind=kind, target_id=kind, action="unshare",
                     name=kind, applicant_id="member", status="pending")
            for kind in ("agent", "team", "knowledge")
        ]
        db.add_all(approvals)
        revision = db.get(RoleRevision, ("legacy", "developer")).version
        db.commit()
    with database.engine.begin() as connection:
        Database._retire_duplicate_sharing_actions(connection)
        Database._retire_duplicate_sharing_actions(connection)
    with database.session() as db:
        assert db.get(Role, ("legacy", "developer")).permissions == ["knowledge.unshare_team"]
        assert db.get(RoleRevision, ("legacy", "developer")).version != revision
        for kind in ("agent", "team"):
            request = db.get(Approval, kind)
            assert request.status == "withdrawn" and request.version == 2
        assert db.get(Approval, "knowledge").status == "pending"


def test_platform_draft_permission_merge(database):
    from app.db import Database
    from app.identity.models import Role, RoleRevision
    from app.identity.roles import PERMISSIONS
    from app.sharing_permissions import PLATFORM_DRAFT_PERMISSION_ALIASES

    aliases = PLATFORM_DRAFT_PERMISSION_ALIASES
    assert aliases.keys().isdisjoint(PERMISSIONS)
    assert set(aliases.values()) <= PERMISSIONS.keys()
    if database.engine.dialect.name != "postgresql":
        pytest.skip("Production role migration targets PostgreSQL")

    with database.session() as db:
        create_tenant(db, "legacy", "Legacy")
        update_role(db, "legacy", "developer", set(aliases) | {"agents.share", "documents.read"})
        update_role(db, "legacy", "owner", {"agents.read"})
        previous = db.get(RoleRevision, ("legacy", "developer")).version
        untouched = db.get(RoleRevision, ("legacy", "owner")).version
        db.commit()

    with database.engine.begin() as connection:
        Database._merge_platform_draft_permissions(connection)
    with database.session() as db:
        assert set(db.get(Role, ("legacy", "developer")).permissions) == set(aliases.values()) | {"documents.read"}
        assert db.get(Role, ("legacy", "owner")).permissions == ["agents.read"]
        assert db.get(Role, ("legacy", "admin")).permissions == ["*"]
        revision = db.get(RoleRevision, ("legacy", "developer")).version
        assert revision != previous
        assert db.get(RoleRevision, ("legacy", "owner")).version == untouched

    with database.engine.begin() as connection:
        Database._merge_platform_draft_permissions(connection)
    with database.session() as db:
        assert db.get(RoleRevision, ("legacy", "developer")).version == revision


def test_direct_delete_permissions_are_assignable_and_live(workspace):
    admin, owner = workspace("admin"), workspace("owner")
    direct = {"agents.delete_team_direct", "teams.delete_team_direct",
              "knowledge.delete_team_direct"}
    catalog = {item["id"]: item for item in admin.get(ROLES + "/permissions").json()["items"]}
    assert all(catalog[permission]["can_grant"] for permission in direct)
    current = roles(admin)
    assert direct.isdisjoint(current["developer"]["permissions"])
    assert direct.isdisjoint(current["owner"]["permissions"])
    agent = admin.post("/api/v1/agents", json={"name": "Team agent", "visibility": "team",
                                              "status": "published", "direct": True}).json()
    path = "/api/v1/agents/" + agent["id"]
    assert owner.get(path).json()["delete_mode"] == "approval"

    base = {"agents.read", "agents.write", "agents.delete_team"}
    updated = patch(admin, current["owner"], sorted(base | {"agents.delete_team_direct"}))
    assert updated.status_code == 200, updated.text
    assert owner.get(path).json()["delete_mode"] == "direct"
    assert patch(admin, updated.json(), sorted(base)).status_code == 200
    assert owner.get(path).json()["delete_mode"] == "approval"
    params = {"version": agent["version"], "expected_mode": "direct"}
    assert owner.delete(path, params=params).status_code == 409
    assert owner.delete(path, params={**params, "expected_mode": "approval"}).status_code == 202
    assert admin.get(path).json()["delete_mode"] is None
    assert admin.delete(path, params=params).status_code == 409
