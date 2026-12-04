import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect, select

from app.agents_domain import AgentRecord
from app.db import Database
from app.identity import create_tenant, create_user, update_role
from app.identity.models import LoginSession, Role, User
from app.main import create_app
from app.settings import Settings
from test_identity import database  # noqa: F401

API = "/api/v1/governance/users"
PASSWORD = "test-only-directory-password"


def test_user_directory_applies_tenant_and_role_boundaries(database):
    app = create_app(Settings(tenant="workspace", default_user_password=PASSWORD))
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        create_tenant(db, "other", "Other")
        owner_id = create_user(db, "workspace", "owner", "Owner", PASSWORD, "owner").id
        admin_id = create_user(db, "workspace", "admin", "Admin", PASSWORD, "admin").id
        other_id = create_user(db, "other", "owner", "Other owner", PASSWORD, "owner").id
        db.commit()

    def sign_in(username):
        client = TestClient(app)
        assert client.post("/api/v1/auth/login", json={
            "tenant_id": "workspace", "username": username, "password": PASSWORD,
        }).status_code == 200
        return client

    owner, admin = sign_in("owner"), sign_in("admin")
    assert owner.get(API).status_code == 403
    assert {item["id"] for item in admin.get(API).json()["items"]} == {owner_id, admin_id}
    assert "owner" in admin.get(API + "/role-options").json()["items"]
    assert admin.patch(f"{API}/{owner_id}", json={"display_name": "Changed"}).status_code == 200
    assert admin.patch(f"{API}/{admin_id}", json={"role": "owner"}).status_code == 409
    assert admin.patch(f"{API}/{admin_id}", json={"enabled": False}).status_code == 409
    assert admin.patch(f"{API}/{other_id}", json={"enabled": False}).status_code == 404

    payload = {"username": " Reviewer@Example.Test ", "display_name": " Reviewer ",
               "role": "viewer"}
    bad_password = admin.post(API, json={**payload, "password": "secret"})
    assert bad_password.status_code == 422
    assert "secret" not in bad_password.text
    created = admin.post(API, json=payload)
    assert created.status_code == 201
    assert created.json()["username"] == "reviewer@example.test"
    assert PASSWORD not in created.text and "password_hash" not in created.text
    assert admin.post(API, json=payload).status_code == 409
    assert admin.patch(f"{API}/{admin_id}", json={"username": "reviewer@example.test"}).status_code == 409

    member = sign_in("Reviewer@Example.Test")
    assert member.get(API).status_code == 403
    endpoint = f"{API}/{created.json()['id']}"
    edited = admin.patch(endpoint, json={"username": "reviewer", "display_name": "Renamed", "role": "developer"})
    assert edited.status_code == 200
    assert member.get("/api/v1/auth/me").json()["role"] == "developer"
    assert member.get("/api/v1/auth/me").json()["display_name"] == "Renamed"
    assert admin.patch(endpoint, json={"enabled": False}).status_code == 200
    assert member.get("/api/v1/auth/me").status_code == 401
    assert admin.patch(endpoint, json={"enabled": True}).status_code == 200
    assert member.get("/api/v1/auth/me").status_code == 401
    sign_in("reviewer")

    with database.session() as db:
        assert db.scalar(select(User.display_name).where(User.id == other_id)) == "Other owner"


def test_user_directory_pagination_has_stable_order_and_limit(database):
    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        create_user(db, "workspace", "owner", "Owner", PASSWORD, "admin")
        for username in ("charlie", "alice", "bob"):
            create_user(db, "workspace", username, username, PASSWORD, "viewer")
        db.commit()

    http = TestClient(app)
    assert http.post("/api/v1/auth/login", json={
        "tenant_id": "workspace", "username": "owner", "password": PASSWORD,
    }).status_code == 200
    first = http.get(API, params={"limit": 2}).json()
    assert [item["username"] for item in first["items"]] == ["alice", "bob"]
    second = http.get(API, params={"limit": 2, "after": first["next_cursor"]}).json()
    assert [item["username"] for item in second["items"]] == ["charlie", "owner"]
    assert second["next_cursor"] is None
    filtered = http.get(API, params={"role": "admin", "enabled": True, "limit": 1}).json()
    assert [item["username"] for item in filtered["items"]] == ["owner"]
    assert filtered["next_cursor"] is None
    assert http.get(API, params={"enabled": False}).json()["items"] == []
    assert http.get(API, params={"limit": 101}).status_code == 422
    assert http.get(API, params={"after": "0" * 32}).json() == {"items": [], "next_cursor": None}

