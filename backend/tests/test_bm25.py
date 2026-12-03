from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db import Base


def test_bm25_ranks_keyword_hits_and_scopes_libraries():
    from app.knowledge.bm25 import replace_document_index, search_index
    from app.knowledge.models import Library, LibraryDocument

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as db, db.begin():
        db.add_all([Library(id=id_, tenant_id="tenant", created_by="owner", name=id_) for id_ in ("allowed", "other")])
        db.flush()
        bodies = [
            ("focused", "allowed", "采购管理制度。采购流程。采购管理制度"),
            ("incidental", "allowed", "预算审核工作由财务部门统一处理。偶尔涉及采购流程"),
            ("private", "other", "采购管理制度。采购管理制度。采购管理制度"),
        ]
        for id_, library, body in bodies:
            doc = LibraryDocument(id=id_, library_id=library, upload_id=id_, name=id_ + ".txt",
                                  content_type="text/plain", size=100, object_key=id_, uploaded_by="owner")
            db.add(doc)
            db.flush()
            replace_document_index(db, doc.id, body)
        result = search_index(db, ["allowed"], "采购管理制度", 4)
        assert result["items"][0]["document_id"] == "focused"
        assert result["items"][0]["score"] > result["items"][1]["score"] > 0
        assert all(hit["document_id"] != "private" for hit in result["items"])
        assert "采购管理制度" in result["items"][0]["text"]


def test_index_reads_pdf_text_without_embedding_service():
    import asyncio
    from io import BytesIO
    from types import SimpleNamespace

    from reportlab.pdfgen.canvas import Canvas
    from app.office_tools import extract_pdf_index_text

    class ObjectBody(BytesIO):
        def release_conn(self):
            pass

    file = BytesIO()
    pdf = Canvas(file)
    pdf.drawString(72, 600, "Annual procurement policy")
    pdf.save()
    data = file.getvalue()
    client = SimpleNamespace(get_object=lambda bucket, key, *, length: ObjectBody(data[:length]))
    store = SimpleNamespace(available=True, bucket="fixture", _client=client)
    file_info = {"key": "pdf", "name": "policy.pdf", "size": len(data)}
    result = asyncio.run(extract_pdf_index_text(store, file_info, 24_000))
    assert result and "Annual procurement policy" in result
    assert asyncio.run(extract_pdf_index_text(store, file_info, 12)) == result[:12]
