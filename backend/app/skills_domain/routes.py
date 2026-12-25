import asyncio
from datetime import datetime, timezone
from pathlib import PurePosixPath
import re
from urllib.parse import quote, unquote, urlsplit
from uuid import uuid4

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import and_, case, delete, func, select
from sqlalchemy.orm import Session, object_session

from app.agents_domain.models import AgentRecord
from app.identity import Principal, require
from app.identity.models import User
from app.pagination import Page
from app.identity.audit import record
from app.identity.creator_names import UserIdentity, identities_by_id, identity_from_principal
from .bindings import check_hub_publish, copy_skill, hub_conflict, team_skill_ids
from .builtins import connector_skill_id
from .models import SkillBinding, SkillFile, SkillRecord, now
from .package import MAX_ZIP_BYTES, download_package, package_manifest, unpack_skill
from .schemas import (AgentList, AgentSkills, BindingUpdate, HubConflict, HubConflictList, HubConflictQuery,
                      HubImport, PublishCheck, SkillList, SkillSummary, SkillView, UrlImport)

router = APIRouter(prefix="/skills", tags=["skills"])
Reader = Depends(require("agents.read"))
Writer = Depends(require("agents.write"))
MAX_SKILL_BYTES = 256 * 1024
MAX_HUB_RESPONSE_BYTES = 1024 * 1024
URL_TIMEOUT = httpx.Timeout(8, connect=3)
URL_TOTAL_TIMEOUT_SECONDS = 8


async def _request_bytes(client, url: str, *, headers: dict[str, str], max_bytes: int, params=None):
    try:
        async with asyncio.timeout(URL_TOTAL_TIMEOUT_SECONDS):
            async with client.stream("GET", url, headers=headers, params=params, timeout=URL_TIMEOUT,
                                     follow_redirects=False) as response:
                if response.is_redirect:
                    return response.status_code, True, b""
                chunks = []
                size = 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > max_bytes:
                        raise HTTPException(413, "上游响应超过大小限制")
                    chunks.append(chunk)
                return response.status_code, False, b"".join(chunks)
    except TimeoutError:
        raise httpx.TimeoutException("upstream request deadline exceeded") from None


def _db(request: Request):
    db = request.app.state.db
    if not db.available:
        raise HTTPException(503, "数据库未配置或不可用")
    return db


def _session(db):
    return db.session()


def _principal_visible(principal: Principal, *, include_builtin_connector: bool = False):
    conditions = [
        SkillRecord.tenant_id == principal.tenant_id,
        (SkillRecord.owner_id == principal.user_id) | (SkillRecord.visibility == "team") | (SkillRecord.source == "builtin"),
    ]
    if not include_builtin_connector:
        conditions.append(SkillRecord.id != connector_skill_id(principal.tenant_id))
    return conditions


def _agent_visible(principal: Principal):
    from app.agents_domain.routes import _visible
    return _visible(principal)


def _visible_binding(principal: Principal):
    return and_(AgentRecord.id == SkillBinding.agent_id, AgentRecord.tenant_id == SkillBinding.tenant_id,
                SkillBinding.enabled.is_(True), AgentRecord.visibility != "group",
                principal.allows("agents.read"), *_agent_visible(principal))


def binding_counts(session, principal, ids):
    # Preserve "used" (any binding history) separately from the visible, enabled roster.
    if not ids:
        return {}
    return dict(session.execute(select(SkillBinding.skill_id, func.count(AgentRecord.id))
        .outerjoin(AgentRecord, _visible_binding(principal))
        .where(SkillBinding.tenant_id == principal.tenant_id, SkillBinding.skill_id.in_(ids))
        .group_by(SkillBinding.skill_id)).all())


