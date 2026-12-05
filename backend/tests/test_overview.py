from test_identity import database  # noqa: F401

from app.overview import summarize


def test_overview_only_counts_current_account_sessions_and_visible_agents(database):
    from app.agents_domain.models import AgentRecord, now
    from app.chat import ChatSession, ChatTurn
    from app.identity import Principal
    from app.sharing import Approval

    actor = Principal("tenant", "me", frozenset({"agents.read"}), "viewer", "me", "test")
    with database.session() as db, db.begin():
        for id_, owner, visibility in (("mine", "me", "private"), ("other", "other", "private"), ("team", "other", "team")):
            db.add(AgentRecord(id=id_, tenant_id="tenant", owner_id=owner, visibility=visibility, status="published",
                               name=id_, description="", model={}, capabilities={}, profiles={}, tags=[], runtime="agent"))
            db.add(ChatSession(id=id_, tenant_id="tenant", owner_id=owner, agent_id=id_, agent_name=id_, title=id_))
            db.flush()
            db.add(ChatTurn(id=id_, conversation_id=id_, request_id=id_, text="question", answer="answer", model="test",
                            status="completed", skills=[], attachments=[], max_steps=10, created_at=now(),
                            context_usage={"input_tokens": 10, "output_tokens": 2, "source": "estimated"}))
            db.add(Approval(id=id_, tenant_id="tenant", kind="agent", target_id=id_, action="delete", name=id_, applicant_id=owner))
        db.flush()
        result = summarize(db, actor, object_store=True)
        assert result["metrics"] == {"sessions": 1, "active_agents": 1, "agents": 2, "pending_approvals": 1}
        assert result["resources"]["knowledge_libraries"] is None
        assert [row["title"] for row in result["recent_runs"]] == ["mine"]
        assert result["usage"] == {"input_tokens": 10, "output_tokens": 2, "turns": 1, "estimated_turns": 1}


def test_overview_keeps_library_grants_and_includes_only_personal_automation(database):
    from datetime import timedelta

    from app.agents_domain.models import AgentRecord, now
    from app.automation.tasks import AutomationRun, AutomationTask
    from app.identity import Principal
    from app.identity.models import Tenant
    from app.knowledge.models import Library, LibraryGrant
    from app.platform_domain import PlatformRecord
    from app.sharing import Approval

    actor = Principal("tenant", "me", frozenset({"agents.read", "knowledge.read", "platform.read", "approvals.review"}),
                      "reviewer", "me", "test")
    instant = now()
    with database.session() as db, db.begin():
        db.add_all([Tenant(id="tenant", name="Tenant"), Tenant(id="external", name="External")])
        db.flush()
        db.add(AgentRecord(id="agent", tenant_id="tenant", owner_id="me", visibility="private", status="published",
                           name="Automation", description="", model={}, capabilities={}, profiles={}, tags=[], runtime="agent"))
        for owner in ("me", "other"):
            db.add(AutomationTask(id=owner, tenant_id="tenant", owner_id=owner, agent_id="agent", agent_name="Automation",
                                  name=owner, description="", schedule={}, skill_ids=[], timezone="UTC"))
            db.add(Approval(id=owner, tenant_id="tenant", kind="agent", target_id=owner, action="delete", name=owner,
                            applicant_id=owner))
        for id_, visibility, tenant in (
            ("tenant", "tenant", "tenant"), ("shared", "shared", "tenant"), ("expired", "shared", "tenant"),
            ("private", "private", "tenant"), ("external", "tenant", "external"),
        ):
            db.add(Library(id=id_, tenant_id=tenant, created_by="other", name=id_, description="", visibility=visibility))
        db.add(PlatformRecord(tenant_id="tenant", kind="provider", id="test", data={"models": [{"kind": "llm"}]}))
        db.flush()
        for owner in ("me", "other"):
            db.add(AutomationRun(id=owner, task_id=owner, trigger="manual", status="completed",
                                 started_at=instant, scheduled_at=instant))
        for id_, expiry in (("shared", None), ("expired", instant - timedelta(hours=1)), ("private", None)):
            db.add(LibraryGrant(library_id=id_, subject_type="user", subject_id="me", permission="read",
                                expires_at=expiry, created_by="other"))
        db.flush()
        result = summarize(db, actor, object_store=False)
        assert result["metrics"] == {"sessions": 0, "active_agents": 1, "agents": 1, "pending_approvals": 2}
        assert result["resources"]["knowledge_libraries"] == 2
        assert result["resources"]["automation_tasks"] == 1
        assert result["services"] == {"model_providers": 1, "knowledge": True, "object_store": False}
        assert [(run["kind"], run["title"]) for run in result["recent_runs"]] == [("automation", "me")]
