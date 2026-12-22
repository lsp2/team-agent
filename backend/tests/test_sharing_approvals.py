from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app.agents_domain import router as agents
from app.expert_teams import Team, router as teams
from app.identity import Principal, get_principal
from app.identity.models import Department, User
from app.identity.service import DEFAULT_PERMISSIONS, create_tenant
from app.knowledge import router as knowledge
from app.platform_domain import PlatformRecord
from app.sharing import router as approvals
from app.skills_domain import router as skills
from app.skills_domain.models import SkillRecord
from test_identity import database  # noqa: F401


def headers(user):
    return {"x-user": user}


@pytest.fixture
def client(database):
    PlatformRecord.__table__.create(database.engine, checkfirst=True)
    app = FastAPI()
    factory = sessionmaker(database.engine, expire_on_commit=False)
    with factory.begin() as db:
        create_tenant(db, "tenant", "Sharing test")
        department_id = db.scalar(select(Department.id).where(Department.tenant_id == "tenant"))
        db.add(User(id="peer", tenant_id="tenant", role="developer", username="peer", display_name="Peer",
                    password_hash="fixture-only", department_id=department_id))
    app.state.db = SimpleNamespace(available=True, session=factory)
    for router in (agents, teams, knowledge, approvals, skills):
        app.include_router(router)

    def actor(request: Request):
        user = request.headers.get("x-user", "developer")
        tenant = "other" if user == "external" else "tenant"
        role = "admin" if user == "external" else "developer" if user == "peer" else user
        return Principal(tenant, user, frozenset(DEFAULT_PERMISSIONS[role]), role, user, user)

    app.dependency_overrides[get_principal] = actor
    with TestClient(app) as api:
        yield api, factory


def latest(api, target):
    return next(row for row in api.get("/approvals?status=pending", headers=headers("admin")).json()["items"]
                if row["target_id"] == target)


def decide(api, approval, status="approved", user="admin"):
    return api.patch("/approvals/" + approval["id"], headers=headers(user),
                     json={"status": status, "version": approval["version"], "note": "审核备注"})


def create_agent(api, visibility="team", **values):
    response = api.post("/agents", json={"name": "Shared", "visibility": visibility, "status": "published", **values})
    assert response.status_code == 201, response.text
    return response.json()


def test_pending_submission_is_locked_and_only_reviewer_can_publish(client):
    api, _ = client
    row = create_agent(api)
    path = "/agents/" + row["id"]
    original = latest(api, row["id"])
    assert row["status"] == "pending"
    filtered = api.get("/approvals", params={"kind": "agent", "action": "publish"}, headers=headers("admin")).json()
    assert [item["id"] for item in filtered["items"]] == [original["id"]]
    assert api.get("/approvals", params={"kind": "team"}, headers=headers("admin")).json()["items"] == []
    assert api.get("/approvals", params={"action": "delete"}, headers=headers("admin")).json()["items"] == []
    assert api.get("/agents", headers=headers("viewer")).json()["items"] == []
    assert api.get(path, headers=headers("peer")).status_code == 404
    assert api.get("/approvals", headers=headers("peer")).json()["items"] == []
    assert decide(api, original, user="developer").status_code == 403
    assert decide(api, original, user="external").status_code == 404
    assert row["withdraw_approval_id"] == original["id"]
    assert not row["can_edit"]
    assert api.put(path, json={"version": row["version"], "name": "Updated"}).status_code == 409
    assert decide(api, original, "rejected").status_code == 200
    failed = api.get(path).json()
    assert failed["status"] == "rejected"
    assert api.put(path, json={"version": failed["version"], "name": "Revised"}).json()["status"] == "pending"
    assert decide(api, latest(api, row["id"])).status_code == 200
    assert api.get(path, headers=headers("viewer")).json()["status"] == "published"
    first = api.get("/approvals", params={"limit": 1}, headers=headers("admin")).json()
    assert len(first["items"]) == 1 and first["has_more"]
    second = api.get("/approvals", params={"limit": 1, "offset": 1}, headers=headers("admin")).json()
    assert second["items"][0]["id"] == original["id"] and not second["has_more"]
    all_rows = api.get("/approvals", params={"limit": 60}, headers=headers("admin")).json()
    assert len(all_rows["items"]) == 2 and not all_rows["has_more"]
    result = api.get(path, headers=headers("peer")).json()
    assert result["can_edit"] and result["can_delete"]
    assert not api.get(path, headers=headers("owner")).json()["can_edit"]


