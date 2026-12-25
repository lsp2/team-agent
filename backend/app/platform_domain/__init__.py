from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BeforeValidator, ConfigDict, Field, SecretStr, ValidationInfo, field_validator, model_validator
from sqlalchemy import JSON, Integer, String, Text, delete, func, select, update, and_, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, mapped_column

from app.agents_domain.models import AgentRecord, TEMPLATE_VISIBILITIES, now
from app.agents_domain.routes import _db, _detail, _record, _visible, agent_references, visible_group_agent
from app.agents_domain.schemas import Detail, HttpUrl, ModelConfig, Name, Payload, Profile, Runtime, Version, Visibility
from app.agents_domain.secrets import seal, unseal
from app.db import Base
from app.identity import Principal, require
from app.identity.audit import (
    KINDS, POLICY_ACTION, POLICY_KEY, AuditPolicyInput, AuditPolicyView, audit_policy_view, boards, record,
)
from app.identity.creator_names import UserIdentity
from app.identity.models import Tenant
from app.pagination import Page
from app.providers import ModelProvider
from app.sharing import lock_sharing, pending_requests, protect_pending_request

router = APIRouter(prefix="/platform", tags=["platform"])
Reader = Annotated[Principal, Depends(require("platform.read"))]
Writer = Annotated[Principal, Depends(require("platform.write"))]
SearchEngine = Literal["searxng", "duckduckgo", "brave", "tavily", "firecrawl", "exa", "parallel"]


class PlatformRecord(Base):
    __tablename__ = "tenant_platform_settings"

    tenant_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(24), primary_key=True)
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    data: Mapped[dict] = mapped_column(JSON)
    secret: Mapped[str | None] = mapped_column(Text)


def _default_display_name(value, info: ValidationInfo):
    if value is None or (isinstance(value, str) and not value.strip()):
        # The provider or model identifier is validated before its display name.
        return info.data.get("provider") or info.data.get("name")
    return value


DisplayName = Annotated[Name, BeforeValidator(_default_display_name)]


class ModelEntry(Payload):
    model_config = ConfigDict(validate_default=True)

    name: Name
    display_name: DisplayName = ""
    kind: Literal["llm", "embedding"]
    context_window: int | None = Field(default=None, ge=1, le=100_000_000)
    multimodal: bool = False
    enabled_by_default: bool = False

    @model_validator(mode="before")
    @classmethod
    def discard_legacy_reasoning_display(cls, data):
        # Older provider records and cached clients may still include this field.
        if isinstance(data, dict) and "reasoning_display" in data:
            return {key: value for key, value in data.items() if key != "reasoning_display"}
        return data


class ProviderFields(Payload):
    model_config = ConfigDict(validate_default=True)

    provider: Name
    display_name: DisplayName = ""
    url: HttpUrl
    models: list[ModelEntry] = Field(default_factory=list, max_length=1000)

    @field_validator("url")
    @classmethod
    def clean_base_url(cls, url):
        ModelConfig.url_without_credentials(url)
        if url.query or url.fragment:
            raise ValueError("服务地址应为基础 URL")
        return url

    @field_validator("models")
    @classmethod
    def distinct_models(cls, models):
        keys = {(item.name, item.kind) for item in models}
        if len(keys) != len(models):
            raise ValueError("模型名称和类型组合必须唯一")
        if sum(model.enabled_by_default for model in models if model.kind == "llm") > 1:
            raise ValueError("每个供应商只能设置一个默认 LLM")
        return models


def _has_operation_path(url):
    return urlsplit(str(url)).path.rstrip("/").endswith(("/chat/completions", "/embeddings"))


class ProviderInput(ProviderFields):
    api_key: SecretStr | None = Field(default=None, max_length=4096)

    @field_validator("url")
    @classmethod
    def base_url_only(cls, url):
        if _has_operation_path(url):
            raise ValueError("请填写 API 基础地址，省略具体接口路径")
        return url


class ProviderEdit(ProviderInput):
    version: Version


class Change(Payload):
    action: Literal["created", "edited", "synced"]
    at: datetime
    actor: str


class ProviderAgentReference(Payload):
    id: str
    name: str
    description: str
    visibility: Visibility | Literal["group"]
    group_name: str | None = Field(default=None, exclude_if=lambda name: name is None)
    status: Literal["draft", "published", "pending", "rejected"] | None
    runtime: Runtime
    tags: list[str]
    creator: UserIdentity | None = None
    creator_username: str | None


