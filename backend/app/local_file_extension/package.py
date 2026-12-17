"""Tenant releases for the native installer and Chrome ZIP; legacy CRX remains readable."""
from contextlib import suppress
from datetime import datetime, timezone
from io import BytesIO
import json
import logging
from pathlib import Path
import re
import struct
from typing import Annotated, Literal
from uuid import uuid4
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo
from zlib import crc32

from cryptography.exceptions import InvalidSignature
from fastapi import APIRouter, Depends, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy import DateTime, ForeignKey, Integer, String, select
from sqlalchemy.orm import Mapped, mapped_column

from app.browser_extension.releases import PUBLISH_PERMISSION, database, object_store
from app.db import Base
from app.extension_versions import VERSION_PATTERN, next_release_number, release_number, version_order
from app.identity import Principal, require
from app.identity.audit import record
from app.identity.models import Tenant
from .crx import verify_crx

router = APIRouter(prefix="/connectors/local-files", tags=["local-file connector"])
Reader = Annotated[Principal, Depends(require("agents.read"))]
Publisher = Annotated[Principal, Depends(require(PUBLISH_PERMISSION))]
DIST = Path(__file__).with_name("dist")
ASSET_MANIFEST = Path(__file__).with_name("assets") / "manifest.json"
MANIFEST = json.loads(ASSET_MANIFEST.read_text(encoding="utf-8"))
logger = logging.getLogger(__name__)
MAX_PACKAGE = 8 * 1024 * 1024
ARTIFACTS = {
    "client": ("TeamAgent.LocalFiles.exe", "application/octet-stream"),
    "extension": ("TeamAgent.LocalFiles.zip", "application/zip"),
}

LEGACY_EXTENSION = "TeamAgent.LocalFiles.crx"


def builtin_artifact(kind):
    name, content_type = ARTIFACTS[kind]
    if kind == "extension" and not (DIST / name).is_file() and (DIST / LEGACY_EXTENSION).is_file():
        return LEGACY_EXTENSION, "application/x-chrome-extension"
    return name, content_type


def extension_payload(name, data):
    if name == LEGACY_EXTENSION:
        return verify_crx(data, MANIFEST["key"])
    with ZipFile(BytesIO(data)) as archive:
        extension_entries(archive)
        manifest = json.loads(archive.read("manifest.json"))
    if (not isinstance(manifest, dict) or manifest.get("manifest_version") != 3 or manifest.get("key") != MANIFEST["key"]
            or not re.fullmatch(VERSION_PATTERN, manifest.get("version", ""))):
        raise ValueError("Extension ID or version invalid")
    return manifest["version"], data


def release_members(archive):
    names = set(archive.namelist())
    expected = {ARTIFACTS["client"][0], ARTIFACTS["extension"][0]}
    legacy = {ARTIFACTS["client"][0], LEGACY_EXTENSION}
    if len(archive.infolist()) != 2 or names not in (expected, legacy):
        raise ValueError("Unexpected release members")
    return ARTIFACTS["extension"][0] if ARTIFACTS["extension"][0] in names else LEGACY_EXTENSION


class WindowsZipEntry(ZipInfo):
    def __init__(self, name):
        super().__init__(name)
        self.create_system = 0
        self.compress_type = ZIP_DEFLATED
        # Win7 Explorer reads the local ANSI code page. Modern tools can read the Unicode Path field.
        codepage_name = name.encode("gbk")
        unicode_path = struct.pack("<BI", 1, crc32(codepage_name)) + name.encode("utf-8")
        self.extra = struct.pack("<HH", 0x7075, len(unicode_path)) + unicode_path

    def _encodeFilenameFlags(self):
        return self.filename.encode("gbk"), self.flag_bits


class LocalFileRelease(Base):
    __tablename__ = "local_file_connector_releases"

    tenant_id: Mapped[str] = mapped_column(ForeignKey("identity_tenants.id"), primary_key=True)
    patch: Mapped[int] = mapped_column(Integer, primary_key=True)
    object_key: Mapped[str] = mapped_column(String(256))
    description: Mapped[str] = mapped_column(String(2000))
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


