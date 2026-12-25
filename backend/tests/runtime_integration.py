"""Isolated PostgreSQL/MinIO integration test. Run from backend with PYTHONPATH=."""

import asyncio
import contextlib
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

import httpx
from docx import Document
from sqlalchemy import create_engine, delete, func, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker

from app.agents_domain.models import AgentRecord
from app.identity.service import create_user
from app.runtime import Admission, Limits, Permit, Resources
from app.skills_domain.models import SkillBinding, SkillFile, SkillRecord

large = "--4x8" in sys.argv
workers, slots, per_user, provider_limit = (4, 8, 5, 8) if large else (2, 3, 3, 2)


@contextlib.contextmanager
def services():
    ids = []

    def start(image, port, variables, *args):
        flags = [arg for key in variables for arg in ("-e", key)]
        cid = subprocess.check_output(
            [
                "docker",
                "run",
                "--rm",
                "--pull=never",
                "-d",
                "--cpus=1",
                "--memory=512m",
                "-p",
                f"127.0.0.1::{port}",
                *flags,
                image,
                *args,
            ],
            env={**os.environ, **variables},
            text=True,
        ).strip()
        ids.append(cid)
        addr = subprocess.check_output(["docker", "port", cid, str(port)], text=True).strip()
        assert addr.startswith("127.0.0.1:")
        return addr

    try:
        secret = secrets.token_hex(24)
        pg = start(
            os.getenv("TEST_POSTGRES_IMAGE", "postgres:16-alpine"),
            5432,
            {"POSTGRES_PASSWORD": secret, "POSTGRES_DB": "runtime_test"},
        )
        s3 = start(
            os.getenv("TEST_MINIO_IMAGE", "agent-dev-minio:local"),
            9000,
            {"MINIO_ROOT_USER": "testadmin", "MINIO_ROOT_PASSWORD": secret},
            "server",
            "/data",
        )
        db_url = f"postgresql+psycopg://postgres:{secret}@{pg}/runtime_test"
        engine = create_engine(db_url)
        try:
            for _ in range(120):
                try:
                    with engine.connect() as con:
                        con.execute(text("SELECT 1"))
                    if httpx.get(f"http://{s3}/minio/health/ready", trust_env=False).is_success:
                        break
                except (OperationalError, httpx.HTTPError):
                    pass
                time.sleep(0.25)
            else:
                raise RuntimeError("isolated storage unavailable")
            yield (
                engine,
                dict(
                    DATABASE_URL=db_url,
                    TENANT_ID="runtime",
                    INITIAL_DEPARTMENT_CODE="TEST",
                    INITIAL_ADMIN_PASSWORD=secrets.token_urlsafe(24),
                    AGENT_SECRET_KEY=secrets.token_urlsafe(32),
                    S3_ENDPOINT=s3,
                    S3_BUCKET="runtime-test",
                    S3_ACCESS_KEY="testadmin",
                    S3_SECRET_KEY=secret,
                    CHAT_WORKER_SLOTS=str(slots),
                    RUNTIME_USER_SLOTS=str(per_user),
                    RUNTIME_MODEL_SLOTS=str(provider_limit * 2),
                    RUNTIME_PROVIDER_SLOTS=str(provider_limit),
                    RUNTIME_GROUP_SLOTS="2",
                    RUNTIME_OFFICE_SLOTS="1",
                ),
            )
        finally:
            engine.dispose()
    finally:
        for cid in ids:
            subprocess.run(["docker", "stop", "-t", "2", cid], check=False)


suffix = uuid.uuid4().hex[:6]
skill_id = uuid.uuid4().hex
lock = threading.Lock()
peak = active = 0
replies = []


def stats(inc):
    global active, peak
    with lock:
        active += inc
        peak = max(peak, active)