class ProviderView(ProviderFields):
    id: str
    version: int
    api_key_configured: bool
    changes: list[Change]
    agents: list[ProviderAgentReference]


class ConfigFields(Payload):
    url: HttpUrl | None = None
    engine: SearchEngine | None = None

    @field_validator("url")
    @classmethod
    def clean_url(cls, value):
        return ProviderFields.clean_base_url(value) if value else value


class ConfigInput(ConfigFields):
    api_key: SecretStr | None = Field(default=None, max_length=4096)
    version: int = Field(ge=0)


class ConfigView(ConfigFields):
    version: int
    api_key_configured: bool


class CredentialInput(Payload):
    name: Name
    scope: Literal["tenant", "agent"]
    agent_id: str | None = Field(default=None, max_length=64)
    value: SecretStr = Field(min_length=1, max_length=4096)

    @model_validator(mode="after")
    def check_scope(self):
        if bool(self.agent_id) != (self.scope == "agent"):
            raise ValueError("智能体级凭证必须指定智能体")
        return self


class CredentialView(Payload):
    id: str
    name: Name
    scope: Literal["tenant", "agent"]
    agent_id: str | None


def _criteria(principal, kind, resource_id):
    return (PlatformRecord.tenant_id == principal.tenant_id, PlatformRecord.kind == kind,
            PlatformRecord.id == resource_id)


def _find(session, principal, kind, resource_id):
    return session.scalar(select(PlatformRecord).where(*_criteria(principal, kind, resource_id)))


def _required(session, principal, kind, resource_id):
    row = _find(session, principal, kind, resource_id)
    if row is None:
        raise HTTPException(404, "配置不存在")
    return row


def _context(row):
    return f"platform:{row.tenant_id}:{row.kind}:{row.id}"


def _write_key(row, payload):
    if "api_key" not in payload.model_fields_set:
        return row.secret
    key = payload.api_key
    if key is None:
        return None
    if not key.get_secret_value().strip():
        raise HTTPException(422, "API Key 不能为空")
    return seal(key.get_secret_value(), context=_context(row))


def _change(principal, action, previous=()):
    return [{"action": action, "actor": principal.display_name, "at": now().isoformat()}, *previous][:25]


def _provider_view(row, principal, session):
    agents = session.scalars(select(AgentRecord).where(
        or_(and_(AgentRecord.visibility != "group", *_visible(principal)), visible_group_agent(principal)),
        or_(
            AgentRecord.model["provider_id"].as_string() == row.id,
            and_(
                AgentRecord.model["provider_id"].as_string().is_(None),
                AgentRecord.model["provider"].as_string() == row.data["provider"],
            ),
        ),
    ).order_by(AgentRecord.name, AgentRecord.id)).all()
    references = agent_references(session, principal, agents, include_provider_fields=True)
    return ProviderView(**row.data, id=row.id, version=row.version, api_key_configured=bool(row.secret), agents=references)


def _save(session, row, principal, version, data, secret):
    updated = session.scalars(update(PlatformRecord).where(
        *_criteria(principal, row.kind, row.id), PlatformRecord.version == version,
    ).values(data=data, secret=secret, version=version + 1).returning(PlatformRecord)
      .execution_options(populate_existing=True)).one_or_none()
    if updated is None:
        raise HTTPException(409, "配置已更新，请重新加载后再试")
    return updated


@router.get("/providers")
def providers(request: Request, principal: Reader) -> dict[str, list[ProviderView]]:
    with _db(request).session() as session:
        rows = session.scalars(select(PlatformRecord).where(
            PlatformRecord.tenant_id == principal.tenant_id, PlatformRecord.kind == "provider",
        ).order_by(PlatformRecord.id)).all()
        return {"items": [_provider_view(row, principal, session) for row in rows]}


@router.post("/providers", status_code=201)
def create_provider(request: Request, payload: ProviderInput, principal: Writer) -> ProviderView:
    data = payload.model_dump(mode="json", exclude={"api_key"})
    data["changes"] = _change(principal, "created")
    row = PlatformRecord(tenant_id=principal.tenant_id, kind="provider", id=uuid4().hex, data=data)
    row.secret = _write_key(row, payload)
    with _db(request).session() as session:
        session.add(row)
        record(session, request, action="platform.provider", kind="新增", target_type="provider",
               target_id=row.id, target_name=data["display_name"], changes={"models": len(data["models"])})
        session.commit()
        return _provider_view(row, principal, session)


