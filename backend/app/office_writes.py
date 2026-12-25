"""Create or edit Office artifacts in an isolated attachment workspace."""

import asyncio
from pathlib import Path, PurePath
from tempfile import TemporaryDirectory
from typing import Annotated, ClassVar, Literal
from uuid import UUID
from zipfile import BadZipFile, ZipFile

import anyio
from fastapi import HTTPException
from openpyxl.utils.cell import coordinate_to_tuple
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from .chat_attachments import MAX_WORKBOOK_BYTES, MAX_WORKBOOK_XML
from .chat_files import valid_file_name
from .runtime import office_slot
from .tool_trace import diagnostic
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

    save_as_copy: bool = Field(default=False, description="Set true only when the user wants a separate version. Editing a file generated in this turn otherwise updates its existing file ID and name. Uploaded originals and prior-turn files are edited as copies.")
    validate_only: bool = Field(default=False, description="Build and validate a temporary artifact without saving it or creating an attachment. Use only when a trial is genuinely necessary. For the requested deliverable omit this option and save using its final name.")

    @model_validator(mode="after")
    def validate_name(self):
        if not valid_file_name(self.name, {self.suffix}):
            raise ValueError("输出文件名或扩展名不正确")
        return self


class WordMargins(EditInput):
    top: float | None = Field(default=None, ge=5, le=50)
    bottom: float | None = Field(default=None, ge=5, le=50)
    left: float | None = Field(default=None, ge=5, le=50)
    right: float | None = Field(default=None, ge=5, le=50)


ShortLine = Annotated[str, StringConstraints(max_length=160)]
FontName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Alignment = Literal["left", "center", "right", "justify"]


PageNumberText = Annotated[str, StringConstraints(
    max_length=80, pattern=r"^[^{}]*\{page\}[^{}]*(\{total\}[^{}]*)?$",
)]


class WordLayout(EditInput):
    paper: Literal["A4", "A3", "Letter", "Legal"] | None = None
    orientation: Literal["portrait", "landscape"] | None = None
    margins: WordMargins | None = Field(default=None, description="Page margins in millimetres.")
    font_family: FontName | None = None
    font_size_pt: float | None = Field(default=None, ge=8, le=36)
    line_spacing: float | None = Field(default=None, ge=1, le=3, description="Normal paragraph line spacing multiplier.")
    first_line_indent_mm: float | None = Field(default=None, ge=0, le=25)
    header_text: ShortLine | None = None
    footer_text: ShortLine | None = None
    page_number: Literal["page", "page_and_total"] | None = Field(
        default=None, description="Use page for an ordinary bare numeric PAGE field; page_and_total for a page count. Omit page_number_text unless literal wording is explicitly requested.",
    )
    page_number_text: PageNumberText | None = Field(default=None, description="Custom literal page-number format. Omit this field for ordinary or Arabic numeric page numbering. Set it only to reproduce literal wording explicitly requested by the user or an inspected template. Format tokens: {page}, optionally {total}.")
    start_page: int | None = Field(default=None, ge=1, le=999, description="First body page number. Cover and contents are unnumbered.")
    repeat_table_headers: bool | None = Field(default=None, description="Repeat the first row of existing tables across pages.")


class WordCover(EditInput):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
    subtitle: ShortLine = ""
    organization: ShortLine = ""
    date: ShortLine = ""


class WordTextFormat(EditInput):
    style: FontName | None = Field(default=None, description="Exact paragraph style actually used in an inspected source template. Omit for newly created text and headings; set font, size, color, alignment and outline_level directly.")
    align: Alignment | None = None
    font_family: FontName | None = None
    east_asian_font: FontName | None = None
    font_size_pt: float | None = Field(default=None, ge=5, le=96)
    color: str | None = Field(default=None, pattern=r"^#?[0-9a-fA-F]{6}$")
    bold: bool | None = None
    italic: bool | None = None
    underline: bool | None = None
    outline_level: int | None = Field(default=None, ge=0, le=9, description="1–9 for outline headings, 0 for body text.")
    page_break_before: bool | None = None
    keep_with_next: bool | None = None


class WordTextBlock(WordTextFormat):
    format_from: str | None = Field(default=None, pattern=r"^p[1-9][0-9]*$", description="Use the paragraph and character formatting of this inspected template paragraph. Prefer this for manually formatted template headings.")
    text: Annotated[str, StringConstraints(min_length=1, max_length=4000)]