def skill_agent_page(session, principal, skill_id, page, *, group_agents=None):
    from app.agents_domain.routes import agent_references

    query = group_agents if group_agents is not None else (
        select(AgentRecord).join(SkillBinding, _visible_binding(principal))
        .where(SkillBinding.tenant_id == principal.tenant_id, SkillBinding.skill_id == skill_id)
    )
    query = query.with_only_columns(AgentRecord.id, AgentRecord.name, AgentRecord.description,
                                    AgentRecord.visibility, AgentRecord.status,
                                    AgentRecord.owner_id).order_by(AgentRecord.name, AgentRecord.id)
    if page.limit is None:
        page.limit = 12
    query, total = page.apply(session, query)
    return {"items": agent_references(session, principal, session.execute(query).all()), "total": total}


def _owned_agent(session: Session, principal: Principal, agent_id: str):
    row = session.scalar(select(AgentRecord).where(AgentRecord.id == agent_id, *_agent_visible(principal)))
    if row is None:
        raise HTTPException(404, "智能体不存在")
    return row


def _visible_skill(session: Session, principal: Principal, skill_id: str, *, write: bool = False,
                   lock: bool = False, include_builtin_connector: bool = False):
    query = select(SkillRecord).where(SkillRecord.id == skill_id,
                                     *_principal_visible(principal, include_builtin_connector=include_builtin_connector))
    row = session.scalar(query.with_for_update() if lock else query)
    if row is None:
        raise HTTPException(404, "技能不存在")
    if write and row.owner_id != principal.user_id:
        raise HTTPException(403, "只有技能创建者可修改技能")
    return row


def _origin(value: str):
    try:
        parsed = urlsplit(value)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username is not None or parsed.password is not None:
            return None
        if parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
            return None
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        host = parsed.hostname.encode("idna").decode("ascii").lower().rstrip(".")
        return parsed.scheme.lower(), host, port
    except (ValueError, UnicodeError):
        return None


def _allowed_origins(request: Request):
    configured = getattr(request.app.state.config, "skills_url_allowlist", "")
    origins = set()
    for entry in configured.split(","):
        parsed = _origin(entry.strip())
        if parsed:
            origins.add(parsed)
    return origins


def _validated_skill_url(request: Request, value: str) -> str:
    parsed = None
    try:
        parsed = urlsplit(value)
        host = parsed.hostname or ""
        requested_origin = _origin(f"{parsed.scheme}://{parsed.netloc}")
    except ValueError:
        requested_origin, host = None, ""
    if (not requested_origin or parsed is None or parsed.scheme not in {"http", "https"} or parsed.username is not None
            or parsed.password is not None or parsed.query or parsed.fragment or len(value) > 2048
            or not host or not parsed.path.lower().endswith("/skill.md") and parsed.path.lower() != "skill.md"):
        raise HTTPException(400, "仅支持无凭证、无查询参数的 SKILL.md URL")
    if requested_origin not in _allowed_origins(request):
        raise HTTPException(400, "该 URL 来源未由部署配置明确允许")
    return value


def _plain_frontmatter(content: str, fallback: str):
    name = fallback
    description = ""
    lines = content.splitlines()
    if lines and lines[0].strip() == "---":
        try:
            end = lines.index("---", 1)
        except ValueError:
            end = -1
        if end >= 0:
            for line in lines[1:end]:
                match = re.fullmatch(r"\s*(name|description)\s*:\s*(.*?)\s*", line, re.IGNORECASE)
                if match:
                    value = match.group(2).strip().strip("\"'")
                    if match.group(1).lower() == "name" and value:
                        name = value
                    elif match.group(1).lower() == "description":
                        description = value
    if name == fallback:
        heading = re.search(r"(?m)^#\s+(.+?)\s*$", content)
        if heading:
            name = heading.group(1).strip()
    name = " ".join(name.replace("\x00", " ").split())[:128] or "Imported Skill"
    description = " ".join(description.replace("\x00", " ").split())[:512]
    return name, description


