"""Persist small UTF-8 artifacts in the current conversation's file area."""

from hashlib import sha256
from io import BytesIO
import json
from pathlib import PurePath
from zipfile import ZIP_DEFLATED, ZipFile
import re
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, select

from .chat_attachments import read_attachment_bytes
from .uploads.service import CHAT_FILE_PREFIX, UPLOAD_TTL, Upload, now, object_storage_errors

SAVE_FILE_TOOLSET = "platform.files"
SAVE_FILE_NAME = "save_session_file"
MAX_FILE_BYTES = 16 * 1024
MAX_FILES_PER_TURN = 8
MAX_SAVE_ARGUMENTS = 100 * 1024
CONTENT_TYPES = {
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".tsv": "text/tab-separated-values",
    ".json": "application/json",
}
WINDOWS_RESERVED_NAME = re.compile(r"^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)", re.IGNORECASE)


def valid_file_name(name, extensions):
    return (PurePath(name).suffix.lower() in extensions and name == name.strip()
            and not name.startswith(".") and not re.search(r'[<>:"/\\|?*\x00-\x1f\x7f]', name)
            and not WINDOWS_RESERVED_NAME.match(name))


class ArchiveEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: str = Field(min_length=1, max_length=200, description="Relative ZIP path, e.g. background.js; no parent traversal.")
    content: str = Field(max_length=64 * 1024, description="Complete UTF-8 source; never base64 or placeholders.")

    @model_validator(mode="after")
    def check_path(self):
        parts = self.path.split("/")
        if (any(part in ("", ".", "..") for part in parts)
                or any(not valid_file_name(part + ".txt", {".txt"}) for part in parts)):
            raise ValueError("ZIP entries need safe relative paths")
        return self


class SaveFileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=128, description="File name ending in .txt, .md, .csv, .tsv, .json; use .zip for a connector package.")
    content: str | None = Field(default=None, max_length=MAX_FILE_BYTES, description="UTF-8 text, at most 16 KiB.")
    source_file_id: UUID | None = Field(default=None, description="Instead of text, use the ID of an existing generated file in this conversation.")
    validate_only: bool = Field(default=False, description="Validate the proposed file or connector package without creating a user file. Use only for a necessary trial; save the final requested artifact with this option omitted.")

    entries: list[ArchiveEntry] | None = Field(default=None, min_length=2, max_length=64,
        description="For connector .zip only: all source files as {path, content}. Include manifest.json and team-agent-connector.json at root. Server builds and validates the ZIP, then saves it in the current session folder in personal files.")

    @model_validator(mode="after")
    def check_file(self):
        if PurePath(self.name).suffix.lower() == ".zip":
            if not valid_file_name(self.name, {".zip"}) or not self.entries or self.content is not None or self.source_file_id is not None:
                raise ValueError("For .zip provide name and entries only; no content/source_file_id")
            if len({entry.path for entry in self.entries}) != len(self.entries):
                raise ValueError("ZIP entry paths must be unique")
            if sum(len(entry.content.encode("utf-8")) for entry in self.entries) > 80 * 1024:
                raise ValueError("Connector source exceeds 80 KiB")
            return self
        if self.entries is not None:
            raise ValueError("entries requires a .zip file name")
        if not valid_file_name(self.name, CONTENT_TYPES):
            raise ValueError("Invalid file name")
        if (self.content is None) == (self.source_file_id is None):
            raise ValueError("Provide either content or source_file_id")
        return self


SAVE_FILE_TOOL = {
    "type": "function",
    "function": {
        "name": SAVE_FILE_NAME,
        "description": (
            "Save a text file or a complete Chrome connector ZIP into personal files, in the CURRENT conversation folder. "
            "For a connector use name='plugin-1.0.0.zip' and entries=[{path:'manifest.json',content:'...'}, ...]; "
            "supply all source files, not base64, local paths or a shell command. The server packs and validates it. "
            "When asked to save or generate a downloadable text file, call this tool. "
            "Save only the requested deliverables under their final names. Never save test or intermediate files to the user folder unless requested. Use validate_only for necessary validation without publication. Reply with the name returned by the actual save."
        ),
        "parameters": SaveFileInput.model_json_schema(),
    },
}


