import os
from contextlib import contextmanager
from types import SimpleNamespace
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
from io import BytesIO

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.agents_domain.models import AgentRecord
from app.agents_domain.routes import router as agents
from app.identity import Principal, get_principal
from app.identity.models import AuditEvent, Role, Tenant, User
from app.skills_domain import router
from app.skills_domain.builtins import connector_skill_id
from app.skills_domain.models import SkillBinding, SkillFile, SkillRecord


from app.platform_domain import PlatformRecord
from app.sharing import Approval, router as approvals
from app.sharing_permissions import REVIEW_PERMISSION, TEAM_PERMISSIONS

PREFIX = "/api/v1/skills"
SKILL = "---\nname: Example Skill\ndescription: retained as text\n---\n# Example\nDo not execute.\n"


@pytest.fixture
def client(tmp_path):
    engine = create_engine(os.getenv("SKILLS_TEST_DATABASE_URL") or f"sqlite:///{tmp_path / 'skills.db'}")
    SkillRecord.__table__.create(engine, checkfirst=True)
    AgentRecord.__table__.create(engine, checkfirst=True)
    PlatformRecord.__table__.create(engine, checkfirst=True)
    User.metadata.create_all(engine, tables=[Tenant.__table__, Role.__table__, User.__table__])
    SkillFile.__table__.create(engine, checkfirst=True)
    SkillBinding.__table__.create(engine, checkfirst=True)
    Approval.__table__.create(engine, checkfirst=True)
    AuditEvent.__table__.create(engine, checkfirst=True)
    session_factory = sessionmaker(engine, expire_on_commit=False)

    @contextmanager
    def session():
        with session_factory() as value:
            yield value

    tenants = {"a": "tenant-a", "b": "tenant-a", "outsider": "tenant-b"}
    actors = {name: uuid4().hex for name in tenants}
    app = FastAPI()
    app.state.db = SimpleNamespace(available=True, session=session)
    app.state.config = SimpleNamespace(skills_hub_url="https://hub.example/service", skills_url_allowlist="https://skills.example")
    app.state.skills_client = httpx.AsyncClient(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, text=SKILL, headers={"content-type": "text/markdown"})
    ))

    def principal(request: Request):
        user = request.headers.get("x-test-user", "a")
        actor = Principal(
            role="developer", display_name=user, session_id=user,
            tenant_id=tenants[user], user_id=actors[user],
            permissions=frozenset({"agents.read", "agents.write", REVIEW_PERMISSION} | TEAM_PERMISSIONS.keys() |
                                  ({"skills.manage"} if request.headers.get("x-skill-manager") else set())),
        )

        request.state.principal = actor
        return actor

    app.dependency_overrides[get_principal] = principal
    app.include_router(router, prefix="/api/v1")
    app.include_router(agents, prefix="/api/v1")
    app.include_router(approvals, prefix="/api/v1")
    try:
        with TestClient(app) as api:
            yield api, session_factory, actors
    finally:
        import asyncio
        asyncio.run(app.state.skills_client.aclose())
        engine.dispose()


def test_url_import_restricts_origin_and_never_follows_redirect(client):
    api, _, _ = client
    blocked = api.post(PREFIX + "/import/url", json={"url": "https://127.0.0.1/private"})
    assert blocked.status_code == 400

    redirect_client = httpx.AsyncClient(transport=httpx.MockTransport(
        lambda request: httpx.Response(302, headers={"location": "http://127.0.0.1/secret"})
    ))
    api.app.state.skills_client = redirect_client
    redirected = api.post(PREFIX + "/import/url", json={"url": "https://skills.example/skill/SKILL.md"})
    assert redirected.status_code == 400
    import asyncio
    asyncio.run(redirect_client.aclose())


def test_url_import_stores_text_and_is_tenant_scoped(client):
    api, session_factory, _ = client
    imported = api.post(PREFIX + "/import/url", json={"url": "https://skills.example/example/SKILL.md"})
    assert imported.status_code == 201, imported.text
    skill = imported.json()
    assert skill["name"] == "Example Skill"
    assert skill["content"] == SKILL
    assert api.get(PREFIX).json()["items"][0]["id"] == skill["id"]
    assert api.get(PREFIX, headers={"x-test-user": "outsider"}).json()["items"] == []
    with session_factory() as db:
        assert db.get(SkillRecord, skill["id"]).content == SKILL