def test_template_use_publishes_personal_agents_and_requires_review_for_team_copies(client):
    api, _ = client
    personal = create_agent(api, "private_template")
    response = api.post("/agents/" + personal["id"] + "/publish-template", json={"version": personal["version"]})
    assert response.status_code == 201, response.text
    template = response.json()
    assert decide(api, latest(api, template["id"])).status_code == 200
    template = api.get("/agents/" + template["id"], headers=headers("viewer")).json()
    assert template["status"] is None
    result = api.post("/agents/" + template["id"] + "/instantiate", headers=headers("owner"),
                      json={"name": "Copied", "version": template["version"], "visibility": "private"})
    assert result.status_code == 201, result.text
    personal = result.json()
    assert personal["status"] == "published" and personal["visibility"] == "private"
    assert personal["pending_action"] is None
    assert api.get("/approvals", headers=headers("owner")).json()["items"] == []
    assert api.get("/agents/" + personal["id"], headers=headers("viewer")).status_code == 404

    team = api.post("/agents/" + template["id"] + "/instantiate",
                    json={"name": "Team copy", "version": template["version"], "visibility": "team"})
    assert team.status_code == 201, team.text
    assert team.json()["status"] == "pending"
    assert latest(api, team.json()["id"])["action"] == "publish"

    private = create_agent(api, "private")
    copy = api.post("/agents/" + private["id"] + "/share", json={"name": private["name"], "version": private["version"]})
    assert copy.status_code == 201, copy.text
    assert copy.json()["id"] != private["id"] and copy.json()["status"] == "pending"
    assert api.get("/agents/" + private["id"]).json()["visibility"] == "private"


def test_destructive_team_requests_apply_only_after_approval_and_protect_members(client):
    api, _ = client
    agent = create_agent(api)
    assert decide(api, latest(api, agent["id"])).status_code == 200
    path = "/agents/" + agent["id"]
    current = api.get(path).json()
    team = api.post("/expert-teams", json={"name": "Experts", "visibility": "tenant", "members": [current["id"]]})
    assert team.status_code == 201, team.text
    assert team.json()["status"] == "pending"
    team_id = team.json()["id"]
    assert decide(api, latest(api, team_id)).status_code == 200
    assert api.delete(path, params={"version": current["version"]}).status_code == 409

    team_path = "/expert-teams/" + team_id
    assert api.delete(team_path, params={"version": api.get(team_path).json()["version"]}).status_code == 202
    assert api.get(team_path, headers=headers("viewer")).status_code == 200
    assert decide(api, latest(api, team_id), "rejected").status_code == 200
    assert api.get(team_path, headers=headers("viewer")).status_code == 200
    assert api.delete(team_path, params={"version": api.get(team_path).json()["version"]}).status_code == 202
    assert decide(api, latest(api, team_id)).status_code == 200
    assert api.get(team_path).status_code == 404

    assert api.post(path + "/unshare", params={"version": current["version"]}).status_code in (404, 405)
    assert api.delete(path, params={"version": current["version"]}).status_code == 202
    assert api.get(path, headers=headers("viewer")).status_code == 200
    assert decide(api, latest(api, current["id"])).status_code == 200
    assert api.get(path).status_code == 404


