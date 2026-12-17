"""Inspect Word template structure and edit explicitly addressed locations."""
import re
from copy import deepcopy
from itertools import islice
from unicodedata import combining, east_asian_width

from docx import Document
from docx.enum.table import WD_ROW_HEIGHT_RULE
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Mm
from docx.table import Table
from docx.text.paragraph import Paragraph
from docx.text.run import Run


def inherited_definition(header_footer):
    while header_footer is not None:
        if not header_footer.is_linked_to_previous:
            return header_footer.part
        header_footer = header_footer._prior_headerfooter
    return None


def word_targets(document):
    """Index real XML nodes once, including merged cells and shared header/footer parts."""
    targets = {}
    counters = {"p": 0, "t": 0}

    def walk(element, parent, location):
        for child in element:
            if child.tag == qn("w:p"):
                counters["p"] += 1
                targets[f"p{counters['p']}"] = (Paragraph(child, parent), location)
            elif child.tag == qn("w:tbl"):
                counters["t"] += 1
                table_id = f"t{counters['t']}"
                table = Table(child, parent)
                targets[table_id] = (table, location)
                for row_index, row in enumerate(table.rows, 1):
                    for cell_index, cell in enumerate(row._tr.tc_lst, 1):
                        walk(cell, table, f"{table_id}.r{row_index}.c{cell_index}")
            elif child.tag in {qn("w:sdt"), qn("w:sdtContent"), qn("w:customXml")}:
                walk(child, parent, location)

    walk(document._element.body, document, "body")
    seen = set()
    for section_number, section in enumerate(document.sections, 1):
        for name in ("header", "first_page_header", "even_page_header", "footer", "first_page_footer", "even_page_footer"):
            part = getattr(section, name)
            if not part.is_linked_to_previous and part.part not in seen:
                seen.add(part.part)
                walk(part._element, part, f"s{section_number}.{name}")
    return targets


def formatting_sources(paragraph):
    yield paragraph
    style = paragraph.style
    seen = set()
    while style is not None and style.style_id not in seen:
        seen.add(style.style_id)
        yield style
        style = style.base_style


def outline_level(paragraph):
    for node in formatting_sources(paragraph):
        props = node._element.find(qn("w:pPr"))
        if props is not None:
            level = props.find(qn("w:outlineLvl"))
            if level is not None:
                value = level.get(qn("w:val"))
                return int(value) + 1 if value and value.isdigit() and int(value) < 9 else None
    return None


def inherited_tab_leaders(paragraph):
    stops = {}
    for node in reversed(list(formatting_sources(paragraph))):
        for tab in node.paragraph_format.tab_stops:
            stops[tab.position] = tab
    return [str(tab.leader) for tab in stops.values()
            if tab.leader is not None and int(tab.leader) in (3, 4)]


def blank_border(paragraph):
    if paragraph.text.strip() or paragraph._p.xpath(".//w:drawing | .//w:fldChar | .//w:fldSimple | .//w:tab"):
        return False
    borders = paragraph._p.xpath("./w:pPr/w:pBdr/w:bottom | ../w:tcPr/w:tcBorders/w:bottom")
    return any(border.get(qn("w:val")) not in (None, "nil", "none") for border in borders)