def make_zip(entries):
    buffer = BytesIO()
    with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:
        for name, content in entries:
            archive.writestr(name, content)
    return buffer.getvalue()


def test_zip_import_reads_only_root_skill_file(client):
    api, _, _ = client
    archive = make_zip([("SKILL.md", SKILL), ("notes.txt", "ignored")])
    response = api.post(PREFIX + "/import/zip?filename=bundle.zip", content=archive,
                        headers={"content-type": "application/zip"})
    assert response.status_code == 201, response.text
    assert response.json()["content"] == SKILL


@pytest.mark.parametrize("name", ["../SKILL.md", "/SKILL.md"])
def test_zip_import_rejects_traversal(client, name):
    api, _, _ = client
    response = api.post(PREFIX + "/import/zip?filename=upload.zip",
                        content=make_zip([(name, SKILL)]), headers={"content-type": "application/zip"})
    assert response.status_code == 400


def test_zip_import_requires_root_skill_file(client):
    api, _, _ = client
    response = api.post(PREFIX + "/import/zip?filename=upload.zip",
                        content=make_zip([("bundle/SKILL.md", SKILL), ("bundle/readme.txt", "ignored")]),
                        headers={"content-type": "application/zip"})
    assert response.status_code == 400, response.text
    assert "根目录" in response.json()["detail"]


def test_zip_import_rejects_symlink(client):
    api, _, _ = client
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        entry = ZipInfo("bundle/SKILL.md")
        entry.external_attr = (0o120777 << 16)
        archive.writestr(entry, "elsewhere")
    response = api.post(PREFIX + "/import/zip?filename=upload.zip", content=buffer.getvalue(),
                        headers={"content-type": "application/zip"})
    assert response.status_code == 400


def test_hub_search_and_import_use_configured_hub_only(client):
    api, _, _ = client
    requests = []
    def handle(request):
        requests.append(request)
        if request.url.path.endswith("/search"):
            return httpx.Response(200, json={"items": [{"id": "skill-1", "name": "Hub Skill", "description": "text", "url": "https://evil.example/"}]})
        return httpx.Response(200, json={"name": "Hub Skill", "content": SKILL})
    api.app.state.skills_client = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    results = api.get(PREFIX + "/hub/search", params={"q": "hub"})
    assert results.status_code == 200
    assert results.json()["items"] == [{"id": "skill-1", "name": "Hub Skill", "description": "text"}]
    imported = api.post(PREFIX + "/hub/import", json={"id": "skill-1"})
    assert imported.status_code == 201, imported.text
    assert imported.json()["content"] == SKILL
    assert all(request.url.host == "hub.example" for request in requests)
    assert all(request.url.path.startswith("/service/api/v1/skills/") for request in requests)
    assert all("authorization" not in request.headers for request in requests)
    import asyncio
    asyncio.run(api.app.state.skills_client.aclose())