def _validate_content(raw: bytes, fallback: str):
    if not raw or len(raw) > MAX_SKILL_BYTES:
        raise HTTPException(400, "SKILL.md 为空或超过 256 KiB")
    try:
        content = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(400, "SKILL.md 必须为 UTF-8 文本") from None
    if "\x00" in content:
        raise HTTPException(400, "SKILL.md 包含无效二进制内容")
    name, description = _plain_frontmatter(content, fallback)
    return name, description, content


def _can_delete(row: SkillRecord, principal: Principal):
    return row.source != "builtin" and (
        (row.owner_id == principal.user_id and principal.allows("agents.write"))
        or (row.visibility == "team" and principal.allows("skills.manage"))
    )


def _skill_summary(row: SkillRecord, principal: Principal, bound_agents: int, creator: UserIdentity | None = None,
                   *, added=False, used=None):
    if row.source == 'builtin':
        creator = UserIdentity(username='', display_name='系统内置', role=None)
    elif creator is None and row.owner_id == principal.user_id:
        creator = identity_from_principal(principal)
    return SkillSummary(id=row.id, name=row.name, description=row.description,
                        source="team" if row.visibility == "team" else "personal",
                        is_builtin=row.source == "builtin", from_skillhub=row.from_skillhub, from_share=bool(row.shared_from), is_added=added,
                        can_delete=_can_delete(row, principal), owner_id=row.owner_id, used=bound_agents > 0 if used is None else used,
                        bound_agents=bound_agents,
                        creator=creator, creator_username=(creator.username or None) if creator else None,
                        can_edit=row.owner_id == principal.user_id, created_at=row.created_at)


def _skill_view(row: SkillRecord, principal: Principal, bound_agents: int, creator: UserIdentity | None = None, *, used=None):
    return SkillView(**_skill_summary(row, principal, bound_agents, creator, used=used).model_dump(), content=row.content,
                     files=package_manifest(object_session(row), row))


def _insert_skill(session: Session, principal: Principal, raw: bytes, fallback: str, source_url: str | None,
                  files: dict[str, bytes] | None = None):
    name, description, content = _validate_content(raw, fallback)
    row = SkillRecord(id=uuid4().hex, tenant_id=principal.tenant_id, owner_id=principal.user_id,
                      name=name, description=description, content=content, source="tenant",
                      source_url=source_url, visibility="private")
    session.add(row)
    session.flush()
    if files:
        session.add_all(SkillFile(skill_id=row.id, path=path, size=len(data), data=data)
                        for path, data in files.items())
        session.flush()
    return row