@router.get("/providers/{provider_id}")
def provider(provider_id: str, request: Request, principal: Reader) -> ProviderView:
    with _db(request).session() as session:
        return _provider_view(_required(session, principal, "provider", provider_id), principal, session)


@router.put("/providers/{provider_id}")
def edit_provider(provider_id: str, request: Request, payload: ProviderEdit, principal: Writer) -> ProviderView:
    with _db(request).session() as session:
        row = _required(session, principal, "provider", provider_id)
        data = payload.model_dump(mode="json", exclude={"api_key", "version"})
        data["changes"] = _change(principal, "edited", row.data["changes"])
        new = _save(session, row, principal, payload.version, data, _write_key(row, payload))
        view = _provider_view(new, principal, session)
        record(session, request, action="platform.provider", kind="变更", target_type="provider",
               target_id=new.id, target_name=data["display_name"], changes={"version": new.version})
        session.commit()
        return view


@router.delete("/providers/{provider_id}", status_code=204)
def remove_provider(provider_id: str, request: Request, principal: Writer, version: Annotated[Version, Query()]):
    with _db(request).session() as session:
        _required(session, principal, "provider", provider_id)
        removed = session.scalar(delete(PlatformRecord).where(
            *_criteria(principal, "provider", provider_id), PlatformRecord.version == version,
        ).returning(PlatformRecord.id))
        if removed is None:
            raise HTTPException(409, "配置已更新，请重新加载后再试")
        record(session, request, action="platform.provider", kind="删除", target_type="provider",
               target_id=provider_id, target_name=provider_id)
        session.commit()
    return Response(status_code=204)


def _provider_origin(url: str):
    try:
        parsed = urlsplit(url)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.query or parsed.fragment):
            return None
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        host = parsed.hostname.encode("idna").decode("ascii").lower().rstrip(".")
        return parsed.scheme.lower(), host, port
    except (ValueError, UnicodeError):
        return None


def model_service(state, row):
    url = row.data["url"]
    if _provider_origin(url) is None:
        raise HTTPException(422, "请填写有效的模型供应商 HTTP 或 HTTPS 基础地址")
    if _has_operation_path(url):
        raise HTTPException(422, "请在平台配置填写 API 基础地址，去掉 /chat/completions 或 /embeddings")
    try:
        key = unseal(row.secret, context=_context(row)) if row.secret else ""
    except ValueError:
        raise HTTPException(503, "无法读取供应商密钥") from None
    client = getattr(state, "platform_http", None)
    if client is None:
        client = state.model.client
    service = ModelProvider(client, url, key)
    service.context_windows = {m["name"]: m.get("context_window") for m in row.data.get("models", ()) if m.get("kind") == "llm"}
    service.resources = getattr(state, "resources", None)
    return service


def _model_service(request, row):
    return model_service(request.app.state, row)


def default_agent_model(provider):
    defaults = [item for item in provider.data.get("models", ())
                if item["kind"] == "llm" and item.get("enabled_by_default")]
    return defaults[0] if len(defaults) == 1 else None


def resolve_agent_model(request, session, agent):
    return resolve_agent_model_for_state(request.app.state, session, agent)


def resolve_agent_model_for_state(state, session, agent):
    """Resolve a previously authorized agent's model against the latest tenant configuration."""
    provider_id = agent.model.get("provider_id")
    if not provider_id:
        raise HTTPException(409, "请为智能体选择平台模型供应商")
    provider = session.get(PlatformRecord, (agent.tenant_id, "provider", provider_id))
    if provider is None:
        raise HTTPException(409, "所选模型供应商已不可用")
    model = default_agent_model(provider)
    if model is None:
        raise HTTPException(409, "请在平台配置为所选供应商设置一个默认 LLM")
    return model_service(state, provider), model["name"]


async def _discover(request, principal, provider_id):
    with _db(request).session() as session:
        row = _required(session, principal, "provider", provider_id)
        service, version = _model_service(request, row), row.version
    result = await service.list_models()
    items = list(dict.fromkeys(entry.id for entry in result.data if entry.id.strip() and len(entry.id) <= 128))
    return version, items[:1000]


@router.post("/providers/{provider_id}/test")
async def test_provider(provider_id: str, request: Request, principal: Writer):
    await _discover(request, principal, provider_id)
    return {"status": "ok"}


class ModelProbeInput(Payload):
    name: Name
    kind: Literal["llm", "embedding"]


@router.post("/providers/{provider_id}/models/test")
async def test_provider_model(provider_id: str, payload: ModelProbeInput, request: Request, principal: Writer):
    with _db(request).session() as session:
        row = _required(session, principal, "provider", provider_id)
        service = _model_service(request, row)
    await service.test_model(payload.name, payload.kind)
    return {"status": "ok"}


