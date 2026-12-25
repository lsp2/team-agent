"""Build editable Word page layouts inside the Office subprocess."""

import re
from copy import deepcopy

from docx import Document
from docx.enum.section import WD_ORIENT, WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor
from docx.text.paragraph import Paragraph

from word_templates import apply_rows, edit_template, inherited_definition, outline_level, word_targets

PAPER_SIZES = {"A4": (210, 297), "A3": (297, 420), "Letter": (215.9, 279.4), "Legal": (215.9, 355.6)}
ALIGNMENTS = {
    "left": WD_ALIGN_PARAGRAPH.LEFT, "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT, "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
}
SECTION_START = {"continuous": WD_SECTION.CONTINUOUS, "new_page": WD_SECTION.NEW_PAGE,
                 "odd_page": WD_SECTION.ODD_PAGE, "even_page": WD_SECTION.EVEN_PAGE}
PAGE_FIELD = re.compile(r"^(PAGE|NUMPAGES|SECTIONPAGES)(?:\s|$)")


def field_element(tag, **attributes):
    element = OxmlElement("w:" + tag)
    for name, value in attributes.items():
        element.set(qn("w:" + name), str(value))
    return element


def set_font(item, options):
    if family := options.get("font_family"):
        item.font.name = family
        item._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), family)
    if east_asian := options.get("east_asian_font"):
        item._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), east_asian)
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
    for key in ("title", "subtitle", "organization", "date"):
        if text := cover.get(key):
            if key == "title":
                append_text(document, text, {"align": "center", "outline_level": 0},
                            level=1, template_paragraphs={})
            else:
                paragraph = document.add_paragraph(text)
                paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
                paragraph.paragraph_format.first_line_indent = Mm(0)


def add_toc(document):
    append_text(document, "目录", {"outline_level": 0}, level=1, template_paragraphs={})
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


def write_page_fields(paragraph, mode, total_field, wording=None):
    template = wording or ("{page} / {total}" if mode == "page_and_total" else "{page}")
    for fragment in re.split(r"(\{page\}|\{total\})", template):
        if fragment == "{page}":
            add_page_field(paragraph, "PAGE")
        elif fragment == "{total}":
            add_page_field(paragraph, total_field)
        elif fragment:
            paragraph.add_run(fragment)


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
    write_page_fields(paragraph, page_number, total_field, layout.get("page_number_text"))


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


def format_paragraph(document, paragraph, options):
    if style := options.get("style"):
        preset_level = preset_heading_level(style)
        if preset_level is not None and not any(
            isinstance(node, Paragraph) and has_paragraph_style(node, style)
            for node, _ in word_targets(document).values()
        ):
            # Preserve the selected paragraph's existing appearance when a preset name
            # has no actual counterpart in the template.
            options = {**options}
            options.setdefault("outline_level", preset_level)
        else:
            try:
                paragraph.style = style
            except (KeyError, ValueError):
                raise ValueError(f"模板中没有段落样式「{style}」") from None
    if align := options.get("align"):
        paragraph.alignment = ALIGNMENTS[align]
    for key in ("page_break_before", "keep_with_next"):
        if key in options:
            setattr(paragraph.paragraph_format, key, options[key])
    if "outline_level" in options:
        level = options["outline_level"]
        props = paragraph._p.get_or_add_pPr()
        outline = props.find(qn("w:outlineLvl"))
        if outline is None:
            outline = field_element("outlineLvl")
            props.insert_element_before(outline, "w:divId", "w:cnfStyle", "w:rPr", "w:sectPr", "w:pPrChange")
        outline.set(qn("w:val"), str(level - 1 if level else 9))
    for run in paragraph.runs:
        set_font(run, options)
        if "color" in options:
            run.font.color.rgb = RGBColor.from_string(options["color"].lstrip("#").upper())
        for key in ("bold", "italic", "underline"):
            if key in options:
                setattr(run.font, key, options[key])


def preset_heading_level(style):
    if not style:
        return None
    normalized = style.casefold().replace(" ", "")
    if normalized in ("title", "标题", "subtitle", "副标题"):
        return 1
    match = re.fullmatch(r"(?:heading|标题)([1-9])", normalized)
    return int(match.group(1)) if match else None


def has_paragraph_style(paragraph, style):
    return style.casefold() in (paragraph.style.name.casefold(), paragraph.style.style_id.casefold())