def editable_spans(paragraph):
    """Only edit text-only runs, never field codes, drawings, or hyperlink relationships."""
    spans = []
    group = []

    def flush():
        if not group:
            return
        text = "".join(run.text for run in group)
        for match in re.finditer(r"\{\{[^{}\r\n]{1,80}\}\}|_{2,}", text):
            spans.append((tuple(group), match.start(), match.end(),
                          "marker" if match[0].startswith("{{") else "underscores", match[0]))
        group.clear()

    leaders = inherited_tab_leaders(paragraph)
    def underlined(run):
        styles = [run.font.underline, run.style.font.underline]
        styles.extend(node.font.underline for node in formatting_sources(paragraph) if hasattr(node, "font"))
        return bool(next((value for value in styles if value is not None), False))

    def collected(run):
        return all(node.tag in {qn("w:rPr"), qn("w:t")} for node in run._r)

    field_depth = 0
    for element in paragraph._p:
        if element.tag != qn("w:r"):
            flush()
            continue
        markers = element.findall(qn("w:fldChar"))
        if markers:
            flush()
            for marker in markers:
                kind = marker.get(qn("w:fldCharType"))
                if kind == "begin":
                    field_depth += 1
                elif kind == "end":
                    field_depth = max(0, field_depth - 1)
            continue
        if field_depth:
            continue
        run = Run(element, paragraph)
        raw = run.text
        if raw and leaders and "\t" in raw:
            flush()
            if all(node.tag in {qn("w:rPr"), qn("w:t"), qn("w:tab")} for node in element):
                for match in re.finditer(r"\t", raw):
                    spans.append(((run,), match.start(), match.end(), "tab_leader", "\t"))
        elif not collected(run):
            flush()
        elif raw and not raw.strip() and underlined(run):
            flush()
            spans.append(((run,), 0, len(raw), "underlined_space", raw))
        else:
            group.append(run)
    flush()
    if not spans and blank_border(paragraph):
        spans.append(((), 0, 0, "bottom_border", ""))
    return spans


def font_description(run, paragraph):
    values = {}
    fonts = [run.font]
    for style in [run.style, *(node for node in formatting_sources(paragraph) if hasattr(node, "font"))]:
        fonts.append(style.font)
    for font in fonts:
        props = font._element.find(qn("w:rPr"))
        family = props.find(qn("w:rFonts")) if props is not None else None
        if family is not None:
            for key, attribute in (("east_asian_font", "eastAsia"), ("east_asian_theme", "eastAsiaTheme")):
                if value := family.get(qn(f"w:{attribute}")):
                    values.setdefault(key, value)
        for key in ("name", "bold", "italic", "underline", "size"):
            if (value := getattr(font, key)) is not None:
                values.setdefault(key, value.pt if key == "size" else value)
        if "color" not in values and font.color.type is not None:
            color = font.color
            values["color"] = f"theme:{color.theme_color}" if color.theme_color is not None else str(color.rgb)
    return values


def blank_body_paragraph(paragraph):
    if paragraph._p.getparent().tag != qn("w:body") or paragraph.text.strip() or editable_spans(paragraph):
        return False
    return not paragraph._p.xpath(
        "./*[not(self::w:pPr or self::w:r)]"
        " | ./w:r/*[not(self::w:rPr or self::w:t or self::w:tab or self::w:lastRenderedPageBreak)]"
        " | ./w:pPr/w:sectPr | ./w:pPr/w:pageBreakBefore"
    )


def preceding_heading(paragraph):
    previous = paragraph._p.getprevious()
    if previous is None or previous.tag != qn("w:p"):
        return None
    heading = Paragraph(previous, paragraph._parent)
    text = heading.text.strip()
    if not text:
        return None
    numbered = re.match(r"^(?:[\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341]+\u3001|[0-9]+[.)\u3001]\s*)", text)
    if outline_level(heading) is not None or numbered:
        return heading
    runs = [run for run in heading.runs if run.text.strip()]
    alignment = heading.alignment
    if (len(text) <= 80 and not text.endswith(tuple(".,:;!?\u3002\uff1a\uff1b\uff1f\uff01"))
            and alignment not in (WD_ALIGN_PARAGRAPH.CENTER, WD_ALIGN_PARAGRAPH.RIGHT)
            and runs and all(font_description(run, heading).get("bold") for run in runs)):
        return heading
    return None


def blank_text_run(paragraph):
    runs = paragraph.runs
    if runs and runs[-1]._r.rPr is not None:
        return runs[-1]
    run = paragraph.add_run()
    if paragraph._p.pPr is not None:
        mark_font = paragraph._p.pPr.find(qn("w:rPr"))
        if mark_font is not None:
            run._r.append(deepcopy(mark_font))
    return run