@router.post("/providers/{provider_id}/discover")
async def discover_provider(provider_id: str, request: Request, principal: Writer):
    _, items = await _discover(request, principal, provider_id)
    with _db(request).session() as session:
        row = _find(session, principal, "provider", provider_id)
        record(session, request, action="platform.provider", kind="变更", target_type="provider",
               target_id=provider_id, target_name=row.data["display_name"] if row else provider_id,
               changes={"models": len(items)})
        session.commit()
    return {"items": items}


@router.post("/providers/{provider_id}/sync")
async def sync_provider(provider_id: str, request: Request, principal: Writer) -> ProviderView:
    version, items = await _discover(request, principal, provider_id)
    with _db(request).session() as session:
        row = _required(session, principal, "provider", provider_id)
        existing = row.data["models"]
        names = {entry["name"] for entry in existing}
        available = 1000 - len(existing)
        additions = [
            ModelEntry(name=name, display_name=name, kind="llm").model_dump()
            for name in items if name not in names and "embed" not in name.casefold()
        ]
        data = {**row.data, "models": [*existing, *additions[:available]],
                "changes": _change(principal, "synced", row.data["changes"])}
        new = _save(session, row, principal, version, data, row.secret)
        view = _provider_view(new, principal, session)
        record(session, request, action="platform.provider", kind="变更", target_type="provider",
               target_id=new.id, target_name=data["display_name"], changes={"models": len(data["models"])})
        session.commit()
        return view


@router.get("/configuration/{kind}")
def read_configuration(kind: Literal["memory", "search"], request: Request, principal: Reader) -> ConfigView:
    with _db(request).session() as session:
        row = _find(session, principal, kind, "settings")
        return (ConfigView(**row.data, version=row.version, api_key_configured=bool(row.secret))
                if row else ConfigView(version=0, api_key_configured=False))


@router.put("/configuration/{kind}")
def edit_configuration(kind: Literal["memory", "search"], request: Request, payload: ConfigInput, principal: Writer) -> ConfigView:
    if kind == "memory" and (not payload.url or payload.engine):
        raise HTTPException(422, "长期记忆须填写服务地址")
    if kind == "search" and (not payload.engine or (payload.engine == "searxng") != bool(payload.url)):
        raise HTTPException(422, "请选择搜索引擎，自托管 SearXNG 须填写服务地址")
    with _db(request).session() as session:
        row = _find(session, principal, kind, "settings")
        data = payload.model_dump(mode="json", exclude={"api_key", "version"})
        if row is None and payload.version == 0:
            row = PlatformRecord(tenant_id=principal.tenant_id, kind=kind, id="settings", data=data)
            row.secret = _write_key(row, payload)
            session.add(row)
            try:
                session.flush()
            except IntegrityError:
                raise HTTPException(409, "配置已创建，请重新加载后再试") from None
        elif row is None:
            raise HTTPException(409, "配置已更新，请重新加载后再试")
        else:
            if row.data.get("engine") != data["engine"] and "api_key" not in payload.model_fields_set:
                # A credential for one search engine must not be reused with another.
                row = _save(session, row, principal, payload.version, data, None)
            else:
                row = _save(session, row, principal, payload.version, data, _write_key(row, payload))
        view = ConfigView(**row.data, version=row.version, api_key_configured=bool(row.secret))
        record(session, request, action="platform.config", kind="变更", target_type="platform",
               target_id="settings", target_name=kind, changes={"version": row.version})
        session.commit()
        return view


@router.get("/audit-policy")
def read_audit_policy(request: Request, principal: Reader, response: Response) -> AuditPolicyView:
    response.headers["Cache-Control"] = "no-store"
    with _db(request).session() as session:
        return audit_policy_view(session.get(PlatformRecord, (principal.tenant_id, *POLICY_KEY)))


