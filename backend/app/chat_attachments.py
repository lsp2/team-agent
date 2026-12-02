"""Read bounded excerpts and supported images from private conversation attachments."""
from base64 import b64encode
from codecs import getincrementaldecoder
from dataclasses import dataclass
from io import BytesIO
from pathlib import PurePath
from xml.etree.ElementTree import ParseError
from xml.sax.saxutils import escape, quoteattr
from zipfile import BadZipFile, ZipFile
from zlib import error as CompressionError

from fastapi import HTTPException
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from .uploads.service import object_storage_errors

MAX_ATTACHMENT_TEXT = 24_000
MAX_WORKBOOK_BYTES = 12 * 1024**2
MAX_WORKBOOK_XML = 32 * 1024**2
MAX_IMAGE_BYTES = 4 * 1024**2
TEXT_TYPES = {"application/json", "application/xml", "application/x-ndjson"}
TEXT_SUFFIXES = {".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".yaml", ".yml", ".log"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp"}


@dataclass(frozen=True)
class AttachmentContent:
    id: str
    name: str
    detail: str
    text: str = ""
    image: str = ""
    image_bytes: int = 0
    truncated: bool = False


def open_attachment(store, key, length=0):
    if not store.available or store._client is None:
        raise HTTPException(503, "文件服务暂时不可用")
    with object_storage_errors():
        return store._client.get_object(store.bucket, key, length=length)


def read_attachment_bytes(store, key, length):
    response = open_attachment(store, key, length)
    try:
        with object_storage_errors():
            return response.read(length)
    finally:
        response.close()
        response.release_conn()


def decode_text(raw, *, truncated, tabular):
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        encodings = ("utf-16",)
    else:
        encodings = ("utf-8-sig", "gb18030") if tabular else ("utf-8-sig",)
    for encoding in encodings:
        try:
            text = getincrementaldecoder(encoding)("strict").decode(raw, final=not truncated)
        except UnicodeError:
            continue
        if "\x00" not in text:
            return text
    raise ValueError("Unsupported text encoding")


def workbook_text(raw, limit):
    # Limit the expanded archive before openpyxl loads shared strings and workbook metadata.
    with ZipFile(BytesIO(raw)) as archive:
        files = archive.infolist()
        if len(files) > 512 or sum(item.file_size for item in files) > MAX_WORKBOOK_XML:
            raise ValueError("Workbook archive exceeds limits")
    workbook = load_workbook(BytesIO(raw), read_only=True, data_only=True, keep_links=False)
    lines, size = [], 0
    truncated = len(workbook.worksheets) > 8
    try:
        for sheet in workbook.worksheets[:8]:
            truncated |= (sheet.max_row or 0) > 1000 or (sheet.max_column or 0) > 64
            title = f"工作表 {sheet.title}"
            lines.append(title)
            size += len(title) + 1
            rows = sheet.iter_rows(max_row=min(sheet.max_row or 1001, 1001),
                                   max_col=min(sheet.max_column or 64, 64), values_only=True)
            for number, row in enumerate(rows, start=1):
                if number > 1000:
                    truncated = True
                    break
                if not any(value is not None for value in row):
                    continue
                cells = [str(value) if value is not None else "" for value in row]
                line = "\t".join(cells).rstrip("\t")
                remaining = max(0, limit - size - 1)
                if len(line) > remaining:
                    lines.append(line[:remaining])
                    return "\n".join(lines)[:limit], True
                lines.append(line)
                size += len(line) + 1
        return "\n".join(lines)[:limit], truncated or size > limit
    finally:
        workbook.close()


def image_type(raw):
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
        return "image/webp"
    return ""


def prepare_attachment(store, file, vision, text_budget, image_budget):
    facts = {"id": file["id"], "name": file["name"]}
    suffix = PurePath(file["name"]).suffix.lower()
    media = file["content_type"]
    if suffix in IMAGE_SUFFIXES or media.startswith("image/"):
        if not vision:
            return AttachmentContent(**facts, detail="当前模型未启用多模态")
        if file["size"] > min(MAX_IMAGE_BYTES, image_budget):
            return AttachmentContent(**facts, detail="图片超过本轮视觉输入限额")
        raw = read_attachment_bytes(store, file["key"], file["size"])
        mime = image_type(raw)
        if not mime:
            return AttachmentContent(**facts, detail="只支持 PNG、JPEG、GIF 和 WebP 图片")
        image = f"data:{mime};base64,{b64encode(raw).decode('ascii')}"
        return AttachmentContent(**facts, detail="已读取图片并加入模型输入", image=image, image_bytes=len(raw))

    text_limit = min(MAX_ATTACHMENT_TEXT, text_budget)
    if suffix != ".xlsx" and not (suffix in TEXT_SUFFIXES or media.startswith("text/") or media in TEXT_TYPES):
        return AttachmentContent(**facts, detail="暂不支持读取此附件格式的正文")
    if not text_limit:
        return AttachmentContent(**facts, detail="本轮附件正文已达到总长度限制")

    try:
        if suffix == ".xlsx":
            if file["size"] > MAX_WORKBOOK_BYTES:
                return AttachmentContent(**facts, detail="XLSX 超过 12 MiB 解析限额")
            raw = read_attachment_bytes(store, file["key"], file["size"])
            text, truncated = workbook_text(raw, text_limit)
        else:
            length = min(file["size"], text_limit * 4 + 4)
            raw = read_attachment_bytes(store, file["key"], length)
            truncated = length < file["size"]
            text = decode_text(raw, truncated=truncated, tabular=suffix in (".csv", ".tsv"))
            truncated |= len(text) > text_limit
            text = text[:text_limit]
    except (BadZipFile, ValueError, ParseError, InvalidFileException, LookupError,
            OSError, RuntimeError, TypeError, CompressionError):
        return AttachmentContent(**facts, detail="附件格式损坏或无法读取正文")

    if not text.strip():
        return AttachmentContent(**facts, detail="附件没有可读取的正文")
    return AttachmentContent(**facts, text=text, truncated=truncated,
                             detail="已读取部分正文" if truncated else "已读取正文")


def attachment_text(text, attachments, preview=None, *, full_text_ids=()):
    blocks = [text]
    for index, attachment in enumerate(attachments, start=1):
        body = attachment.text if attachment.id in full_text_ids else attachment.text[:preview]
        note = attachment.detail
        if attachment.text and len(body) < len(attachment.text):
            note += "。这里是预览，可用 read_attachment 读取后续片段"
        blocks.append(
            f'<attachment number="{index}" name={quoteattr(attachment.name)}>\n{note}\n{escape(body)}\n</attachment>'
        )
    return "\n\n".join(blocks)