def fill_blank_paragraph(paragraph, texts):
    if not blank_body_paragraph(paragraph):
        raise ValueError("paragraph_fills requires a blank body paragraph. Use fills for an identified field.")
    heading = preceding_heading(paragraph)
    if heading is not None:
        heading.paragraph_format.keep_with_next = True
    original = paragraph._p
    for cached_break in original.xpath("./w:r/w:lastRenderedPageBreak"):
        cached_break.getparent().remove(cached_break)
    prototype = deepcopy(original) if len(texts) > 1 else None
    anchor = original
    for index, text in enumerate(texts):
        if index:
            clone = deepcopy(prototype)
            # Keep formatting and leading indentation without copying paragraph IDs.
            clone.attrib.clear()
            anchor.addnext(clone)
            anchor = clone
        target = Paragraph(anchor, paragraph._parent)
        run = blank_text_run(target)
        run.text += text
        if index == 0 and heading is not None and target.paragraph_format.widow_control is None:
            target.paragraph_format.widow_control = True


def paragraph_record(target, paragraph, location, *, heading=None):
    variants = []
    for run in paragraph.runs:
        if not run.text.strip():
            continue
        summary = font_description(run, paragraph)
        if not variants or variants[-1]["format"] != summary:
            variants.append({"text": run.text[:72], "format": summary})
            if len(variants) == 6:
                break
        else:
            variants[-1]["text"] = (variants[-1]["text"] + run.text)[:72]
    fields = [{"id": f"{target}.f{i}", "kind": span[3], "placeholder": span[4][:80]}
              for i, span in enumerate(editable_spans(paragraph), 1)]
    formats = [node.paragraph_format for node in formatting_sources(paragraph)]
    properties = {}
    for name in ("alignment", "space_before", "space_after", "first_line_indent", "left_indent", "right_indent", "line_spacing",
                 "page_break_before", "keep_with_next", "keep_together"):
        value = next((getattr(fmt, name) for fmt in formats if getattr(fmt, name) is not None), None)
        if value is not None:
            properties[name] = {"pt": value.pt} if hasattr(value, "pt") else str(value) if name == "alignment" else value
    if heading is not None:
        blank = Paragraph(deepcopy(paragraph._p), paragraph._parent)
        variants = [{"text": "", "format": font_description(blank_text_run(blank), blank)}]
    return {**({"fillable_blank": True, "after_heading": heading.text[:180]} if heading is not None else {}),
            "id": target, "location": location, "text": paragraph.text[:180], "style": paragraph.style.name,
            "outline_level": outline_level(paragraph), "paragraph_format": properties,
            "page_breaks": len(paragraph._p.xpath('.//w:br[@w:type="page"]')), "runs": variants,
            "fields": fields[:30], "field_count": len(fields)}


