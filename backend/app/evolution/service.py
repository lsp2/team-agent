from collections import Counter
from math import log1p
import logging
import re
from uuid import UUID, uuid4
from xml.sax.saxutils import escape

from fastapi import HTTPException
from sqlalchemy import and_, case, delete, func, or_, select
from sqlalchemy.exc import SQLAlchemyError

from app.agents_domain.models import now
from app.knowledge.bm25 import terms
from app.knowledge.routes import get_document
from app.personal_files.entries import read_file_references
from app.platform_domain import PlatformRecord, agent_memory_enabled
from app.uploads.service import owned_upload

from .models import Experience, Revision, Term, Usage

logger = logging.getLogger(__name__)
ALWAYS_TERM = "_evolution_always_"
FOOD_PREFERENCE_QUERY = re.compile(r"吃什么|[早午晚]饭|[早午晚]餐|口味|忌口")
SETTINGS_KEY = ("evolution", "defaults")
BUDGETS = {"compact": (1, 256), "standard": (3, 768), "full": (5, 1500)}


def delete_agent_data(db, tenant_id: str, agent_id: str) -> None:
    """Delete evolution records owned by an agent before removing its definition."""
    from .models import LearningJob

    # Remove/lock learning jobs first. An active worker may finish a candidate while
    # this delete waits; removing experiences afterward prevents a late orphan.
    db.execute(delete(LearningJob).where(
        LearningJob.tenant_id == tenant_id, LearningJob.agent_id == agent_id,
    ))
    experience_ids = select(Experience.id).where(
        Experience.tenant_id == tenant_id, Experience.agent_id == agent_id,
    )
    db.execute(delete(Term).where(Term.experience_id.in_(experience_ids)))
    db.execute(delete(Revision).where(Revision.experience_id.in_(experience_ids)))
    db.execute(delete(Usage).where(
        Usage.tenant_id == tenant_id,
        or_(Usage.agent_id == agent_id, Usage.experience_id.in_(experience_ids)),
    ))
    db.execute(delete(Experience).where(
        Experience.tenant_id == tenant_id, Experience.agent_id == agent_id,
    ))


def settings(db, tenant):
    row = db.get(PlatformRecord, (tenant, *SETTINGS_KEY))
    return row.data if row else {"provider_id": None, "model": None, "strategy": "standard"}


def source_file(db, principal, source, *, include_feedback=False):
    kind = source.get("kind")
    if kind in ("correction", "release", None):
        return None
    if kind == "group_feedback":
        from .group_learning import group_material
        return group_material(db, principal, source, include_text=include_feedback)
    if kind == "feedback":
        from .feedback import feedback_material

        return feedback_material(db, principal, source, include_text=include_feedback)
    if kind == "knowledge":
        if not principal.allows("knowledge.read"):
            raise HTTPException(403, "没有读取知识库资料的权限")
        doc = get_document(db, source["library_id"], source["id"], principal)
        return {"id": doc.id, "name": doc.name, "size": doc.size, "key": doc.object_key, "content_type": doc.content_type}
    if not principal.allows("uploads.read"):
        raise HTTPException(403, "没有读取个人资料的权限")
    if kind == "personal":
        return read_file_references(db, principal, [source["id"]])[0]
    upload = owned_upload(db, UUID(source["id"]), principal, shared_only=True)
    if upload.status != "completed":
        raise HTTPException(409, "资料上传尚未完成")
    return {"id": str(upload.id), "name": upload.name, "size": upload.size, "key": upload.object_key, "content_type": upload.content_type}


def redact_input(value):
    value = re.sub(r"(?i)\b(?:bearer)\s+[^\s,;]+", "Bearer [已隐藏]", value)
    return re.sub(r"(?i)((?:密码|令牌|password|api[_ -]?key|token)\s*[:=：]\s*)\S+", r"\1[已隐藏]", value)[:320]


def candidate(db, principal, agent, direction, content, source, *, scope="private", id_=None):
    row = Experience(id=id_ or uuid4().hex, tenant_id=principal.tenant_id, owner_id=principal.user_id,
                     scope=scope, agent_id=agent.id, direction_id=direction.id if direction else None,
                     business=direction.business if direction else "",
                     draft=content, draft_source=source)
    db.add(row)
    db.flush()
    if agent.visibility == "private" and scope == "private":
        publish_revision(db, row, content, source, principal.user_id)
    return row


def publish_revision(db, item, content, source, reviewer):
    version = (item.latest_version or 0) + 1
    counts = Counter(terms(" ".join((content["title"], content["trigger"], content["guidance"]))))
    if content["trigger"] == "始终适用":
        counts[ALWAYS_TERM] = 1
    db.add(Revision(experience_id=item.id, version=version, content=content, source=source,
                    reviewer_id=reviewer, length=sum(counts.values()) or 1))
    db.add_all(Term(experience_id=item.id, version=version, term=term, frequency=count)
               for term, count in counts.items())
    item.version = item.latest_version = version
    # Later edits preserve a deliberate stop.
    item.enabled = version == 1 or item.enabled
    item.status, item.draft, item.draft_source = "published", None, None
    item.decision, item.updated_at = None, now()


