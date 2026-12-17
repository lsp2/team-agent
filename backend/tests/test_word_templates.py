import asyncio
from io import BytesIO
from types import SimpleNamespace

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor

from app.office_tools import WordInput, execute_office_tool
from app.office_writes import WordWrite, build_office_file


def inspection_template(path):
    document = Document()
    for section in document.sections:
        section.page_width = Mm(210)
        section.page_height = Mm(297)
        section.top_margin = section.bottom_margin = Mm(22)
    style = document.styles.add_style("Inspection Title", WD_STYLE_TYPE.PARAGRAPH)
    style.font.name = "Arial"
    style.font.size = Pt(24)
    style.font.color.rgb = RGBColor.from_string("842F38")
    style.font.bold = True
    document.add_paragraph("Equipment Inspection Form", style=style)
    document.add_paragraph("Site: ").add_run("________")
    document.add_paragraph("Owner: ").add_run("\u00a0" * 14).underline = True
    line = document.add_paragraph("Inspector: \t (signature)")
    line.paragraph_format.tab_stops.add_tab_stop(Mm(100), WD_TAB_ALIGNMENT.LEFT, WD_TAB_LEADER.LINES)
    date = document.add_paragraph("Inspection date: ")
    date.add_run("{{da").bold = True
    date.add_run("te}}").bold = True
    bordered = document.add_paragraph()
    border = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "4")
    border.append(bottom)
    bordered._p.get_or_add_pPr().append(border)
    document.add_section(WD_SECTION.NEW_PAGE)
    table = document.add_table(rows=30, cols=2)
    table.style = "Table Grid"
    table.cell(0, 0).text = "Inspection item"
    table.cell(0, 1).text = "Status"
    for index in range(1, 30):
        table.cell(index, 0).text = f"Equipment {index:02}"
        table.cell(index, 1).text = "Passed"
    heading = document.add_paragraph()
    heading.add_run("Inspection summary").bold = True
    placeholder = document.add_paragraph()
    placeholder.paragraph_format.line_spacing = 1.5
    placeholder.paragraph_format.left_indent = Mm(7)
    placeholder.add_run("\t").font.size = Pt(12)
    approval = document.add_paragraph("Approval and sign-off")
    approval.add_run("\tSignature line")
    document.sections[0].footer.paragraphs[0].text = "Internal equipment register"
    document.save(path)


