"""Tenant releases and browser job transport for custom connectors."""
from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
from io import BytesIO
from pathlib import PurePosixPath
from time import monotonic
from typing import Annotated, Literal
from uuid import UUID
from zipfile import BadZipFile, ZipFile

import anyio
from fastapi import APIRouter, Depends, Form, HTTPException, Request, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints, model_validator
from sqlalchemy import DateTime, JSON, LargeBinary, String, select
from sqlalchemy.orm import Mapped, mapped_column

from .agents_domain.models import AgentRecord, now
from .browser_extension.jobs import BrowserJob, add_job, await_browser_job, usable_turn
from .browser_extension.releases import database
from .db import Base
from .identity import Principal, require
from .identity.audit import record
from .identity.http import principal_for_digest, token_digest, token_from_request
from .sharing import lock_sharing

PREFIX = "custom."
MANAGE_CUSTOM = "connectors.custom.manage"
PACKAGE_LIMIT = 4 * 1024 * 1024
TIMEOUT = 40
Slug = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,23}$")]
Version = Annotated[str, StringConstraints(pattern=r"^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$")]
Reader = Annotated[Principal, Depends(require("agents.read"))]
Publisher = Annotated[Principal, Depends(require(MANAGE_CUSTOM))]
router = APIRouter(prefix="/connectors/custom", tags=["custom connectors"])