def test_private_libraries_block_sharing_and_hub_deletion_preserves_the_personal_skill(client):
    api, factory = client
    with factory.begin() as db:
        db.add(SkillRecord(id="skill", tenant_id="tenant", owner_id="developer", name="Test skill",
                           description="", content="Test content", source="tenant", visibility="private"))
    library_id = api.post("/libraries", json={"name": "Private library"}).json()["id"]
    assert api.post("/agents", json={
        "name": "Denied", "visibility": "team", "capabilities": {"knowledge_bases": [library_id]},
    }).status_code == 422
    pending = create_agent(api, capabilities={"skills": ["skill"]})
    binding_path = "/skills/agents/" + pending["id"] + "/skill"
    assert api.put(binding_path, json={"enabled": True}).status_code == 409
    assert api.get("/skills?library=hub").json()["items"] == []
    assert decide(api, latest(api, pending["id"])).status_code == 200
    shared, = api.get("/skills?library=hub").json()["items"]
    assert shared["id"] != "skill"

    owner = create_agent(api, "private", capabilities={"skills": ["skill"]})
    other = api.post("/agents", headers=headers("peer"), json={
        "name": "Peer", "capabilities": {"skills": [shared["id"]]},
    }).json()
    assert api.delete("/skills/" + shared["id"]).status_code == 204
    assert api.get("/agents/" + owner["id"]).json()["capabilities"]["skills"] == ["skill"]
    for row, actor in ((pending, "developer"), (other, "peer")):
        assert api.get("/agents/" + row["id"], headers=headers(actor)).json()["capabilities"]["skills"] == []


def test_knowledge_unshare_keeps_team_access_until_admin_approves(client):
    api, _ = client
    created = api.post("/libraries", json={"name": "Team library", "visibility": "tenant"})
    assert created.status_code == 201, created.text
    id_ = created.json()["id"]
    path = "/libraries/" + id_
    assert api.post(path + "/unshare").status_code == 202
    assert api.get(path, headers=headers("viewer")).status_code == 200
    withdrawal = api.get(path).json()["withdraw_approval_id"]
    assert api.post("/approvals/" + withdrawal + "/withdraw").status_code == 204
    assert api.get(path, headers=headers("viewer")).status_code == 200
    assert api.get(path).json()["visibility"] == "tenant"
    assert api.post(path + "/unshare").status_code == 202
    assert decide(api, latest(api, id_)).status_code == 200
    assert api.get(path, headers=headers("viewer")).status_code == 404
    assert api.get(path).json()["visibility"] == "private"


def test_concurrent_decisions_apply_only_once(client):
    api, _ = client
    agent = create_agent(api)
    approval = latest(api, agent["id"])
    with ThreadPoolExecutor(max_workers=2) as pool:
        approved = pool.submit(decide, api, approval, "approved")
        rejected = pool.submit(decide, api, approval, "rejected")
        assert sorted([approved.result().status_code, rejected.result().status_code]) == [200, 409]
    recorded = api.get("/approvals/" + approval["id"], headers=headers("admin")).json()
    resulting = api.get("/agents/" + agent["id"]).json()["status"]
    assert resulting == ("published" if recorded["status"] == "approved" else "rejected")


def test_personal_template_and_team_template_copy_use_separate_permissions(client):
    api, _ = client
    created = api.post("/agents", headers=headers("owner"), json={"name": "My template", "visibility": "private_template"})
    assert created.status_code == 201, created.text
    personal = created.json()
    path = "/agents/" + personal["id"]
    assert api.get(path, headers=headers("peer")).status_code == 404
    assert api.post(path + "/publish-template", headers=headers("owner"),
                    json={"version": personal["version"], "direct": True}).status_code == 403
    application = api.post(path + "/publish-template", headers=headers("owner"),
                           json={"version": personal["version"]})
    assert application.status_code == 201
    assert application.json()["status"] == "pending"

    agent = create_agent(api, "private")
    copy = api.post("/agents/" + agent["id"] + "/save-template", json={"version": agent["version"]})
    assert copy.status_code == 201, copy.text
    template = copy.json()
    assert template["visibility"] == "private_template"
    publish = "/agents/" + template["id"] + "/publish-template"
    assert api.post(publish, json={"version": template["version"], "direct": True}).status_code == 403
    result = api.post(publish, json={"version": template["version"]})
    assert result.status_code == 201, result.text
    team = result.json()
    assert team["id"] != template["id"] and team["status"] == "pending"
    team_path = "/agents/" + team["id"]
    assert api.get(team_path, headers=headers("viewer")).status_code == 404
    assert decide(api, latest(api, team["id"])).status_code == 200
    assert api.get(team_path, headers=headers("viewer")).status_code == 200
    assert api.get("/agents/" + template["id"]).json()["visibility"] == "private_template"

    admin_template = api.post("/agents", headers=headers("admin"), json={"name": "Admin template", "visibility": "private_template"}).json()
    published = api.post("/agents/" + admin_template["id"] + "/publish-template", headers=headers("admin"),
                         json={"version": admin_template["version"], "direct": True})
    assert published.status_code == 201, published.text
    assert api.get("/agents/" + published.json()["id"], headers=headers("viewer")).status_code == 200