def test_inspect_fill_and_paginate_real_word_template(tmp_path):
    template = tmp_path / "inspection-template.docx"
    inspection_template(template)
    source_bytes = template.read_bytes()

    class Body(BytesIO):
        def release_conn(self):
            pass

    store = SimpleNamespace(available=True, bucket="test",
                            _client=SimpleNamespace(get_object=lambda *args, **kwargs: Body(source_bytes)))
    attachment_id = "e5c4d45a-caa7-4fb9-a135-bbc6cfcac0bd"
    file = {"size": len(source_bytes), "name": template.name, "key": "template"}

    async def inspect(**args):
        payload = WordInput(attachment_id=attachment_id, mode="template", **args).model_dump(exclude_none=True)
        result = await execute_office_tool(store, file, "office_read_word", payload)
        assert "error" not in result, result
        return result

    async def fill():
        first = await inspect()
        title = first["items"][0]
        assert title["style"] == "Inspection Title" and title["runs"][0]["format"]["color"] == "842F38"
        fields = [field for item in first["items"] for field in item.get("fields", [])]
        assert [field["kind"] for field in fields] == ["underscores", "underlined_space", "tab_leader", "marker", "bottom_border"]
        table = next(item for item in first["items"] if item["id"] == "t1")
        assert table["table_style"] == "Table Grid" and table["rows"] == 30
        layout = await inspect(part="layout")
        assert len(layout["items"]) == 2
        assert (await inspect(target="t1"))["next_offset"] == 10
        records = list(first["items"])
        while "Approval and sign-off\tSignature line" not in [item.get("text") for item in first["items"]]:
            assert first["next_offset"] is not None
            first = await inspect(offset=first["next_offset"])
            records.extend(first["items"])
        approval = next(item for item in first["items"] if item.get("text") == "Approval and sign-off\tSignature line")

        blank = next(item for item in records if item.get("fillable_blank"))
        assert blank["after_heading"] == "Inspection summary"
        assert blank["paragraph_format"]["line_spacing"] == 1.5
        assert blank["runs"][0]["format"]["size"] == 12
        args = WordWrite(name="inspection-result.docx", source_file_id=attachment_id,
                         paragraph_fills=[{"paragraph": blank["id"], "paragraphs": ["First finding", "Second finding"]}],
                         fills=[{"field": field["id"], "text": value} for field, value in
                                zip(fields, ("East Campus", "Avery", "Jordan", "2026-12-17", "Permit A-17"))],
                         paragraph_edits=[
                             {"paragraph": title["id"], "original": title["text"], "text": "Equipment Inspection Report"},
                             {"paragraph": approval["id"], "original": "Approval and sign-off", "text": "Approved", "format": {"page_break_before": True, "color": "274E42", "bold": True}},
                         ],
                         table_edits=[
                             {"table": table["id"], "rows": [1], "row_height_mm": 12, "height_rule": "exact",
                              "allow_row_split": False, "repeat_header_rows": 1},
                             {"table": table["id"], "rows": list(range(2, 31)), "row_height_mm": 10.5,
                              "height_rule": "minimum", "allow_row_split": False},
                         ],
                         blocks=[{"kind": "heading", "level": 1, "text": "Inspection appendix", "format_from": title["id"]}],
                         section_edits=[{"section": 2, "start": "new_page", "page_number": "page_and_total",
                                         "start_page": 3, "number_format": "decimal", "alignment": "right"}])
        return await build_office_file(store, file, args)

    result = asyncio.run(fill())
    (tmp_path / "inspection-result.docx").write_bytes(result)
    assert template.read_bytes() == source_bytes
    edited = Document(BytesIO(result))
    assert edited.paragraphs[0].text == "Equipment Inspection Report"
    assert edited.paragraphs[0].style.name == "Inspection Title"
    assert str(edited.paragraphs[0].style.font.color.rgb) == "842F38"
    assert edited.paragraphs[1].runs[1].text == "East Campus" and edited.paragraphs[1].runs[1].underline
    assert edited.paragraphs[2].runs[1].text == "Avery" and edited.paragraphs[2].runs[1].underline
    assert edited.paragraphs[3].text == "Inspector: Jordan\t (signature)"
    assert edited.paragraphs[4].runs[1].text == "2026-12-17" and edited.paragraphs[4].runs[1].bold
    assert edited.paragraphs[5].text == "Permit A-17"
    assert edited.paragraphs[5]._p.xpath("./w:pPr/w:pBdr/w:bottom")
    rows = edited.tables[0].rows
    assert abs(rows[0].height.mm - 12) < .05 and rows[0].height_rule.name == "EXACTLY"
    assert abs(rows[1].height.mm - 10.5) < .05 and rows[1].height_rule.name == "AT_LEAST"
    assert rows[0]._tr.xpath("./w:trPr/w:tblHeader[@w:val='1']")
    assert all(row._tr.xpath("./w:trPr/w:cantSplit[@w:val='1']") for row in rows)
    heading, first, second = edited.paragraphs[-5:-2]
    assert heading.text == "Inspection summary" and heading.paragraph_format.keep_with_next
    assert [p.text for p in (first, second)] == ["\tFirst finding", "\tSecond finding"]
    for paragraph in (first, second):
        assert paragraph.paragraph_format.line_spacing == 1.5
        assert abs(paragraph.paragraph_format.left_indent.mm - 7) < .05
        assert paragraph.runs[0].font.size.pt == 12
    assert edited.paragraphs[-2].text == "Approved\tSignature line"
    assert edited.paragraphs[-2].paragraph_format.page_break_before
    assert str(edited.paragraphs[-2].runs[0].font.color.rgb) == "274E42"
    assert edited.sections[0].footer.paragraphs[0].text == "Internal equipment register"
    assert not edited.sections[0].footer._element.xpath(".//w:fldSimple")
    assert [item.get(qn("w:instr")) for item in edited.sections[1].footer._element.xpath(".//w:fldSimple")] == ["PAGE", "SECTIONPAGES"]
    assert edited.sections[1]._sectPr.xpath("./w:pgNumType[@w:start='3'][@w:fmt='decimal']")

    assert edited.sections[1].footer.paragraphs[-1].text == " / "

    appended = edited.paragraphs[-1]
    assert appended.style.name == "Inspection Title"
    assert appended._p.pPr.numPr.numId.val == 0