@router.get("", response_model=SkillList)
def list_skills(request: Request, principal: Principal = Reader,
                filter: str = Query(default="all", pattern="^(all|builtin|tenant|unused)$"),
                library: str = Query(default="all", pattern="^(all|personal|hub)$"),
                q: str = Query(default="", max_length=128),
                publisher: str | None = Query(default=None, pattern="^(mine|others)$"),
                page: Page = Depends()):
    with _session(_db(request)) as session:
        query = select(SkillRecord).where(*_principal_visible(principal, include_builtin_connector=library == "personal"))
        if library == "personal":
            query = query.where((SkillRecord.source == "builtin") |
                                ((SkillRecord.visibility == "private") & (SkillRecord.owner_id == principal.user_id)))
        elif library == "hub":
            query = query.where(SkillRecord.visibility == "team")
        if publisher:
            owned = SkillRecord.owner_id == principal.user_id
            query = query.where(owned if publisher == "mine" else ~owned)
        if term := q.strip():
            matching_creators = select(User.id).where(
                User.tenant_id == principal.tenant_id,
                User.display_name.icontains(term, autoescape=True) | User.username.icontains(term, autoescape=True),
            )
            query = query.where(SkillRecord.name.icontains(term, autoescape=True) |
                                SkillRecord.description.icontains(term, autoescape=True) |
                                SkillRecord.owner_id.in_(matching_creators))
        if filter == "builtin":
            query = query.where(SkillRecord.source == "builtin")
        elif filter == "tenant":
            query = query.where(SkillRecord.source == "tenant")
        if filter == "unused":
            query = query.where(~select(SkillBinding.skill_id).where(
                SkillBinding.tenant_id == principal.tenant_id, SkillBinding.skill_id == SkillRecord.id,
            ).exists())
        query, total = page.apply(session, query.order_by(SkillRecord.updated_at.desc(), SkillRecord.id))
        rows = session.scalars(query).all()
        ids = [row.id for row in rows]
        bound = binding_counts(session, principal, ids)
        creators = identities_by_id(session, principal.tenant_id, (row.owner_id for row in rows))
        added_ids = set(session.scalars(select(SkillRecord.copied_from).where(
            SkillRecord.tenant_id == principal.tenant_id, SkillRecord.owner_id == principal.user_id,
            SkillRecord.visibility == "private", SkillRecord.copied_from.in_(ids),
        ))) if library == "hub" else set()
        personal_ids = set(session.scalars(select(SkillRecord.id).where(
            SkillRecord.tenant_id == principal.tenant_id, SkillRecord.owner_id == principal.user_id,
            SkillRecord.visibility == "private",
        ))) if library == "hub" else set()
        items = []
        for row in rows:
            added = library == "hub" and (row.id in added_ids or row.copied_from in personal_ids or row.source == "builtin")
            items.append(_skill_summary(row, principal, bound.get(row.id, 0), creators.get(row.owner_id),
                                        added=added, used=row.id in bound))
        return SkillList(items=items, total=total if total is not None else len(items))


@router.post("/import/url", response_model=SkillView, status_code=201)
async def import_url(payload: UrlImport, request: Request, principal: Principal = Writer):
    source_url = _validated_skill_url(request, str(payload.url))
    client = request.app.state.skills_client
    try:
        status, redirected, raw = await _request_bytes(
            client, source_url, headers={"Accept": "text/markdown, text/plain"}, max_bytes=MAX_SKILL_BYTES
        )
    except httpx.TimeoutException:
        raise HTTPException(504, "读取 SKILL.md 超时") from None
    except HTTPException:
        raise
    except httpx.HTTPError:
        raise HTTPException(502, "读取 SKILL.md 失败") from None
    if redirected:
        raise HTTPException(400, "SKILL.md 来源返回了重定向")
    if status != 200:
        raise HTTPException(502, "SKILL.md 来源返回错误状态")
    fallback = PurePosixPath(urlsplit(source_url).path).parent.name or "Imported Skill"
    with _session(_db(request)) as session:
        row = _insert_skill(session, principal, raw, fallback, source_url)
        record(session, request, action="skill.import", kind="新增", target_type="skill", target_id=row.id,
               target_name=row.name, changes={"source_url": source_url})
        session.commit()
        return _skill_view(row, principal, 0)


def _hub_base(request: Request):
    base = getattr(request.app.state.config, "skills_hub_url", "")
    try:
        parts = urlsplit(base)
        origin = _origin(f"{parts.scheme}://{parts.netloc}")
        path = unquote(parts.path).strip("/")
        if (not origin or parts.username is not None or parts.password is not None
                or parts.query or parts.fragment or "\\" in path
                or any(part in {".", ".."} for part in path.split("/") if part)
                or not re.fullmatch(r"[A-Za-z0-9._/-]*", path)):
            raise ValueError
    except ValueError:
        raise HTTPException(503, "Skills Hub 配置无效") from None
    if not base:
        raise HTTPException(503, "Skills Hub 未配置")
    normalized = f"{parts.scheme.lower()}://{parts.netloc}{('/' + path) if path else ''}"
    return normalized, origin, path


