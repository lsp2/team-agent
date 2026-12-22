import asyncio
from io import BytesIO
from types import SimpleNamespace

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Mm


def test_formal_word_document_has_separate_cover_and_index_and_numbered_body():
    from app.office_writes import WordWrite, build_office_file

    args = WordWrite.model_validate({
        "name": "项目总结.docx",
        "cover": {"title": "项目总结", "subtitle": "验收材料"},
        "toc": True,
        "layout": {
            "paper": "A4", "orientation": "landscape",
            "margins": {"top": 20, "bottom": 18, "left": 25, "right": 25},
            "font_family": "宋体", "font_size_pt": 12,
            "line_spacing": 1.5, "first_line_indent_mm": 7,
            "header_text": "研发部", "page_number": "page_and_total", "start_page": 1,
        },
        "blocks": [
            {"kind": "heading", "text": "项目范围", "level": 1},
            {"kind": "paragraph", "text": "这是正文。", "bold": True},
            {"kind": "table", "rows": [["事项", "状态"], ["发布", "通过"]]},
            {"kind": "page_break"},
            {"kind": "heading", "text": "验收记录", "level": 2},
        ],
    })
    data = asyncio.run(build_office_file(None, None, args))
    document = Document(BytesIO(data))
    cover, contents, body = document.sections
    assert not cover.footer._element.xpath(".//w:fldSimple")
    assert not contents.footer._element.xpath(".//w:fldSimple")
    assert body.header.paragraphs[0].text == "研发部"
    assert [node.get(qn("w:instr")) for node in body.footer._element.xpath(".//w:fldSimple")] == ["PAGE", "SECTIONPAGES"]
    assert body._sectPr.xpath("./w:pgNumType")[0].get(qn("w:start")) == "1"
    assert abs(body.left_margin - Mm(25)) < 640
    assert body.page_width > body.page_height
    assert document.styles["Normal"].font.name == "宋体"
    assert document.styles["Normal"].paragraph_format.line_spacing == 1.5
    from app.word_templates import outline_level
    heading = next(paragraph for paragraph in document.paragraphs if paragraph.text == "\u9a8c\u6536\u8bb0\u5f55")
    assert outline_level(heading) == 2
    assert heading.style.name == "Normal"
    assert str(heading.runs[0].font.color.rgb) == "000000"
    assert heading._p.pPr.numPr.numId.val == 0
    assert document.tables[0].rows[0]._tr.xpath("./w:trPr/w:tblHeader")
    assert document._element.xpath(".//w:instrText")[0].text.strip().startswith("TOC")
    assert document.settings._element.xpath("./w:updateFields")[0].get(qn("w:val")) == "true"


def test_layout_can_format_existing_docx_without_replacing_content():
    from app.office_writes import WordWrite, build_office_file

    doc = Document()
    doc.add_paragraph("团队文档原文")
    doc.sections[0].header.paragraphs[0].text = "现有页眉"
    original = BytesIO()
    doc.save(original)
    data = original.getvalue()

    class Body(BytesIO):
        def release_conn(self):
            pass

    store = SimpleNamespace(available=True, bucket="test",
                            _client=SimpleNamespace(get_object=lambda *args, **kwargs: Body(data)))
    args = WordWrite.model_validate({
        "name": "排版结果.docx", "source_file_id": "e5c4d45a-caa7-4fb9-a135-bbc6cfcac0bd",
        "layout": {"page_number": "page", "margins": {"left": 30}},
    })
    result = asyncio.run(build_office_file(store, {"size": len(data), "name": "原件.docx", "key": "draft"}, args))
    out = Document(BytesIO(result))
    assert out.paragraphs[0].text == "团队文档原文"
    assert out.sections[0].header.paragraphs[0].text == "现有页眉"
    assert abs(out.sections[0].left_margin - Mm(30)) < 640
    assert out.sections[0].footer._element.xpath(".//w:fldSimple")[0].get(qn("w:instr")) == "PAGE"