def test_expert_team_share_creates_a_new_pending_record(client):
    api, factory = client
    expert = create_agent(api)
    assert decide(api, latest(api, expert["id"])).status_code == 200
    definition = {"name": "Expert group", "members": [expert["id"]], "visibility": "private"}
    original = api.post("/expert-teams", json={**definition, "category": "legacy", "badge": "legacy"}).json()
    assert "category" not in original and "badge" not in original
    with factory.begin() as db:
        legacy = db.get(Team, original["id"])
        legacy.definition = {**legacy.definition, "category": "legacy", "badge": "legacy"}
    path = "/expert-teams/" + original["id"]
    detail = api.get(path).json()
    assert "category" not in detail and "badge" not in detail
    listed = api.get("/expert-teams?limit=12").json()
    assert "categories" not in listed and listed["total"] == 1
    response = api.post(path + "/share", json={**definition, "version": original["version"]})
    assert response.status_code == 201, response.text
    shared = response.json()
    shared_path = "/expert-teams/" + shared["id"]
    assert shared["id"] != original["id"] and shared["status"] == "pending"
    assert api.get(shared_path, headers=headers("viewer")).status_code == 404
    assert decide(api, latest(api, shared["id"])).status_code == 200
    published = api.get(shared_path, headers=headers("viewer")).json()
    assert published["status"] == "published"
    assert api.post(shared_path + "/unshare", params={"version": published["version"]}).status_code in (404, 405)
    assert api.delete(shared_path, params={"version": published["version"]}).status_code == 202
    assert decide(api, latest(api, shared["id"])).status_code == 200
    assert api.get(shared_path).status_code == 404
    assert api.get(path).json()["visibility"] == "private"

def test_delete_explains_visible_expert_team_references_without_revealing_personal_ones(client):
    api, _ = client
    agent = create_agent(api)
    assert decide(api, latest(api, agent["id"])).status_code == 200
    path = "/agents/" + agent["id"]
    version = api.get(path).json()["version"]
    team = api.post("/expert-teams", headers=headers("peer"), json={
        "name": "Peer personal team", "visibility": "private", "members": [agent["id"]],
    })
    assert team.status_code == 201, team.text
    assert api.get("/expert-teams", headers=headers("peer")).json()["items"][0]["creator_username"] == "peer"

    hidden = api.delete(path, params={"version": version})
    assert hidden.status_code == 409
    assert "Peer personal team" not in hidden.json()["detail"]
    visible = api.delete(path, headers=headers("peer"), params={"version": version})
    assert visible.status_code == 409
    assert "Peer personal team" in visible.json()["detail"]
    assert "移除此成员" in visible.json()["detail"]
    assert "创建者：peer" in visible.json()["detail"]
    diagnostic = api.delete(path, headers=headers("admin"), params={"version": version})
    assert diagnostic.status_code == 409
    assert "Peer personal team" in diagnostic.json()["detail"]
    assert "创建者：peer" in diagnostic.json()["detail"]
    assert api.get("/expert-teams/" + team.json()["id"], headers=headers("admin")).status_code == 404