@router.get("/hub/search")
async def search_hub(request: Request, principal: Principal = Reader,
                     q: str = Query(min_length=1, max_length=120)):
    base, _, prefix = _hub_base(request)
    url = f"{base}/api/v1/skills/search"
    try:
        status, redirected, raw = await _request_bytes(
            request.app.state.skills_client, url, params={"q": q, "limit": 20},
            headers={"Accept": "application/json"}, max_bytes=MAX_HUB_RESPONSE_BYTES
        )
    except httpx.TimeoutException:
        raise HTTPException(504, "Skills Hub 搜索超时") from None
    except HTTPException:
        raise
    except httpx.HTTPError:
        raise HTTPException(502, "Skills Hub 搜索失败") from None
    if redirected:
        raise HTTPException(502, "Skills Hub 搜索不允许重定向")
    if status != 200:
        raise HTTPException(502, "Skills Hub 搜索失败")
    try:
        payload = httpx.Response(status_code=200, content=raw).json()
        items = payload.get("items", payload.get("skills", [])) if isinstance(payload, dict) else payload
        clean = [{
            "id": str(item["id"])[:256],
            "name": str(item["name"])[:128],
            "description": str(item.get("description", ""))[:512],
        } for item in items[:20] if isinstance(item, dict) and item.get("id") and item.get("name")]
    except (ValueError, TypeError, KeyError):
        raise HTTPException(502, "Skills Hub 返回的数据格式无效") from None
    return {"items": clean}


@router.post("/hub/import", response_model=SkillView, status_code=201)
async def import_hub(payload: HubImport, request: Request, principal: Principal = Writer):
    base, _, prefix = _hub_base(request)
    url = f"{base}/api/v1/skills/{quote(payload.id, safe='')}"
    try:
        status, redirected, raw_response = await _request_bytes(
            request.app.state.skills_client, url, headers={"Accept": "application/json"},
            max_bytes=MAX_SKILL_BYTES + 8192
        )
    except httpx.TimeoutException:
        raise HTTPException(504, "Skills Hub 下载超时") from None
    except HTTPException:
        raise
    except httpx.HTTPError:
        raise HTTPException(502, "Skills Hub 下载失败") from None
    if redirected:
        raise HTTPException(502, "Skills Hub 下载不允许重定向")
    if status != 200:
        raise HTTPException(502, "Skills Hub 下载失败")
    try:
        data = httpx.Response(status_code=200, content=raw_response).json()
        raw = data.get("content", data.get("skill_md", "")).encode("utf-8")
        fallback = str(data.get("name") or payload.id)[:128]
    except (ValueError, AttributeError, TypeError):
        raise HTTPException(502, "Skills Hub 返回的数据格式无效") from None
    with _session(_db(request)) as session:
        row = _insert_skill(session, principal, raw, fallback, None)
        record(session, request, action="skill.import", kind="新增", target_type="skill", target_id=row.id,
               target_name=row.name, changes={"hub_id": payload.id})
        session.commit()
        return _skill_view(row, principal, 0)


async def _read_limited(request: Request):
    chunks = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_ZIP_BYTES:
            raise HTTPException(413, "ZIP 文件超过 8 MiB")
        chunks.append(chunk)
    return b"".join(chunks)


@router.post("/import/zip", response_model=SkillView, status_code=201)
async def import_zip(request: Request, principal: Principal = Writer,
                     filename: str = Query(default="Imported Skill", max_length=256)):
    raw = await _read_limited(request)
    fallback = PurePosixPath(filename).stem[:128] or "Imported Skill"
    content, files = (raw, {}) if filename.lower().endswith(".md") else unpack_skill(raw)
    with _session(_db(request)) as session:
        row = _insert_skill(session, principal, content, fallback, None, files)
        record(session, request, action="skill.import", kind="新增", target_type="skill", target_id=row.id,
               target_name=row.name, changes={"filename": filename, "files": len(files) + 1})
        session.commit()
        return _skill_view(row, principal, 0)


