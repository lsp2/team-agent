"""Versioned per-tenant data catalogs and Chrome extension ZIP distribution."""

from datetime import datetime, timezone
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from zlib import error as DecompressionError
from urllib.parse import quote
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile

from pydantic import BaseModel, ConfigDict, Field
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from starlette.concurrency import run_in_threadpool
from sqlalchemy import DateTime, ForeignKey, Integer, JSON, String, select
from sqlalchemy.orm import Mapped, mapped_column

from app.browser_extension.releases import PUBLISH_PERMISSION, database
from app.db import Base
from app.extension_versions import VERSION_PATTERN, next_release_number, release_number, version_order
from app.identity import Principal, require
from app.identity.audit import record
from app.identity.models import Tenant
from .config import Catalog

router = APIRouter(prefix="/connectors/data-extension", tags=["data extension"])
ASSETS = Path(__file__).with_name("assets")
STUDIO = Path(__file__).with_name("dist")
MAX_ARCHIVE = 768 * 1024
MAX_CATALOG = 512 * 1024
BUILTIN = json.loads((ASSETS / "manifest.json").read_text())["version"]
BUILTIN_PATCH = version_order(BUILTIN)


class DataRelease(Base):
    __tablename__ = "data_extension_releases"

    tenant_id: Mapped[str] = mapped_column(ForeignKey("identity_tenants.id"), primary_key=True)
    patch: Mapped[int] = mapped_column(Integer, primary_key=True)
    catalog: Mapped[dict] = mapped_column(JSON)
    description: Mapped[str] = mapped_column(String(2000))
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class DataCatalogRelease(Base):
    __tablename__ = "data_extension_catalogs"

    tenant_id: Mapped[str] = mapped_column(ForeignKey("identity_tenants.id"), primary_key=True)
    revision: Mapped[int] = mapped_column(Integer)
    catalog: Mapped[dict] = mapped_column(JSON)
    description: Mapped[str] = mapped_column(String(2000))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


def latest(db, tenant_id):
    return db.scalar(select(DataRelease).where(DataRelease.tenant_id == tenant_id)
                     .order_by(DataRelease.patch.desc()).limit(1))


def release_patch(row):
    return max(row.patch, BUILTIN_PATCH) if row else BUILTIN_PATCH


def release_version(row):
    return release_number(release_patch(row))


def catalog_from(row):
    return Catalog.model_validate(row.catalog) if row else Catalog()