def test_publish_and_agent_binding_are_tenant_scoped_and_update_agent_capabilities(client):
    api, session_factory, actors = client
    imported = api.post(PREFIX + "/import/url", json={"url": "https://skills.example/example/SKILL.md"}).json()
    shared = api.post(PREFIX + f"/{imported['id']}/publish?shared=true")
    assert shared.status_code == 200
    assert shared.json()["id"] != imported["id"]
    assert api.get(PREFIX, headers={"x-test-user": "b"}).json()["items"][0]["id"] == shared.json()["id"]
    agent_id = uuid4().hex
    with session_factory() as db:
        db.add(AgentRecord(id=agent_id, tenant_id="tenant-a", owner_id=actors["a"], name="Agent",
            description="", visibility="private", runtime="agent", tags=[], status="draft", version=1,
            model={}, model_secret=None, capabilities={"skills": []}, profiles={}))
        db.commit()
    enabled = api.put(PREFIX + f"/agents/{agent_id}/{imported['id']}", json={"enabled": True})
    assert enabled.status_code == 200, enabled.text
    assert api.get(PREFIX + "/agents?filter=enabled").json()["items"][0]["enabled_bindings"] == 1
    bound_skill, = api.get(PREFIX + f"/agents/{agent_id}").json()["items"]
    assert bound_skill["id"] == imported["id"] and bound_skill["enabled"] is True
    assert bound_skill["source"] == "personal" and not bound_skill["is_builtin"]
    with session_factory() as db:
        assert imported["id"] in db.get(AgentRecord, agent_id).capabilities["skills"]
    disabled = api.put(PREFIX + f"/agents/{agent_id}/{imported['id']}", json={"enabled": False})
    assert disabled.status_code == 200
    assert api.get(PREFIX + f"/{imported['id']}/agents").json() == {"items": [], "total": 0}
    assert api.get(PREFIX + f"/{imported['id']}").json()["bound_agents"] == 0
    assert api.get(PREFIX + f"/{imported['id']}/agents", headers={"x-test-user": "b"}).status_code == 404
    assert api.get(PREFIX + f"/agents/{agent_id}").json()["items"] == []
    assert api.get(PREFIX + "?filter=unused&library=personal").json()["items"] == []
    assert api.get(PREFIX + "?library=personal").json()["items"][0]["used"] is True
    assert api.put(PREFIX + f"/agents/{agent_id}/{imported['id']}", json={"enabled": False},
                   headers={"x-test-user": "b"}).status_code == 404


def test_delete_shared_skill_revokes_bindings_owned_by_other_members(client):
    api, session_factory, actors = client
    imported = api.post(PREFIX + "/import/url", json={"url": "https://skills.example/example/SKILL.md"}).json()
    shared = api.post(PREFIX + f"/{imported['id']}/publish").json()
    agent_id = uuid4().hex
    with session_factory() as db:
        db.add(AgentRecord(id=agent_id, tenant_id="tenant-a", owner_id=actors["b"], name="Member Agent",
            description="", visibility="private", runtime="agent", tags=[], status="draft", version=1,
            model={}, model_secret=None, capabilities={"skills": []}, profiles={}))
        db.commit()
    bound = api.put(PREFIX + f"/agents/{agent_id}/{shared['id']}", json={"enabled": True},
                    headers={"x-test-user": "b"})
    assert bound.status_code == 200, bound.text
    roster = PREFIX + f"/{shared['id']}/agents"
    assert api.get(roster).json() == {"items": [], "total": 0}
    assert api.get(PREFIX + "?library=hub").json()["items"][0]["bound_agents"] == 0
    assert api.get(roster, headers={"x-test-user": "b"}).json()["items"] == [
        {"id": agent_id, "name": "Member Agent", "description": "", "visibility": "private",
         "status": "draft", "creator_username": None,
         "creator": {"username": "", "display_name": "b", "role": "developer"}}]
    assert api.delete(PREFIX + f"/{shared['id']}", headers={"x-test-user": "b"}).status_code == 403
    assert api.delete(PREFIX + f"/{shared['id']}", headers={"x-test-user": "b", "x-skill-manager": "yes"}).status_code == 204
    assert api.get(PREFIX + f"/{imported['id']}").status_code == 200
    with session_factory() as db:
        binding = db.get(SkillBinding, ("tenant-a", agent_id, shared["id"]))
        agent = db.get(AgentRecord, agent_id)
        assert binding is None
        assert shared["id"] not in agent.capabilities["skills"]
    assert api.get(PREFIX, headers={"x-test-user": "b"}).json()["items"] == []


def test_url_import_rejects_query_credentials(client):
    api, _, _ = client
    response = api.post(PREFIX + "/import/url", json={"url": "https://skills.example/skill/SKILL.md?token=secret"})
    assert response.status_code == 400