def append_text(document, text, options, *, level=None, template_paragraphs):
    updates = dict(options)
    target = updates.pop("format_from", None)
    example = template_paragraphs.get(target) if target else None
    if target and example is None:
        raise ValueError(f"模板段落 {target} 不存在")

    requested_style = updates.get("style")
    preset_level = preset_heading_level(requested_style)
    if preset_level is not None:
        # A preset name alone must not introduce Word's built-in heading formatting.
        # If the source actually uses that style, copy its real paragraph formatting.
        if example is None:
            example = next((p for p in template_paragraphs.values()
                            if has_paragraph_style(p, requested_style)), None)
        updates.pop("style")
        if level is None:
            level = preset_level
    if example is None and level is not None and "style" not in updates:
        example = next((p for p in template_paragraphs.values()
                        if not p.style.builtin and outline_level(p) == level), None)

    paragraph = document.add_paragraph(text)
    if example is not None:
        props = example._p.pPr
        if props is not None:
            copied = deepcopy(props)
            for name in ("sectPr", "pPrChange"):
                for element in copied.findall(qn("w:" + name)):
                    copied.remove(element)
            paragraph._p.insert(0, copied)
        sample = next((run for run in example.runs if run.text.strip()), None)
        if sample is not None and sample._r.rPr is not None:
            paragraph.runs[0]._r.insert(0, deepcopy(sample._r.rPr))
    if level is not None:
        if example is None and "style" not in updates:
            # Use direct run properties on a regular paragraph. Outline navigation is independent.
            paragraph.paragraph_format.first_line_indent = Mm(0)
            updates = {"bold": True, "color": "000000", "font_size_pt": {1: 18, 2: 15, 3: 13}.get(level, 12),
                       "keep_with_next": True, **updates}
        updates.setdefault("outline_level", level)
        if "style" not in updates:
            numbering = paragraph._p.get_or_add_pPr().get_or_add_numPr()
            numbering.get_or_add_numId().val = 0
    format_paragraph(document, paragraph, updates)


def add_block(document, block, *, template_paragraphs):
    kind = block["kind"]
    if kind == "page_break":
        document.add_page_break()
    elif kind == "section_break":
        section = document.add_section(SECTION_START[block["start"]])
        numbering = section._sectPr.find(qn("w:pgNumType"))
        if numbering is not None:
            numbering.attrib.pop(qn("w:start"), None)
    elif kind == "table":
        rows = block["rows"]
        table = document.add_table(rows=len(rows), cols=len(rows[0]))
        table.style = "Table Grid"
        for row, values in zip(table.rows, rows):
            for cell, text in zip(row.cells, values):
                paragraph = cell.paragraphs[0]
                paragraph.paragraph_format.first_line_indent = Mm(0)
                paragraph.add_run(text)
        apply_rows(table, {**block, "repeat_header_rows": block.get("repeat_header_rows", int(block["repeat_header"]))},
                   field_element)
    else:
        append_text(document, block["text"], block, level=block.get("level"), template_paragraphs=template_paragraphs)


FOOTER_VARIANTS = {"default": "footer", "first": "first_page_footer", "even": "even_page_footer"}


def detach_footer(footer):
    if not footer.is_linked_to_previous:
        return
    original = inherited_definition(footer)
    footer.is_linked_to_previous = False
    if original is None:
        return
    for child in list(footer._element):
        footer._element.remove(child)
    for child in original.element:
        clone = deepcopy(child)
        for node in clone.iter():
            for key, value in list(node.attrib.items()):
                if key.startswith("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}") and value in original.rels:
                    rel = original.rels[value]
                    target = rel.target_ref if rel.is_external else rel.target_part
                    node.set(key, footer.part.relate_to(target, rel.reltype, rel.is_external))
        footer._element.append(clone)


def is_page_field(element):
    return PAGE_FIELD.match((element.get(qn("w:instr")) or element.text or "").strip())