def fingerprint(catalog, version):
    data = json.dumps(catalog.model_dump(mode="json"), ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return sha256(f"{version}\n{package_revision()}\n{data}".encode()).hexdigest()


def can_publish(principal):
    return principal.allows(PUBLISH_PERMISSION) and principal.allows("uploads.write")


def metadata(row, principal):
    patch = release_patch(row)
    catalog = catalog_from(row)
    return {
        "version": release_version(row), "next_version": next_release_number(patch),
        "description": row.description if row else "", "published_at": row.published_at.isoformat() if row else None,
        "can_publish": can_publish(principal), "tool_count": len(catalog.tools),
        "fingerprint": fingerprint(catalog, release_version(row)), "package_revision": package_revision(),
    }


def package_files():
    files = {file.name: file for file in ASSETS.iterdir() if file.is_file() and file.name != "manifest.json"}
    if not (STUDIO / "extension-studio.html").is_file():
        raise HTTPException(503, "数据接口扩展配置页尚未构建")
    for file in STUDIO.rglob("*"):
        if file.is_file():
            files["studio/" + file.relative_to(STUDIO).as_posix()] = file
    return dict(sorted(files.items()))


@lru_cache(maxsize=1)
def package_revision():
    digest = sha256((ASSETS / "manifest.json").read_bytes())
    for name, file in package_files().items():
        digest.update(name.encode())
        digest.update(sha256(file.read_bytes()).digest())
    return digest.hexdigest()


def manifest_for(version):
    manifest = json.loads((ASSETS / "manifest.json").read_text())
    manifest["version"] = version
    return manifest


def package_catalog(catalog, version, *, starter=False):
    files = package_files()
    bundle = {"version": version, "fingerprint": fingerprint(catalog, version),
              "package_revision": package_revision(), **catalog.model_dump(mode="json")}
    if starter:
        bundle["starter"] = True
    output = BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as archive:
        for name, file in files.items():
            archive.write(file, name)
        archive.writestr("manifest.json", json.dumps(manifest_for(version), ensure_ascii=False))
        archive.writestr("package-files.json", json.dumps(list(files)))
        archive.writestr("tools.json", json.dumps(bundle, ensure_ascii=False, separators=(",", ":")))
    return output.getvalue()


def archive_catalog(data, version):
    files = package_files()
    metadata = {"manifest.json", "package-files.json", "tools.json"}
    try:
        with ZipFile(BytesIO(data)) as archive:
            entries = archive.infolist()
            if (len(entries) != len(files) + len(metadata) or set(archive.namelist()) != set(files) | metadata
                    or any(entry.flag_bits & 1 for entry in entries)):
                raise ValueError
            if any(archive.getinfo(name).file_size > MAX_CATALOG for name in metadata):
                raise ValueError
            if json.loads(archive.read("manifest.json")) != manifest_for(version):
                raise ValueError
            if json.loads(archive.read("package-files.json")) != list(files):
                raise ValueError
            for name, file in files.items():
                if archive.getinfo(name).file_size != file.stat().st_size or archive.read(name) != file.read_bytes():
                    raise ValueError
            bundle = json.loads(archive.read("tools.json"))
            if not isinstance(bundle, dict) or bundle.pop("version", None) != version:
                raise ValueError
            digest = bundle.pop("fingerprint", None)
            bundle.pop("starter", None)
            bundle.pop("package_revision", None)
            catalog = Catalog.model_validate(bundle)
            if digest is not None and digest != fingerprint(catalog, version):
                raise ValueError
            return catalog
    except (BadZipFile, ValueError, RuntimeError, NotImplementedError, UnicodeError, RecursionError, DecompressionError):
        raise HTTPException(422, "请使用已安装最新版扩展的工具配置重新打包，检查版本和工具定义") from None


def download(data, version):
    return Response(data, media_type="application/zip", headers={
        "Content-Disposition": f'attachment; filename="team-agent-data-{version}.zip"; ' + "filename*=UTF-8''" + quote(f'数据接口扩展-{version}.zip'),
        "X-Content-Type-Options": "nosniff",
    })


@router.get("")
def status(request: Request, actor: Principal = Depends(require())):
    with database(request).session() as db:
        package = latest(db, actor.tenant_id)
        config = db.get(DataCatalogRelease, actor.tenant_id)
        return {**metadata(package, actor), "configuration": config_metadata(config, package, actor)}


@router.get("/catalog.json")
def download_catalog(request: Request, actor: Principal = Depends(require("agents.read"))):
    with database(request).session() as db:
        package = latest(db, actor.tenant_id)
        config = db.get(DataCatalogRelease, actor.tenant_id)
        payload = catalog_payload(config, package, actor)
    return Response(json.dumps(payload, ensure_ascii=False), media_type="application/json",
                    headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


def config_metadata(config, package, actor):
    updated = config.updated_at if config else package.published_at if package else None
    return {
        "can_publish": actor.allows(PUBLISH_PERMISSION),
        "account": [actor.tenant_id, actor.user_id],
        "revision": config.revision if config else package.patch if package else None,
        "description": (config or package).description if config or package else "",
        "updated_at": (updated if updated.tzinfo else updated.replace(tzinfo=timezone.utc)).isoformat() if updated else None,
    }


def catalog_payload(config, package, actor):
    row = config or package
    return {
        **config_metadata(config, package, actor),
        "catalog": catalog_from(row).model_dump(mode="json") if row else None,
        "next_version": next_release_number(release_patch(package)),
    }


class CatalogPublication(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    catalog: Catalog
    description: str = Field(default="", max_length=2000)


def publish_catalog(request, data, revision, actor):
    try:
        publication = CatalogPublication.model_validate_json(data)
        catalog = publication.catalog
        description = publication.description.strip()
    except (ValueError, RecursionError):
        raise HTTPException(422, "平台或业务工具定义无效，请检查配置") from None

    if len(catalog.model_dump_json().encode()) > MAX_CATALOG:
        raise HTTPException(413, "工具配置不能超过 512 KiB")
    with database(request).session() as db, db.begin():
        db.scalar(select(Tenant.id).where(Tenant.id == actor.tenant_id).with_for_update())
        package = latest(db, actor.tenant_id)
        current = db.get(DataCatalogRelease, actor.tenant_id)
        if current and current.catalog == catalog.model_dump(mode="json") and current.description == description:
            return config_metadata(current, package, actor)
        if config_metadata(current, package, actor)["revision"] != revision:
            raise HTTPException(409, "远程配置已更新，请刷新后重新发布")
        if current is None:
            # Package revisions are positive, including for older deployed remote catalogs.
            current = DataCatalogRelease(tenant_id=actor.tenant_id, revision=0)
            db.add(current)
        current.revision -= 1
        current.catalog = catalog.model_dump(mode="json")
        current.description = description
        current.updated_at = datetime.now(timezone.utc)
        record(db, request, action="connector.publish", kind="新增", target_type="connector",
               target_id="local.data", target_name="数据接口扩展",
               changes={"revision": current.revision, "tools": len(catalog.tools)})
        return config_metadata(current, package, actor)


@router.post("/catalog.json")
async def upload_catalog(request: Request, tenant_id: str, user_id: str, revision: int | None = None,
                         actor: Principal = Depends(require(PUBLISH_PERMISSION))):
    if (tenant_id, user_id) != (actor.tenant_id, actor.user_id):
        raise HTTPException(409, "工作台账号已切换，请刷新后重试")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_CATALOG + 16 * 1024:
            raise HTTPException(413, "配置文件超过大小限制")
        data.extend(chunk)
    return await run_in_threadpool(publish_catalog, request, data, revision, actor)


@router.get("/download")
def download_latest(request: Request, actor: Principal = Depends(require())):
    with database(request).session() as db:
        row = latest(db, actor.tenant_id)
        version = release_version(row)
        catalog = catalog_from(row)
    return download(package_catalog(catalog, version, starter=row is None), version)


def require_publish(actor):
    if not can_publish(actor):
        raise HTTPException(403, "当前账号无权发布数据接口扩展")


def expected_version(row, version):
    patch = release_patch(row)
    if not (expected := next_release_number(patch)) or version != expected:
        raise HTTPException(409, "版本已变更或达到上限，请刷新后重新打包")
    return patch + 1


def publish(request, data, version, description, actor):
    catalog = archive_catalog(data, version)
    with database(request).session() as db, db.begin():
        db.scalar(select(Tenant.id).where(Tenant.id == actor.tenant_id).with_for_update())
        current = latest(db, actor.tenant_id)
        if current and release_number(current.patch) == version and catalog_from(current) == catalog:
            return metadata(current, actor)
        row = DataRelease(tenant_id=actor.tenant_id, patch=expected_version(current, version),
                          catalog=catalog.model_dump(mode="json"), description=description.strip(),
                          published_at=datetime.now(timezone.utc))
        db.add(row)
        record(db, request, action="connector.publish", kind="新增", target_type="connector",
               target_id=version, target_name="数据接口扩展",
               changes={"version": version, "tools": len(catalog.tools)})
        return metadata(row, actor)


@router.post("/releases", status_code=201)
async def upload_release(request: Request, version: str = Query(pattern=VERSION_PATTERN), description: str = Query("", max_length=2000),
                         actor: Principal = Depends(require(PUBLISH_PERMISSION))):
    require_publish(actor)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_ARCHIVE:
            raise HTTPException(413, "数据接口扩展包不能超过 768 KiB")
        data.extend(chunk)
    return await run_in_threadpool(publish, request, data, version, description, actor)
