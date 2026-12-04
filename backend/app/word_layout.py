"""Build editable Word page layouts inside the Office subprocess."""

import re

from docx import Document
from docx.enum.section import WD_ORIENT, WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt

PAPER_SIZES = {"A4": (210, 297), "A3": (297, 420), "Letter": (215.9, 279.4), "Legal": (215.9, 355.6)}
ALIGNMENTS = {
    "left": WD_ALIGN_PARAGRAPH.LEFT, "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT, "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
}
PAGE_FIELD = re.compile(r"^(PAGE|NUMPAGES|SECTIONPAGES)(?:\s|$)")


def field_element(tag, **attributes):
    element = OxmlElement("w:" + tag)
    for name, value in attributes.items():
        element.set(qn("w:" + name), str(value))
    return element


def set_font(item, options):
    if family := options.get("font_family"):
        item.font.name = family
        item._element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), family)
    if size := options.get("font_size_pt"):
        item.font.size = Pt(size)


def configure_paper(section, layout, default_paper):
    paper = layout.get("paper") or default_paper
    orientation = layout.get("orientation")
    if orientation:
        section.orientation = WD_ORIENT.LANDSCAPE if orientation == "landscape" else WD_ORIENT.PORTRAIT
    if paper:
        short, long = map(Mm, PAPER_SIZES[paper])
        landscape = section.orientation == WD_ORIENT.LANDSCAPE
        section.page_width, section.page_height = (long, short) if landscape else (short, long)
    elif orientation and section.page_width and section.page_height:
        short, long = sorted((section.page_width, section.page_height))
        section.page_width, section.page_height = (long, short) if orientation == "landscape" else (short, long)
    for edge, value in layout.get("margins", {}).items():
        setattr(section, edge + "_margin", Mm(value))


def configure_body_style(document, layout):
    style = document.styles["Normal"]
    set_font(style, layout)
    if "line_spacing" in layout:
        style.paragraph_format.line_spacing = layout["line_spacing"]
    if "first_line_indent_mm" in layout:
        style.paragraph_format.first_line_indent = Mm(layout["first_line_indent_mm"])


def add_cover(document, cover):
    for key, style in (("title", "Title"), ("subtitle", "Subtitle"), ("organization", "Normal"), ("date", "Normal")):
        if text := cover.get(key):
            paragraph = document.add_paragraph(text, style=style)
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            paragraph.paragraph_format.first_line_indent = Mm(0)


def add_toc(document):
    document.add_paragraph("目录", style="Title")
    paragraph = document.add_paragraph()
    paragraph.paragraph_format.first_line_indent = Mm(0)
    paragraph.add_run()._r.append(field_element("fldChar", fldCharType="begin", dirty="true"))
    instruction = field_element("instrText")
    instruction.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    instruction.text = ' TOC \\o "1-3" \\h \\z \\u '
    paragraph.add_run()._r.append(instruction)
    paragraph.add_run()._r.append(field_element("fldChar", fldCharType="separate"))
    paragraph.add_run("请用文档编辑器更新目录。")
    paragraph.add_run()._r.append(field_element("fldChar", fldCharType="end"))


def add_page_field(paragraph, code):
    paragraph._p.append(field_element("fldSimple", instr=code, dirty="true"))


def configure_footer(footer, layout, total_field):
    page_number = layout.get("page_number")
    paragraph = None
    if page_number:
        for line in footer.paragraphs:
            fields = line._p.xpath(".//w:fldSimple | .//w:instrText")
            if any(PAGE_FIELD.match((node.get(qn("w:instr")) or node.text or "").strip()) for node in fields):
                paragraph = line
                break
    if "footer_text" in layout:
        first_line = footer.paragraphs[0]
        if first_line is paragraph:
            first_line = first_line.insert_paragraph_before(layout["footer_text"])
        else:
            first_line.text = layout["footer_text"]
        first_line.paragraph_format.first_line_indent = Mm(0)
    if not page_number:
        return
    if paragraph is None:
        first_line = footer.paragraphs[0]
        paragraph = first_line if len(footer.paragraphs) == 1 and not first_line.runs else footer.add_paragraph()
    paragraph.clear()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.first_line_indent = Mm(0)
    paragraph.add_run("第 ")
    add_page_field(paragraph, "PAGE")
    paragraph.add_run(" 页")
    if page_number == "page_and_total":
        paragraph.add_run(" / 共 ")
        add_page_field(paragraph, total_field)
        paragraph.add_run(" 页")


