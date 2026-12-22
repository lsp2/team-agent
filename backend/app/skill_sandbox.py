"""Internal isolated execution service for uploaded Python skill scripts."""
import asyncio
from contextlib import asynccontextmanager
from hashlib import sha256
from hmac import compare_digest
import json
import os
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request

MAX_REQUEST = 24 * 1024 * 1024
MAX_OUTPUT = 16 * 1024
EXECUTION_TIMEOUT = 30

# The package exists only in a bounded tmpfs inside the temporary container.
WRAPPER = """
import base64, json, os, pathlib, subprocess, sys
root = pathlib.Path('/work/package')
root.mkdir(parents=True)
request = json.load(sys.stdin)
for name, encoded in request['files'].items():
    relative = pathlib.PurePosixPath(name)
    if relative.is_absolute() or '..' in relative.parts or not relative.parts:
        raise ValueError('Invalid package path')
    target = root.joinpath(*relative.parts)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(base64.b64decode(encoded, validate=True))
script = root.joinpath(*pathlib.PurePosixPath(request['path']).parts)
if not script.is_file() or script.suffix.lower() != '.py':
    raise ValueError('Python script not found')
try:
    result = subprocess.run([sys.executable, '-B', str(script), *request['args']],
                            cwd=root, input=request.get('stdin', '').encode(), timeout=25,
                            env={'PATH': '/usr/local/bin:/usr/bin:/bin', 'HOME': '/tmp',
                                 'TMPDIR': '/tmp', 'PYTHONIOENCODING': 'utf-8'})
except subprocess.TimeoutExpired:
    print('Script execution timed out', file=sys.stderr)
    sys.exit(124)
sys.exit(result.returncode)
"""


def token():
    secret = os.getenv("AGENT_SECRET_KEY", "").strip()
    return sha256(("skill-sandbox:" + secret).encode()).hexdigest() if secret else ""


@asynccontextmanager
async def lifespan(app):
    slots = int(os.getenv("SKILL_SANDBOX_SLOTS", "4"))
    if not 1 <= slots <= 32 or not token():
        raise RuntimeError("Skill sandbox requires AGENT_SECRET_KEY and 1–32 slots")
    app.state.slots = asyncio.BoundedSemaphore(slots)
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


async def docker(*args):
    return await asyncio.create_subprocess_exec("docker", *args, stdin=asyncio.subprocess.DEVNULL,
                                                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)


async def capture(stream):
    data = bytearray()
    truncated = False
    while chunk := await stream.read(8192):
        remaining = MAX_OUTPUT - len(data)
        data.extend(chunk[:remaining])
        truncated |= len(chunk) > remaining
    return data.decode("utf-8", errors="replace"), truncated


async def feed(process, payload):
    try:
        process.stdin.write(payload)
        await process.stdin.drain()
    except (BrokenPipeError, ConnectionResetError):
        pass
    finally:
        process.stdin.close()


async def execute(payload):
    name = "team-agent-skill-" + uuid4().hex
    image = os.getenv("SKILL_SANDBOX_IMAGE", "python:3.11-slim-bookworm")
    interpreter = os.getenv("SKILL_SANDBOX_PYTHON", "/usr/local/bin/python")
    process = create = None
    try:
        async with asyncio.timeout(EXECUTION_TIMEOUT):
            create = await docker(
                "create", "--pull", "never", "--rm", "--name", name, "--label", "team-agent.skill-sandbox=true",
                "--hostname", "skill-sandbox", "--network", "none", "--read-only", "--init",
                "--log-driver", "none", "--ulimit", "nofile=256:256",
                "--cpus", "0.5", "--memory", "192m", "--memory-swap", "192m", "--pids-limit", "32",
                "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
                "--user", "65534:65534", "--workdir", "/work",
                "--tmpfs", "/work:rw,nosuid,nodev,noexec,size=32m,mode=1777",
                "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777",
                "--interactive", "--entrypoint", interpreter, image, "-I", "-B", "-c", WRAPPER,
            )
            await create.communicate()
            if create.returncode:
                return {"error": "无法创建技能脚本沙箱，请检查运行镜像与 Docker 服务"}
            process = await asyncio.create_subprocess_exec(
                "docker", "start", "-a", "-i", name, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            )
            (_, stdout, stderr, exit_code) = await asyncio.gather(
                feed(process, payload), capture(process.stdout), capture(process.stderr), process.wait(),
            )
            return {"exit_code": exit_code, "stdout": stdout[0], "stderr": stderr[0],
                    "truncated": stdout[1] or stderr[1]}
    except TimeoutError:
        return {"error": "技能脚本执行超时（30 秒）"}
    finally:
        for proc in (process, create):
            if proc is not None and proc.returncode is None:
                proc.kill()
                await proc.wait()
        cleanup = await docker("rm", "-f", name)
        try:
            await asyncio.wait_for(cleanup.communicate(), 10)
        except TimeoutError:
            cleanup.kill()
            await cleanup.wait()


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/execute")
async def execute_skill(request: Request):
    # Calls come from the authenticated application backend only.
    if not compare_digest(request.headers.get("x-sandbox-token", ""), token()):
        raise HTTPException(403, "沙箱认证失败")
    try:
        await asyncio.wait_for(request.app.state.slots.acquire(), 10)
    except TimeoutError:
        raise HTTPException(429, "脚本沙箱当前繁忙，请稍后重试") from None
    try:
        chunks = []
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_REQUEST:
                raise HTTPException(413, "技能包请求过大")
            chunks.append(chunk)
        payload = b"".join(chunks)
        try:
            data = json.loads(payload)
            if (not isinstance(data, dict) or not isinstance(data.get("files"), dict)
                    or not isinstance(data.get("args"), list) or not isinstance(data.get("path"), str)
                    or data["path"] not in data["files"] or not data["path"].lower().endswith(".py")
                    or len(data["files"]) > 256 or len(data["args"]) > 32
                    or any(not isinstance(arg, str) or len(arg) > 1024 for arg in data["args"])):
                raise ValueError
        except (ValueError, RecursionError):
            raise HTTPException(422, "技能脚本请求无效") from None
        return await execute(payload)
    finally:
        request.app.state.slots.release()