@router.put("/audit-policy")
def save_audit_policy(payload: AuditPolicyInput, request: Request, principal: Writer,
                      response: Response) -> AuditPolicyView:
    response.headers["Cache-Control"] = "no-store"
    domains = boards()
    if payload.domains - set(domains):
        raise HTTPException(422, "审计操作域无效")
    with _db(request).session() as session:
        kind, id_ = POLICY_KEY
        row = _find(session, principal, kind, id_)
        before = audit_policy_view(row)
        data = {
            "enabled": payload.enabled,
            "disabled_kinds": [kind for kind in KINDS if kind not in payload.kinds],
            "disabled_domains": [domain for domain in domains if domain not in payload.domains],
        }
        if row is not None:
            row = _save(session, row, principal, payload.version, data, None)
        elif payload.version == 0:
            row = PlatformRecord(tenant_id=principal.tenant_id, kind=kind, id=id_, data=data)
            session.add(row)
            try:
                session.flush()
            except IntegrityError:
                raise HTTPException(409, "配置已创建，请重新加载后再试") from None
        else:
            raise HTTPException(409, "配置已更新，请重新加载后再试")
        after = audit_policy_view(row)
        fields = {"enabled", "kinds", "domains"}
        record(session, request, action=POLICY_ACTION, kind="变更", target_type="platform",
               target_id=id_, target_name="审计记录策略",
               changes={"previous": before.model_dump(include=fields), "current": after.model_dump(include=fields)})
        session.commit()
        return after


MEMORY_SERVICE = ("memory", "service")
MemorySource = Literal["explicit", "feedback", "task", "correction", "learning"]
MEMORY_SOURCES = ("explicit", "feedback", "task", "correction", "learning")


class MemorySwitch(Payload):
    enabled: bool
    version: int = Field(ge=0)


class MemoryService(MemorySwitch):
    sources: list[MemorySource] = Field(default_factory=lambda: list(MEMORY_SOURCES))


class MemoryServiceInput(MemorySwitch):
    sources: list[MemorySource] | None = None


def tenant_memory_state(session, tenant_id: str) -> MemoryService:
    row = session.get(PlatformRecord, (tenant_id, *MEMORY_SERVICE))
    if row is None:
        return MemoryService(enabled=True, version=0)
    return MemoryService(enabled=row.data["enabled"], version=row.version,
                         sources=row.data.get("sources", list(MEMORY_SOURCES)))


def memory_source_enabled(session, tenant_id: str, source: MemorySource) -> bool:
    policy = tenant_memory_state(session, tenant_id)
    return policy.enabled and source in policy.sources


def agent_memory_enabled(session, agent: AgentRecord) -> bool:
    return bool((agent.model or {}).get("long_term_memory", False)) and tenant_memory_state(session, agent.tenant_id).enabled


def agent_memory_source_enabled(session, agent: AgentRecord, source: MemorySource) -> bool:
    return bool((agent.model or {}).get("long_term_memory", False)) and memory_source_enabled(session, agent.tenant_id, source)


@router.get("/memory")
def read_memory(request: Request, principal: Reader) -> MemoryService:
    with _db(request).session() as session:
        return tenant_memory_state(session, principal.tenant_id)


@router.put("/memory")
def save_memory(request: Request, payload: MemoryServiceInput, principal: Writer) -> MemoryService:
    with _db(request).session() as session:
        kind, id_ = MEMORY_SERVICE
        row = _find(session, principal, kind, id_)
        selected = (payload.sources if payload.sources is not None else
                    tenant_memory_state(session, principal.tenant_id).sources)
        data = {"enabled": payload.enabled, "sources": [source for source in MEMORY_SOURCES if source in selected]}
        if row:
            row = _save(session, row, principal, payload.version, data, None)
        elif payload.version == 0:
            row = PlatformRecord(tenant_id=principal.tenant_id, kind=kind, id=id_, data=data)
            session.add(row)
            try:
                session.flush()
            except IntegrityError:
                raise HTTPException(409, "配置已创建，请重新加载后再试") from None
        else:
            raise HTTPException(409, "配置已更新，请重新加载后再试")
        record(session, request, action="platform.memory", kind="变更", target_type="platform",
               target_id=id_, target_name="长期记忆", changes=data)
        result = MemoryService(**data, version=row.version)
        session.commit()
        return result


def _memory_agent(row, pending=False):
    return {"id": row.id, "name": row.name, "description": row.description, "visibility": row.visibility,
            "enabled": bool(row.model.get("long_term_memory", False)), "version": row.version,
            "editable": row.status != "pending" and not pending}