def set_start_page(section, number):
    props = section._sectPr
    page_numbers = props.find(qn("w:pgNumType"))
    if page_numbers is None:
        page_numbers = field_element("pgNumType", fmt="decimal")
        props.insert_element_before(page_numbers, "w:cols", "w:formProt", "w:vAlign", "w:docGrid", "w:sectPrChange")
    page_numbers.set(qn("w:start"), str(number))


def repeat_header(table, repeat):
    if table.rows:
        properties = table.rows[0]._tr.get_or_add_trPr()
        marker = properties.find(qn("w:tblHeader"))
        if marker is None and repeat:
            properties.append(field_element("tblHeader"))
        elif marker is not None:
            if repeat:
                marker.set(qn("w:val"), "true")
            else:
                properties.remove(marker)


def add_block(document, block):
    kind = block["kind"]
    if kind == "page_break":
        document.add_page_break()
    elif kind == "table":
        rows = block["rows"]
        table = document.add_table(rows=len(rows), cols=len(rows[0]))
        table.style = "Table Grid"
        for row, values in zip(table.rows, rows):
            for cell, text in zip(row.cells, values):
                paragraph = cell.paragraphs[0]
                paragraph.paragraph_format.first_line_indent = Mm(0)
                paragraph.add_run(text)
        repeat_header(table, block["repeat_header"])
    else:
        paragraph = document.add_heading(level=block["level"]) if kind == "heading" else document.add_paragraph()
        if align := block.get("align"):
            paragraph.alignment = ALIGNMENTS[align]
        run = paragraph.add_run(block["text"])
        set_font(run, block)
        run.bold = block.get("bold")
        run.italic = block.get("italic")


def apply_word_layout(filename, options):
    if filename != "attachment.docx":
        raise ValueError("Invalid Word layout target")
    document = Document(filename)
    layout = options.get("layout", {})
    configure_body_style(document, layout)
    front_sections = 0
    if cover := options.get("cover"):
        add_cover(document, cover)
        document.add_section(WD_SECTION.NEW_PAGE)
        front_sections += 1
    if options["toc"]:
        add_toc(document)
        document.add_section(WD_SECTION.NEW_PAGE)
        front_sections += 1

    sections = list(document.sections)
    default_paper = "A4" if options["creating"] else None
    for section in sections:
        configure_paper(section, layout, default_paper)
    body_sections = sections[front_sections:]
    if front_sections:
        body_sections[0].header.is_linked_to_previous = False
        body_sections[0].footer.is_linked_to_previous = False
    if "header_text" in layout:
        seen_headers = set()
        for section in body_sections:
            header = section.header
            if header.part not in seen_headers:
                seen_headers.add(header.part)
                header.paragraphs[0].text = layout["header_text"]
                header.paragraphs[0].paragraph_format.first_line_indent = Mm(0)
    if "footer_text" in layout or layout.get("page_number"):
        seen_footers = set()
        for section in body_sections:
            footer = section.footer
            if footer.part not in seen_footers:
                seen_footers.add(footer.part)
                configure_footer(footer, layout, "SECTIONPAGES" if front_sections else "NUMPAGES")

    start = layout.get("start_page")
    if start is None and front_sections and layout.get("page_number"):
        start = 1
    if start is not None:
        set_start_page(body_sections[0], start)
    if options["toc"] or layout.get("page_number"):
        settings = document.settings._element
        existing = settings.find(qn("w:updateFields"))
        if existing is None:
            settings.insert_element_before(field_element("updateFields", val="true"), "w:hdrShapeDefaults", "w:footnotePr", "w:compat")
        else:
            existing.set(qn("w:val"), "true")
    if "repeat_table_headers" in layout:
        for table in document.tables:
            repeat_header(table, layout["repeat_table_headers"])
    if title := options.get("title"):
        document.add_heading(title, level=1)
    for text in options["paragraphs"]:
        document.add_paragraph(text)
    for block in options["blocks"]:
        add_block(document, block)
    document.save(filename)
    return {"formatted": True}
