"""Catalog and releases for the standalone browser script extension."""

from datetime import datetime, timezone
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from typing import Literal
from urllib.parse import quote
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator, model_validator
from sqlalchemy import DateTime, ForeignKey, Integer, JSON, String, select
from sqlalchemy.orm import Mapped, mapped_column
from starlette.concurrency import run_in_threadpool

from app.browser_extension.releases import PUBLISH_PERMISSION, database
from app.data_extension.config import Identifier, Label, check_url
from app.db import Base
from app.extension_versions import VERSION_PATTERN, next_release_number, release_number, version_order
from app.identity import Principal, require
from app.identity.models import Tenant
from app.providers import ModelProvider
from app.schemas import Chat

CONNECTOR = "local.browser_scripts"
NAME = "浏览器远程执行"
ASSETS = Path(__file__).with_name("assets")
STUDIO = Path(__file__).with_name("dist")
MANIFEST = json.loads((ASSETS / "manifest.json").read_text(encoding="utf-8"))
BUILTIN_PATCH = version_order(MANIFEST["version"])
LIMIT = 768 * 1024
router = APIRouter(prefix="/connectors/browser-scripts", tags=["browser scripts"])


class Definition(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class Program(Definition):
    runtime: Literal["legacy", "sandbox"] = "legacy"
    source: str = Field(min_length=1, max_length=12000)
    parameters: dict[Identifier, Label] = Field(default_factory=dict, max_length=16)
    method: Literal["GET", "POST"] = "GET"
    endpoint: str = Field(default="", max_length=1024)
    selector: str = Field(default="", max_length=300)

    @model_validator(mode="after")
    def sandbox_scope(self):
        if self.runtime == "sandbox" and (self.endpoint or self.selector or self.parameters or self.method != "GET"):
            raise ValueError("独立脚本只使用沙箱提供的页面快照")
        return self

    @field_validator("endpoint")
    @classmethod
    def relative_endpoint(cls, value):
        if value and (not value.startswith("/") or value.startswith("//") or
                      any(ch in value for ch in ("\\", "?", "#")) or any(ord(ch) <= 32 for ch in value)):
            raise ValueError("接口路径须为以 / 开头的同源路径")
        return value


class ToolDraft(Definition):
    id: Identifier
    name: Label
    description: str = Field(min_length=1, max_length=600)
    script: Literal["page_headings", "table_rows", "custom"]
    program: Program | None = None

    @model_validator(mode="after")
    def script_has_body(self):
        if (self.script == "custom") != (self.program is not None):
            raise ValueError("自定义工具必须提供脚本")
        return self


class Tool(ToolDraft):
    page_url: HttpUrl

    @field_validator("page_url")
    @classmethod
    def page_address(cls, url):
        return check_url(url, allow_fragment=True)


class Catalog(Definition):
    tools: list[Tool] = Field(default_factory=list, max_length=32)

    @model_validator(mode="after")
    def unique_tools(self):
        if len({tool.id for tool in self.tools}) != len(self.tools):
            raise ValueError("工具标识不能重复")
        if len(self.model_dump_json().encode()) > 128 * 1024:
            raise ValueError("脚本目录超过 128 KiB")
        return self


class CatalogUpdate(Catalog):
    revision: int | None = None
    account: tuple[str, str]


class ScriptRelease(Base):
    __tablename__ = "browser_script_releases"
    tenant_id: Mapped[str] = mapped_column(ForeignKey("identity_tenants.id"), primary_key=True)
    patch: Mapped[int] = mapped_column(Integer, primary_key=True)
    catalog: Mapped[dict] = mapped_column(JSON)
    description: Mapped[str] = mapped_column(String(2000))
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


def latest(db, tenant_id):
    return db.scalar(select(ScriptRelease).where(ScriptRelease.tenant_id == tenant_id)
                     .order_by(ScriptRelease.patch.desc()).limit(1))


def catalog_from(row):
    return Catalog.model_validate(row.catalog) if row else Catalog()


def revision(row):
    return row.patch if row else None


def version(row):
    return release_number(max(BUILTIN_PATCH, row.patch) if row else BUILTIN_PATCH)


def can_publish(actor):
    return actor.allows(PUBLISH_PERMISSION) and actor.allows("uploads.write")


def metadata(row, actor):
    return {
        "version": version(row), "next_version": next_release_number(version_order(version(row))),
        "description": row.description if row else "",
        "published_at": row.published_at.isoformat() if row else None,
        "can_publish": can_publish(actor), "package_revision": package_revision(),
    }


def studio_catalog(row, actor):
    return {**catalog_from(row).model_dump(mode="json"), **metadata(row, actor),
            "revision": revision(row), "account": [actor.tenant_id, actor.user_id]}


def package_files():
    if not (STUDIO / "browser-script-studio.html").is_file():
        raise HTTPException(503, "浏览器远程执行配置页尚未构建")
    files = {item.name: item for item in ASSETS.iterdir() if item.is_file() and item.name != "manifest.json"}
    files.update({"studio/" + item.relative_to(STUDIO).as_posix(): item for item in STUDIO.rglob("*") if item.is_file()})
    return dict(sorted(files.items()))


@lru_cache(maxsize=1)
def package_revision():
    digest = sha256(json.dumps(MANIFEST, sort_keys=True).encode())
    for name, path in package_files().items():
        digest.update(name.encode())
        digest.update(sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def package(row):
    output = BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as zip_file:
        for name, path in package_files().items():
            zip_file.write(path, name)
        zip_file.writestr("manifest.json", json.dumps({**MANIFEST, "version": version(row)}, ensure_ascii=False))
        zip_file.writestr("tools.json", catalog_from(row).model_dump_json())
        zip_file.writestr("package-files.json", json.dumps(list(package_files())))
        zip_file.writestr("package-revision.json", json.dumps(package_revision()))
    return output.getvalue()


def read_release(data, target_version):
    files = package_files()
    try:
        with ZipFile(BytesIO(data)) as archive:
            entries = archive.infolist()
            names = set(files) | {"manifest.json", "tools.json", "package-files.json", "package-revision.json"}
            if len(entries) != len(names) or set(archive.namelist()) != names or any(e.flag_bits & 1 for e in entries):
                raise ValueError
            if archive.getinfo("manifest.json").file_size > 8192 or archive.getinfo("tools.json").file_size > 128 * 1024:
                raise ValueError
            if archive.getinfo("package-files.json").file_size > 8192 or json.loads(archive.read("package-files.json")) != list(files):
                raise ValueError
            if archive.getinfo("package-revision.json").file_size > 100 or json.loads(archive.read("package-revision.json")) != package_revision():
                raise ValueError
            manifest = json.loads(archive.read("manifest.json"))
            if not isinstance(manifest, dict) or manifest.pop("version", None) != target_version:
                raise ValueError
            if manifest != {key: value for key, value in MANIFEST.items() if key != "version"}:
                raise ValueError
            if any(archive.getinfo(name).file_size != path.stat().st_size or archive.read(name) != path.read_bytes()
                   for name, path in files.items()):
                raise ValueError
            return Catalog.model_validate_json(archive.read("tools.json"))
    except (BadZipFile, ValueError, UnicodeError, RuntimeError, NotImplementedError):
        raise HTTPException(422, "请上传由当前浏览器远程执行扩展打包的 ZIP") from None


def publish(request, actor, catalog, *, expected_revision=None, target_version=None, description=""):
    if not can_publish(actor):
        raise HTTPException(403, "当前账号无权发布浏览器远程执行工具")
    with database(request).session() as db, db.begin():
        db.scalar(select(Tenant.id).where(Tenant.id == actor.tenant_id).with_for_update())
        current = latest(db, actor.tenant_id)
        next_version = metadata(current, actor)["next_version"]
        if not next_version or (target_version is not None and target_version != next_version):
            raise HTTPException(409, "浏览器远程执行版本已变化，请刷新后重试")
        if target_version is None:
            if revision(current) != expected_revision:
                raise HTTPException(409, "工具目录已更新，请刷新后重试")
            if catalog_from(current) == catalog:
                return studio_catalog(current, actor)
        row = ScriptRelease(tenant_id=actor.tenant_id, patch=version_order(next_version),
                            catalog=catalog.model_dump(mode="json"), description=description,
                            published_at=datetime.now(timezone.utc))
        db.add(row)
        return studio_catalog(row, actor)


@router.get("")
def status(request: Request, actor: Principal = Depends(require())):
    with database(request).session() as db:
        return metadata(latest(db, actor.tenant_id), actor)


@router.get("/download")
def download(request: Request, actor: Principal = Depends(require())):
    with database(request).session() as db:
        row = latest(db, actor.tenant_id)
        filename = quote(f"{NAME}-{version(row)}.zip")
        return Response(package(row), media_type="application/zip", headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{filename}", "X-Content-Type-Options": "nosniff",
        })


@router.get("/catalog")
def read_catalog(request: Request, actor: Principal = Depends(require("agents.read"))):
    with database(request).session() as db:
        return studio_catalog(latest(db, actor.tenant_id), actor)


@router.put("/catalog")
def write_catalog(request: Request, payload: CatalogUpdate, actor: Principal = Depends(require(PUBLISH_PERMISSION))):
    if payload.account != (actor.tenant_id, actor.user_id):
        raise HTTPException(409, "工作台账号已切换，请刷新工具配置")
    return publish(request, actor, Catalog(tools=payload.tools), expected_revision=payload.revision)


@router.post("/releases", status_code=201)
async def upload(request: Request, version: str = Query(pattern=VERSION_PATTERN), description: str = Query("", max_length=2000),
                 actor: Principal = Depends(require(PUBLISH_PERMISSION))):
    if not can_publish(actor):
        raise HTTPException(403, "当前账号无权发布浏览器远程执行工具")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > LIMIT:
            raise HTTPException(413, "扩展包不能超过 768 KiB")
        body.extend(chunk)
    catalog = await run_in_threadpool(read_release, body, version)
    return await run_in_threadpool(publish, request, actor, catalog, target_version=version, description=description)


DRAFT_INSTRUCTIONS = (
    "仅返回工具定义 JSON，含 id（小写字母开头，最多28位小写字母数字下划线）、name、description、script（custom）、"
    "program（含 runtime 固定 sandbox、source）。"
    "source 是 async 函数体，使用 page，必须 return 可序列化结果。"
    "await page.snapshot() 读取当前页标题和章节，await page.table(1) 读取第一张可见表格。"
    "快照字段 title、headings；表格字段 columns、rows、truncated。"
    "可使用 JavaScript 条件、循环、map、filter、排序。不能访问原始 DOM、网络或浏览器 API。"
    "如已提供现有代码，按需求修改。"
)


class DraftRequest(Definition):
    task: str = Field(min_length=1, max_length=1200)
    source: str = Field(default="", max_length=12000)


@router.post("/draft", response_model=ToolDraft)
async def draft(request: Request, payload: DraftRequest, actor: Principal = Depends(require("agents.write"))):
    config = request.app.state.config
    if not config.browser_script_model_url or not config.browser_script_model_name:
        raise HTTPException(503, "浏览器远程执行草稿模型尚未配置")
    model = ModelProvider(request.app.state.skills_client, config.browser_script_model_url, config.browser_script_model_key)
    result = await model.chat(Chat(model=config.browser_script_model_name, messages=[
        {"role": "system", "content": DRAFT_INSTRUCTIONS},
        {"role": "user", "content": payload.task + ("\n现有代码：\n" + payload.source if payload.source else "")},
    ]))
    answer = result.choices[0].message.content.strip() if result.choices else ""
    if answer.startswith("```") and answer.endswith("```"):
        answer = answer.partition("\n")[2].removesuffix("```").strip()
    try:
        if len(answer) > 20000:
            raise ValueError
        return ToolDraft.model_validate_json(answer)
    except ValueError:
        raise HTTPException(422, "模型返回的脚本工具格式无效") from None