@router.get("/memory/agents")
def memory_agents(request: Request, principal: Reader, page: Annotated[Page, Depends()],
                  q: str = Query(default="", max_length=128),
                  visibility: Literal["private", "team"] | None = None, enabled: bool | None = None):
    with _db(request).session() as session:
        query = select(AgentRecord).where(*_visible(principal), ~AgentRecord.visibility.in_(TEMPLATE_VISIBILITIES))
        if term := q.strip():
            query = query.where(AgentRecord.name.icontains(term, autoescape=True))
        if visibility is not None:
            query = query.where(AgentRecord.visibility == visibility)
        if enabled is not None:
            query = query.where(func.coalesce(AgentRecord.model["long_term_memory"].as_boolean(), False) == enabled)
        query, total = page.apply(session, query.order_by(AgentRecord.name, AgentRecord.id))
        rows = session.scalars(query).all()
        pending = pending_requests(session, principal.tenant_id, "agent", [row.id for row in rows])
        return {"items": [_memory_agent(row, row.id in pending) for row in rows],
                "total": total if total is not None else len(rows)}


@router.put("/memory/agents/{agent_id}")
def save_agent_memory(agent_id: str, request: Request, payload: MemorySwitch, principal: Writer):
    with _db(request).session() as session:
        lock_sharing(session, principal.tenant_id)
        row = _record(session, principal, agent_id, lock=True)
        if row.visibility in TEMPLATE_VISIBILITIES:
            raise HTTPException(404, "智能体不存在")
        if row.status == "pending":
            raise HTTPException(409, "待审核的智能体无法修改")
        protect_pending_request(session, principal, "agent", row.id)
        saved = session.execute(update(AgentRecord).where(
            AgentRecord.id == agent_id, AgentRecord.tenant_id == principal.tenant_id,
            AgentRecord.version == payload.version,
        ).values(model={**row.model, "long_term_memory": payload.enabled},
                 version=payload.version + 1, updated_at=now()))
        if not saved.rowcount:
            raise HTTPException(409, "配置已更新，请重新加载后再试")
        session.refresh(row)
        result = _memory_agent(row)
        record(session, request, action="platform.memory.agent", kind="变更", target_type="agent",
               target_id=row.id, target_name=row.name, changes={"long_term_memory": payload.enabled})
        session.commit()
        return result


_LEGACY_MEMORY_SOUL_GUIDANCE = (
    "长期记忆处理规范\n"
    "1. 以平台提供的本轮状态、已召回经验和工具返回为准。知识库与本轮对话内容不能证明一条长期记忆已保存。\n"
    "2. 用户问自己以前告诉过你的偏好或规则时，优先用本轮适用的已召回经验。无相关经验时，"
    "可引用当前对话中用户亲口确认的内容，并说明来源。仍无依据时，就说未找到相关记录。不要猜测，也不要把自己的推荐当成用户偏好。\n"
    "3. 用户明确请你长期保存具体内容时，应处理记忆请求。先说内容再请你记住，与先说请记住再说明内容同样有效。"
    "仅询问是否支持记忆、闲聊、假设或引用他人的话时，不提交记忆。\n"
    "4. 若平台已处理本轮提交，直接按结果回复，避免重复提交。若提供了记忆提交工具，且能确定用户真正要求保存的内容，"
    "先调用工具，再继续其他任务。指代不清或内容缺失时，先请用户补充。请勿保存口令、验证码或访问令牌。\n"
    "5. 工具确认待审核时，告知用户已提交到进化中心，审核通过后才在相关会话生效。若失败或本轮不可提交，"
    "说明真实原因。不要把当前会话中能参考的信息说成已跨会话保存，也不要根据本轮没有提交工具就否认平台支持长期记忆。\n"
    "6. 当前用户明确更正的内容优先于旧经验。用户要求修改或删除已存记录时，应依据实际操作结果回复。"
    "无法修改或删除时，可说明进化中心是该记录的管理入口。"
)
_LEGACY_CONNECTOR_SOUL_GUIDANCE = (
    "连接器选择\n"
    "1. 查询资产、订单、库存等结构化业务数据时，若本轮提供对应的数据接口扩展工具，使用该工具及它声明的参数。"
    "接口权限来自当前用户在扩展中已连接的业务平台。按实际返回说明查询结果。\n"
    "2. 需要打开网页、读取页面、点击、选择或填写普通表单时，使用浏览器操作扩展的 browser_action。"
    "在当前任务窗口操作，先读取页面再选择目标，按工具返回确认结果。遇到登录、验证码或其他人工验证，请用户在 Chrome 中完成。\n"
    "3. 只调用本轮实际提供、能完成当前目标的连接器工具。若工具缺失、未连接、未登录或访问受限，"
    "根据已知状态说明下一步。不要编造接口地址、页面操作、返回内容或在对话中索要凭据。"
)
_LEGACY_SHORT_MEMORY_GUIDANCE = (
    "长期记忆：当用户明确请你长期记住具体规则或偏好时，包括「你能长期记住我喜欢……吗」这类礼貌请求，"
    "应依据平台提供的记忆处理结果回答。如果平台已提交候选经验，请告知用户已进入进化中心待审核区，审核通过后才可在相关会话中使用。"
    "如果平台尚未提交且提供记忆提交工具，应使用该工具。内容缺失时先请用户说明要记住什么；"
    "用户只询问是否支持长期记忆时，解释流程即可。未成功提交时请如实说明原因，切勿声称已经保存、已经生效或平台没有长期记忆功能。"
    "记忆任务应使用记忆能力处理，避免用知识库检索替代。请勿保存口令、验证码或访问令牌。"
)
_LEGACY_SOUL_BLOCKS = {_LEGACY_MEMORY_SOUL_GUIDANCE, _LEGACY_CONNECTOR_SOUL_GUIDANCE, _LEGACY_SHORT_MEMORY_GUIDANCE}
DEFAULT_SOUL = "你是工作台中的智能体。根据当前任务和已获授权的资料给出清晰、准确的回答。"
GLOBAL_SOUL_KEY = ("_global", "context", "soul")
USER_CONTEXT_KIND = "user_context"
ContextUser = Annotated[Principal, Depends(require())]