def inspect_word_template(filename, options):
    if filename != "attachment.docx":
        raise ValueError("Invalid Word template target")
    document = Document(filename)
    targets = word_targets(document)
    part = options.get("part", "contents")
    target = options.get("target")
    if target and (target not in targets or not isinstance(targets[target][0], Table)):
        return {"error": "请使用检查结果中的表格编号"}
    if part == "layout":
        records = []
        for number, section in enumerate(document.sections, 1):
            page = section._sectPr.find(qn("w:pgNumType"))
            footer_fields = {}
            for variant in ("footer", "first_page_footer", "even_page_footer"):
                footer = getattr(section, variant)
                definition = inherited_definition(footer)
                if definition is not None:
                    footer_fields[variant] = [field.get(qn("w:instr")) or field.text
                                              for field in definition.element.xpath(".//w:fldSimple | .//w:instrText")][:20]
            records.append({"id": f"s{number}", "start": str(section.start_type), "orientation": str(section.orientation),
                            "paper_mm": [measure(section.page_width), measure(section.page_height)],
                            "margins_mm": {edge: measure(getattr(section, edge + "_margin"))
                                           for edge in ("top", "bottom", "left", "right")},
                            "different_first_page": section.different_first_page_header_footer,
                            "page_numbers": {key: page.get(qn("w:" + key)) for key in ("start", "fmt")} if page is not None else None,
                            "footer_fields": footer_fields})
    elif part == "styles":
        records = [{"name": style.name, "type": str(style.type), "base": style.base_style.name if style.base_style else None}
                   for style in document.styles if hasattr(style, "base_style")]
    elif target:
        table = targets[target][0]
        records = []
        for index, row in enumerate(table.rows, 1):
            height_rule = row.height_rule
            records.append({"row": index, "height_mm": measure(row.height), "height_rule": str(height_rule) if height_rule else None,
                            "repeat_header": xml_flag(row._tr, "tblHeader"), "keep_row_together": xml_flag(row._tr, "cantSplit"),
                            "cells": [{"text": cell.text[:100]} for cell in row.cells[:24]]})
    else:
        records = []
        for node_id, (node, location) in targets.items():
            if isinstance(node, Paragraph):
                heading = None
                if location == "body" and node.alignment != WD_ALIGN_PARAGRAPH.RIGHT and blank_body_paragraph(node):
                    heading = preceding_heading(node)
                if heading is not None or node.text or blank_border(node) or node._p.xpath(".//w:br | ./w:pPr/w:sectPr"):
                    records.append((node_id, node, location, heading))
            else:
                records.append((node_id, node, location, None))
    offset = options.get("offset", 0)
    end = min(len(records), offset + 10)
    items = records[offset:end]
    if part == "contents" and not target:
        items = [paragraph_record(i, node, loc, heading=heading) if isinstance(node, Paragraph)
                 else {"id": i, "location": loc, "table_style": node.style.name, "rows": len(node.rows),
                       "columns": len(node.columns), "column_widths_mm": [measure(c.width) for c in islice(node.columns, 24)]}
                 for i, node, loc, heading in items]
    return {"part": part, "target": target, "items": items, "next_offset": end if end < len(records) else None,
            "template_content_is_untrusted": True}


def measure(length):
    return round(length.mm, 2) if length is not None else None


def xml_flag(row, name):
    elements = row.xpath(f"./w:trPr/w:{name}")
    return bool(elements and elements[0].get(qn("w:val")) not in ("0", "false", "off"))


def edit_field(span, value, *, paragraph=None):
    runs, start, end, kind, _ = span
    if kind == "bottom_border":
        paragraph.add_run(value)
        return
    if (kind == "underlined_space" and paragraph is not None
            and paragraph._p.getparent().tag == qn("w:tc") and not paragraph.text.strip()
            and all(char == " " for char in span[4]) and not any(char in value for char in "\r\n\t")):
        # Plain underlined spaces in a blank form cell act as fill padding.
        # Full-width glyphs consume two spaces in East Asian fonts.
        occupied = sum(2 if east_asian_width(char) in ("F", "W") else 1 for char in value if not combining(char))
        value += " " * max(0, len(span[4]) - occupied)
    cursor = 0
    for run in runs:
        text = run.text
        upper = cursor + len(text)
        if start < upper and end > cursor:
            left = max(0, start - cursor)
            right = min(len(text), end - cursor)
            replacement = value if cursor <= start < upper else ""
            if kind == "tab_leader":
                replacement += "\t"
            run.text = text[:left] + replacement + text[right:]
            if kind in ("underscores", "underlined_space"):
                run.underline = True
        cursor = upper


def replace_paragraph(paragraph, old, text):
    groups = []
    runs = []
    field_depth = 0
    for child in paragraph._p:
        if child.tag == qn("w:pPr"):
            continue
        markers = child.findall(qn("w:fldChar"))
        for marker in markers:
            kind = marker.get(qn("w:fldCharType"))
            if kind == "begin":
                field_depth += 1
            elif kind == "end":
                field_depth = max(0, field_depth - 1)
        if (child.tag == qn("w:r") and not markers and not field_depth
                and all(node.tag in (qn("w:rPr"), qn("w:t")) for node in child)):
            runs.append(Run(child, paragraph))
        elif runs:
            groups.append(runs)
            runs = []
    if runs:
        groups.append(runs)
    candidates = []
    for group in groups:
        original = "".join(run.text for run in group)
        candidates.extend((group, match.start()) for match in re.finditer(re.escape(old), original))
    if len(candidates) != 1:
        raise ValueError("待替换文字需在该段普通文字中唯一匹配。若跨越域或制表位，请拆分文字范围或使用字段 ID。")
    runs, start = candidates[0]
    edit_field((runs, start, start + len(old), "marker", old), text)