def connector_archive(entries):
    """Build a source-only connector package, without executing model-generated code."""
    from .custom_connectors import read_catalog

    sources = {entry.path: entry.content for entry in entries}
    try:
        manifest = json.loads(sources["manifest.json"])
        version = manifest["version"]
        paths = [manifest.get("background", {}).get("service_worker")]
        popup = manifest.get("action", {}).get("default_popup")
        if popup:
            paths.append(popup)
        for script in manifest.get("content_scripts", []):
            paths.extend(script.get("js", []))
            paths.extend(script.get("css", []))
        paths.extend(manifest.get("icons", {}).values())
        if any(path not in sources for path in paths):
            raise ValueError("Manifest references a missing file")
    except (ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(422, "插件清单无效或引用文件缺失；请补齐 manifest.json、版本号及其引用的文件") from None
    output = BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as bundle:
        for path, content in sources.items():
            bundle.writestr(path, content.encode("utf-8"))
    data = output.getvalue()
    read_catalog(data, version)
    return data


def saved_file_view(file):
    return {key: file[key] for key in ("id", "name", "size", "content_type", "origin")}


def invalid_json_constant(value):
    raise ValueError(f"Invalid JSON token: {value}")


def file_content(database, store, authorize, source_prefix, args, content_type):
    if args.content is None:
        with database.session() as db:
            principal, _ = authorize(db)
            source = db.scalar(select(Upload).where(
                Upload.id == args.source_file_id, Upload.status == "completed",
                Upload.tenant_id == principal.tenant_id, Upload.user_id == principal.user_id,
                Upload.object_key.startswith(source_prefix, autoescape=True),
            ))
            if source is None or source.size > MAX_FILE_BYTES:
                raise HTTPException(404, "当前会话没有这个可复制的文件")
        try:
            text = read_attachment_bytes(store, source.object_key, source.size).decode("utf-8") if source.size else ""
        except UnicodeError:
            raise HTTPException(422, "原文件不是可保存的 UTF-8 文本") from None
    else:
        text = args.content

    try:
        data = text.encode("utf-8")
    except UnicodeError:
        raise HTTPException(422, "文件内容必须是有效的 UTF-8 文本") from None
    if len(data) > MAX_FILE_BYTES or "\x00" in text:
        raise HTTPException(422, "生成文件不能超过 16 KiB，也不能含有无效字符")
    if content_type == "application/json":
        try:
            json.loads(text, parse_constant=invalid_json_constant)
        except (ValueError, RecursionError):
            raise HTTPException(422, "文件内容不是有效的 JSON") from None
    return data


def validated_file_view(name, content_type, data):
    return {"validated": True, "saved": False, "name": name, "size": len(data), "content_type": content_type}


def save_session_file(database, store, authorize, session_id, turn_id, args):
    if args.entries is not None:
        content_type, data = "application/zip", connector_archive(args.entries)
    else:
        content_type = CONTENT_TYPES[PurePath(args.name).suffix.lower()]
        data = file_content(database, store, authorize, f"{CHAT_FILE_PREFIX}{session_id}/", args, content_type)
    if args.validate_only:
        with database.session() as db:
            authorize(db)
        return validated_file_view(args.name, content_type, data)
    return publish_session_file(database, store, authorize, session_id, turn_id, args.name, content_type, data)


def publish_session_file(database, store, authorize, session_id, turn_id, name, content_type, data):
    from .chat import ChatSession
    from .personal_files.entries import origin_entry
    from .personal_files.sources import chat_origin, conversation_folder

    def publish(db, principal, turn, upload, entry):
        conversation = db.get(ChatSession, session_id)
        if conversation is None:
            raise HTTPException(409, "会话已删除")
        conversation_folder(db, principal, conversation, [upload.id])
        item = origin_entry(db, principal, chat_origin(session_id, upload.id))
        if item is not None:
            upload.name = entry["name"] = item.name
        turn.attachments = [*turn.attachments, entry]

    return publish_generated_file(database, store, authorize, f"{CHAT_FILE_PREFIX}{session_id}/{turn_id}/",
                                  turn_id, name, content_type, data, publish)


def publish_generated_file(database, store, authorize, prefix, run_id, name, content_type, data, publish):
    if not store.available or store._client is None:
        raise HTTPException(503, "文件存储暂时不可用")
    file_id = uuid5(NAMESPACE_URL, f"agent-workspace:{run_id}:{name}:{sha256(data).hexdigest()}")
    object_key = prefix + str(file_id)
    entry = {"id": str(file_id), "name": name, "size": len(data), "content_type": content_type,
             "key": object_key, "origin": "generated"}

    # The turn lock serializes quota reservations and publication without holding a DB connection during I/O.
    with database.session() as db, db.begin():
        principal, turn = authorize(db)
        existing = db.get(Upload, file_id)
        if existing is not None:
            if existing.status == "completed":
                return saved_file_view({**entry, "name": existing.name})
            if existing.status != "saving":
                raise HTTPException(409, "保存请求已过期")
        else:
            count = db.scalar(select(func.count()).select_from(Upload).where(
                Upload.tenant_id == principal.tenant_id, Upload.user_id == principal.user_id,
                Upload.object_key.startswith(prefix), Upload.status.in_(("saving", "completed")),
            ))
            if count >= MAX_FILES_PER_TURN:
                raise HTTPException(422, "每轮最多保存 8 个文件")
            db.add(Upload(id=file_id, request_id=file_id, tenant_id=principal.tenant_id, user_id=principal.user_id,
                          name=name, size=len(data), content_type=content_type, status="saving",
                          object_key=object_key, expires_at=now() + UPLOAD_TTL))

    with object_storage_errors():
        stored = store._client.put_object(store.bucket, object_key, BytesIO(data), len(data), content_type=content_type)

    with database.session() as db, db.begin():
        principal, context = authorize(db)
        row = db.scalar(select(Upload).where(Upload.id == file_id).with_for_update())
        if row is None or row.status not in ("saving", "completed"):
            raise HTTPException(409, "保存请求已过期")
        if row.status == "saving":
            row.status, row.etag = "completed", stored.etag
            db.flush()
            publish(db, principal, context, row, entry)
    return saved_file_view(entry)


def replace_current_session_file(database, store, authorize, session_id, turn_id, source, content_type, data):
    """Stage revised bytes, then publish them under the current turn's existing attachment ID."""
    from .personal_files.entries import lock_tree, origin_entry
    from .personal_files.sources import chat_origin

    if not store.available or store._client is None:
        raise HTTPException(503, "文件存储暂时不可用")
    file_id = UUID(source["id"])
    staged_id = uuid4()
    prefix = f"{CHAT_FILE_PREFIX}{session_id}/{turn_id}/"
    object_key = prefix + str(staged_id)

    def previous(db, principal, turn):
        lock_tree(db, principal)
        item = next((item for item in turn.attachments if item.get("id") == str(file_id)
                     and item.get("origin") == "generated"), None)
        entry = origin_entry(db, principal, chat_origin(session_id, file_id))
        row = db.get(Upload, file_id, with_for_update=True)
        if (not item or not row or row.status != "completed" or row.object_key != source["key"]
                or not row.object_key.startswith(prefix)
                or (row.tenant_id, row.user_id) != (principal.tenant_id, principal.user_id)
                or (entry is not None and entry.deleted_at is not None)):
            raise HTTPException(409, "文件已发生变化，请重新选择或读取文件")
        return row

    with database.session() as db, db.begin():
        principal, turn = authorize(db)
        row = previous(db, principal, turn)
        db.add(Upload(id=staged_id, request_id=staged_id, tenant_id=principal.tenant_id, user_id=principal.user_id,
                      name=row.name, size=len(data), content_type=content_type, status="saving",
                      object_key=object_key, expires_at=now() + UPLOAD_TTL))
    with object_storage_errors():
        stored = store._client.put_object(store.bucket, object_key, BytesIO(data), len(data), content_type=content_type)
    with database.session() as db, db.begin():
        principal, turn = authorize(db)
        row = previous(db, principal, turn)
        staged = db.get(Upload, staged_id, with_for_update=True)
        if staged is None or staged.status != "saving":
            raise HTTPException(409, "文件修订已过期")
        staged.object_key, staged.size, staged.etag = row.object_key, row.size, row.etag
        staged.status, staged.expires_at = "deleting", now() + UPLOAD_TTL
        row.object_key, row.size, row.etag = object_key, len(data), stored.etag
        entry = {"id": str(file_id), "name": row.name, "key": object_key,
                 "size": len(data), "content_type": content_type, "origin": "generated"}
        turn.attachments = [entry if item.get("id") == str(file_id) else item for item in turn.attachments]
    return saved_file_view(entry)