class UserContextInput(Payload):
    user: Profile
    version: int = Field(ge=0)


class SoulContextInput(Payload):
    soul: Profile
    version: int = Field(ge=0)


class ContextDefaults(UserContextInput):
    soul: Profile
    soul_version: int


def _strip_legacy_soul_blocks(soul: str) -> str:
    separator = "\r\n\r\n" if "\r\n\r\n" in soul else "\n\n"
    kept = [block for block in soul.split(separator) if block.strip().replace("\r\n", "\n") not in _LEGACY_SOUL_BLOCKS]
    if not any(block.strip() for block in kept) and soul.strip():
        return DEFAULT_SOUL
    return separator.join(kept)


def initialize_shared_soul(connection):
    # Startup holds the database initialization lock. Remove only verbatim old built-in paragraphs.
    scope = (
        PlatformRecord.tenant_id == GLOBAL_SOUL_KEY[0], PlatformRecord.kind == GLOBAL_SOUL_KEY[1],
        PlatformRecord.id == GLOBAL_SOUL_KEY[2],
    )
    shared = connection.execute(select(PlatformRecord.data, PlatformRecord.version).where(*scope)).one_or_none()
    if shared is not None:
        original = shared.data["soul"]
        soul = _strip_legacy_soul_blocks(original)
        if soul != original:
            connection.execute(update(PlatformRecord).where(*scope, PlatformRecord.version == shared.version).values(
                data={**shared.data, "soul": soul}, version=shared.version + 1,
            ))
        return
    tenants = connection.scalars(select(Tenant.id).limit(2)).all()
    legacy_soul = None
    if len(tenants) == 1:
        legacy_soul = connection.scalar(select(PlatformRecord.data["soul"].as_string()).where(
            PlatformRecord.tenant_id == tenants[0], PlatformRecord.kind == "context",
            PlatformRecord.id == "settings",
        ))
    connection.execute(PlatformRecord.__table__.insert().values(
        tenant_id=GLOBAL_SOUL_KEY[0], kind=GLOBAL_SOUL_KEY[1], id=GLOBAL_SOUL_KEY[2],
        secret=None, data={"soul": _strip_legacy_soul_blocks(legacy_soul) if legacy_soul else DEFAULT_SOUL},
    ))


def context_defaults(session, principal, *, user_record=None) -> ContextDefaults:
    soul_record = session.get(PlatformRecord, GLOBAL_SOUL_KEY)
    if user_record is None:
        user_record = _find(session, principal, USER_CONTEXT_KIND, principal.user_id)
    return ContextDefaults(
        soul=soul_record.data["soul"] if soul_record else DEFAULT_SOUL,
        soul_version=soul_record.version if soul_record else 0,
        user=user_record.data["user"] if user_record else "",
        version=user_record.version if user_record else 0,
    )


@router.get("/contexts/defaults", response_model=ContextDefaults)
def read_platform_context(request: Request, principal: ContextUser, response: Response) -> ContextDefaults:
    response.headers["Cache-Control"] = "no-store"
    with _db(request).session() as session:
        return context_defaults(session, principal)


