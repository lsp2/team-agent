from datetime import timedelta

from fastapi.testclient import TestClient

from app.chat import TurnFeed
from app.runtime_monitor import RuntimeMonitor, RuntimeSample, router
from test_platform_providers import make_client


def test_runtime_snapshot_accumulates_usage_by_tenant_and_hides_offline_worker(tmp_path):
    app, _, engine = make_client(tmp_path)
    RuntimeSample.__table__.create(engine)
    app.include_router(router, prefix="/api/v1")
    try:
        monitor = RuntimeMonitor("worker", 4)
        monitor.active["tenant-a"] = 1
        feed = TurnFeed(on_context=lambda sample: monitor.record_usage("tenant-a", sample))
        feed.publish("context", context={
            "input_tokens": 10, "output_tokens": 5, "total_tokens": 15, "source": "provider",
        })
        feed.publish("context", context={
            "input_tokens": 20, "output_tokens": 5, "total_tokens": 25, "source": "estimated",
        })
        monitor.record_usage("tenant-b", {
            "input_tokens": 1, "output_tokens": 1, "total_tokens": 2, "source": "provider",
        })
        monitor.save(app.state.db, monitor.sample(), prune=False)

        with TestClient(app) as client:
            response = client.get("/api/v1/runtimes?limit=12").json()
            assert response["total"] == 1
            instance = response["items"][0]
            assert instance["online"] and instance["active"] == 1
            assert (instance["input_tokens"], instance["output_tokens"], instance["total_tokens"]) == (30, 10, 40)
            assert (instance["requests"], instance["estimated_requests"]) == (2, 1)
            outsider = client.get("/api/v1/runtimes", headers={"x-test-user": "outsider"}).json()["items"][0]
            assert outsider["active"] == 0 and outsider["total_tokens"] == 2

            stale = monitor.sample()
            stale.sampled_at -= timedelta(minutes=1)
            monitor.save(app.state.db, stale, prune=False)
            assert client.get("/api/v1/runtimes?limit=12").json() == {"items": [], "total": 0}

            monitor.save(app.state.db, monitor.sample(), prune=False)
            instance = client.get("/api/v1/runtimes").json()["items"][0]
            assert instance["id"] == monitor.id
            assert instance["total_tokens"] == 40

            monitor.save(app.state.db, monitor.sample(stopped=True), prune=False)
            assert client.get("/api/v1/runtimes?limit=12").json() == {"items": [], "total": 0}
    finally:
        engine.dispose()