@router.get("/{skill_id}/publish-check", response_model=PublishCheck)
def check_skill_publication(skill_id: str, request: Request, principal: Principal = Writer):
    from app.sharing import require_permission

    require_permission(principal, "skills.share")
    with _session(_db(request)) as session:
        row = _visible_skill(session, principal, skill_id, write=True)
        existing = check_hub_publish(session, row, principal.user_id)
        if existing is None:
            return PublishCheck(status="ok")
        if existing.owner_id == principal.user_id:
            return PublishCheck(status="duplicate", conflict_name=existing.name)
        return PublishCheck(status="blocked", conflict_name=existing.name)


@router.post("/hub-conflicts", response_model=HubConflictList)
def hub_conflicts(payload: HubConflictQuery, request: Request, principal: Principal = Reader):
    with _session(_db(request)) as session:
        rows = session.scalars(select(SkillRecord).where(
            SkillRecord.tenant_id == principal.tenant_id, SkillRecord.id.in_(payload.skill_ids),
            SkillRecord.visibility == "private",
        ).order_by(SkillRecord.id)).all()
        items = []
        for row in rows:
            existing = hub_conflict(session, row, principal.user_id)
            if existing is None:
                continue
            items.append(HubConflict(skill_id=row.id, name=row.name, conflict_name=existing.name,
                                     owner="self" if existing.owner_id == principal.user_id else "other"))
        return HubConflictList(items=items)


@router.post("/{skill_id}/publish", response_model=SkillView)
def publish_skill(skill_id: str, request: Request, principal: Principal = Writer, shared: bool = True,
                  overwrite: bool = False):
    from app.sharing import lock_sharing, require_permission

    require_permission(principal, "skills.share")
    if not shared:
        raise HTTPException(422, "请在 SkillHub 中删除共享技能")
    with _session(_db(request)) as session:
        lock_sharing(session, principal.tenant_id)
        row = _visible_skill(session, principal, skill_id, write=True, lock=True)
        shared = copy_skill(session, row, principal.user_id, "team", request=request, overwrite=overwrite)
        session.commit()
        return _skill_view(shared, principal, 0)


@router.post("/{skill_id}/add-to-library", response_model=SkillView, status_code=201)
def add_to_library(skill_id: str, request: Request, principal: Principal = Writer):
    from app.sharing import lock_sharing

    with _session(_db(request)) as session:
        lock_sharing(session, principal.tenant_id)
        row = _visible_skill(session, principal, skill_id, lock=True)
        if row.visibility != "team":
            raise HTTPException(404, "SkillHub 技能不存在")
        original = session.get(SkillRecord, row.copied_from) if row.copied_from else None
        if row.source == "builtin":
            copy = row
        elif original and original.tenant_id == row.tenant_id and original.owner_id == principal.user_id and original.visibility == "private":
            copy = original
        else:
            copy = copy_skill(session, row, principal.user_id, "private", request=request)
        session.commit()
        return _skill_view(copy, principal, 0)


@router.delete("/{skill_id}", status_code=204)
def delete_skill(skill_id: str, request: Request, principal: Principal = Reader):
    from app.sharing import Approval, lock_sharing

    with _session(_db(request)) as session:
        lock_sharing(session, principal.tenant_id)
        row = _visible_skill(session, principal, skill_id, lock=True)
        if not _can_delete(row, principal):
            raise HTTPException(403, "无权删除此技能")
        bindings = select(SkillBinding.agent_id).where(
            SkillBinding.tenant_id == principal.tenant_id, SkillBinding.skill_id == row.id,
        )
        changed = []
        for agent in session.scalars(select(AgentRecord).where(
            AgentRecord.tenant_id == principal.tenant_id, AgentRecord.id.in_(bindings),
        )).all():
            capabilities = dict(agent.capabilities or {})
            ids = capabilities.get("skills") or []
            if row.id in ids:
                agent.capabilities = {**capabilities, "skills": [id_ for id_ in ids if id_ != row.id]}
                agent.version += 1
                agent.updated_at = now()
                changed.append(agent.id)
        if changed:
            for approval in session.scalars(select(Approval).where(
                Approval.tenant_id == principal.tenant_id, Approval.kind == "agent",
                Approval.target_id.in_(changed), Approval.status == "pending", Approval.action == "publish",
            )):
                approval.version += 1
                approval.updated_at = now()
        session.execute(delete(SkillBinding).where(
            SkillBinding.tenant_id == principal.tenant_id, SkillBinding.skill_id == row.id,
        ))
        record(session, request, action="skill.delete", kind="删除", target_type="skill", target_id=row.id,
               target_name=row.name, changes={"visibility": row.visibility, "affected_agents": changed})
        session.execute(delete(SkillFile).where(SkillFile.skill_id == row.id))
        session.delete(row)
        session.commit()