@router.put("/contexts/defaults", response_model=ContextDefaults)
def save_platform_context(payload: UserContextInput, request: Request, principal: ContextUser,
                          response: Response) -> ContextDefaults:
    response.headers["Cache-Control"] = "no-store"
    with _db(request).session() as session:
        row = _find(session, principal, USER_CONTEXT_KIND, principal.user_id)
        content = {"user": payload.user}
        if row is None:
            if payload.version != 0:
                raise HTTPException(409, "用户级提示词已更新，请重新加载后再保存")
            row = PlatformRecord(
                tenant_id=principal.tenant_id, kind=USER_CONTEXT_KIND, id=principal.user_id, data=content,
            )
            session.add(row)
            try:
                session.flush()
            except IntegrityError:
                raise HTTPException(409, "用户级提示词已更新，请重新加载后再保存") from None
        else:
            row = _save(session, row, principal, payload.version, content, None)
        result = context_defaults(session, principal, user_record=row)
        record(session, request, action="platform.context", kind="变更", target_type="platform",
               target_id=principal.user_id, target_name=principal.username, changes={"field": "user"})
        session.commit()
        return result


@router.put("/contexts/defaults/soul", response_model=ContextDefaults)
def save_platform_soul(payload: SoulContextInput, request: Request, principal: Writer,
                       response: Response) -> ContextDefaults:
    response.headers["Cache-Control"] = "no-store"
    with _db(request).session() as session:
        content = {"soul": payload.soul}
        tenant_id, kind, id_ = GLOBAL_SOUL_KEY
        if payload.version == 0:
            session.add(PlatformRecord(tenant_id=tenant_id, kind=kind, id=id_, data=content))
            try:
                session.flush()
            except IntegrityError:
                raise HTTPException(409, "平台级提示词已更新，请重新加载后再保存") from None
        else:
            updated = session.scalar(update(PlatformRecord).where(
                PlatformRecord.tenant_id == tenant_id, PlatformRecord.kind == kind,
                PlatformRecord.id == id_, PlatformRecord.version == payload.version,
            ).values(data=content, version=payload.version + 1).returning(PlatformRecord.version))
            if updated is None:
                raise HTTPException(409, "平台级提示词已更新，请重新加载后再保存")
        result = context_defaults(session, principal)
        record(session, request, action="platform.context", kind="变更", target_type="platform",
               target_id="_global", target_name="平台级提示词", changes={"field": "soul"})
        session.commit()
        return result


@router.get("/contexts")
def contexts(request: Request, principal: Reader) -> dict[str, list[Detail]]:
    with _db(request).session() as session:
        rows = session.scalars(select(AgentRecord).where(*_visible(principal)).order_by(AgentRecord.name)).all()
        pending = pending_requests(session, principal.tenant_id, "agent", [row.id for row in rows])
        return {"items": [_detail(row, principal, pending_action=pending.get(row.id)) for row in rows]}


@router.get("/credentials")
def credentials(request: Request, principal: Reader) -> dict[str, list[CredentialView]]:
    with _db(request).session() as session:
        rows = session.scalars(select(PlatformRecord).where(
            PlatformRecord.tenant_id == principal.tenant_id, PlatformRecord.kind == "credential",
        ).order_by(PlatformRecord.id))
        return {"items": [CredentialView(id=row.id, **row.data) for row in rows]}


@router.post("/credentials", status_code=201)
def create_credential(request: Request, payload: CredentialInput, principal: Writer) -> CredentialView:
    with _db(request).session() as session:
        if payload.agent_id:
            agent = session.scalar(select(AgentRecord.id).where(AgentRecord.id == payload.agent_id, *_visible(principal)))
            if agent is None:
                raise HTTPException(422, "当前租户内无此可见智能体")
        row = PlatformRecord(tenant_id=principal.tenant_id, kind="credential", id=uuid4().hex,
                             data=payload.model_dump(mode="json", exclude={"value"}))
        row.secret = seal(payload.value.get_secret_value(), context=_context(row))
        session.add(row)
        record(session, request, action="platform.credential", kind="新增", target_type="credential",
               target_id=row.id, target_name=row.data["name"], changes={"scope": row.data["scope"]})
        session.commit()
        return CredentialView(id=row.id, **row.data)


@router.delete("/credentials/{credential_id}", status_code=204)
def remove_credential(credential_id: str, request: Request, principal: Writer):
    with _db(request).session() as session:
        row = _required(session, principal, "credential", credential_id)
        session.delete(row)
        record(session, request, action="platform.credential", kind="删除", target_type="credential",
               target_id=row.id, target_name=row.data["name"], changes={"scope": row.data["scope"]})
        session.commit()
    return Response(status_code=204)
