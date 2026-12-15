from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.agents_domain.models import AgentRecord
from app.chat import ChatSession, ChatTurn
from app.identity import Principal, get_principal
from app.model_usage import ModelUsageEvent
from app.overview import router, usage_period
from app.sharing import Approval
from test_identity import database  # noqa: F401


def test_overview_uses_platform_scope_and_reconciles_usage_with_user_details(database, monkeypatch):
    current = datetime(2026, 12, 15, 3, 20, tzinfo=timezone.utc)
    monkeypatch.setattr("app.overview.now", lambda: current)
    app = FastAPI()
    app.include_router(router)
    app.state.db = database
    app.state.config = SimpleNamespace(automation_timezone="Asia/Shanghai")

    def principal(request: Request):
        permissions = frozenset() if request.headers.get("x-test-role") == "viewer" else frozenset({"platform.read"})
        return Principal("tenant", "me", permissions, "analyst", "Analyst", "test")

    app.dependency_overrides[get_principal] = principal
    with database.session() as db, db.begin():
        for id_, owner, tenant in (("mine", "me", "tenant"), ("another", "other", "tenant"), ("external", "other", "external")):
            db.add(AgentRecord(id=id_, tenant_id=tenant, owner_id=owner, visibility="private", status="published",
                               name=id_, description="", model={}, capabilities={}, profiles={}, tags=[], runtime="agent"))
            db.add(ChatSession(id=id_, tenant_id=tenant, owner_id=owner, agent_id=id_, agent_name=id_, title="private title"))
            db.flush()
            db.add(ChatTurn(id=id_, conversation_id=id_, request_id=id_, text="question", answer="answer", model="test",
                            status="completed", skills=[], attachments=[], max_steps=10, created_at=current - timedelta(minutes=30),
                            context_usage={"input_tokens": 10, "output_tokens": 2, "source": "estimated"}))
            db.add(Approval(id=id_, tenant_id=tenant, kind="agent", target_id=id_, action="delete", name=id_, applicant_id=owner))
        for id_, tenant, actor, hour in (("1", "tenant", "me", 1), ("2", "tenant", "me", 2),
                                         ("3", "external", "me", 2), ("4", "tenant", "other", 24)):
            db.add(ModelUsageEvent(id=id_, tenant_id=tenant, user_id=actor, turn_id="mine" if id_ in ("1", "2") else None,
                                   requested_at=current - timedelta(hours=hour), input_tokens=7, output_tokens=3,
                                   total_tokens=10, estimated=id_ == "2"))

    with TestClient(app) as client:
        overview = client.get("/overview").json()
        assert overview["metrics"] == {"sessions": 2, "active_agents": 2, "agents": 2, "pending_approvals": 2}
        assert len(overview["recent_runs"]) == 2
        assert all("title" not in run for run in overview["recent_runs"])
        report = client.get("/overview/usage?range=today").json()
        assert set(point["label"] for point in report["series"]) == {f"{hour:02}:00" for hour in range(12)}
        assert report["totals"] == {"requests": 2, "input_tokens": 24, "output_tokens": 8, "total_tokens": 32,
                                    "estimated_requests": 1, "historical_samples": 1}
        users = client.get("/overview/usage/users?range=today&limit=1").json()
        assert users["total"] == 2 and users["items"][0]["user_id"] == "me"
        assert users["items"][0]["total_tokens"] == 20
        page_two = client.get("/overview/usage/users?range=today&limit=1&offset=1").json()
        assert page_two["items"][0]["total_tokens"] == 12
        assert client.get("/overview/usage?range=yesterday").json()["totals"]["requests"] == 1
        assert client.get("/overview/usage?range=7d").json()["totals"]["requests"] == 3
        assert client.get("/overview/usage?range=unknown").status_code == 422
        assert client.get("/overview/usage/users", headers={"x-test-role": "viewer"}).status_code == 403


def test_usage_ranges_align_to_local_calendar_boundaries():
    zone = ZoneInfo("Asia/Shanghai")
    current = datetime(2026, 12, 15, 1, 30, tzinfo=timezone.utc)
    today, _ = usage_period("today", zone, current)
    yesterday, stop = usage_period("yesterday", zone, current)
    assert today[0] == stop == datetime(2026, 12, 14, 16, tzinfo=timezone.utc)
    assert len(yesterday) == 24
    assert len(usage_period("7d", zone, current)[0]) == 7
    assert len(usage_period("30d", zone, current)[0]) == 30
    month, _ = usage_period("month", zone, current)
    assert month[0].astimezone(zone).day == 1
    assert len(month) == 15