class Model(BaseHTTPRequestHandler):
    followups = []
    progress_checks = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["content-length"])))
        msgs = req["messages"]
        if "PROGRESS_CHECK" in str(msgs[-1]):
            Model.progress_checks.append(msgs)
        if "FOLLOW_UP" in str(msgs[-1]):
            Model.followups.append(msgs)
        stats(1)
        try:
            time.sleep(0.5 if large else 0.16)
            if not req.get("stream"):
                if "仅返回 JSON 数组" in msgs[0]["content"]:
                    plan = [
                        dict(title="save", instruction="SAVE_REPORT"),
                        dict(title="read", instruction="READ_REPORT", parent=0),
                        dict(title="word", instruction="WRITE_DOCX"),
                        dict(title="script", instruction="RUN_SCRIPT"),
                    ]
                    if "群任务编排者" in msgs[0]["content"]:
                        selected = json.loads(msgs[1]["content"])["明确指定成员"]
                        plan = [
                            dict(title="group", instruction="group-work", agent_id=agent) for agent in selected
                        ]
                    else:
                        members = json.loads(msgs[1]["content"].split("分工配置\n")[-1])
                        plan[0]["agent_id"] = members["编排者"]
                    output = json.dumps(plan)
                else:
                    output = "Title"
                mime = "application/json"
                body = json.dumps({"choices": [{"message": dict(role="assistant", content=output)}]})
            else:
                mime = "text/event-stream"

                prompt = msgs[-1]["content"]
                if msgs[-1]["role"] == "tool":
                    result = json.loads(prompt)
                    replies.append(result)
                    if "error" in result and "WRITE_DOCX" in msgs[1]["content"] and "99" in result["error"]:
                        delta = call("office_write_word", dict(name="report.docx", blocks=[
                            dict(kind="paragraph", text="verified content", east_asian_font="宋体")]))
                    else:
                        delta = {"content": "tool-ok" if "error" not in result else "tool-error"}
                elif "SAVE_REPORT" in prompt and "READ_REPORT" not in prompt:
                    delta = call("save_session_file", dict(name="summary.md", content="actual report"))
                elif "READ_REPORT" in prompt:
                    items = json.loads(prompt.split("父任务交付文件\n")[-1])
                    delta = call("read_personal_file", dict(entry_id=items[0]["entry_id"]))
                elif "RUN_SCRIPT" in prompt:
                    assert skill_id in msgs[0]["content"]
                    assert any(t["function"]["name"] == "run_skill_script" for t in req["tools"])
                    delta = call("run_skill_script", dict(skill_id=skill_id, path="scripts/sample.py"))
                elif "WRITE_DOCX" in prompt:
                    delta = call(
                        "office_write_word", dict(name="report.docx", paragraphs=["verified content"],
                                                  section_edits=[dict(section=99, start_page=1)])
                    )
                elif "QUESTION_DEMO" in prompt:
                    delta = call("ask_user", dict(questions=[dict(prompt="Select?", options=["red", "blue"])]))
                else:
                    delta = dict(content="Done")
                data = json.dumps(
                    {
                        "choices": [
                            {
                                "delta": delta,
                                "finish_reason": "tool_calls" if "tool_calls" in delta else "stop",
                            }
                        ]
                    }
                )
                body = f"data: {data}\n\ndata: [DONE]\n\n"
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.end_headers()
            self.wfile.write(body.encode())
        finally:
            stats(-1)


def call(name, args):
    return {
        "tool_calls": [
            dict(index=0, id="fn", type="function", function=dict(name=name, arguments=json.dumps(args)))
        ]
    }


def freeport():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def boot(role):
    port = freeport()
    path = work / (role + str(port) + ".log")
    print("starting", role, port, flush=True)
    with path.open("w") as out:
        proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.skill_sandbox:app" if role == "sandbox" else "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--no-access-log",
            ],
            env={**env, "PATH": os.environ["PATH"], "PYTHONPATH": ".", "CHAT_PROCESS_ROLE": role},
            stdout=out,
            stderr=out,
        )
    procs.append(proc)
    base = f"http://127.0.0.1:{port}" + ("" if role == "sandbox" else "/api/v1")
    with httpx.Client(trust_env=False) as client:
        for _ in range(160):
            if proc.poll() is not None:
                break
            try:
                r = client.get(base + ("/health" if role == "sandbox" else "/storage/status"))
                if r.is_success and all(r.json().values()):
                    return base
            except httpx.HTTPError:
                pass
            time.sleep(0.15)
    raise RuntimeError("startup failed " + str(path))