class WordRowLayout(EditInput):
    row_height_mm: float | None = Field(default=None, gt=0, le=250)
    height_rule: Literal["auto", "minimum", "exact"] | None = None
    allow_row_split: bool | None = None
    repeat_header_rows: int | None = Field(default=None, ge=0, le=20)

    @model_validator(mode="after")
    def check_height(self):
        if self.height_rule in ("minimum", "exact") and self.row_height_mm is None:
            raise ValueError("固定行高或最小行高需要 row_height_mm")
        if self.height_rule == "auto" and self.row_height_mm is not None:
            raise ValueError("自动行高不需要 row_height_mm")
        return self


class WordTableEdit(WordRowLayout):
    table: str = Field(pattern=r"^t[1-9][0-9]*$")
    rows: list[Annotated[int, Field(ge=1)]] | None = Field(default=None, min_length=1, max_length=100)


class WordFieldFill(EditInput):
    field: str = Field(pattern=r"^p[1-9][0-9]*\.f[1-9][0-9]*$")
    text: Text


class WordParagraphEdit(EditInput):
    paragraph: str = Field(pattern=r"^p[1-9][0-9]*$")
    original: Annotated[str, StringConstraints(min_length=1, max_length=4000)] | None = None
    text: Text | None = None
    format: WordTextFormat | None = None

    @model_validator(mode="after")
    def check_pair(self):
        if (self.original is None) != (self.text is None) or (self.original is None and self.format is None):
            raise ValueError("请指定原文字和替换文字，或指定段落格式")
        return self


class WordParagraphFill(EditInput):
    paragraph: str = Field(pattern=r"^p[1-9][0-9]*$", description="Blank body paragraph ID from template inspection.")
    paragraphs: list[Annotated[str, StringConstraints(min_length=1, max_length=4000, pattern=r"[^\s]")]] = Field(
        min_length=1, max_length=30, description="One string per paragraph. The first fills the target; subsequent paragraphs follow it with the same formatting."
    )

    @model_validator(mode="after")
    def one_paragraph_per_item(self):
        if any("\n" in text or "\r" in text for text in self.paragraphs):
            raise ValueError("Use one paragraphs item per paragraph")
        return self


class WordSectionEdit(EditInput):
    section: int = Field(ge=1, description="1-based section number from template inspection, including cover sections.")
    start: Literal["continuous", "new_page", "odd_page", "even_page"] | None = None
    page_number: Literal["none", "page", "page_and_total"] | None = Field(default=None, description="Use page for bare numeric numbering, page_and_total for page and total, none to remove page numbering.")
    page_number_text: PageNumberText | None = Field(default=None, description="Custom literal page-number format. Omit this field for ordinary or Arabic numeric page numbering. Set it only to reproduce literal wording explicitly requested by the user or an inspected template. Format tokens: {page}, optionally {total}.")
    start_page: int | None = Field(default=None, ge=0, le=9999)
    continue_numbering: bool = False
    number_format: Literal["decimal", "lowerRoman", "upperRoman", "lowerLetter", "upperLetter"] | None = None
    footer: Literal["default", "first", "even"] = Field(default="default", description="Even-page footer requires a template with different odd and even pages enabled.")
    alignment: Literal["left", "center", "right"] | None = None

    @model_validator(mode="after")
    def check_numbering(self):
        if self.alignment is not None and self.page_number not in ("page", "page_and_total"):
            raise ValueError("设置页码对齐时请选择页码样式")
        if self.continue_numbering and self.start_page is not None:
            raise ValueError("页码续排和指定起始号不能同时使用")
        return self


class WordHeading(WordTextBlock):
    kind: Literal["heading"]
    level: int = Field(default=1, ge=1, le=3)


class WordParagraph(WordTextBlock):
    kind: Literal["paragraph"]


class WordTable(WordRowLayout):
    kind: Literal["table"]
    rows: Annotated[list[Annotated[list[Text], Field(min_length=1, max_length=12)]], Field(min_length=1, max_length=100)]
    repeat_header: bool = True

    @model_validator(mode="after")
    def rectangular(self):
        if any(len(row) != len(self.rows[0]) for row in self.rows):
            raise ValueError("Word 表格各行的列数必须一致")
        return self


class WordPageBreak(EditInput):
    kind: Literal["page_break"]


class WordSectionBreak(EditInput):
    kind: Literal["section_break"]
    start: Literal["continuous", "new_page", "odd_page", "even_page"] = "new_page"


WordBlock = Annotated[WordHeading | WordParagraph | WordTable | WordPageBreak | WordSectionBreak, Field(discriminator="kind")]