def builtin_version():
    return json.loads(ASSET_MANIFEST.read_text(encoding="utf-8"))["version"]


def latest(session, tenant_id, builtin):
    return session.scalar(select(LocalFileRelease).where(
        LocalFileRelease.tenant_id == tenant_id, LocalFileRelease.patch >= version_order(builtin),
    ).order_by(LocalFileRelease.patch.desc()).limit(1))


def metadata(row, principal, builtin):
    return {
        "version": release_number(row.patch) if row else builtin,
        "next_version": next_release_number(row.patch if row else version_order(builtin)),
        "description": row.description if row else "包含 Windows 客户端 EXE 和独立的 Chrome 扩展 ZIP。",
        "published_at": row.published_at.isoformat() if row else None,
        "can_publish": principal.allows(PUBLISH_PERMISSION) and principal.allows("uploads.write"),
        "downloads": {kind: row is not None or (DIST / builtin_artifact(kind)[0]).is_file() for kind in ARTIFACTS},
    }


def extension_entries(archive):
    entries = archive.infolist()
    names = {item.filename.casefold() for item in entries}
    if (len(entries) > 128 or len(names) != len(entries)
            or sum(item.file_size for item in entries) > MAX_PACKAGE
            or any(not re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]*[a-zA-Z0-9_-]", item.filename)
                   or re.match(r"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)", item.filename, re.IGNORECASE)
                   or item.flag_bits & 1 for item in entries)):
        raise ValueError("Invalid unpacked Chrome extension entries")
    return entries


def inspect_release(payload, version):
    try:
        with ZipFile(BytesIO(payload)) as archive:
            entries = archive.infolist()
            extension_name = release_members(archive)
            if sum(item.file_size for item in entries) > MAX_PACKAGE:
                raise ValueError("Uncompressed release is too large")
            client = archive.read(ARTIFACTS["client"][0])
            extension = archive.read(extension_name)
            if len(client) < 64 or client[:2] != b"MZ":
                raise ValueError("Invalid Windows installer")
            pe = int.from_bytes(client[60:64], "little")
            if not 64 <= pe <= len(client) - 4 or client[pe:pe+4] != b"PE\0\0":
                raise ValueError("Invalid Windows executable header")
            actual, extension_zip = extension_payload(extension_name, extension)
            if extension_zip not in client:
                raise ValueError("Installer and ZIP contain different extensions")
            with ZipFile(BytesIO(extension_zip)) as unpacked:
                extension_entries(unpacked)
    except (BadZipFile, KeyError, IndexError, ValueError, TypeError, RuntimeError, InvalidSignature, NotImplementedError):
        raise HTTPException(422, "请上传包含 Windows EXE 和同版本扩展 ZIP 的发布包（兼容旧 CRX）") from None
    if actual != version:
        raise HTTPException(422, f"扩展版本为 {actual}，请使用 {version} 打包")


@router.get("")
def local_file_release(request: Request, principal: Reader):
    builtin = builtin_version()
    with database(request).session() as session:
        return metadata(latest(session, principal.tenant_id, builtin), principal, builtin)


@router.get("/download")
def download_release(request: Request, principal: Reader):
    builtin = builtin_version()
    with database(request).session() as session:
        row = latest(session, principal.tenant_id, builtin)
        key = row.object_key if row else None
        version = release_number(row.patch) if row else builtin
    client_name = ARTIFACTS["client"][0]
    extension_name = builtin_artifact("extension")[0]
    if key is None:
        try:
            client = (DIST / client_name).read_bytes()
            extension = (DIST / extension_name).read_bytes()
        except FileNotFoundError:
            raise HTTPException(404, "本地文件连接器安装包尚未构建") from None
    else:
        with ZipFile(BytesIO(read_release_archive(request, key))) as stored:
            client = stored.read(client_name)
            extension_name = release_members(stored)
            extension = stored.read(extension_name)
    try:
        extension_version, payload = extension_payload(extension_name, extension)
        if extension_version != version:
            raise ValueError("Extension and release versions differ")
        output = BytesIO()
        with ZipFile(BytesIO(payload)) as unpacked:
            extension_entries(unpacked)
        filename = f"本地文件处理器-{version}"
        with ZipFile(output, "w", ZIP_DEFLATED) as bundle:
            bundle.writestr(WindowsZipEntry(filename + ".exe"), client)
            bundle.writestr(WindowsZipEntry(filename + ".zip"), payload)
        content = output.getvalue()
    except (InvalidSignature, BadZipFile, ValueError, KeyError, TypeError, RuntimeError, NotImplementedError):
        logger.warning("Failed to assemble local file connector download for release %s", version, exc_info=True)
        raise HTTPException(503, "本地文件连接器发布包无效") from None
    return Response(content, media_type="application/zip", headers={
        "Content-Disposition": f'attachment; filename="local-file-processor-{version}.zip"',
        "X-Content-Type-Options": "nosniff",
    })


