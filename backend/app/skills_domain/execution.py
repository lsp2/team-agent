"""Authorized skill package operations shared by chat and scheduled tasks."""
import asyncio
from base64 import b64encode
from hashlib import sha256
import os

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from .models import SkillFile
from .package import read_skill_file

script_io_slots = asyncio.Semaphore(1)
TERMINAL_TOOLSET = "terminal.access"
READ_SKILL_NAME = "read_skill_file"
RUN_SKILL_NAME = "run_skill_script"


class ReadSkillInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    skill_id: str = Field(min_length=1, max_length=64)
    path: str = Field(min_length=1, max_length=512)
    offset: int = Field(default=0, ge=0)


class RunSkillInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    skill_id: str = Field(min_length=1, max_length=64)
    path: str = Field(min_length=1, max_length=512)
    args: list[str] = Field(default_factory=list, max_length=32)
    stdin: str = Field(default="", max_length=8192)


def tool_definition(name, description, schema):
    return {"type": "function", "function": {"name": name, "description": description,
                                                "parameters": schema.model_json_schema()}}


READ_SKILL = tool_definition(READ_SKILL_NAME,
    "Read UTF-8 text from a file in an active skill package. Use exact skill_id and path from the manifest, and offset to page.",
    ReadSkillInput)
RUN_SKILL = tool_definition(RUN_SKILL_NAME,
    "Execute an existing Python (.py) script from an active skill package in an isolated container. "
    "Use its exact skill_id and path, pass a list of command arguments and optional stdin. Returns stdout, stderr and exit code. "
    "No shell, network, or personal disk access.", RunSkillInput)


def sandbox_configured():
    return bool(os.getenv("SKILL_SANDBOX_URL", "").strip() and os.getenv("AGENT_SECRET_KEY", "").strip())


def prepare_skill_operation(db, skill, name, args, toolsets):
    if name == READ_SKILL_NAME:
        return read_skill_file(db, skill, args.path, args.offset)
    if TERMINAL_TOOLSET not in toolsets or not sandbox_configured():
        raise HTTPException(403, "该智能体的隔离脚本执行工具不可用")
    if not args.path.lower().endswith(".py") or any(len(arg) > 1024 for arg in args.args):
        raise HTTPException(422, "仅支持技能包中已有的 Python 脚本及有效参数")
    rows = db.execute(select(SkillFile.path, SkillFile.data).where(SkillFile.skill_id == skill.id)).all()
    files = {path: b64encode(data).decode("ascii") for path, data in rows}
    if args.path not in files:
        raise HTTPException(404, "技能脚本不存在")
    files["SKILL.md"] = b64encode(skill.content.encode("utf-8")).decode("ascii")
    return {"files": files, "path": args.path, "args": args.args, "stdin": args.stdin}


async def execute_script(payload):
    url = os.environ["SKILL_SANDBOX_URL"].rstrip("/") + "/execute"
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(55, connect=3), trust_env=False) as client:
            response = await client.post(url, json=payload, headers={"x-sandbox-token": sha256(("skill-sandbox:" + os.environ["AGENT_SECRET_KEY"].strip()).encode()).hexdigest()})
            if response.status_code == 429:
                return {"error": "脚本沙箱当前繁忙，请稍后重试"}
            response.raise_for_status()
            return response.json()
    except (httpx.HTTPError, ValueError):
        return {"error": "技能脚本沙箱服务不可用"}