def test_agent_editor_and_template_copy_update_skill_groups(client):
    api, _, _ = client
    skill = api.post(PREFIX + "/import/url", json={"url": "https://skills.example/SKILL.md"}).json()
    skill_id = skill["id"]
    endpoint = "/api/v1/agents"
    created = api.post(endpoint, json={
        "name": "模板", "visibility": "template", "capabilities": {"skills": [skill_id]},
    })
    assert created.status_code == 201, created.text
    template = created.json()
    copied = api.post(endpoint + "/" + template["id"] + "/instantiate", json={
        "version": template["version"], "name": "从模板创建",
    })
    assert copied.status_code == 201, copied.text
    agent = copied.json()
    group = PREFIX + "/agents/" + agent["id"]
    assert api.get(group).json()["items"][0]["id"] == skill_id
    counts = {item["id"]: item["enabled_bindings"] for item in api.get(PREFIX + "/agents?filter=enabled").json()["items"]}
    assert counts[agent["id"]] == counts[template["id"]] == 1
    roster = PREFIX + "/" + skill_id + "/agents?limit=1"
    first = api.get(roster).json()
    second = api.get(roster + "&offset=1").json()
    assert first["total"] == second["total"] == 2
    refs = {item["id"]: item for item in first["items"] + second["items"]}
    assert set(refs) == {agent["id"], template["id"]}
    assert refs[template["id"]]["status"] is None
    assert refs[agent["id"]]["status"] == "published"

    assert agent["status"] == "published" and agent["withdraw_approval_id"] is None
    edited = api.put(endpoint + "/" + agent["id"], json={
        "version": agent["version"], "capabilities": {"skills": []},
    })
    assert edited.status_code == 200, edited.text
    assert api.get(group).json()["items"] == []
    assert all(item["id"] != agent["id"] for item in api.get(PREFIX + "/agents?filter=enabled").json()["items"])


@pytest.mark.parametrize("direct", [False, True])
def test_team_publication_copies_personal_skill_when_published(client, direct):
    api, session_factory, actors = client
    member = {"x-test-user": "b"}
    imported = api.post(PREFIX + "/import/zip?filename=custom.md", content=SKILL).json()
    agents_path = "/api/v1/agents"
    original = api.post(agents_path, json={"name": "Personal", "status": "published", "capabilities": {"skills": [imported["id"]]}}).json()
    response = api.post(agents_path + f"/{original['id']}/share",
                        json={"name": "Team", "version": original["version"], "direct": direct})
    assert response.status_code == 201, response.text
    team = response.json()
    if not direct:
        assert api.get(PREFIX + "?library=hub", headers=member).json()["items"] == []
        approval_id = team["withdraw_approval_id"]
        approval = api.patch(f"/api/v1/approvals/{approval_id}", headers=member,
                             json={"version": 1, "status": "approved"})
        assert approval.status_code == 200, approval.text
    hub_item, = api.get(PREFIX + "?library=hub", headers=member).json()["items"]
    assert hub_item["source"] == "team" and not hub_item["is_added"]
    assert hub_item["id"] != imported["id"]
    published = api.get(agents_path + f"/{team['id']}", headers=member).json()
    assert published["capabilities"]["skills"] == [hub_item["id"]]
    assert api.get(agents_path + f"/{original['id']}").json()["capabilities"]["skills"] == [imported["id"]]
    add_path = PREFIX + f"/{hub_item['id']}/add-to-library"
    added = api.post(add_path, headers=member).json()
    assert added["source"] == "personal"
    assert api.post(add_path, headers=member).json()["id"] == added["id"]
    assert api.get(PREFIX + "?library=hub", headers=member).json()["items"][0]["is_added"]
    assert api.delete(PREFIX + f"/{added['id']}", headers=member).status_code == 204
    assert not api.get(PREFIX + "?library=hub", headers=member).json()["items"][0]["is_added"]
    with session_factory() as db:
        event = db.scalar(select(AuditEvent).where(AuditEvent.action == "skill.publish"))
        assert event.target_id == hub_item["id"]
        assert event.actor_id == actors["a" if direct else "b"]
        assert event.changes["copied_from"] == imported["id"]


