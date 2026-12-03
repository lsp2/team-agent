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


def test_image_and_scanned_pdf_use_ocr_queue(tmp_path):
    import asyncio
    from contextlib import contextmanager
    from io import BytesIO
    from types import SimpleNamespace

    from PIL import Image, ImageDraw, ImageFont
    from app.knowledge.bm25 import build_next_index, build_next_ocr_index, search_index
    from app.knowledge.models import Library, LibraryDocument

    image = Image.new("RGB", (480, 140), "white")
    ImageDraw.Draw(image).text((32, 48), "Invoice 2408", font=ImageFont.load_default(size=38), fill="black")
    objects = {}
    for ext in ("png", "pdf"):
        stream = BytesIO()
        image.save(stream, format=ext.upper())
        objects[ext] = stream.getvalue()

    class Body(BytesIO):
        def release_conn(self):
            pass

    engine = create_engine(f"sqlite:///{tmp_path / 'ocr.db'}")
    Base.metadata.create_all(engine)

    @contextmanager
    def session():
        with Session(engine) as db:
            yield db

    database = SimpleNamespace(available=True, session=session)
    client = SimpleNamespace(get_object=lambda bucket, key, *, length: Body(objects[key][:length]))
    store = SimpleNamespace(available=True, bucket="fixture", _client=client)
    with session() as db, db.begin():
        db.add(Library(id="lib", tenant_id="tenant", created_by="owner", name="库"))
        db.flush()
        for ext, body in objects.items():
            db.add(LibraryDocument(id=ext, library_id="lib", upload_id=ext, object_key=ext, name="scan." + ext,
                                   size=len(body), content_type="application/octet-stream", uploaded_by="owner"))

    async def run():
        for _ in objects:
            assert await build_next_index(database, store)
        with session() as db:
            assert search_index(db, ["lib"], "Invoice", 5) == {"items": [], "partial": True}
        for _ in objects:
            assert await build_next_ocr_index(database, store)

    asyncio.run(run())
    with session() as db:
        hits = search_index(db, ["lib"], "Invoice 2408", 5)
        assert {hit["document_id"] for hit in hits["items"]} == {"png", "pdf"}
        assert not hits["partial"]
