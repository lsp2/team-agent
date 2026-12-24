"""Download selected files and directories as a bounded-memory ZIP stream."""
from collections import defaultdict
from pathlib import PurePath
from urllib.parse import quote
from zipfile import ZIP_STORED, ZipFile

from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import select

from app.chat_attachments import open_attachment
from app.uploads.service import Upload
from .entries import descendants, name_key, roots_for

CHUNK = 256 * 1024


def download_headers(name):
    return {
        "Content-Disposition": "attachment; filename*=UTF-8''" + quote(name, safe=""),
        "X-Content-Type-Options": "nosniff", "X-Accel-Buffering": "no",
    }


def download_upload(store, upload, name):
    return download_object(store, upload.object_key, upload.size, name)


def download_object(store, key, size, name):
    response = open_attachment(store, key)

    def chunks():
        try:
            yield from response.stream(CHUNK)
        finally:
            response.close()
            response.release_conn()

    return StreamingResponse(chunks(), media_type="application/octet-stream",
                             headers={**download_headers(name), "Content-Length": str(size)})


def archive_manifest(db, actor, ids):
    roots = roots_for(db, actor, ids)
    entries = descendants(db, actor, roots)
    children = defaultdict(list)
    for entry in sorted(entries, key=lambda item: (item.name_key, item.id)):
        children[entry.parent_id].append(entry)
    upload_ids = {entry.upload_id for entry in entries if entry.upload_id}
    uploads = dict(db.execute(select(Upload.id, Upload.object_key).where(
        Upload.id.in_(upload_ids), Upload.tenant_id == actor.tenant_id,
        Upload.user_id == actor.user_id, Upload.status == "completed",
    )).tuples().all())
    if uploads.keys() != upload_ids:
        raise HTTPException(409, "部分文件已不可用，请刷新目录")
    root_ids = {row.id for row in roots}
    stack = [(entry, entry.name) for entry in reversed(roots)]
    names = set()
    manifest = []
    while stack:
        entry, path = stack.pop()
        if entry.id in root_ids:
            extension = PurePath(path).suffix if entry.upload_id else ""
            stem = path[:-len(extension)] if extension else path
            index = 2
            while name_key(path) in names:
                path = f"{stem} ({index}){extension}"
                index += 1
            names.add(name_key(path))
        if entry.upload_id:
            manifest.append((path, uploads[entry.upload_id]))
        else:
            manifest.append((path + "/", None))
            stack.extend((child, path + "/" + child.name) for child in reversed(children[entry.id]))
    name = roots[0].name + ".zip" if len(roots) == 1 else "个人网盘.zip"
    return name, manifest


class ZipBuffer:
    """ZipFile can write an unseekable stream using trailing data descriptors."""

    def __init__(self):
        self.buffer = bytearray()

    def write(self, data):
        self.buffer.extend(data)
        return len(data)

    def flush(self):
        pass

    def drain(self):
        if self.buffer:
            data = bytes(self.buffer)
            self.buffer.clear()
            yield data


def zip_chunks(store, manifest):
    sink = ZipBuffer()
    with ZipFile(sink, "w", compression=ZIP_STORED, allowZip64=True) as archive:
        for name, key in manifest:
            if key is None:
                archive.writestr(name, b"")
            else:
                response = open_attachment(store, key)
                try:
                    with archive.open(name, "w", force_zip64=True) as entry:
                        for block in response.stream(CHUNK):
                            entry.write(block)
                            yield from sink.drain()
                finally:
                    response.close()
                    response.release_conn()
            yield from sink.drain()
    yield from sink.drain()