def test_builtin_skill_cannot_be_deleted_or_shared(client):
    api, session_factory, actors = client
    with session_factory() as db:
        row = SkillRecord(id=uuid4().hex, tenant_id="tenant-a", owner_id=actors["a"], name="Builtin",
                          source="builtin", content=SKILL)
        legacy = SkillRecord(id=connector_skill_id("tenant-a"), tenant_id="tenant-a", owner_id="system",
                             name="连接器插件开发", source="builtin", content=SKILL)
        db.add_all([row, legacy])
        db.commit()
        skill_id = row.id
    connector = PREFIX + "/" + connector_skill_id("tenant-a")
    assert api.get(connector).json()["is_builtin"]
    assert api.get(connector + "/agents").json() == {"items": [], "total": 0}
    assert api.get(connector + "/agents", headers={"x-test-user": "outsider"}).status_code == 404
    detail = api.get(PREFIX + f"/{skill_id}").json()
    assert detail["is_builtin"] and not detail["can_delete"]
    assert detail["creator"] == {"display_name": "系统内置", "username": "", "role": None}
    personal = api.get(PREFIX, params={"library": "personal"}, headers={"x-test-user": "b"}).json()
    assert any(item["id"] == skill_id and item["creator"]["display_name"] == "系统内置" for item in personal["items"])
    assert any(item["id"] == connector_skill_id("tenant-a") for item in personal["items"])
    hub = api.get(PREFIX, params={"library": "hub"}, headers={"x-test-user": "b"}).json()
    assert all(item["id"] != skill_id for item in hub["items"])
    assert api.get(PREFIX + f"/{skill_id}", headers={"x-test-user": "outsider"}).status_code == 404
    assert api.delete(PREFIX + f"/{skill_id}", headers={"x-skill-manager": "yes"}).status_code == 403
    assert api.post(PREFIX + f"/{skill_id}/publish").status_code == 422


def test_skillhub_copy_cannot_be_reshared_or_recreated_by_team_publication(client):
    api, _, actors = client
    member = {"x-test-user": "b"}
    imported = api.post(PREFIX + "/import/zip?filename=custom.md", content=SKILL).json()
    assert not imported["from_skillhub"]
    shared = api.post(PREFIX + f"/{imported['id']}/publish").json()
    assert not shared["from_skillhub"] and shared["owner_id"] == actors["a"]
    personal = api.post(PREFIX + f"/{shared['id']}/add-to-library", headers=member).json()
    assert personal["from_skillhub"] and personal["owner_id"] == actors["b"]
    items = api.get(PREFIX + "?library=personal", headers=member).json()["items"]
    assert [(item["id"], item["from_skillhub"]) for item in items] == [(personal["id"], True)]
    assert api.post(PREFIX + f"/{personal['id']}/publish", headers=member).status_code == 422

    agents_path = "/api/v1/agents"
    original = api.post(agents_path, headers=member, json={
        "name": "Personal", "status": "published", "capabilities": {"skills": [personal["id"]]},
    }).json()
    share_path = agents_path + f"/{original['id']}/share"
    payload = {"name": "Team", "version": original["version"]}
    direct = api.post(share_path, headers=member, json={**payload, "direct": True})
    assert direct.status_code == 201, direct.text
    assert direct.json()["capabilities"]["skills"] == [shared["id"]]
    pending = api.post(share_path, headers=member, json=payload)
    assert pending.status_code == 201, pending.text
    assert [item["id"] for item in api.get(PREFIX + "?library=hub").json()["items"]] == [shared["id"]]

    assert api.delete(PREFIX + f"/{shared['id']}").status_code == 204
    detail = api.get(PREFIX + f"/{personal['id']}", headers=member).json()
    assert detail["from_skillhub"] and detail["content"] == SKILL
    assert api.post(PREFIX + f"/{personal['id']}/publish", headers=member).status_code == 422
    assert api.post(share_path, headers=member, json=payload).status_code == 422
    approval = pending.json()["withdraw_approval_id"]
    assert api.patch(f"/api/v1/approvals/{approval}", json={"status": "approved", "version": 1}).status_code == 422
    assert api.get(PREFIX + "?library=hub").json()["items"] == []