@pytest.mark.parametrize("method", ["disable", "delete"])
def test_user_directory_serializes_competing_administrator_changes(database, method):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    if database.engine.dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locks")

    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        owners = {
            username: create_user(db, "workspace", username, username, PASSWORD, "admin").id
            for username in ("alpha", "beta")
        }
        db.commit()

    ready = Barrier(2)

    def mutate(username, target):
        http = TestClient(app)
        assert http.post("/api/v1/auth/login", json={
            "tenant_id": "workspace", "username": username, "password": PASSWORD,
        }).status_code == 200
        ready.wait(timeout=10)
        endpoint = f"{API}/{owners[target]}"
        if method == "delete":
            return http.delete(endpoint).status_code
        return http.patch(endpoint, json={"enabled": False}).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(mutate, "alpha", "beta")
        second = pool.submit(mutate, "beta", "alpha")
        assert sorted([first.result(), second.result()]) == [200 if method == "disable" else 204, 401]

    with database.session() as db:
        assert len(db.scalars(select(User).where(User.role == "admin", User.enabled.is_(True))).all()) == 1



def test_delete_user_releases_username_and_revokes_session(database):
    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        create_tenant(db, "other", "Other")
        owner_id = create_user(db, "workspace", "owner", "Owner", PASSWORD, "admin").id
        user_id = create_user(db, "workspace", "member", "Member", PASSWORD, "developer").id
        foreign_id = create_user(db, "other", "member", "Foreign", PASSWORD, "viewer").id
        db.commit()

    def login(client, username):
        return client.post("/api/v1/auth/login", json={
            "tenant_id": "workspace", "username": username, "password": PASSWORD,
        })

    owner, member = TestClient(app), TestClient(app)
    assert login(owner, "owner").status_code == 200
    assert login(member, "member").status_code == 200
    owned = member.post("/api/v1/agents", json={"name": "Existing agent"})
    assert owned.status_code == 201
    agent_id = owned.json()["id"]
    assert member.delete(f"{API}/{owner_id}").status_code == 403
    assert owner.delete(f"{API}/{owner_id}").status_code == 409
    assert owner.delete(f"{API}/{foreign_id}").status_code == 404
    cursor = owner.get(API, params={"limit": 1}).json()["next_cursor"]
    assert cursor == user_id
    endpoint = f"{API}/{user_id}"
    assert owner.delete(endpoint).status_code == 204
    assert owner.delete(endpoint).status_code == 404
    assert owner.patch(endpoint, json={"enabled": True}).status_code == 404
    assert member.get("/api/v1/auth/me").status_code == 401
    assert login(TestClient(app), "member").status_code == 401
    assert [item["id"] for item in owner.get(API, params={"after": cursor}).json()["items"]] == [owner_id]
    replacement = owner.post(API, json={
        "username": "member", "display_name": "New Member", "role": "viewer",
    })
    assert replacement.status_code == 201
    assert replacement.json()["id"] != user_id
    assert member.get("/api/v1/auth/me").status_code == 401
    with database.session() as db:
        stored = db.get(User, user_id)
        assert stored.enabled is False and stored.archived_role == "developer"
        assert db.get(AgentRecord, agent_id).owner_id == user_id
        assert db.scalar(select(LoginSession).where(LoginSession.user_id == user_id)).revoked_at is not None
        assert db.get(User, foreign_id).enabled is True


def test_delete_role_checks_version_and_protects_references(database):
    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        create_tenant(db, "other", "Other")
        create_user(db, "workspace", "owner", "Owner", PASSWORD, "admin")
        db.add(Role(tenant_id="workspace", slug="assigned", permissions=[]))
        db.add(Role(tenant_id="other", slug="foreign", permissions=[]))
        db.flush()
        member_id = create_user(db, "workspace", "member", "Member", PASSWORD, "assigned").id
        db.commit()

    owner = TestClient(app)
    assert owner.post("/api/v1/auth/login", json={
        "tenant_id": "workspace", "username": "owner", "password": PASSWORD,
    }).status_code == 200
    roles = "/api/v1/governance/roles"
    assert owner.delete(roles + "/owner", headers={"If-Match": '"0"'}).status_code == 409
    assert owner.delete(roles + "/assigned", headers={"If-Match": '"0"'}).status_code == 409
    assert owner.delete(roles + "/foreign", headers={"If-Match": '"0"'}).status_code == 404
    created = owner.post(roles, json={"slug": "disposable", "permissions": []})
    assert created.status_code == 201
    updated = owner.patch(roles + "/disposable", json={"permissions": ["agents.read"]},
                          headers={"If-Match": created.headers["etag"]})
    assert updated.status_code == 200
    assert owner.delete(roles + "/disposable", headers={"If-Match": created.headers["etag"]}).status_code == 412
    assert owner.delete(roles + "/disposable", headers={"If-Match": updated.headers["etag"]}).status_code == 204
    assert "disposable" not in owner.get(API + "/role-options").json()["items"]
    assert owner.delete(f"{API}/{member_id}").status_code == 204
    assigned = next(role for role in owner.get(roles).json()["items"] if role["slug"] == "assigned")
    assert assigned["can_delete"] is True
    assert owner.delete(roles + "/assigned", headers={"If-Match": assigned["version"]}).status_code == 204
    with database.session() as db:
        archived = db.get(User, member_id)
        assert archived.role is None and archived.archived_role == "assigned"


