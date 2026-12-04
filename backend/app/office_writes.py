"""Create or edit Office artifacts in an isolated attachment workspace."""

import asyncio
from pathlib import Path, PurePath
from tempfile import TemporaryDirectory
from typing import Annotated, ClassVar
from uuid import UUID
from zipfile import BadZipFile, ZipFile

import anyio
from fastapi import HTTPException
from openpyxl.utils.cell import coordinate_to_tuple
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from .chat_attachments import MAX_WORKBOOK_BYTES, MAX_WORKBOOK_XML
from .chat_files import valid_file_name
from .office_tools import OFFICE_FORMATS, OfficeError, _office_slots, mcp_office_call, office_mcp_session, stage_file

Text = Annotated[str, StringConstraints(max_length=4000)]
Cell = Annotated[str, StringConstraints(max_length=1000)] | int | float | bool | None
Rows = Annotated[list[Annotated[list[Cell], Field(min_length=1, max_length=32)]], Field(min_length=1, max_length=100)]
SheetName = Annotated[str, StringConstraints(min_length=1, max_length=31, pattern=r"^[^\\/*?:\[\]\x00-\x1f]+$")]


class EditInput(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Replacement(EditInput):
    find: Annotated[str, StringConstraints(min_length=1, max_length=512)]
    replace: Text


class OfficeWriteInput(EditInput):
    suffix: ClassVar[str]
    name: str = Field(min_length=1, max_length=128, description="Name of the downloadable output file.")
    source_file_id: UUID | None = Field(default=None, description="Current conversation Office attachment ID to edit.")

    @model_validator(mode="after")
    def validate_name(self):
        if not valid_file_name(self.name, {self.suffix}):
            raise ValueError("输出文件名或扩展名不正确")
        return self


class WordWrite(OfficeWriteInput):
    suffix = ".docx"
    title: Annotated[str, StringConstraints(max_length=160)] | None = None
    paragraphs: list[Text] = Field(default_factory=list, max_length=16)
    replacements: list[Replacement] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def validate_replacements(self):
        if self.replacements and not self.source_file_id:
            raise ValueError("替换内容时需要选择会话中的 Word 文件")
        return self


class ExcelRangeWrite(EditInput):
    sheet: SheetName
    start_cell: str = Field(pattern=r"^[A-Za-z]{1,3}[1-9][0-9]{0,6}$")
    rows: Rows

    @model_validator(mode="after")
    def validate_range(self):
        row, column = coordinate_to_tuple(self.start_cell.upper())
        if (row + len(self.rows) - 1 > 1048576 or column + max(map(len, self.rows)) - 1 > 16384
                or sum(map(len, self.rows)) > 1000):
            raise ValueError("每个写入范围最多 1000 个单元格，且必须在工作表边界内")
        return self


class ExcelWrite(OfficeWriteInput):
    suffix = ".xlsx"
    writes: list[ExcelRangeWrite] = Field(min_length=1, max_length=12)


class Slide(EditInput):
    title: Annotated[str, StringConstraints(min_length=1, max_length=160)]
    body: Text = ""
    notes: Text | None = None


class SlideReplacement(Replacement):
    slide: int = Field(ge=1, le=1000, description="1-based slide number.")


class SlideNotes(EditInput):
    slide: int = Field(ge=1, le=1000)
    text: Text


class PowerPointWrite(OfficeWriteInput):
    suffix = ".pptx"
    slides: list[Slide] = Field(default_factory=list, max_length=12)
    replacements: list[SlideReplacement] = Field(default_factory=list, max_length=12)
    notes: list[SlideNotes] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def validate_slides(self):
        if not self.source_file_id and (self.replacements or self.notes or not self.slides):
            raise ValueError("新演示文稿需要至少一张幻灯片，编辑现有幻灯片需要附件 ID")
        return self


OFFICE_WRITE_INPUTS = {
    "office_write_word": (WordWrite, "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                          "Create a Word document or edit a conversation DOCX. Replace text, add a heading, or append paragraphs. Returns a downloadable DOCX."),
    "office_write_excel": (ExcelWrite, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                           "Create an Excel workbook or edit a conversation XLSX. Write one or more cell ranges and add missing worksheets. Returns a downloadable XLSX."),
    "office_write_powerpoint": (PowerPointWrite, "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                                "Create a PowerPoint presentation or edit a conversation PPTX. Append slides, replace slide text, or edit speaker notes. Returns a downloadable PPTX."),
}


def office_write_definition(name):
    schema, _, description = OFFICE_WRITE_INPUTS[name]
    return {"type": "function", "function": {
        "name": name, "description": description, "parameters": schema.model_json_schema(),
    }}


async def write_word(invoke, args, creating):
    if creating:
        await invoke("word_create_document")
    for edit in args.replacements:
        result = await invoke("app_word_replace_text", find_text=edit.find, replace_text=edit.replace)
        if not result["replaced_count"]:
            raise OfficeError("未在 Word 文档中找到要替换的文字")
    if args.title:
        await invoke("word_add_heading", text=args.title, level=1)
    for paragraph in args.paragraphs:
        await invoke("word_add_paragraph", text=paragraph)


async def write_excel(invoke, args, creating):
    if creating:
        first_sheet = args.writes[0].sheet
        await invoke("excel_create_workbook", sheet_name=first_sheet)
        sheets = {first_sheet.casefold(): first_sheet}
    else:
        overview = await invoke("excel_get_overview")
        sheets = {item["name"].casefold(): item["name"] for item in overview["sheets"]}
    for write in args.writes:
        key = write.sheet.casefold()
        if key not in sheets:
            await invoke("excel_manage_sheet", action="add", sheet_name=write.sheet)
            sheets[key] = write.sheet
        data = [["" if value is None else value for value in row] for row in write.rows]
        await invoke("excel_write", sheet=sheets[key], start_cell=write.start_cell.upper(), data=data)


async def write_powerpoint(invoke, args, creating):
    if creating:
        await invoke("ppt_create_presentation")
    for edit in args.replacements:
        result = await invoke("app_ppt_replace_text", slide_idx=edit.slide - 1, find_text=edit.find, replace_text=edit.replace)
        if not result["replaced_count"]:
            raise OfficeError("未在指定幻灯片的文本框中找到要替换的文字")
    for edit in args.notes:
        await invoke("ppt_slide_notes", slide_idx=edit.slide - 1, action="set", notes_text=edit.text)
    for slide in args.slides:
        page = (await invoke("ppt_add_slide"))["slide_idx"]
        await invoke("ppt_add_text", slide_idx=page, text=slide.title, top=0.5, font_size=30, bold=True)
        if slide.body:
            await invoke("ppt_add_text", slide_idx=page, text=slide.body, top=2, height=4)
        if slide.notes is not None:
            await invoke("ppt_slide_notes", slide_idx=page, action="set", notes_text=slide.notes)


WRITERS = {
    ".docx": (write_word, ("word_create_document", "app_word_replace_text", "word_add_heading", "word_add_paragraph")),
    ".xlsx": (write_excel, ("excel_create_workbook", "excel_get_overview", "excel_manage_sheet", "excel_write")),
    ".pptx": (write_powerpoint, ("ppt_create_presentation", "app_ppt_replace_text", "ppt_slide_notes", "ppt_add_slide", "ppt_add_text")),
}


def read_office_output(path, required_entry):
    if not 0 < path.stat().st_size <= MAX_WORKBOOK_BYTES:
        raise OfficeError("Office 输出文件超过 12 MiB 或为空")
    with ZipFile(path) as archive:
        if required_entry not in archive.namelist() or sum(item.file_size for item in archive.infolist()) > MAX_WORKBOOK_XML:
            raise OfficeError("Office 输出文件无效或解压后超出处理上限")
    return path.read_bytes()


async def build_office_file(store, source, args):
    required_entry = OFFICE_FORMATS[args.suffix][1]
    if source and (PurePath(source["name"]).suffix.lower() != args.suffix or not 0 < source["size"] <= MAX_WORKBOOK_BYTES):
        raise HTTPException(422, "源文件格式不匹配、为空或超过 12 MiB")
    writer, commands = WRITERS[args.suffix]
    try:
        async with asyncio.timeout(22), _office_slots:
            with TemporaryDirectory(prefix="agent-office-") as workdir:
                path = Path(workdir, "attachment" + args.suffix)
                if source:
                    await anyio.to_thread.run_sync(stage_file, store, source, path, required_entry)
                async with office_mcp_session(workdir, commands, output_limit=MAX_WORKBOOK_BYTES) as session:
                    async def invoke(name, **kwargs):
                        return await mcp_office_call(
                            session, name, path.name, error_message="Office 编辑失败，请检查文件和编辑范围", **kwargs,
                        )

                    await writer(invoke, args, source is None)
                return await anyio.to_thread.run_sync(read_office_output, path, required_entry)
    except TimeoutError:
        raise HTTPException(504, "Office 文件处理超时，请减少本次编辑范围") from None
    except ExceptionGroup as exc:
        error = exc
        while isinstance(error, ExceptionGroup) and len(error.exceptions) == 1:
            error = error.exceptions[0]
        if isinstance(error, OfficeError):
            raise HTTPException(422, str(error)) from None
        raise HTTPException(502, "Office 文件处理暂时不可用") from None
    except OfficeError as exc:
        raise HTTPException(422, str(exc)) from None
    except (BadZipFile, ValueError, OSError, KeyError, TypeError):
        raise HTTPException(422, "Office 文件或操作参数无法处理") from None