def set_footer_number(footer, mode, alignment, wording=None):
    from docx.text.paragraph import Paragraph

    candidates = []
    for element in footer._element.xpath(".//w:p"):
        fields = element.xpath(".//w:fldSimple | .//w:instrText")
        if not any(is_page_field(field) for field in fields):
            continue
        paragraph = Paragraph(element, footer)
        labels = re.sub(r"(本节|第|共|页|Page|of|[0-9IVXLCDMivxlcdm]+|[\s/／()（）.-])", "", paragraph.text)
        if labels or any(not is_page_field(field) for field in fields) or element.xpath(".//w:drawing | .//w:tab | .//w:hyperlink"):
            raise ValueError("页码与其他内容在同一段落，可保留模板页脚，只修改起始页码或编号格式")
        candidates.append(paragraph)
    for extra in candidates[1:]:
        extra.clear()
    if mode == "none":
        if candidates:
            candidates[0].clear()
        return
    if candidates:
        paragraph = candidates[0]
    else:
        first = footer.paragraphs[0] if footer.paragraphs else None
        paragraph = first if first is not None and not len(first._p) else footer.add_paragraph()
    props = next((deepcopy(run._r.rPr) for run in paragraph.runs if run._r.rPr is not None), None)
    paragraph.clear()
    if alignment is not None or not candidates:
        paragraph.alignment = ALIGNMENTS[alignment or "center"]
    write_page_fields(paragraph, mode, "SECTIONPAGES", wording)
    if props is not None:
        for run in paragraph.runs:
            run._r.insert(0, deepcopy(props))


def configure_section_edits(document, sections, edits):
    # Materialize existing inheritance before changing a selected footer.
    for edit in edits:
        index = edit["section"] - 1
        if index >= len(sections):
            raise ValueError(f"第 {index + 1} 节不存在")
        if "page_number" in edit:
            name = FOOTER_VARIANTS[edit["footer"]]
            if index + 1 < len(sections):
                detach_footer(getattr(sections[index + 1], name))
            detach_footer(getattr(sections[index], name))
    for edit in edits:
        section = sections[edit["section"] - 1]
        if start := edit.get("start"):
            section.start_type = SECTION_START[start]
        if edit.get("continue_numbering") or "start_page" in edit or "number_format" in edit:
            numbering = section._sectPr.find(qn("w:pgNumType"))
            if numbering is None and ("start_page" in edit or "number_format" in edit):
                numbering = field_element("pgNumType")
                section._sectPr.insert_element_before(numbering, "w:cols", "w:formProt", "w:vAlign", "w:docGrid", "w:sectPrChange")
            if numbering is not None:
                if edit.get("continue_numbering"):
                    numbering.attrib.pop(qn("w:start"), None)
                if "start_page" in edit:
                    numbering.set(qn("w:start"), str(edit["start_page"]))
                if "number_format" in edit:
                    numbering.set(qn("w:fmt"), edit["number_format"])
        if page_mode := edit.get("page_number"):
            if edit["footer"] == "first":
                section.different_first_page_header_footer = True
            if edit["footer"] == "even" and not document.settings.odd_and_even_pages_header_footer:
                raise ValueError("原文档未启用奇偶页分开排版，请选择普通页脚")
            footer = getattr(section, FOOTER_VARIANTS[edit["footer"]])
            set_footer_number(footer, page_mode, edit.get("alignment"), edit.get("page_number_text"))


def apply_word_layout(filename, options):
    try:
        return write_word_layout(filename, options)
    except ValueError as exc:
        return {"error": str(exc)}


def write_word_layout(filename, options):
    if filename != "attachment.docx":
        raise ValueError("Invalid Word layout target")
    document = Document(filename)
    layout = options.get("layout", {})
    if "repeat_table_headers" in layout:
        for table in document.tables:
            repeat_header(table, layout["repeat_table_headers"])
    template_paragraphs = {} if options["creating"] else {
        id_: node for id_, (node, _) in word_targets(document).items() if isinstance(node, Paragraph)
    }
    edit_template(document, options, field_element, format_paragraph)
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

    if title := options.get("title"):
        title_options = {**options.get("title_format", {}), "format_from": options.get("title_format_from")}
        append_text(document, title, title_options, level=1, template_paragraphs=template_paragraphs)
    for paragraph in options["paragraphs"]:
        document.add_paragraph(paragraph)
    for index, block in enumerate(options["blocks"]):
        try:
            add_block(document, block, template_paragraphs=template_paragraphs)
        except (ValueError, TypeError, KeyError, AttributeError, IndexError, OverflowError) as exc:
            raise ValueError(f"blocks.{index} ({block['kind']}) {type(exc).__name__}: {exc}") from exc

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
    edits = options.get("section_edits", [])
    configure_section_edits(document, sections, edits)
    if options["toc"] or layout.get("page_number") or any("page_number" in edit for edit in edits):
        settings = document.settings._element
        existing = settings.find(qn("w:updateFields"))
        if existing is None:
            settings.insert_element_before(field_element("updateFields", val="true"), "w:hdrShapeDefaults", "w:footnotePr", "w:compat")
        else:
            existing.set(qn("w:val"), "true")
    document.save(filename)
    return {"formatted": True}
