"""Persistent keyword search over authorized knowledge document passages."""

from collections import Counter
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
import logging
from math import log1p
from pathlib import PurePath
import re
import unicodedata
from uuid import uuid4

import anyio
from sqlalchemy import DateTime, ForeignKey, ForeignKeyConstraint, Index, Integer, String, Text, and_, case, delete, func, or_, select, text
from sqlalchemy.orm import Mapped, mapped_column

from app.chat_attachments import MAX_WORKBOOK_BYTES, prepare_attachment
from app.db import Base
from app.office_tools import execute_office_tool, extract_pdf_index_text
from .models import Library, LibraryDocument, LibraryFolder, now
from .ocr import IMAGE_SUFFIXES, MAX_OCR_BYTES, OCRLimitExceeded, extract_ocr_text

logger = logging.getLogger(__name__)
PASSAGE_CHARS = 900
MAX_TEXT = 24_000
LEASE = timedelta(minutes=3)
PENDING_INDEX_STATES = ("indexing", "retry", "ocr_pending", "ocr_indexing", "ocr_retry")
TERM = re.compile(r"[\u3400-\u9fff]+|[^\W_\u3400-\u9fff]+", re.UNICODE)


class IndexEntry(Base):
    __tablename__ = "knowledge_bm25_index"
    document_id: Mapped[str] = mapped_column(ForeignKey("knowledge_library_documents.id", ondelete="CASCADE"), primary_key=True)
    state: Mapped[str] = mapped_column(String(16))
    lease: Mapped[str | None] = mapped_column(String(32))
    next_attempt: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)


class Passage(Base):
    __tablename__ = "knowledge_bm25_passages"
    document_id: Mapped[str] = mapped_column(ForeignKey("knowledge_library_documents.id", ondelete="CASCADE"), primary_key=True)
    number: Mapped[int] = mapped_column(Integer, primary_key=True)
    title: Mapped[str] = mapped_column(String(255))
    text: Mapped[str] = mapped_column(Text)
    length: Mapped[int] = mapped_column(Integer)


class Posting(Base):
    __tablename__ = "knowledge_bm25_postings"
    __table_args__ = (
        ForeignKeyConstraint(["document_id", "number"], ["knowledge_bm25_passages.document_id", "knowledge_bm25_passages.number"], ondelete="CASCADE"),
        Index("ix_knowledge_bm25_term", "term", "document_id", "number"),
    )
    document_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    number: Mapped[int] = mapped_column(Integer, primary_key=True)
    term: Mapped[str] = mapped_column(String(72), primary_key=True)
    frequency: Mapped[int] = mapped_column(Integer)


def terms(text, *, query=False):
    for match in TERM.finditer(unicodedata.normalize("NFKC", text).casefold()):
        word = match.group()
        if "\u3400" <= word[0] <= "\u9fff":
            if not query or len(word) == 1:
                yield from word
            yield from (word[i:i + 2] for i in range(len(word) - 1))
        elif len(word) <= 72:
            yield word


def replace_document_index(db, document_id, text):
    doc = db.get(LibraryDocument, document_id)
    if doc is None:
        return
    # SQLite fixtures may disable FK cascades. Delete child rows explicitly when replacing an index.
    db.execute(delete(Posting).where(Posting.document_id == document_id))
    db.execute(delete(Passage).where(Passage.document_id == document_id))
    indexes = []
    postings = []
    for start in range(0, min(len(text), MAX_TEXT), PASSAGE_CHARS - 100):
        body = text[start:min(start + PASSAGE_CHARS, MAX_TEXT)].strip()
        if not body:
            continue
        counts = Counter(terms(body))
        if start == 0:
            counts.update({term: 2 * count for term, count in Counter(terms(doc.name)).items()})
        if not counts:
            continue
        number = len(indexes)
        indexes.append(Passage(document_id=doc.id, number=number, title=doc.name, text=body, length=sum(counts.values())))
        postings.extend(Posting(document_id=doc.id, number=number, term=term, frequency=count) for term, count in counts.items())
        if start + PASSAGE_CHARS >= min(len(text), MAX_TEXT):
            break
    db.add_all(indexes)
    db.flush()
    db.add_all(postings)
    state = db.get(IndexEntry, document_id)
    if state is None:
        state = IndexEntry(document_id=document_id)
        db.add(state)
    state.state, state.lease, state.next_attempt = ("ready" if indexes else "unsupported"), None, None