def test_legacy_identity_user_schema_migration_preserves_existing_logins(database):
    if database.engine.dialect.name != "postgresql":
        pytest.skip("The production schema upgrade targets PostgreSQL")

    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        user_id = create_user(db, "workspace", "owner", "Owner", PASSWORD, "owner").id
        db.commit()

    with database.engine.begin() as connection:
        connection.exec_driver_sql("DROP INDEX uq_identity_users_active_username")
        connection.exec_driver_sql("ALTER TABLE identity_users DROP COLUMN archived_role, DROP COLUMN deleted_at")
        connection.exec_driver_sql(
            "ALTER TABLE identity_users ALTER COLUMN role SET NOT NULL, "
            "ADD CONSTRAINT legacy_username_unique UNIQUE (tenant_id, username)"
        )
        Database._migrate_identity_users(connection)
        Database._migrate_identity_users(connection)
        constraints = inspect(connection).get_unique_constraints("identity_users")
        assert not any(item["name"] == "legacy_username_unique" for item in constraints)

    app = create_app(Settings(tenant="workspace"))
    app.state.db = database
    http = TestClient(app)
    assert http.post("/api/v1/auth/login", json={
        "tenant_id": "workspace", "username": "owner", "password": PASSWORD,
    }).json()["user_id"] == user_id


def test_password_change_and_directory_mutation_permission(database, monkeypatch):
    initial, changed, reset = "configured-user-password", "my-new-password", "manager-new-password"
    monkeypatch.setenv("DEFAULT_USER_PASSWORD", initial)
    app = create_app(Settings.from_env())
    app.state.db = database
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        update_role(db, "workspace", "developer", {"identity.manage", "agents.read"})
        create_user(db, "workspace", "admin", "Admin", PASSWORD, "admin")
        create_user(db, "workspace", "operator", "Operator", PASSWORD, "developer")
        update_role(db, "workspace", "viewer", {"agents.read"})
        db.commit()

    def login(http, username, password):
        return http.post("/api/v1/auth/login", json={
            "tenant_id": "workspace", "username": username, "password": password,
        })

    admin, operator, member, second = (TestClient(app) for _ in range(4))
    assert login(admin, "admin", PASSWORD).status_code == 200
    assert login(operator, "operator", PASSWORD).status_code == 200
    created = operator.post(API, json={"username": "new", "display_name": "New", "role": "viewer"})
    assert created.status_code == 201, created.text
    endpoint = f"{API}/{created.json()['id']}"
    assert not created.json()["can_edit"] and not created.json()["can_delete"]
    assert operator.patch(endpoint, json={"display_name": "Denied"}).status_code == 403
    assert operator.patch(endpoint, json={"enabled": False}).status_code == 403
    assert operator.delete(endpoint).status_code == 403
    assert operator.put(endpoint + "/password", json={"new_password": reset}).status_code == 403
    assert login(member, "new", initial).status_code == 200
    assert login(second, "new", initial).status_code == 200

    password_path = "/api/v1/auth/password"
    assert member.put(password_path, json={"current_password": "wrong", "new_password": changed},
                      headers={"Origin": "http://evil.test"}).status_code == 403
    assert member.put(password_path, json={"current_password": "wrong", "new_password": changed}).status_code == 400
    assert member.put(password_path, json={"current_password": initial, "new_password": changed}).status_code == 204
    assert member.get("/api/v1/auth/me").status_code == 200
    assert second.get("/api/v1/auth/me").status_code == 401
    assert login(TestClient(app), "new", initial).status_code == 401
    assert login(second, "new", changed).status_code == 200

    roles_path = "/api/v1/governance/roles"
    permission = "identity.update_user_status"
    catalog = admin.get(roles_path + "/permissions").json()["items"]
    assert next(item for item in catalog if item["id"] == permission)["can_grant"]
    developer = next(item for item in admin.get(roles_path).json()["items"] if item["slug"] == "developer")
    updated = admin.patch(roles_path + "/developer", headers={"If-Match": developer["version"]},
                          json={"permissions": [*developer["permissions"], permission]})
    assert updated.status_code == 200, updated.text
    controls = next(item for item in operator.get(API).json()["items"] if item["username"] == "new")
    assert controls["can_edit"] and controls["can_delete"]
    admin_id = admin.get("/api/v1/auth/me").json()["user_id"]
    assert operator.put(f"{API}/{admin_id}/password", json={"new_password": reset}).status_code == 403
    assert operator.put(endpoint + "/password", json={"new_password": reset}).status_code == 204
    assert member.get("/api/v1/auth/me").status_code == 401
    assert second.get("/api/v1/auth/me").status_code == 401
    assert login(TestClient(app), "new", changed).status_code == 401
    assert login(member, "new", reset).status_code == 200