@router.get("/agents", response_model=AgentList)
def list_agents(request: Request, principal: Principal = Reader,
                filter: str = Query(default="all", pattern="^(all|enabled|disabled)$"),
                kind: str | None = Query(default=None, pattern="^(agents|templates)$"),
                source: str | None = Query(default=None, pattern="^(private|team)$"),
                page: Page = Depends()):
    from app.agents_domain.routes import _can_edit
    from app.sharing import pending_requests, withdraw_approval_id

    with _session(_db(request)) as session:
        counts = select(
            SkillBinding.agent_id.label("agent_id"),
            func.count(SkillBinding.skill_id).label("bindings"),
            func.sum(case((SkillBinding.enabled.is_(True), 1), else_=0)).label("enabled_bindings"),
        ).join(SkillRecord, and_(SkillRecord.id == SkillBinding.skill_id,
                                SkillRecord.tenant_id == SkillBinding.tenant_id)
        ).where(*_principal_visible(principal)).group_by(SkillBinding.agent_id).subquery()
        query = select(
            AgentRecord,
            func.coalesce(counts.c.bindings, 0),
            func.coalesce(counts.c.enabled_bindings, 0),
        ).outerjoin(counts, counts.c.agent_id == AgentRecord.id).where(*_agent_visible(principal))
        if kind:
            template = AgentRecord.visibility.in_(("template", "private_template"))
            query = query.where(template if kind == "templates" else ~template)
        if source:
            team = AgentRecord.visibility.in_(("team", "template"))
            query = query.where(team if source == "team" else ~team)
        if filter != "all":
            has_bindings = func.coalesce(counts.c.enabled_bindings, 0) > 0
            query = query.where(has_bindings if filter == "enabled" else ~has_bindings)
        query, total = page.apply(session, query.order_by(AgentRecord.name, AgentRecord.id))
        rows = session.execute(query).all()
        actions = pending_requests(session, principal.tenant_id, "agent", [row[0].id for row in rows])
        items = []
        for agent, binding_count, enabled_count in rows:
            approval = actions.get(agent.id)
            items.append({"id": agent.id, "name": agent.name, "visibility": agent.visibility,
                          "bindings": binding_count, "enabled_bindings": enabled_count,
                          "pending_action": approval.action if approval else None,
                          "withdraw_approval_id": withdraw_approval_id(approval, principal),
                          "can_edit": _can_edit(agent, principal) and approval is None})
        return AgentList(items=items, total=total if total is not None else len(items))


