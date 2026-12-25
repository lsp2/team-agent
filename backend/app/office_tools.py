"""Read only authorized Office attachments through the local TimeVerse MCP server."""

import asyncio
from contextlib import asynccontextmanager
import json
import logging
from typing import Literal
from pathlib import Path, PurePath
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

import anyio
from fastapi import HTTPException
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from openpyxl.utils.cell import range_boundaries
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .chat_attachments import MAX_WORKBOOK_BYTES, MAX_WORKBOOK_XML, open_attachment
from .runtime import office_slot
from .tool_trace import diagnostic
from .uploads.service import object_storage_errors

OFFICE_TOOLSET = "office.read"
OFFICE_FORMATS = {
    ".docx": ("office_read_word", "word/document.xml", "读取 Word"),
    ".xlsx": ("office_read_excel", "xl/workbook.xml", "读取 Excel"),
    ".pptx": ("office_read_powerpoint", "ppt/presentation.xml", "读取 PowerPoint"),
}
MAX_OFFICE_TEXT = 6000
_office_slots = anyio.CapacityLimiter(2)
logger = logging.getLogger(__name__)


class OfficeInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    attachment_id: str = Field(description="The exact attachment ID listed under Office attachments.", min_length=1, max_length=36)
    offset: int = Field(default=0, ge=0, description="Use next_offset from the previous result to continue.")


class WordInput(OfficeInput):
    mode: Literal["text", "template"] = Field(default="text", description="Use template to inspect Word styles, positions, fillable blanks and layout when the task needs them.")
    part: Literal["contents", "styles", "layout"] = "contents"
    target: str | None = Field(default=None, pattern=r"^t[1-9][0-9]*$", description="Template mode only: select an inspected table ID for per-row settings.")
    section: str | None = Field(default=None, min_length=1, max_length=512, description="Exact heading from the returned outline.")
    table: int | None = Field(default=None, ge=1, description="Optional 1-based table number.")

    @model_validator(mode="after")
    def one_selector(self):
        if self.mode == "template" and (self.section is not None or self.table is not None):
            raise ValueError("Template mode uses part and optional target, not section/table")
        if (self.target and (self.part != "contents" or self.mode != "template")) or (self.part != "contents" and self.mode != "template"):
            raise ValueError("part and target require template mode")
        if self.section is not None and self.table is not None:
            raise ValueError("Specify either a section or a table")
        return self


class ExcelInput(OfficeInput):
    sheet: str | None = Field(default=None, min_length=1, max_length=31)
    range: str | None = Field(default=None, pattern=r"^[A-Za-z]{1,3}[1-9][0-9]{0,6}(?::[A-Za-z]{1,3}[1-9][0-9]{0,6})?$")

    @model_validator(mode="after")
    def cell_bounds(self):
        if self.range is None:
            return self
        if self.sheet is None:
            raise ValueError("A range requires a sheet")
        left, top, right, bottom = range_boundaries(self.range.upper())
        if not (left <= right <= 16384 and top <= bottom <= 1048576
                and (right - left + 1) * (bottom - top + 1) <= 1000):
            raise ValueError("Select up to 1000 cells within Excel bounds")
        return self


class PowerPointInput(OfficeInput):
    slide: int | None = Field(default=None, ge=1, description="1-based slide number.")
    notes: bool = Field(default=False, description="Include speaker notes for the selected slide.")

    @model_validator(mode="after")
    def notes_require_slide(self):
        if self.notes and self.slide is None:
            raise ValueError("Speaker notes require a slide number")
        return self


OFFICE_INPUTS = {
    "office_read_word": (WordInput, "Read DOCX text, or set mode=template to inspect an uploaded template when the user asks to fill or match its formatting. Use part=contents for paragraph/field IDs and fillable_blank body paragraphs after headings, part=styles for named styles, or part=layout for section/page settings. Use next_offset to continue."),
    "office_read_excel": (ExcelInput, "List XLSX worksheets or read an A1 range of up to 1000 cells. Formula cells show their formulas."),
    "office_read_powerpoint": (PowerPointInput, "Read PPTX slide text, or a single numbered slide with optional speaker notes."),
}


def office_tool_definition(name):
    schema, description = OFFICE_INPUTS[name]
    return {"type": "function", "function": {
        "name": name, "description": description, "parameters": schema.model_json_schema(),
    }}


def stage_file(store, file, path, required_entry):
    response = open_attachment(store, file["key"], file["size"])
    try:
        with object_storage_errors(), path.open("wb") as output:
            remaining = file["size"]
            while remaining and (chunk := response.read(min(remaining, 512 * 1024))):
                output.write(chunk)
                remaining -= len(chunk)
            if remaining:
                raise ValueError("Incomplete Office attachment")
    finally:
        response.close()
        response.release_conn()

    if required_entry is None:
        return
    with ZipFile(path) as archive:
        members = archive.infolist()
        if len(members) > 1024 or sum(member.file_size for member in members) > MAX_WORKBOOK_XML:
            raise OfficeError("Office 文件解压后超过解析限额")
        if required_entry not in archive.namelist() or any(member.flag_bits & 1 for member in members):
            raise OfficeError("文件格式不匹配或文档已加密")


