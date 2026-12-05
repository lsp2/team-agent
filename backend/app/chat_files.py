"""Persist small UTF-8 artifacts in the current conversation's file area."""

from hashlib import sha256
from io import BytesIO
import json
from pathlib import PurePath
import re
from uuid import NAMESPACE_URL, UUID, uuid5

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


class SaveFileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=128, description="File name ending in .txt, .md, .csv, .tsv or .json.")
    content: str | None = Field(default=None, max_length=MAX_FILE_BYTES, description="UTF-8 text, at most 16 KiB.")
    source_file_id: UUID | None = Field(default=None, description="Instead of text, use the ID of an existing generated file in this conversation.")

    @model_validator(mode="after")
    def check_file(self):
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
            "Save a small text file to the current conversation so the user can preview and download it. "
            "When asked to save or generate a downloadable text file, call this tool. "
            "Reply with the name returned by the tool. Identical saves in the same turn reuse the file."
        ),
        "parameters": SaveFileInput.model_json_schema(),
    },
}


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


def save_session_file(database, store, authorize, session_id, turn_id, args):
    content_type = CONTENT_TYPES[PurePath(args.name).suffix.lower()]
    data = file_content(database, store, authorize, f"{CHAT_FILE_PREFIX}{session_id}/", args, content_type)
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