class Connector(Base):
    __tablename__ = "custom_connectors"
    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    slug: Mapped[str] = mapped_column(String(24), primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(String(600))
    version: Mapped[str] = mapped_column(String(15))
    tools: Mapped[list] = mapped_column(JSON)
    digest: Mapped[str] = mapped_column(String(64))
    build_id: Mapped[str] = mapped_column(String(32))
    archive: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    @property
    def key(self):
        return PREFIX + self.slug


class Parameter(BaseModel):
    model_config = ConfigDict(extra="forbid")
    description: str = Field(default="", max_length=400)
    type: Literal["string", "integer", "number", "boolean", "array", "object"]
    required: bool = False

    def schema(self):
        fields = {"type": self.type, "description": self.description}
        if self.type == "array":
            fields["items"] = {}
        return fields

    def accepts(self, value):
        types = {"string": (str,), "integer": (int,), "number": (int, float),
                 "boolean": (bool,), "array": (list,), "object": (dict,)}
        return type(value) in types[self.type]


class Tool(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Slug
    description: str = Field(min_length=1, max_length=600)
    parameters: dict[Slug, Parameter] = Field(default_factory=dict, max_length=24)


class Catalog(BaseModel):
    model_config = ConfigDict(extra="forbid")
    protocol: Literal[1]
    build_id: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")]
    id: Slug
    version: Version
    tools: list[Tool] = Field(min_length=1, max_length=24)

    @model_validator(mode="after")
    def unique_tool_names(self):
        if len({tool.name for tool in self.tools}) != len(self.tools):
            raise ValueError("工具名称不能重复")
        return self


def read_catalog(content, version):
    import json

    try:
        with ZipFile(BytesIO(content)) as bundle:
            entries = bundle.infolist()
            if len(entries) > 512 or sum(item.file_size for item in entries) > 32 * 1024 * 1024:
                raise ValueError
            paths = [entry.filename for entry in entries]
            if len(paths) != len(set(paths)) or any(
                entry.flag_bits & 1 or entry.filename.startswith("/") or "\\" in entry.filename
                or ":" in entry.filename or ".." in PurePosixPath(entry.filename).parts
                or (entry.external_attr >> 16) & 0o170000 == 0o120000
                for entry in entries
            ):
                raise ValueError
            manifests = ("manifest.json", "team-agent-connector.json")
            if any(bundle.getinfo(path).file_size > 96 * 1024 for path in manifests):
                raise ValueError
            manifest = json.loads(bundle.read(manifests[0]))
            catalog = Catalog.model_validate_json(bundle.read(manifests[1]))
            if manifest.get("manifest_version") != 3 or manifest.get("version") != version or catalog.version != version:
                raise ValueError
            minimum = manifest.get("minimum_chrome_version", "109")
            runtime_entry = manifest.get("background", {}).get("service_worker")
            if tuple(map(int, minimum.split("."))) > (109, 0, 5414, 120) or runtime_entry not in paths:
                raise ValueError
            return catalog
    except (BadZipFile, ValueError, RuntimeError, KeyError, TypeError, AttributeError, NotImplementedError, RecursionError):
        raise HTTPException(422, "请上传符合连接器协议、版本一致且兼容 Chrome 109 的扩展 ZIP") from None


def available(db, tenant_id):
    return select(Connector).where(Connector.tenant_id == tenant_id, Connector.deleted_at.is_(None))


def connector_view(row):
    return {"id": row.key, "slug": row.slug, "name": row.name, "description": row.description,
            "version": row.version, "build_id": row.build_id, "updated_at": row.updated_at, "kind": "custom", "protocol": "mcp",
            "tools": [tool["name"] for tool in row.tools]}


def custom_catalog(db, tenant_id):
    return [connector_view(row) for row in db.scalars(available(db, tenant_id).order_by(Connector.name, Connector.slug))]


def validate_bindings(db, tenant_id, capabilities):
    bound = {key.removeprefix(PREFIX) for key in capabilities.get("mcp", ()) if key.startswith(PREFIX)}
    if bound and set(db.scalars(available(db, tenant_id).where(Connector.slug.in_(bound)).with_only_columns(Connector.slug))) != bound:
        raise HTTPException(409, "选中的连接器已删除，请刷新智能体配置后重试")


@router.get("")
def list_connectors(request: Request, actor: Reader):
    with database(request).session() as db:
        return {"items": custom_catalog(db, actor.tenant_id), "can_manage": actor.allows(MANAGE_CUSTOM)}


@router.post("", status_code=201)
def publish(request: Request, actor: Publisher, package: UploadFile,
            name: Annotated[str, Form(min_length=1, max_length=128)],
            version: Annotated[Version, Form()],
            description: Annotated[str, Form(max_length=600)] = "",
            target: Annotated[Slug | None, Form()] = None):
    if not name.strip():
        raise HTTPException(422, "请填写连接器名称")
    content = package.file.read(PACKAGE_LIMIT + 1)
    if not package.filename or not package.filename.lower().endswith(".zip") or len(content) > PACKAGE_LIMIT:
        raise HTTPException(422, "请上传不超过 4 MB 的 ZIP")
    catalog = read_catalog(content, version)
    if target is not None and target != catalog.id:
        raise HTTPException(422, "新版安装包必须沿用原连接器 ID")
    with database(request).session() as db:
        lock_sharing(db, actor.tenant_id)
        row = db.get(Connector, (actor.tenant_id, catalog.id))
        if (target is None and row is not None) or (target is not None and (row is None or row.deleted_at is not None)):
            raise HTTPException(409, "该连接器 ID 已使用或已删除")
        if row is None:
            row = Connector(tenant_id=actor.tenant_id, slug=catalog.id)
            db.add(row)
        elif tuple(map(int, version.split("."))) <= tuple(map(int, row.version.split("."))):
            raise HTTPException(409, "版本号必须高于当前版本")
        elif row.build_id == catalog.build_id:
            raise HTTPException(409, "请重新打包并生成新的构建标识")
        row.name, row.description, row.version = name.strip(), description.strip(), version
        row.build_id = catalog.build_id
        row.tools = [tool.model_dump(mode="json") for tool in catalog.tools]
        row.archive, row.digest, row.updated_at = content, sha256(content).hexdigest(), now()
        record(db, request, action="connector.publish", kind="变更" if target else "新增",
               target_type="connector", target_id=row.key, target_name=row.name, changes={"version": version})
        result = connector_view(row)
        db.commit()
        return result


@router.get("/{slug}/download")
def download(slug: Slug, request: Request, actor: Reader):
    with database(request).session() as db:
        row = db.get(Connector, (actor.tenant_id, slug))
        if row is None or row.deleted_at is not None:
            raise HTTPException(404, "连接器已删除")
        return Response(row.archive, media_type="application/zip", headers={
            "Content-Disposition": f'attachment; filename="{slug}-{row.version}.zip"',
            "X-Content-Type-Options": "nosniff",
        })


@router.delete("/{slug}", status_code=204)
def remove(slug: Slug, request: Request, actor: Publisher, version: Version):
    with database(request).session() as db:
        lock_sharing(db, actor.tenant_id)
        row = db.get(Connector, (actor.tenant_id, slug))
        if row is None or row.deleted_at is not None:
            raise HTTPException(404, "连接器已删除")
        if row.version != version:
            raise HTTPException(409, "连接器版本已变更，请刷新后重试")
        row.deleted_at, row.archive = now(), None
        count = 0
        for agent in db.scalars(select(AgentRecord).where(AgentRecord.tenant_id == actor.tenant_id).execution_options(yield_per=100)):
            bindings = agent.capabilities.get("mcp", ())
            if row.key in bindings:
                agent.capabilities = {**agent.capabilities, "mcp": [key for key in bindings if key != row.key]}
                agent.version += 1
                agent.updated_at = row.deleted_at
                count += 1
        record(db, request, action="connector.delete", kind="删除", target_type="connector",
               target_id=row.key, target_name=row.name, changes={"removed_bindings": count})
        db.commit()


@dataclass(frozen=True)
class CustomTool:
    connector: Connector
    tool: Tool
    definition: dict


def configured_tools(db, tenant_id, connector_ids):
    slugs = [key.removeprefix(PREFIX) for key in connector_ids if key.startswith(PREFIX)]
    tools = {}
    if not slugs:
        return tools
    for row in db.scalars(available(db, tenant_id).where(Connector.slug.in_(slugs)).order_by(Connector.slug)):
        for entry in row.tools:
            tool = Tool.model_validate(entry)
            name = f"mcp_custom_{row.slug}__{tool.name}"
            tools[name] = CustomTool(row, tool, {"type": "function", "function": {
                "name": name, "description": tool.description,
                "parameters": {"type": "object", "properties": {key: item.schema() for key, item in tool.parameters.items()},
                               "required": [key for key, item in tool.parameters.items() if item.required],
                               "additionalProperties": False},
            }})
    return tools


class Action(BaseModel):
    slug: Slug
    version: Version
    build_id: str
    digest: str
    tool: Slug
    arguments: dict[str, JsonValue]


class Workspace(BaseModel):
    client_id: UUID


class Claim(Workspace):
    scope: tuple[str, str]


class Completion(Workspace):
    text: str | None = Field(default=None, max_length=8000)
    error: str | None = Field(default=None, min_length=1, max_length=500)

    @model_validator(mode="after")
    def one_outcome(self):
        if (self.text is None) == (self.error is None):
            raise ValueError("只可提交工具结果或错误")
        return self


def validate_job(db, actor, session_id, turn_id, command):
    usable_turn(db, actor, session_id, turn_id, connector=PREFIX + command["slug"])
    row = db.get(Connector, (actor.tenant_id, command["slug"]), populate_existing=True)
    if row is None or row.deleted_at is not None:
        raise HTTPException(409, "连接器已删除")
    if row.digest != command["digest"]:
        raise HTTPException(409, "连接器已更新，请使用最新版本重新发送消息")


async def call_tool(database, digest, client, session_id, turn_id, entry, arguments):
    import json

    if client is None:
        return {"error": "请在当前浏览器安装并启用此连接器"}
    parameters = entry.tool.parameters
    if any(key not in parameters or not parameters[key].accepts(value) for key, value in arguments.items()) or any(
        item.required and key not in arguments for key, item in parameters.items()
    ):
        return {"error": "连接器工具的参数无效"}
    try:
        if len(json.dumps(arguments, allow_nan=False)) > 16000:
            return {"error": "连接器工具的参数过大"}
    except (ValueError, RecursionError):
        return {"error": "连接器工具的参数无效"}
    command = Action(slug=entry.connector.slug, version=entry.connector.version, digest=entry.connector.digest,
                     build_id=entry.connector.build_id, tool=entry.tool.name, arguments=arguments)

    def submit():
        with database.session() as db, db.begin():
            actor = principal_for_digest(db, digest)
            if not actor.allows("agents.read"):
                raise HTTPException(403, "当前账号无权使用此连接器")
            validate_job(db, actor, session_id, turn_id, command.model_dump())
            return add_job(db, actor, str(client), session_id, turn_id, command, "custom", timeout=TIMEOUT)

    def receive(job_id):
        with database.session() as db:
            actor = principal_for_digest(db, digest)
            if not actor.allows("agents.read"):
                raise HTTPException(403, "当前账号无权使用此连接器")
            validate_job(db, actor, session_id, turn_id, command.model_dump())
            job = db.get(BrowserJob, job_id)
            return job.result if job and job.status == "done" else None

    return await await_browser_job(database, submit, receive, "连接器未响应，请确认已启用此扩展的最新版本",
                                   timeout=TIMEOUT)


def workspace_jobs(actor, client_id):
    return (BrowserJob.kind == "custom", BrowserJob.tenant_id == actor.tenant_id, BrowserJob.user_id == actor.user_id,
            BrowserJob.client_id == str(client_id), BrowserJob.expires_at > now())


def claim_one(database, actor, payload, digest):
    with database.session() as db, db.begin():
        job = db.scalar(select(BrowserJob).where(*workspace_jobs(actor, payload.client_id), BrowserJob.status == "queued")
                        .order_by(BrowserJob.expires_at, BrowserJob.id).limit(1).with_for_update(skip_locked=True))
        if job is None:
            return None
        fresh_actor = principal_for_digest(db, digest)
        if (fresh_actor.tenant_id, fresh_actor.user_id) != (actor.tenant_id, actor.user_id):
            raise HTTPException(403, "连接器所属账号已变更")
        try:
            if not fresh_actor.allows("agents.read"):
                raise HTTPException(403, "当前账号无权使用此连接器")
            validate_job(db, fresh_actor, job.session_id, job.turn_id, job.command)
        except HTTPException as error:
            job.status, job.result = "done", {"error": error.detail}
            return None
        job.status = "executing"
        return {"id": job.id, "slug": job.command["slug"], "version": job.command["version"],
                "build_id": job.command["build_id"], "tool": job.command["tool"], "arguments": job.command["arguments"]}


@router.post("/jobs/claim")
async def claim(request: Request, payload: Claim, actor: Reader):
    if payload.scope != (actor.tenant_id, actor.user_id):
        raise HTTPException(403, "连接器所属账号已变更")
    db = database(request)
    digest = token_digest(token_from_request(request))
    deadline = monotonic() + 15
    while True:
        job = await anyio.to_thread.run_sync(claim_one, db, actor, payload, digest)
        if job is not None:
            return job
        if monotonic() >= deadline or await request.is_disconnected():
            return Response(status_code=204)
        await anyio.sleep(1.5)


@router.post("/jobs/{job_id}/finish", status_code=204)
def finish(job_id: str, request: Request, payload: Completion, actor: Reader):
    with database(request).session() as db, db.begin():
        job = db.scalar(select(BrowserJob).where(*workspace_jobs(actor, payload.client_id), BrowserJob.id == job_id,
                                                  BrowserJob.status == "executing").with_for_update())
        if job is None:
            raise HTTPException(404, "连接器任务已结束")
        validate_job(db, actor, job.session_id, job.turn_id, job.command)
        job.status, job.result = "done", payload.model_dump(exclude={"client_id"}, exclude_none=True)