class OfficeError(Exception):
    pass


async def mcp_office_call(session, name, filename, *, error_message="Office 文件损坏、已加密或指定范围不可读取", **arguments):
    result = await session.call_tool(name, {"filename": filename, **arguments})
    if result.is_error or len(result.content) != 1 or result.content[0].type != "text":
        cause = next((diagnostic(item.text) for item in result.content if result.is_error and
                      item.type == "text" and item.text), "Office 服务返回了非预期的结果格式")
        logger.warning("Office MCP %s: %s", name, cause)
        raise OfficeError(f"{error_message} {cause}")
    try:
        return json.loads(result.content[0].text)
    except ValueError as exc:
        raise OfficeError(f"{error_message} {name} 返回的 JSON 无效") from exc


def rows_text(rows):
    return "\n".join("\t".join("" if cell is None else str(cell) for cell in row) for row in rows)


def word_section(text, outline, heading):
    # Word's extraction returns flattened paragraphs and a separate ordered outline.
    positions = []
    cursor = 0
    for item in outline:
        label = item["text"]
        index = text.find("\n" + label + "\n", cursor)
        if cursor == 0 and (text == label or text.startswith(label + "\n")):
            index = -1
        elif index < 0:
            if text.endswith("\n" + label):
                index = len(text) - len(label) - 1
            else:
                continue
        positions.append((index + 1, item))
        cursor = index + 1 + len(label)
    for number, (start, item) in enumerate(positions):
        if item["text"] == heading:
            end = next((index for index, later in positions[number + 1:]
                        if later["level"] <= item["level"]), len(text))
            return text[start:end].strip()
    raise OfficeError("未找到指定的 Word 标题，请使用大纲中的完整标题")


async def read_word(read, args):
    doc = await read("word_extract_text", extract_type="all")
    if table := args.get("table"):
        if table > len(doc["tables"]):
            raise OfficeError("Word 表格编号超出范围")
        return rows_text(doc["tables"][table - 1]), f"表格 {table}"
    if section := args.get("section"):
        return word_section(doc["text"], doc["outline"], section), section
    blocks = []
    if doc["outline"]:
        blocks.append("大纲\n" + "\n".join(item["text"] for item in doc["outline"]))
    for i, table in enumerate(doc["tables"], 1):
        blocks.append(f"表格 {i}\n" + rows_text(table))
    blocks.append(doc["text"])
    return "\n\n".join(blocks), "正文和表格"


async def read_excel(read, args, preview):
    cell_range = args.get("range")
    sheet = args.get("sheet")
    if cell_range:
        cell_range = cell_range.upper()
        result = await read("excel_read", sheet=sheet, range_str=cell_range)
        cells = result.get("data", [[result.get("value")]])
        return rows_text(cells), f"{sheet}!{cell_range}"
    workbook = await read("excel_get_overview")
    sheets = workbook["sheets"]
    if sheet:
        sheets = [item for item in sheets if item["name"] == sheet]
        if not sheets:
            raise OfficeError("未找到指定的 Excel 工作表")
    text = "\n".join(f"{item['name']}（{item['rows']} 行，{item['cols']} 列）" for item in sheets)
    if preview and sheets:
        name = sheets[0]["name"]
        sample = await read("excel_read", sheet=name, range_str="A1:H16")
        text += f"\n\n{name}!A1:H16\n" + rows_text(sample["data"])
    return text, sheet or "工作表列表"


async def read_powerpoint(read, args):
    slides = (await read("ppt_extract_text"))["slides"]
    page = args.get("slide")
    if page is None:
        return "\n\n".join(f"第 {i} 页\n{item['text']}" for i, item in enumerate(slides, 1)), "幻灯片正文"
    if page > len(slides):
        raise OfficeError("幻灯片页码超出范围")
    text = slides[page - 1]["text"]
    if args.get("notes"):
        notes = (await read("ppt_slide_notes", slide_idx=page - 1, action="get"))["notes"]
        if notes:
            text += "\n\n演讲者备注\n" + notes
    return text, f"第 {page} 页"


