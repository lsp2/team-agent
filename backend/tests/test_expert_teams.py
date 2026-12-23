import os
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.agents_domain import AgentRecord, router as agents
from app.expert_teams import Team, router as teams
from app.identity import Principal, get_principal
from app.identity.models import Role, Tenant, User

from app.platform_domain import PlatformRecord
from app.sharing import Approval, router as approvals
from app.sharing_permissions import REVIEW_PERMISSION, TEAM_PERMISSIONS
from app.skills_domain.models import SkillBinding, SkillRecord

AGENTS = "/api/v1/agents"
TEAMS = "/api/v1/expert-teams"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENT_SECRET_KEY", "test-key-expert-teams")
    engine = create_engine(os.getenv("AGENTS_TEST_DATABASE_URL") or f"sqlite:///{tmp_path / 'teams.db'}")
    AgentRecord.__table__.create(engine, checkfirst=True)
    PlatformRecord.__table__.create(engine, checkfirst=True)
    Team.__table__.create(engine, checkfirst=True)
    Approval.__table__.create(engine, checkfirst=True)
    SkillRecord.__table__.create(engine, checkfirst=True)
    SkillBinding.__table__.create(engine, checkfirst=True)
    User.metadata.create_all(engine, tables=[Tenant.__table__, Role.__table__, User.__table__])
    session = sessionmaker(engine, expire_on_commit=False)
    tenant = uuid4().hex
    tenants = {"a": tenant, "b": tenant, "other": uuid4().hex}
    actors = {name: uuid4().hex for name in tenants}
    permissions = {"a": {"agents.read", "agents.write", REVIEW_PERMISSION} | TEAM_PERMISSIONS.keys(), "b": {"agents.read", "agents.write"},
                   "other": {"agents.read"}}
    app = FastAPI()
    app.state.db = SimpleNamespace(available=True, session=session)

    def principal(request: Request):
        user = request.headers.get("x-test-user", "a")
        return Principal(role="admin" if user == "a" else "developer", display_name=user, session_id=user,
                         tenant_id=tenants[user], user_id=actors[user],
                         permissions=frozenset(permissions[user]))

    app.dependency_overrides[get_principal] = principal
    app.include_router(agents, prefix="/api/v1")
    app.include_router(teams, prefix="/api/v1")
    app.include_router(approvals, prefix="/api/v1")
    try:
        with TestClient(app) as api:
            yield api, session
    finally:
        with session.begin() as conn:
            conn.query(Team).filter(Team.tenant_id.in_(tenants.values())).delete()
            conn.query(AgentRecord).filter(AgentRecord.tenant_id.in_(tenants.values())).delete()
        engine.dispose()


def approve(api, target_id):
    root = "/api/v1/approvals"
    approval = next(row for row in api.get(root).json()["items"] if row["target_id"] == target_id)
    result = api.patch(root + "/" + approval["id"], json={"version": approval["version"], "status": "approved"})
    assert result.status_code == 200, result.text


def published(api, name, *, visibility="team", status="published", headers=None):
    if status == "draft":
        visibility = "private"
    response = api.post(AGENTS, json={"name": name, "visibility": visibility, "status": status}, headers=headers)
    assert response.status_code == 201, response.text
    row = response.json()
    if row["status"] == "pending":
        approve(api, row["id"])
        row = api.get(f"{AGENTS}/{row['id']}").json()
    return row


def team_payload(name, member_ids, **overrides):
    return {"name": name, "members": member_ids, **overrides}


def test_team_requires_permissions_and_is_tenant_scoped(client):
    api, _ = client
    member = published(api, "published member")
    created = api.post(TEAMS, json=team_payload("tenant team", [member["id"]]))
    assert created.status_code == 201, created.text
    team = created.json()

    assert api.get(TEAMS).json()["items"][0]["id"] == team["id"]
    assert api.get(f"{TEAMS}/{team['id']}", headers={"x-test-user": "b"}).status_code == 404
    assert api.get(TEAMS, headers={"x-test-user": "other"}).json()["items"] == []
    assert api.post(TEAMS, json=team_payload("unauthorized", [member["id"]]),
                    headers={"x-test-user": "other"}).status_code == 403


def test_team_accepts_only_published_visible_members_and_valid_fields(client):
    api, _ = client
    private = published(api, "private", visibility="private")
    draft = published(api, "draft", status="draft")
    team_visible = published(api, "team")
    assert api.post(TEAMS, json=team_payload("shared with private", [private["id"], team_visible["id"]],
                                             visibility="tenant")).status_code == 422
    assert api.post(TEAMS, json=team_payload("draft member", [draft["id"]])).status_code == 422
    assert api.post(TEAMS, json=team_payload("duplicate", [team_visible["id"], team_visible["id"]])).status_code == 422
    legacy = api.post(TEAMS, json=team_payload("legacy concurrency", [team_visible["id"]], concurrency=0))
    assert legacy.status_code == 201 and "concurrency" not in legacy.json()
    assert api.post(TEAMS, json=team_payload("unknown field", [team_visible["id"]], ignored=True)).status_code == 422
    assert api.post(TEAMS, json=team_payload("no members", [])).status_code == 422


def test_agent_cannot_be_unpublished_or_deleted_while_referenced(client):
    api, _ = client
    member = published(api, "member")
    team = api.post(TEAMS, json=team_payload("referencing team", [member["id"]])).json()
    path = f"{AGENTS}/{member['id']}"
    assert api.put(path, json={"version": member["version"], "status": "draft"}).status_code == 409
    assert api.delete(path, params={"version": member["version"]}).status_code == 409
    assert api.delete(f"{TEAMS}/{team['id']}", params={"version": team["version"]}).status_code == 204
    assert api.delete(path, params={"version": member["version"]}).status_code == 204
    assert api.get(path).status_code == 404


def test_concurrent_team_edits_have_one_winner(client):
    api, _ = client
    member = published(api, "member")
    created = api.post(TEAMS, json=team_payload("initial", [member["id"]])).json()
    path = f"{TEAMS}/{created['id']}"

    def update(name):
        return api.put(path, json=team_payload(name, [member["id"]], version=created["version"]))

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(update, ["first", "second"]))
    assert sorted(response.status_code for response in responses) == [200, 409]
    winner = next(response.json() for response in responses if response.status_code == 200)
    assert api.get(path).json()["name"] == winner["name"]



def test_production_app_mounts_team_router():
    from app.main import create_app
    from app.settings import Settings

    app = create_app(Settings(database_url="sqlite://"))
    paths = {route.path for route in app.routes}
    assert "/api/v1/expert-teams" in paths
    assert "/api/v1/expert-teams/{team_id}" in paths



def test_shared_team_is_readable_but_requires_management_permissions(client):
    api, _ = client
    member = published(api, "shared member")
    created = api.post(TEAMS, json=team_payload("shared team", [member["id"]], visibility="tenant"))
    assert created.status_code == 201, created.text
    team = created.json()
    path = f"{TEAMS}/{team['id']}"
    approve(api, team["id"])
    team = api.get(path).json()

    shared = api.get(path, headers={"x-test-user": "b"})
    assert shared.status_code == 200
    assert shared.json()["can_edit"] is False
    payload = team_payload("unauthorized edit", [member["id"]], visibility="tenant", version=team["version"])
    assert api.put(path, json=payload, headers={"x-test-user": "b"}).status_code == 403
    assert api.delete(path, params={"version": team["version"]}, headers={"x-test-user": "b"}).status_code == 403
    assert api.get(path, headers={"x-test-user": "other"}).status_code == 404