def search_index(db, library_ids, q, limit, *, folder_id=None, document_id=None):
    keywords = list(dict.fromkeys(terms(q[:1000], query=True)))[:48]
    if not library_ids or not keywords:
        return {"items": [], "partial": False}
    filters = [LibraryDocument.library_id.in_(library_ids)]
    if folder_id is not None:
        subtree = select(LibraryFolder.id).where(
            LibraryFolder.id == folder_id, LibraryFolder.library_id.in_(library_ids),
        ).cte("folder_subtree", recursive=True)
        subtree = subtree.union(select(LibraryFolder.id).join(
            subtree, LibraryFolder.parent_id == subtree.c.id,
        ).where(LibraryFolder.library_id.in_(library_ids)))
        filters.append(LibraryDocument.folder_id.in_(select(subtree.c.id)))
    if document_id is not None:
        filters.append(LibraryDocument.id == document_id)
    scoped = (
        select(Passage.document_id, Passage.number, Passage.length)
        .join(LibraryDocument, LibraryDocument.id == Passage.document_id)
        .where(*filters)
        .cte("allowed_passages")
    )
    total, average = db.execute(select(func.count(), func.avg(scoped.c.length))).one()
    partial = bool(db.scalar(select(LibraryDocument.id).outerjoin(IndexEntry).where(
        *filters,
        or_(IndexEntry.state.is_(None), IndexEntry.state.in_(PENDING_INDEX_STATES)),
    ).limit(1)))
    if not total:
        return {"items": [], "partial": partial}
    matching = (
        select(Posting.document_id, Posting.number, Posting.term, Posting.frequency, scoped.c.length)
        .join(scoped, and_(scoped.c.document_id == Posting.document_id, scoped.c.number == Posting.number))
        .where(Posting.term.in_(keywords)).cte("matching_postings")
    )
    frequency = db.execute(select(matching.c.term, func.count()).group_by(matching.c.term))
    idf = {term: log1p((max(0, total - count) + 0.5) / (count + 0.5)) for term, count in frequency}
    if not idf:
        return {"items": [], "partial": partial}
    weight = case(idf, value=matching.c.term, else_=0.0)
    relevance = (weight * (matching.c.frequency * 2.2)
                 / (matching.c.frequency + 1.2 * (0.25 + 0.75 * matching.c.length / float(average))))
    rank = (
        select(matching.c.document_id, matching.c.number, func.sum(relevance).label("score"))
        .group_by(matching.c.document_id, matching.c.number)
        .order_by(func.sum(relevance).desc(), matching.c.document_id, matching.c.number)
        .limit(limit).subquery()
    )
    rows = db.execute(select(Passage, Library.id, Library.name, LibraryDocument.size, rank.c.score)
                      .join(rank, and_(rank.c.document_id == Passage.document_id, rank.c.number == Passage.number))
                      .join(LibraryDocument, LibraryDocument.id == Passage.document_id)
                      .join(Library, Library.id == LibraryDocument.library_id)
                      .order_by(rank.c.score.desc(), Passage.document_id, Passage.number))
    return {"items": [{"document_id": passage.document_id, "library_id": library_id, "text": passage.text,
                       "document_name": passage.title, "library_name": library_name, "document_size": size,
                       "passage_number": passage.number, "score": float(score)}
                      for passage, library_id, library_name, size, score in rows],
            "partial": partial}