class WordWrite(OfficeWriteInput):
    suffix = ".docx"
    title: Annotated[str, StringConstraints(max_length=160)] | None = None
    title_format: WordTextFormat | None = None
    title_format_from: str | None = Field(default=None, pattern=r"^p[1-9][0-9]*$", description="Use the formatting of an inspected template paragraph for the new title.")
    fills: list[WordFieldFill] = Field(default_factory=list, max_length=50)
    paragraph_edits: list[WordParagraphEdit] = Field(default_factory=list, max_length=40)
    paragraph_fills: list[WordParagraphFill] = Field(default_factory=list, max_length=40)
    table_edits: list[WordTableEdit] = Field(default_factory=list, max_length=30)
    section_edits: list[WordSectionEdit] = Field(default_factory=list, max_length=20)
    paragraphs: list[Text] = Field(default_factory=list, max_length=16)
    replacements: list[Replacement] = Field(default_factory=list, max_length=12)
    layout: WordLayout | None = None
    cover: WordCover | None = Field(default=None, description="Optional unnumbered cover for a new document.")
    toc: bool = Field(default=False, description="Add a separate automatic table of contents to a new document.")
    blocks: list[WordBlock] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def validate_replacements(self):
        if (self.replacements or self.fills or self.paragraph_edits or self.paragraph_fills or self.table_edits) and not self.source_file_id:
            raise ValueError("编辑原位内容需要会话中的 Word 文件 ID")
        if not self.source_file_id and (self.title_format_from or any(
            isinstance(block, WordTextBlock) and block.format_from for block in self.blocks
        )):
            raise ValueError("引用模板段落格式需要 source_file_id")
        if (self.title_format is not None or self.title_format_from) and not self.title:
            raise ValueError("title_format 需要 title；若要修改模板标题，使用 paragraph_edits")
        if len({item.field for item in self.fills}) != len(self.fills):
            raise ValueError("同一字段只能填写一次")
        if len({item.paragraph for item in self.paragraph_edits}) != len(self.paragraph_edits):
            raise ValueError("同一段落只能指定一条 paragraph_edits")
        if self.paragraph_edits and self.fills and any(item.original is not None and
                item.paragraph in {fill.field.split(".")[0] for fill in self.fills} for item in self.paragraph_edits):
            raise ValueError("同一段落不可同时替换文字和填写字段")
        blanks = [item.paragraph for item in self.paragraph_fills]
        if len(blanks) != len(set(blanks)):
            raise ValueError("Specify each blank paragraph only once")
        other_targets = {item.paragraph for item in self.paragraph_edits} | {item.field.split(".")[0] for item in self.fills}
        if set(blanks) & other_targets:
            raise ValueError("paragraph_fills cannot target the same paragraph as fills or paragraph_edits")
        if self.source_file_id and (self.cover or self.toc):
            raise ValueError("当前仅支持为新建文档插入独立封面与目录")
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
                          "Create a downloadable DOCX or edit a copy via source_file_id. For template work, inspect with office_read_word mode=template when needed, then use the returned IDs. Use paragraph_fills on fillable_blank body paragraphs to insert one or more paragraphs in place under the existing heading. Use fills for cover fields and other identified placeholders. Use paragraph_edits, table_edits and section_edits for targeted changes. Keep template settings unless explicitly requested. Adding title/blocks appends content; use paragraph_edits to change an existing title in place. Use format_from or title_format_from to reuse inspected heading formatting, including headings manually formatted in the template. New headings and titles use neutral direct formatting. Do not pass generic Word Heading, Title or other preset style names for new content. Use a named style only if it is actually used by the source template. Set visual formatting and outline level separately. For ordinary page numbers use page_number=page and omit page_number_text; do not invent literal prefixes, suffixes or extra footer text. Use page_break_before for an existing paragraph and section_break for a new section."),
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
    result = await invoke("app_word_layout", options={
        **args.model_dump(exclude={"name", "source_file_id", "replacements", "validate_only"}, exclude_none=True, mode="json"),
        "creating": creating,
    })
    if error := result.get("error"):
        raise OfficeError(diagnostic(error))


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
    ".docx": (write_word, ("word_create_document", "app_word_replace_text", "app_word_layout")),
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
        async with asyncio.timeout(22), _office_slots, office_slot():
            with TemporaryDirectory(prefix="agent-office-") as workdir:
                path = Path(workdir, "attachment" + args.suffix)
                if source:
                    await anyio.to_thread.run_sync(stage_file, store, source, path, required_entry)
                async with office_mcp_session(workdir, commands, output_limit=MAX_WORKBOOK_BYTES) as session:
                    async def invoke(name, **kwargs):
                        failure = f"Office 处理步骤「{name}」执行异常，未保存此次修改。"
                        return await mcp_office_call(session, name, path.name, error_message=failure, **kwargs)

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