class RecalledText(str):
    """Version references are kept outside the prompt and used to detect invalidation."""
    def __new__(cls, fragments, versions):
        value = super().__new__(cls, "\n".join(fragments))
        value.versions = tuple(versions)
        return value


def recall(db, principal, agent, query, kind, run_id, context_id, *, allow_personal=True, business=""):
    """Select released versions, then persist exactly the fragments added to MEMORY."""
    search_text = query[:1000].replace("爱吃", "喜欢吃")
    if FOOD_PREFERENCE_QUERY.search(search_text):
        search_text = "喜欢吃 不吃 过敏 " + search_text
    keywords = list(dict.fromkeys(terms(search_text, query=True)))[:48]
    keywords.append(ALWAYS_TERM)
    # A missing/temporarily unavailable module must not block the application run.
    try:
        with db.begin_nested():
            if not agent_memory_enabled(db, agent):
                return ""
            return _recall(db, principal, agent, query, kind, run_id, context_id, allow_personal, business, keywords)
    except SQLAlchemyError as exc:
        logger.debug("Evolution recall unavailable (%s)", type(exc).__name__)
        return ""


def _recall(db, principal, agent, query, kind, run_id, context_id, allow_personal, business, keywords):
    scope = or_(
        Experience.scope == "team" if agent.visibility == "team" else False,
        Experience.scope == "group" if agent.visibility == "group" else False,
        and_(Experience.scope == "private", Experience.owner_id == principal.user_id) if allow_personal else False,
    )
    allowed = select(Revision.experience_id, Revision.version, Revision.length).join(
        Experience, and_(Experience.id == Revision.experience_id, Experience.version == Revision.version),
    ).where(Experience.tenant_id == principal.tenant_id, Experience.agent_id == agent.id,
            Experience.status == "published", Experience.enabled.is_(True),
            Experience.business.in_(("", business)), scope).cte("allowed_experience_versions")
    total, average = db.execute(select(func.count(), func.avg(allowed.c.length))).one()
    if not total:
        return ""
    matching = select(Term.experience_id, Term.version, Term.term, Term.frequency, allowed.c.length).join(
        allowed, and_(Term.experience_id == allowed.c.experience_id, Term.version == allowed.c.version),
    ).where(Term.term.in_(keywords)).cte("matching_experience_terms")
    weight = {term: log1p((total - count + 0.5) / (count + 0.5))
              for term, count in db.execute(select(matching.c.term, func.count()).group_by(matching.c.term))}
    if not weight:
        return ""
    limit, budget = BUDGETS.get(settings(db, principal.tenant_id).get("strategy"), BUDGETS["standard"])
    score = func.sum(case(weight, value=matching.c.term, else_=0.0) * matching.c.frequency * 2.2 /
                     (matching.c.frequency + 1.2 * (0.25 + 0.75 * matching.c.length / float(average))))
    persistent = func.max(case((matching.c.term == ALWAYS_TERM, 1), else_=0))
    ranked = select(matching.c.experience_id, matching.c.version, score.label("score"),
                    persistent.label("persistent")).group_by(
        matching.c.experience_id, matching.c.version,
    ).order_by(persistent.desc(), score.desc(), matching.c.experience_id).limit(32).subquery()
    rows = db.scalars(select(Revision).join(ranked, and_(
        ranked.c.experience_id == Revision.experience_id, ranked.c.version == Revision.version,
    )).join(Experience, Experience.id == Revision.experience_id).order_by(
        (Experience.scope == "team").desc(), ranked.c.persistent.desc(), ranked.c.score.desc(), Revision.experience_id,
    ))
    parts, versions = [], []
    recorded = set(db.execute(select(Usage.experience_id, Usage.version).where(
        Usage.tenant_id == principal.tenant_id, Usage.kind == kind, Usage.run_id == run_id)).tuples())
    for row in rows:
        try:
            source_file(db, principal, row.source)
        except HTTPException:
            continue
        content = row.content
        fragment = escape(f"{content['title']}\n适用：{content['trigger']}\n建议：{content['guidance']}"
                          + (f"\n例外：{content['exceptions']}" if content["exceptions"] else ""))
        # UTF-8 bytes give a conservative bound without requiring a provider-specific tokenizer.
        injection = fragment.encode()[:max(0, budget - 40)].decode("utf-8", errors="ignore")
        units = len(injection.encode()) + 40
        if not injection or budget < 112:
            break
        budget -= units
        parts.append(f"<experience>{injection}</experience>")
        versions.append((row.experience_id, row.version))
        if versions[-1] in recorded:
            if len(parts) >= limit:
                break
            continue
        db.add(Usage(id=uuid4().hex, tenant_id=principal.tenant_id, actor_id=principal.user_id, agent_id=agent.id,
                     experience_id=row.experience_id, version=row.version, kind=kind, run_id=run_id, context_id=context_id,
                     input_summary=redact_input(query), injected=injection, budget_units=units))
        if len(parts) >= limit:
            break
    return RecalledText(parts, versions)