def claim_document(database, *, ocr=False):
    with database.session() as db, db.begin():
        timestamp = now()
        if ocr:
            if db.get_bind().dialect.name == "postgresql" and not db.scalar(text("SELECT pg_try_advisory_xact_lock(90714031)")):
                return None
            active = db.scalar(select(IndexEntry.document_id).where(
                IndexEntry.state == "ocr_indexing", IndexEntry.next_attempt > timestamp,
            ).limit(1))
            if active:
                return None
            candidate = or_(
                IndexEntry.state == "ocr_pending",
                and_(IndexEntry.state.in_(("ocr_indexing", "ocr_retry")), IndexEntry.next_attempt <= timestamp),
                and_(IndexEntry.state == "unsupported", LibraryDocument.size <= MAX_OCR_BYTES,
                     or_(*(func.lower(LibraryDocument.name).endswith(suffix) for suffix in (*IMAGE_SUFFIXES, ".pdf")))),
            )
            state = "ocr_indexing"
        else:
            candidate = or_(IndexEntry.document_id.is_(None),
                            and_(IndexEntry.state.in_(("indexing", "retry")), IndexEntry.next_attempt <= timestamp))
            state = "indexing"
        doc = db.scalar(select(LibraryDocument).outerjoin(IndexEntry).where(candidate)
                        .order_by(LibraryDocument.created_at, LibraryDocument.id).limit(1)
                        .with_for_update(of=LibraryDocument, skip_locked=True))
        if doc is None:
            return None
        entry = db.get(IndexEntry, doc.id)
        if entry is None:
            entry = IndexEntry(document_id=doc.id)
            db.add(entry)
        elif entry.next_attempt and entry.next_attempt.replace(tzinfo=timestamp.tzinfo) > timestamp:
            return None
        elif not ocr and entry.state not in ("indexing", "retry"):
            return None
        entry.state, entry.lease, entry.next_attempt = state, uuid4().hex, timestamp + LEASE
        return doc.id, entry.lease, {"id": doc.id, "name": doc.name, "size": doc.size,
                                     "key": doc.object_key, "content_type": doc.content_type}


def publish_index(database, document_id, lease, text, status=None):
    with database.session() as db, db.begin():
        state = db.scalar(select(IndexEntry).where(IndexEntry.document_id == document_id).with_for_update())
        if state is None or state.lease != lease:
            return
        if status:
            state.state, state.lease, state.next_attempt = status, None, now() + LEASE if status.endswith("retry") else None
        elif text is None:
            state.state, state.lease, state.next_attempt = "retry", None, now() + LEASE
        else:
            replace_document_index(db, document_id, text)


async def build_next_index(database, store):
    if not database.available or not store.available:
        return False
    job = await anyio.to_thread.run_sync(claim_document, database)
    if job is None:
        return False
    document_id, lease, file = job
    status = None
    try:
        suffix = PurePath(file["name"]).suffix.lower()
        office = {".docx": "office_read_word", ".pptx": "office_read_powerpoint"}.get(suffix)
        if suffix == ".pdf":
            text = await extract_pdf_index_text(store, file, MAX_TEXT)
            if text == "" and 0 < file["size"] <= MAX_OCR_BYTES:
                status = "ocr_pending"
        elif suffix in IMAGE_SUFFIXES:
            text = ""
            if 0 < file["size"] <= MAX_OCR_BYTES:
                status = "ocr_pending"
        elif office and 0 < file["size"] <= MAX_WORKBOOK_BYTES:
            result = await execute_office_tool(store, file, office, {}, limit=MAX_TEXT)
            text = result.get("text", "")
            if "暂时不可用" in result.get("error", "") or "超时" in result.get("error", ""):
                text = None
        else:
            attachment = await anyio.to_thread.run_sync(prepare_attachment, store, file, False, MAX_TEXT, 0)
            text = attachment.text
    except Exception as exc:
        logger.warning("Knowledge indexing failed for %s (%s)", document_id, type(exc).__name__)
        text = None
    await anyio.to_thread.run_sync(publish_index, database, document_id, lease, text, status)
    return True


async def build_next_ocr_index(database, store):
    if not database.available or not store.available:
        return False
    job = await anyio.to_thread.run_sync(lambda: claim_document(database, ocr=True))
    if job is None:
        return False
    document_id, lease, file = job
    status = None
    try:
        text = await extract_ocr_text(store, file, MAX_TEXT)
        if text is None:
            status = "ocr_retry"
        elif not text.strip():
            status = "ocr_empty"
    except OCRLimitExceeded:
        text, status = None, "ocr_limited"
    except Exception as exc:
        logger.warning("Knowledge OCR failed for %s (%s)", document_id, type(exc).__name__)
        text, status = None, "ocr_retry"
    await anyio.to_thread.run_sync(publish_index, database, document_id, lease, text, status)
    return True


@asynccontextmanager
async def maintain_index(database, store):
    async def worker(build):
        while True:
            try:
                busy = await build(database, store)
            except Exception:
                logger.exception("Knowledge index worker failed")
                busy = False
            await anyio.sleep(0.2 if busy else 2)

    async with anyio.create_task_group() as tasks:
        tasks.start_soon(worker, build_next_index)
        tasks.start_soon(worker, build_next_ocr_index)
        try:
            yield
        finally:
            tasks.cancel_scope.cancel()