@router.get("/download/{kind}")
def local_file_download(kind: Literal["client", "extension"], request: Request, principal: Reader):
    name, content_type = builtin_artifact(kind)
    with database(request).session() as session:
        row = latest(session, principal.tenant_id, builtin_version())
        key = row.object_key if row else None
    headers = {"Content-Disposition": f'attachment; filename="{name}"', "X-Content-Type-Options": "nosniff"}
    if key is None:
        path = DIST / name
        if not path.is_file():
            raise HTTPException(404, "本地文件连接器安装包尚未构建")
        return FileResponse(path, headers=headers, media_type=content_type)
    with ZipFile(BytesIO(read_release_archive(request, key))) as archive:
        if kind == "extension":
            name = release_members(archive)
            content_type = "application/zip" if name.endswith(".zip") else "application/x-chrome-extension"
            headers["Content-Disposition"] = f'attachment; filename="{name}"'
        return Response(archive.read(name), media_type=content_type, headers=headers)


def read_release_archive(request, key):
    store = object_store(request)
    remote = store._client.get_object(store.bucket, key)
    try:
        content = remote.read(MAX_PACKAGE + 1)
        if len(content) > MAX_PACKAGE:
            raise HTTPException(503, "发布包超出大小限制")
        return content
    finally:
        remote.close()
        remote.release_conn()


@router.post("/releases", status_code=201)
def publish(request: Request, principal: Publisher, package: UploadFile,
            version: Annotated[str, Form(pattern=VERSION_PATTERN)],
            description: Annotated[str, Form(max_length=2000)] = ""):
    if not principal.allows("uploads.write"):
        raise HTTPException(403, "当前账号无上传文件权限")
    if not (package.filename or "").lower().endswith(".zip") or (package.size or 0) > MAX_PACKAGE:
        raise HTTPException(422, "请选择不超过 8 MiB 的 ZIP 发布包")
    content = package.file.read(MAX_PACKAGE + 1)
    if len(content) > MAX_PACKAGE:
        raise HTTPException(422, "发布包超过 8 MiB 限制")
    inspect_release(content, version)

    store = object_store(request)
    db = database(request)
    key = f"local-file-releases/{uuid4().hex}.zip"
    stored = False
    try:
        with db.session() as session, session.begin():
            session.scalar(select(Tenant.id).where(Tenant.id == principal.tenant_id).with_for_update())
            builtin = builtin_version()
            current = latest(session, principal.tenant_id, builtin)
            expected = next_release_number(current.patch if current else version_order(builtin))
            if expected is None or version != expected:
                raise HTTPException(409, "版本已变更，请刷新后上传相应版本")
            store._client.put_object(store.bucket, key, BytesIO(content), len(content), content_type="application/zip")
            stored = True
            row = LocalFileRelease(tenant_id=principal.tenant_id, patch=version_order(version), object_key=key,
                                   description=description.strip(), published_at=datetime.now(timezone.utc))
            session.add(row)
            record(session, request, action="connector.publish", kind="新增", target_type="connector",
                   target_id=version, target_name="本地文件连接器", changes={"version": version, "size": len(content)})
            return metadata(row, principal, builtin)
    except Exception:
        if stored:
            with suppress(Exception):
                store._client.remove_object(store.bucket, key)
        raise