def test_skillhub_rejects_duplicate_names_after_successful_preflight(client):
    from concurrent.futures import ThreadPoolExecutor

    api, _, _ = client
    member = {"x-test-user": "b"}
    outsider = {"x-test-user": "outsider"}
    first = api.post(PREFIX + "/import/zip?filename=first.md", content=SKILL).json()
    second = api.post(PREFIX + "/import/zip?filename=second.md", headers=member,
                      content=SKILL.replace("Example Skill", "example skill")).json()
    another_tenant = api.post(PREFIX + "/import/zip?filename=other.md", headers=outsider, content=SKILL).json()
    candidates = [(first, {}), (second, member)]
    for skill, actor in candidates:
        assert api.get(PREFIX + f"/{skill['id']}/publish-check", headers=actor).json()["status"] == "ok"

    def publish(skill, actor):
        return api.post(PREFIX + f"/{skill['id']}/publish", headers=actor)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [pool.submit(publish, skill, actor) for skill, actor in candidates]
        responses = [result.result() for result in results]
    assert sorted(response.status_code for response in responses) == [200, 409]

    for (skill, actor), response in zip(candidates, responses):
        check = api.get(PREFIX + f"/{skill['id']}/publish-check", headers=actor)
        assert check.status_code == 200
        if response.status_code == 200:
            assert check.json()["status"] == "duplicate"
            assert publish(skill, actor).json()["id"] == response.json()["id"]
        else:
            assert check.json()["status"] == "blocked"

    assert len(api.get(PREFIX + "?library=hub").json()["items"]) == 1
    assert api.get(PREFIX + f"/{another_tenant['id']}/publish-check", headers=outsider).json()["status"] == "ok"
    assert publish(another_tenant, outsider).status_code == 200


def test_team_approval_rechecks_skillhub_names_and_rejects_duplicate_draft_bindings(client):
    api, _, _ = client
    member = {"x-test-user": "b"}
    original = api.post(PREFIX + "/import/zip?filename=original.md", content=SKILL).json()
    personal = api.post(PREFIX + "/import/zip?filename=personal.md", content=SKILL, headers=member).json()
    duplicate = api.post(PREFIX + "/import/zip?filename=duplicate.md", content=SKILL, headers=member).json()
    endpoint = "/api/v1/agents"
    payload = {"name": "Team agent", "visibility": "team", "capabilities": {"skills": [personal["id"]]}}
    two_skills = {**payload, "capabilities": {"skills": [personal["id"], duplicate["id"]]}}
    conflict = api.post(endpoint, headers=member, json=two_skills)
    assert conflict.status_code == 409 and "同名技能" in conflict.json()["detail"]

    pending = api.post(endpoint, headers=member, json=payload)
    assert pending.status_code == 201, pending.text
    approval = pending.json()["withdraw_approval_id"]
    assert api.post(PREFIX + f"/{original['id']}/publish").status_code == 200
    decision = api.patch(f"/api/v1/approvals/{approval}", json={"status": "approved", "version": 1})
    assert decision.status_code == 409 and "同名技能" in decision.json()["detail"]
    assert api.get(endpoint + f"/{pending.json()['id']}", headers=member).json()["status"] == "pending"
    assert len(api.get(PREFIX + "?library=hub").json()["items"]) == 1


def test_hub_conflict_allows_owner_overwrite_and_blocks_other_publishers(client):
    api, _, _ = client
    member = {"x-test-user": "b"}
    first = api.post(PREFIX + "/import/zip?filename=first.md", content=SKILL).json()
    shared = api.post(PREFIX + f"/{first['id']}/publish").json()

    updated = api.post(PREFIX + "/import/zip?filename=second.md",
                       content=SKILL.replace("Do not execute.", "Updated body.")).json()
    conflicts = api.post(PREFIX + "/hub-conflicts", json={"skill_ids": [updated["id"]]}).json()["items"]
    assert [(item["owner"], item["conflict_name"]) for item in conflicts] == [("self", "Example Skill")]
    assert api.post(PREFIX + f"/{updated['id']}/publish").status_code == 409

    replaced = api.post(PREFIX + f"/{updated['id']}/publish?overwrite=true")
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["id"] == shared["id"] and "Updated body." in replaced.json()["content"]
    assert replaced.json()["created_at"] != shared["created_at"]
    assert len(api.get(PREFIX + "?library=hub").json()["items"]) == 1

    other = api.post(PREFIX + "/import/zip?filename=other.md", headers=member,
                     content=SKILL.replace("Do not execute.", "Someone else.")).json()
    other_conflicts = api.post(PREFIX + "/hub-conflicts", headers=member,
                               json={"skill_ids": [other["id"]]}).json()["items"]
    assert [item["owner"] for item in other_conflicts] == ["other"]
    blocked = api.post(PREFIX + f"/{other['id']}/publish", headers=member)
    assert blocked.status_code == 409 and "同名技能" in blocked.json()["detail"]