async def execute_office_tool(store, file, tool, args, *, limit=MAX_OFFICE_TEXT, preview=False):
    suffix = PurePath(file["name"]).suffix.lower()
    if suffix not in OFFICE_FORMATS or OFFICE_FORMATS[suffix][0] != tool:
        return {"error": "Office 工具与附件格式不匹配"}
    if not 0 < file["size"] <= MAX_WORKBOOK_BYTES:
        return {"error": "Office 附件为空或超过 12 MiB 解析限额"}
    required_entry = OFFICE_FORMATS[suffix][1]
    try:
        async with asyncio.timeout(15):
            async with _office_slots, office_slot():
                with TemporaryDirectory(prefix="agent-office-") as workdir:
                    path = Path(workdir, "attachment" + suffix)
                    await anyio.to_thread.run_sync(stage_file, store, file, path, required_entry)
                    inspect_template = tool == "office_read_word" and args.get("mode") == "template"
                    commands = ("app_word_inspect",) if inspect_template else OFFICE_READ_COMMANDS
                    async with office_mcp_session(workdir, commands) as session:
                        async def read(name, **arguments):
                            return await mcp_office_call(session, name, path.name, **arguments)

                        if inspect_template:
                            result = await read("app_word_inspect", options={
                                key: args[key] for key in ("part", "target", "offset") if key in args
                            })
                            return {"name": file["name"], **result}
                        if tool == "office_read_word":
                            text, location = await read_word(read, args)
                        elif tool == "office_read_excel":
                            text, location = await read_excel(read, args, preview)
                        else:
                            text, location = await read_powerpoint(read, args)
    except TimeoutError:
        return {"error": "Office 附件解析排队或读取超时，请稍后重试"}
    except HTTPException as exc:
        return {"error": exc.detail}
    except (BadZipFile, ValueError):
        return {"error": "Office 文件损坏或无法读取"}
    except OfficeError as exc:
        return {"error": str(exc)}
    except ExceptionGroup as exc:
        current = exc
        while isinstance(current, ExceptionGroup) and len(current.exceptions) == 1:
            current = current.exceptions[0]
        if isinstance(current, OfficeError):
            return {"error": str(current)}
        logger.warning("Office parser failed (%s)", type(current).__name__)
        return {"error": "Office 解析服务暂时不可用或文件超出解析资源限制"}
    except (OSError, RuntimeError, KeyError, TypeError) as exc:
        logger.warning("Office parser failed (%s)", type(exc).__name__)
        return {"error": "Office 解析服务暂时不可用或文件格式无法读取"}

    offset = args.get("offset", 0)
    if not text.strip():
        return {"error": "指定范围没有可读取的内容"}
    if offset >= len(text):
        return {"error": "偏移量超出可读范围"}
    end = min(offset + limit, len(text))
    return {"name": file["name"], "location": location, "text": text[offset:end],
            "next_offset": end if end < len(text) else None}


OFFICE_READ_COMMANDS = ("word_extract_text", "excel_get_overview", "excel_read", "ppt_extract_text", "ppt_slide_notes")


@asynccontextmanager
async def office_mcp_session(workdir, commands=OFFICE_READ_COMMANDS, *, output_limit=2 * 1024**2):
    worker = Path(__file__).with_name("office_worker.py")
    params = StdioServerParameters(
        command=sys.executable, args=["-I", str(worker), str(output_limit), *commands], cwd=workdir,
        env={"OFFICE_ALLOWED_DIRS": workdir, "OFFICE_BASE_DIR": workdir,
             "OFFICE_TEMPLATES": str(Path(workdir, "templates")),
             "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"},
    )
    with open(Path(workdir, "stderr.log"), "w", encoding="utf-8") as stderr:
        async with stdio_client(params, errlog=stderr) as (reader, writer):
            async with ClientSession(reader, writer) as session:
                await session.initialize()
                yield session


async def extract_pdf_index_text(store, file, limit):
    """Return bounded PDF text, or None when the worker should retry later."""
    if not 0 < file["size"] <= MAX_WORKBOOK_BYTES:
        return ""
    async with _office_slots:
        with TemporaryDirectory(prefix="agent-pdf-") as workdir:
            path = Path(workdir, "attachment.pdf")
            await anyio.to_thread.run_sync(stage_file, store, file, path, None)
            try:
                async with asyncio.timeout(15):
                    result = await anyio.run_process(
                        [sys.executable, "-I", "-X", "utf8", "-c", _READ_PDF, path.name, str(limit)],
                        cwd=workdir, env={}, check=False,
                    )
            except TimeoutError:
                logger.warning("PDF text extraction exceeded its time limit")
                return ""
    if result.returncode:
        logger.warning("PDF text extraction ended with status %s", result.returncode)
        return "" if result.returncode in (2, -9, -24) else None
    return result.stdout.decode("utf-8")


_READ_PDF = r"""
from itertools import islice
import logging
from typing import Literal
import resource
import sys

memory = 1024 ** 3
resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
resource.setrlimit(resource.RLIMIT_CPU, (12, 12))
logging.disable(logging.CRITICAL)

from pypdf import PdfReader
from pypdf.errors import PyPdfError

remaining = int(sys.argv[2])
try:
    with open(sys.argv[1], "rb") as source:
        reader = PdfReader(source)
        for number, page in enumerate(islice(reader.pages, 40), 1):
            text = (page.extract_text() or "").strip()
            if text:
                fragment = (f"第 {number} 页\n{text}\n")[:remaining]
                sys.stdout.write(fragment)
                remaining -= len(fragment)
            if not remaining:
                break
except (PyPdfError, ValueError, MemoryError, RecursionError):
    sys.exit(2)
"""
