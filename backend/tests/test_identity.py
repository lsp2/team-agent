from datetime import timedelta
from uuid import uuid4
import os

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, update
from sqlalchemy.orm import Session

from app.db import Base
from app.identity import Principal, create_tenant, create_user, require, router, update_role, update_user
from app.identity.http import COOKIE
from app.identity.models import LoginSession, User
from app.identity.service import now, seed_initial_admin, verify_password


class SessionDatabase:
    available = True

    def __init__(self, engine):
        self.engine = engine

    def session(self):
        return Session(self.engine)


@pytest.fixture
def database(tmp_path):
    url = os.getenv("IDENTITY_TEST_POSTGRES_URL")
    if url:
        admin = create_engine(url)
        schema = "identity_test_" + uuid4().hex
        with admin.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
        engine = create_engine(url, connect_args={"options": f"-c search_path={schema}"})
    else:
        engine = create_engine("sqlite:///" + str(tmp_path / "identity.db"))

    try:
        Base.metadata.create_all(engine)
        yield SessionDatabase(engine)
    finally:
        engine.dispose()
        if url:
            with admin.begin() as connection:
                connection.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
            admin.dispose()


def client(database):
    app = FastAPI()
    app.state.db = database
    app.include_router(router, prefix="/api/v1")

    @app.get("/api/v1/protected")
    def protected(principal: Principal = Depends(require("agents.read"))):
        return {"tenant": principal.tenant_id, "user": principal.user_id}

    @app.get("/api/v1/connection-count")
    def connection_count(principal: Principal = Depends(require())):
        return database.engine.pool.checkedout()

    return TestClient(app, base_url="https://example.test")


@pytest.fixture
def accounts(database):
    with database.session() as db:
        create_tenant(db, "workspace", "Workspace")
        create_tenant(db, "other", "Other")
        user = create_user(db, "workspace", "rachel@example.test", "Rachel", "test-only-password", "developer")
        create_user(db, "other", "rachel@example.test", "Other Rachel", "other-test-only-password", "viewer")
        db.commit()
        return user.id


def log_in(http, tenant="workspace", password="test-only-password"):
    return http.post("/api/v1/auth/login", json={
        "tenant_id": tenant,
        "username": "rachel@example.test",
        "password": password,
    })


def test_tenant_binding_and_logout(database, accounts):
    http = client(database)
    assert http.get("/api/v1/protected").status_code == 401
    assert log_in(http, "other").status_code == 401
    login = log_in(http)
    assert login.status_code == 200
    assert "HttpOnly" in login.headers["set-cookie"]
    assert "Secure" in login.headers["set-cookie"]
    assert login.json()["tenant_id"] == "workspace"
    assert http.get("/api/v1/protected", headers={"X-Tenant-Id": "other"}).json() == {
        "tenant": "workspace", "user": accounts,
    }
    second_worker = client(database)
    second_worker.cookies.update(http.cookies)
    assert second_worker.get("/api/v1/protected").status_code == 200
    assert http.post("/api/v1/auth/logout").status_code == 204
    assert second_worker.get("/api/v1/protected").status_code == 401


def test_live_permissions_and_disable_across_request_sessions(database, accounts):
    first_worker = client(database)
    second_worker = client(database)
    assert log_in(first_worker).status_code == 200
    second_worker.cookies.update(first_worker.cookies)
    assert first_worker.get("/api/v1/protected").status_code == 200

    with database.session() as change:
        update_role(change, "workspace", "developer", {"agents.write"})
        assert second_worker.get("/api/v1/protected").status_code == 200
        change.commit()
    assert second_worker.get("/api/v1/protected").status_code == 403
    assert first_worker.get("/api/v1/auth/me").json()["permissions"] == ["agents.write"]

    other_worker = client(database)
    assert log_in(other_worker, "other", "other-test-only-password").status_code == 200
    assert other_worker.get("/api/v1/protected").json()["tenant"] == "other"

    with database.session() as change:
        update_user(change, "workspace", accounts, role="viewer")
        change.commit()
    assert second_worker.get("/api/v1/protected").status_code == 200

    with database.session() as change:
        update_user(change, "workspace", accounts, enabled=False)
        change.commit()
    assert second_worker.get("/api/v1/protected").status_code == 401
    assert log_in(first_worker).status_code == 401

    with database.session() as change:
        update_user(change, "workspace", accounts, enabled=True)
        change.commit()
    assert second_worker.get("/api/v1/protected").status_code == 401



def test_cookie_origin_and_session_expiry(database, accounts):
    http = client(database)
    assert log_in(http).status_code == 200
    token = http.cookies.get(COOKIE)
    assert token
    assert http.post("/api/v1/auth/logout", headers={
        "Origin": "https://sibling.example.test",
    }).status_code == 403

    bearer_client = client(database)
    auth = {"Authorization": f"Bearer {token}"}
    assert bearer_client.get("/api/v1/protected", headers=auth).status_code == 200

    with database.session() as change:
        change.execute(update(LoginSession).values(expires_at=now() - timedelta(seconds=1)))
        change.commit()
    assert bearer_client.get("/api/v1/protected", headers=auth).status_code == 401
    assert http.get("/api/v1/auth/me").status_code == 401



def test_authentication_releases_connection_before_handler(database, accounts):
    http = client(database)
    assert log_in(http).status_code == 200
    assert http.get("/api/v1/connection-count").json() == 0


def test_seed_initial_admin_creates_tenant_once(database):
    with database.session() as db:
        seed_initial_admin(db, "seeded", "example-bootstrap-password")
        db.commit()

    with database.session() as db:
        seed_initial_admin(db, "seeded", "example-replacement-password")
        admins = db.scalars(select(User).where(User.tenant_id == "seeded")).all()
        assert len(admins) == 1
        assert (admins[0].username, admins[0].role, admins[0].enabled) == ("admin", "admin", True)
        assert verify_password("example-bootstrap-password", admins[0].password_hash)