@router.get("/agents/{agent_id}", response_model=AgentSkills)
def agent_skills(agent_id: str, request: Request, principal: Principal = Reader,
                 source: str | None = Query(default=None, pattern="^(personal|team)$"), page: Page = Depends()):
    with _session(_db(request)) as session:
        _owned_agent(session, principal, agent_id)
        query = select(SkillRecord).join(
            SkillBinding, and_(SkillBinding.skill_id == SkillRecord.id,
                               SkillBinding.tenant_id == SkillRecord.tenant_id)
        ).where(SkillBinding.tenant_id == principal.tenant_id, SkillBinding.agent_id == agent_id,
                SkillBinding.enabled.is_(True), *_principal_visible(principal))
        if source:
            query = query.where(SkillRecord.source != "builtin",
                                SkillRecord.visibility == ("private" if source == "personal" else "team"))
        query, total = page.apply(session, query.order_by(SkillRecord.name, SkillRecord.id))
        rows = session.scalars(query).all()
        return AgentSkills(agent_id=agent_id, total=total if total is not None else len(rows), items=[
            {"id": skill.id, "name": skill.name, "description": skill.description, "enabled": True,
             "source": "team" if skill.visibility == "team" else "personal", "is_builtin": skill.source == "builtin",
             "created_at": skill.created_at}
            for skill in rows
        ])


@router.put("/agents/{agent_id}/{skill_id}")
def set_binding(agent_id: str, skill_id: str, payload: BindingUpdate, request: Request,
                principal: Principal = Writer):
    from app.agents_domain.routes import _can_edit
    from app.sharing import lock_sharing, protect_pending_request

    with _session(_db(request)) as session:
        lock_sharing(session, principal.tenant_id)
        skill = _visible_skill(session, principal, skill_id, lock=True)
        agent = _owned_agent(session, principal, agent_id)
        if not _can_edit(agent, principal):
            raise HTTPException(403, "当前角色无权修改此智能体的技能绑定")
        protect_pending_request(session, principal, "agent", agent.id)
        if payload.enabled and agent.visibility in ("team", "template") and agent.status == "published":
            resolved = team_skill_ids(session, agent.tenant_id, principal.user_id, [skill_id], publish=True, request=request)
            skill_id = resolved[0]
        binding = session.get(SkillBinding, (principal.tenant_id, agent_id, skill_id))
        if binding is None:
            binding = SkillBinding(tenant_id=principal.tenant_id, agent_id=agent_id,
                                   skill_id=skill_id, enabled=payload.enabled, updated_at=now())
            session.add(binding)
        else:
            binding.enabled = payload.enabled
            binding.updated_at = now()
        capabilities = dict(agent.capabilities or {})
        skill_ids = list(capabilities.get("skills") or [])
        if payload.enabled and skill_id not in skill_ids:
            skill_ids.append(skill_id)
        elif not payload.enabled:
            skill_ids = [value for value in skill_ids if value != skill_id]
        capabilities["skills"] = skill_ids
        agent.capabilities = capabilities
        agent.version += 1
        agent.updated_at = now()
        record(session, request, action="skill.bind", kind="变更", target_type="agent", target_id=agent.id,
               target_name=agent.name, changes={"skill": skill_id, "enabled": binding.enabled})
        session.commit()
        return {"agent_id": agent_id, "skill_id": skill_id, "enabled": binding.enabled}


@router.get("/{skill_id}/agents")
def skill_agents(skill_id: str, request: Request, principal: Principal = Reader, page: Page = Depends()):
    with _session(_db(request)) as session:
        _visible_skill(session, principal, skill_id, include_builtin_connector=True)
        return skill_agent_page(session, principal, skill_id, page)


@router.get("/{skill_id}/download")
def download_skill(skill_id: str, request: Request, principal: Principal = Reader):
    with _session(_db(request)) as session:
        return download_package(session, _visible_skill(session, principal, skill_id, include_builtin_connector=True))


@router.get("/{skill_id}", response_model=SkillView)
def skill_detail(skill_id: str, request: Request, principal: Principal = Reader):
    with _session(_db(request)) as session:
        row = _visible_skill(session, principal, skill_id, include_builtin_connector=True)
        counts = binding_counts(session, principal, [row.id])
        creators = identities_by_id(session, principal.tenant_id, [row.owner_id])
        return _skill_view(row, principal, counts.get(row.id, 0), creators.get(row.owner_id), used=row.id in counts)