def test_withdraw_pending_publication_and_destructive_request(client):
    api, _ = client
    pending = create_agent(api)
    publication = latest(api, pending["id"])
    withdraw = "/approvals/" + publication["id"] + "/withdraw"
    assert api.post(withdraw, headers=headers("peer")).status_code == 403
    assert api.post(withdraw).status_code == 204
    assert api.get("/agents/" + pending["id"]).status_code == 404
    assert decide(api, publication).status_code == 409

    agent = create_agent(api)
    assert decide(api, latest(api, agent["id"])).status_code == 200
    path = "/agents/" + agent["id"]
    current = api.get(path).json()
    assert api.delete(path, params={"version": current["version"]}).status_code == 202
    deletion = latest(api, agent["id"])
    pending = api.get(path).json()
    assert pending["withdraw_approval_id"] == deletion["id"]
    assert not pending["can_edit"]
    assert api.get(path, headers=headers("peer")).json()["withdraw_approval_id"] is None
    assert api.post("/approvals/" + deletion["id"] + "/withdraw").status_code == 204
    assert api.get(path).json()["status"] == "published"
    assert decide(api, deletion).status_code == 409


    expert_team = api.post("/expert-teams", json={
        "name": "Pending team", "visibility": "tenant", "members": [agent["id"]],
    })
    assert expert_team.status_code == 201, expert_team.text
    team = expert_team.json()
    team_path = "/expert-teams/" + team["id"]
    assert not api.get(team_path).json()["can_edit"]
    assert api.post("/approvals/" + team["withdraw_approval_id"] + "/withdraw").status_code == 204
    assert api.get(team_path).status_code == 404
    assert api.get(path).json()["status"] == "published"

def test_direct_team_creation_authorizes_agents_and_expert_teams_independently(client):
    api, _ = client
    payload = {"name": "Team agent", "visibility": "team", "direct": True}
    assert api.post("/agents", json=payload).status_code == 403
    agent = api.post("/agents", json=payload, headers=headers("admin"))
    assert agent.status_code == 201, agent.text
    agent = agent.json()
    assert agent["status"] == "published" and agent["pending_action"] is None
    assert api.get("/agents/" + agent["id"], headers=headers("viewer")).status_code == 200

    payload = {"name": "Team experts", "visibility": "tenant", "direct": True, "members": [agent["id"]]}
    assert api.post("/expert-teams", json=payload).status_code == 403
    team = api.post("/expert-teams", json=payload, headers=headers("admin"))
    assert team.status_code == 201, team.text
    assert team.json()["status"] == "published" and team.json()["pending_action"] is None
    assert api.get("/expert-teams/" + team.json()["id"], headers=headers("viewer")).status_code == 200
    assert api.get("/approvals", headers=headers("admin")).json()["items"] == []


def test_direct_deletion_is_independently_grantable_and_keeps_reference_protection(client):
    from dataclasses import replace

    api, _ = client
    agent = create_agent(api)
    assert decide(api, latest(api, agent["id"])).status_code == 200
    team = api.post("/expert-teams", json={"name": "Experts", "visibility": "tenant", "members": [agent["id"]]}).json()
    assert decide(api, latest(api, team["id"])).status_code == 200
    paths = ("/agents/" + agent["id"], "/expert-teams/" + team["id"])
    versions = [api.get(path).json()["version"] for path in paths]
    assert all(api.get(path).json()["delete_mode"] == "approval" for path in paths)
    assert all(api.get(path, headers=headers("admin")).json()["delete_mode"] == "direct" for path in paths)
    assert api.delete(paths[0], params={"version": versions[0]}, headers=headers("admin")).status_code == 409

    base_actor = api.app.dependency_overrides[get_principal]

    def with_direct_team_delete(request: Request):
        actor = base_actor(request)
        if actor.user_id != "owner":
            return actor
        return replace(actor, permissions=actor.permissions | {"teams.delete_team_direct"})

    api.app.dependency_overrides[get_principal] = with_direct_team_delete
    assert api.get(paths[0], headers=headers("owner")).json()["delete_mode"] == "approval"
    assert api.get(paths[1], headers=headers("owner")).json()["delete_mode"] == "direct"
    assert api.delete(paths[1], params={"version": versions[1], "expected_mode": "approval"},
                      headers=headers("owner")).status_code == 409
    assert api.delete(paths[1], params={"version": versions[1], "expected_mode": "direct"},
                      headers=headers("owner")).status_code == 204
    assert api.delete(paths[0], params={"version": versions[0]}, headers=headers("admin")).status_code == 204
    assert api.get("/approvals?status=pending", headers=headers("admin")).json()["items"] == []