def check_contention(engine):
    """Race independent transactions against each quota before starting Workers."""
    limits = Limits(user=3, group=4, models=5, provider=2, office=2)
    resources = Resources(SimpleNamespace(session=sessionmaker(engine)), limits)

    def claim(i):
        gate.wait(timeout=10)
        if case in ("user", "group"):
            with Session(engine) as session, session.begin():
                return Admission(1, limits).reserve(
                    session, "test", "user" if case == "user" else str(i), "group" if case == "group" else None
                )
        if case == "all":
            return resources.acquire("model", str(i), str(i))
        return resources.acquire(case, "shared", str(i))

    with ThreadPoolExecutor(max_workers=16) as pool:
        for case, expected in (
            ("user", 3),
            ("group", 4),
            ("model", 2),
            ("all", 5),
            ("office", 2),
            ("client", 1),
        ):
            gate = threading.Barrier(16)
            admitted = sum(pool.map(claim, range(16)))
            with Session(engine) as session, session.begin():
                assert admitted == session.scalar(select(func.sum(Permit.units))) == expected, case
                # This database is ephemeral and there are no other tasks yet.
                session.execute(delete(Permit))
    print("16 contenders per quota, all limits enforced", flush=True)


async def main():
    users = []
    for i in range(8 if large else 6):
        name = "admin" if not i else "tester" + suffix + str(i)
        if i:
            with Session(db) as session, session.begin():
                create_user(session, env["TENANT_ID"], name, name, env["INITIAL_ADMIN_PASSWORD"], "admin")
        c = httpx.AsyncClient(base_url=base, timeout=60, trust_env=False)

        async def api(path, payload=None, verb=None, c=c):
            res = await c.request(verb or ("GET" if payload is None else "POST"), path, json=payload)
            assert res.is_success, (res.status_code, path, res.text[:160])
            return res.json() if res.content else None

        await api(
            "/auth/login", dict(department_code="TEST", username=name, password=env["INITIAL_ADMIN_PASSWORD"])
        )
        users.append((c, api))
    api = users[0][1]
    dept = (await api("/governance/departments"))["items"][0]["id"]
    provider = (
        await api(
            "/platform/providers",
            dict(
                provider="compatible",
                display_name="test" + suffix,
                url=f"http://127.0.0.1:{server.server_port}/v1",
                models=[dict(name="model", display_name="model", kind="llm", enabled_by_default=True)],
            ),
        )
    )["id"]
    jobs = []
    for i, (c, user) in enumerate(users):
        agent = (
            await user(
                "/agents",
                dict(
                    name="tester" + suffix,
                    status="published",
                    model={"provider_id": provider},
                    capabilities={"tools": ["platform.files", "office.read"]},
                ),
            )
        )["id"]
        if not i:
            owner_agent = agent
        for j in range(6 if large else 5):
            sid = (await user("/conversations", dict(agent_id=agent)))["id"]
            jobs.append((c, sid))
    assert (await users[1][0].get("/conversations/" + jobs[0][1])).status_code == 404
    group = "/messenger/groups/" + dept
    bot = (await api(group + "/agents/new", dict(name="Bot" + suffix, provider_id=provider), "PUT"))["id"]
    second = (await api(group + "/agents/new", dict(name="Bot2" + suffix, provider_id=provider), "PUT"))["id"]
    other_agent = (
        await api(
            "/agents",
            dict(
                name="writer" + suffix,
                status="published",
                model={"provider_id": provider},
                capabilities={"tools": ["platform.files", "office.read", "terminal.access"]},
            ),
        )
    )["id"]
    with Session(db) as session, session.begin():
        member = session.get(AgentRecord, other_agent)
        session.add(
            SkillRecord(
                id=skill_id,
                tenant_id=member.tenant_id,
                owner_id=member.owner_id,
                name="sample",
                content="Run the bundled sample.",
            )
        )
        session.flush()
        code = b"print('sandbox-verified')\n"
        session.add(SkillFile(skill_id=skill_id, path="scripts/sample.py", size=len(code), data=code))
        session.add(SkillBinding(tenant_id=member.tenant_id, agent_id=member.id, skill_id=skill_id))
    brd = (
        await api(
            "/collaboration",
            dict(
                name="board" + suffix,
                agent_ids=[owner_agent, other_agent],
                max_parallel=2,
                coordinator_id=owner_agent,
                executor_id=other_agent,
                goal="inspect",
                constraints="x",
                background="demo",
                acceptance="done",
                auto_dispatch=True,
                auto_advance=True,
            ),
        )
    )["id"]
    auto = (
        await api(
            "/automation/tasks",
            dict(
                agent_id=owner_agent,
                name="clock" + suffix,
                description="scheduled",
                schedule=dict(kind="periodic", period="day", time="09:00"),
            ),
        )
    )["id"]
    await api("/automation/tasks/" + auto + "/operation", dict(action="run"))
    # Keep the stream open while committing a real group task from a separate connection.
    async with asyncio.timeout(10), users[0][0].stream("GET", "/messenger/events") as stream:
        assert stream.status_code == 200
        events = (json.loads(line[6:]) async for line in stream.aiter_lines() if line.startswith("data: "))
        while (await anext(events))["kind"] != "ready":
            pass
        sent = await api(
            "/messenger/conversations/group:" + dept + "/messages",
            dict(client_id=str(uuid.uuid4()), text="group test", agent_ids=[bot, second]),
        )
        async for event in events:
            if event.get("message_id") == sent["id"]:
                assert event["message"]["text"] == sent["text"]
                assert event["conversation_id"] == "group:" + dept
                break
        else:
            raise AssertionError("Missing committed group message on SSE")

    async def chat(c, sid):
        r = await c.post(
            "/conversations/" + sid + "/turns", json={"text": "load-" + sid, "request_id": str(uuid.uuid4())}
        )
        assert r.status_code == 200 and '"done"' in r.text, (r.status_code, r.text[-180:])

    start = time.monotonic()
    peaks = [0, 0, 0]

    async def sample():
        while True:
            with db.connect() as con:
                vals = con.execute(
                    text("""select coalesce(max(n),0),coalesce(sum(n),0),
                  (select count(*) from runtime_permits where kind='model') from
                  (select sum(units) n from runtime_permits where kind='run' group by owner) t""")
                ).one()
                for i, x in enumerate(vals):
                    peaks[i] = max(peaks[i], int(x))
            await asyncio.sleep(0.04)

    sampler = asyncio.create_task(sample())
    await asyncio.gather(*(chat(*j) for j in jobs))
    print(
        len(jobs),
        "concurrent chats",
        round(time.monotonic() - start, 2),
        "s",
        "provider peak",
        peak,
        "max user/total/model",
        peaks,
        flush=True,
    )
    sampler.cancel()
    await asyncio.gather(sampler, return_exceptions=True)
    assert peaks[0] <= per_user and slots < peaks[1] <= workers * slots
    assert peaks[2] <= provider_limit and peak <= provider_limit
    for i in range(250):
        board = await api("/collaboration/" + brd)
        runs = (await api("/automation/tasks/" + auto))["runs"]
        g = (await api(group + "/tasks"))["items"]
        if (
            board["state"] == "completed"
            and runs
            and runs[0]["status"] == "completed"
            and g
            and all(task["status"] == "completed" for task in g)
        ):
            break
        await asyncio.sleep(0.12)
    print(
        "board",
        board["state"],
        board.get("error"),
        [(s["state"], s.get("error"), s.get("tools")) for s in board["steps"]],
        "auto",
        runs[0]["status"] if runs else None,
        "group",
        g[0]["status"],
        "tool results",
        replies,
        flush=True,
    )
    assert board["state"] == "completed" and runs[0]["status"] == "completed" and g[0]["status"] == "completed"
    assert {s["agent_id"] for s in board["steps"]} == {owner_agent, other_agent}
    with db.connect() as con:
        completed = con.execute(
            text("select distinct agent_id from messenger_group_tasks where status='completed'")
        ).scalars()
        assert set(completed) == {bot, second}
    assert any(f.get("text") == "actual report" for f in replies)
    assert any(f.get("stdout", "").strip() == "sandbox-verified" and f["exit_code"] == 0 for f in replies)
    assert all(step["tools"][-1]["status"] == "completed" for step in board["steps"])
    writer = board["steps"][2]
    assert [t["status"] for t in writer["tools"]] == ["failed", "completed"]
    assert "99" in writer["tools"][0]["detail"]
    assert writer["tools"][0]["input"]["section_edits"][0]["section"] == 99
    assert len(writer["artifacts"]) == 1
    assert writer["tools"][1]["output"]["id"] == writer["artifacts"][0]["id"]
    assert board["steps"][1]["tools"][0]["output"]["text"] == "actual report"
    doc = board["steps"][2]["artifacts"][0]["entry_id"]
    word = await users[0][0].get("/personal-files/entries/" + doc + "/download")
    assert Document(BytesIO(word.content)).paragraphs[0].text == "verified content"
    entry = board["steps"][0]["artifacts"][0]["entry_id"]
    download = "/personal-files/entries/" + entry + "/download"
    assert (await users[0][0].get(download)).content == b"actual report"
    assert (await users[1][0].get(download)).status_code in (403, 404)
    assert (await users[1][0].get("/collaboration/" + brd)).status_code == 404
    with db.connect() as con:
        assert con.scalar(text("select count(*) from runtime_permits")) == 0
    # A waiting questionnaire must hold neither a model nor an execution permit.
    conv = "/conversations/" + jobs[0][1]
    question = asyncio.create_task(
        users[0][0].post(conv + "/turns", json={"text": "QUESTION_DEMO", "request_id": str(uuid.uuid4())})
    )
    for _ in range(100):
        turn = (await api(conv))["turns"][-1]
        if turn.get("questions"):
            break
        await asyncio.sleep(0.1)
    assert turn.get("questions"), turn.get("failure_message")
    await asyncio.sleep(0.2)
    with db.connect() as con:
        assert con.scalar(text("select count(*) from runtime_permits")) == 0
    url = conv + "/turns/" + turn["id"] + "/questions/" + turn["questions"][0]["id"] + "/answer"
    await api(url, {"choice": 1})
    res = await question
    assert '"done"' in res.text, res.text[-200:]
    with db.connect() as con:
        assert con.scalar(text("select count(*) from runtime_permits")) == 0
    print("question parked with zero permits, answered and resumed", flush=True)
    # Exercise the actual worker, user-specific question actions and reply transaction.
    path = "/messenger/conversations/group:" + dept + "/messages"
    async with asyncio.timeout(20), users[0][0].stream("GET", "/messenger/events") as stream:
        events = (json.loads(line[6:]) async for line in stream.aiter_lines() if line.startswith("data: "))
        while (await anext(events))["kind"] != "ready":
            pass
        await api(path, dict(client_id=str(uuid.uuid4()), text="QUESTION_DEMO", agent_ids=[bot]))
        async for event in events:
            question = event.get("message", {}).get("question")
            if question:
                break
        else:
            raise AssertionError("No group question on SSE")
        assert question["agent_id"] == bot
        assert (await api(path))["items"][-1]["question"] == question
        assert not (await users[1][1](path))["items"][-1].get("question")
        check = await api(path, dict(client_id=str(uuid.uuid4()), text="PROGRESS_CHECK", agent_ids=[bot]))
        async with asyncio.timeout(10):
            while True:
                with db.connect() as con:
                    result = con.scalar(text("select status from messenger_group_tasks where message_id=:mid"),
                                        {"mid": check["id"]})
                if result == "completed":
                    break
                assert result not in ("failed", "stopped"), result
                await asyncio.sleep(.1)
        if env["AGENT_CONTEXT_MODE"] == "enforce":
            assert len(Model.progress_checks) == 1
            snapshot = str(Model.progress_checks[0][1:-1])
            assert "QUESTION_DEMO" in snapshot and "等待发起人答复" in snapshot
        assert (await api(group + "/tasks/" + question["task_id"]))["status"] == "awaiting_reply"
        await api(path, dict(client_id=str(uuid.uuid4()), text="blue", agent_ids=[bot],
                             reply_task_id=question["task_id"], reply_to=question["message_id"]))
        while (task := await api(group + "/tasks/" + question["task_id"]))["status"] in ("running", "queued"):
            await asyncio.sleep(0.1)
        assert task["status"] == "completed", (task["status"], task["error"])
        assert task["answer"] == "Done"
        print("Group SSE, scoped reply and worker resume OK", flush=True)
    await users[1][1](path, dict(client_id=str(uuid.uuid4()), text="UNRELATED_PRIVATE_TASK"))
    sent = await api(path, dict(client_id=str(uuid.uuid4()), text="FOLLOW_UP", agent_ids=[bot]))
    async with asyncio.timeout(15):
        while True:
            with db.connect() as con:
                result = con.scalar(text("select status from messenger_group_tasks where message_id=:mid"),
                                    {"mid": sent["id"]})
            if result == "completed":
                break
            assert result not in ("failed", "stopped"), result
            await asyncio.sleep(.1)
    assert len(Model.followups) == 1
    history = str(Model.followups[0][1:-1])
    assert "Done" in history and "QUESTION_DEMO" in history and "UNRELATED_PRIVATE_TASK" not in history, history
    with db.connect() as con:
        plans = [p for p in con.execute(text("select context_plan from model_usage_events")).scalars() if p]
        assert con.scalar(text("select count(*) from runtime_permits")) == 0
    sources = {p["source"] for p in plans}
    assert {"board", "automation", "group", "chat"} <= sources, sources
    assert all(p["input"] <= p["limit"] and p["mode"] == env["AGENT_CONTEXT_MODE"] for p in plans)
    print("context", env["AGENT_CONTEXT_MODE"], len(plans), "requests, isolation OK, planning P95 ms",
          sorted(p["elapsed_ms"] for p in plans)[int(.95 * len(plans))], flush=True)
    for c, u in users:
        await c.aclose()
    print("isolation OK, all leases returned", flush=True)


if __name__ == "__main__":
    with services() as (db, env), tempfile.TemporaryDirectory() as tmp:
        # Only the throwaway database created above. Reproduce an upgrade from the legacy usage table.
        from app.model_usage import ModelUsageEvent
        ModelUsageEvent.__table__.create(db)
        with db.begin() as con:
            con.execute(text("alter table model_usage_events drop column context_plan"))
        env["AGENT_CONTEXT_MODE"] = os.getenv("AGENT_CONTEXT_MODE", "enforce")
        work = Path(tmp)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        procs = []
        try:
            env["SKILL_SANDBOX_URL"] = boot("sandbox")
            base = boot("api")
            check_contention(db)
            for i in range(workers):
                boot("worker")
            asyncio.run(main())
        except BaseException:
            for log in work.glob("*.log"):
                print(log.name, log.read_text()[-1500:], file=sys.stderr)
            raise
        finally:
            server.shutdown()
            server.server_close()
            for proc in procs:
                proc.terminate()
            for proc in procs:
                try:
                    proc.wait(8)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