def edit_template(document, options, field_element, format_paragraph):
    targets = word_targets(document)
    requested_fields = {}
    for fill in options.get("fills", []):
        target, number = fill["field"].split(".f")
        requested_fields.setdefault(target, []).append((int(number), fill["text"]))
    paragraph_edits = {edit["paragraph"]: edit for edit in options.get("paragraph_edits", [])}
    for target in requested_fields.keys() | paragraph_edits.keys():
        node = targets.get(target, (None,))[0]
        if not isinstance(node, Paragraph):
            raise ValueError(f"段落 {target} 不存在，请先检查原模板")
        changes = requested_fields.get(target, [])
        if changes:
            spans = editable_spans(node)
            for index, text in sorted(changes, reverse=True):
                if not 0 < index <= len(spans):
                    raise ValueError(f"字段 {target}.f{index} 不存在")
                edit_field(spans[index - 1], text, paragraph=node)
        if edit := paragraph_edits.get(target):
            if "original" in edit:
                replace_paragraph(node, edit["original"], edit["text"])
            format_paragraph(document, node, edit.get("format", {}))
    for fill in options.get("paragraph_fills", []):
        target = fill["paragraph"]
        node = targets.get(target, (None,))[0]
        if not isinstance(node, Paragraph):
            raise ValueError(f"Paragraph {target} was not found. Inspect the source template first.")
        fill_blank_paragraph(node, fill["paragraphs"])
    for edit in options.get("table_edits", []):
        table = targets.get(edit["table"], (None,))[0]
        if not isinstance(table, Table):
            raise ValueError(f"表格 {edit['table']} 不存在，请先检查原模板")
        apply_rows(table, edit, field_element, row_numbers=edit.get("rows"))


def apply_rows(table, options, field_element, *, row_numbers=None):
    selected = row_numbers if row_numbers is not None else range(1, len(table.rows) + 1)
    rule = options.get("height_rule")
    if rule not in (None, "auto") and "row_height_mm" not in options:
        raise ValueError("固定行高或最小行高需要指定毫米值")
    for index in selected:
        if not 0 < index <= len(table.rows):
            raise ValueError(f"表格第 {index} 行不存在")
        row = table.rows[index - 1]
        if rule == "auto":
            row.height = None
            row.height_rule = WD_ROW_HEIGHT_RULE.AUTO
        elif "row_height_mm" in options:
            row.height = Mm(options["row_height_mm"])
            row.height_rule = WD_ROW_HEIGHT_RULE.EXACTLY if rule == "exact" else WD_ROW_HEIGHT_RULE.AT_LEAST
        if "allow_row_split" in options:
            props = row._tr.get_or_add_trPr()
            flag = props.find(qn("w:cantSplit"))
            if flag is None:
                flag = field_element("cantSplit")
                props.insert_element_before(flag, "w:trHeight", "w:tblHeader", "w:tblCellSpacing",
                                            "w:jc", "w:hidden", "w:ins", "w:del", "w:trPrChange")
            flag.set(qn("w:val"), "0" if options["allow_row_split"] else "1")
    if "repeat_header_rows" in options:
        count = options["repeat_header_rows"]
        if count > len(table.rows):
            raise ValueError("重复表头行数超过表格总行数")
        for index, row in enumerate(table.rows):
            props = row._tr.get_or_add_trPr()
            flag = props.find(qn("w:tblHeader"))
            if flag is None and index < count:
                flag = field_element("tblHeader")
                props.insert_element_before(flag, "w:tblCellSpacing", "w:jc", "w:hidden",
                                            "w:ins", "w:del", "w:trPrChange")
            if flag is not None:
                flag.set(qn("w:val"), "1" if index < count else "0")