def test_direct_template_and_shared_library_deletion_keeps_resource_scope(client):
    from dataclasses import replace

    api, _ = client
    personal = create_agent(api, "private_template")
    template = api.post("/agents/" + personal["id"] + "/publish-template",
                        json={"version": personal["version"]}).json()
    assert decide(api, latest(api, template["id"])).status_code == 200
    template_path = "/agents/" + template["id"]
    item = api.get(template_path, headers=headers("admin")).json()
    assert item["delete_mode"] == "direct"
    params = {"version": item["version"], "expected_mode": "direct"}
    assert api.delete(template_path, params=params, headers=headers("external")).status_code == 404
    assert api.delete(template_path, params=params, headers=headers("admin")).status_code == 204
    assert api.get("/agents/" + personal["id"]).status_code == 200

    library = api.post("/libraries", json={"name": "Shared library", "visibility": "tenant"}).json()
    path = "/libraries/" + library["id"]
    assert library["delete_mode"] == "approval"
    assert api.delete(path, headers=headers("admin")).status_code == 403

    base_actor = api.app.dependency_overrides[get_principal]

    def manager(request: Request):
        actor = base_actor(request)
        return replace(actor, permissions=actor.permissions | {"knowledge.delete_team_direct"}) if actor.user_id == "developer" else actor

    api.app.dependency_overrides[get_principal] = manager
    assert api.get("/libraries").json()["items"][0]["delete_mode"] == "direct"
    assert api.delete(path, params={"expected_mode": "direct"}).status_code == 204
    assert api.get("/libraries").json()["items"] == []
    assert api.get("/approvals?status=pending", headers=headers("admin")).json()["items"] == []


def test_agent_source_tabs_filter_drafts_and_publication_states(client):
    api, _ = client
    private_agent = create_agent(api, "private")
    private_draft = create_agent(api, "private_template")
    team_agent = create_agent(api)
    assert decide(api, latest(api, team_agent["id"])).status_code == 200
    pending = api.post("/agents/" + private_draft["id"] + "/publish-template",
                       json={"version": private_draft["version"]})
    assert pending.status_code == 201, pending.text
    team_draft = pending.json()

    def filtered(source, status=None):
        params = {"source": source, "limit": 12, "offset": 0}
        if status:
            params["status"] = status
        response = api.get("/agents", params=params)
        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload["total"] == len(payload["items"])
        return {item["id"] for item in payload["items"]}

    assert filtered("private") == {private_agent["id"], private_draft["id"]}
    assert filtered("private", "draft") == {private_draft["id"]}
    assert filtered("private", "published") == {private_agent["id"]}
    assert filtered("team", "pending") == {team_draft["id"]}
    assert filtered("team", "draft") == set()
    assert decide(api, latest(api, team_draft["id"])).status_code == 200
    assert filtered("team") == {team_agent["id"], team_draft["id"]}
    assert filtered("team", "draft") == {team_draft["id"]}
    assert filtered("team", "published") == {team_agent["id"]}
    current = api.get("/agents/" + team_draft["id"]).json()
    deleted = api.delete("/agents/" + team_draft["id"], params={"version": current["version"]})
    assert deleted.status_code == 202, deleted.text
    assert filtered("team", "draft") == set()
    assert filtered("team", "pending_delete") == {team_draft["id"]}
