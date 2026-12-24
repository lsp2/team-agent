"""安全审计：记录平台中受权限控制的操作变更历史。

记录只追加，不随对象删除而消失；读取范围限于当前租户。
"""
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, literal, or_, select
from sqlalchemy.orm import Session

from .http import DatabaseSession, Principal, require
from .models import AuditEvent
from .service import now


router = APIRouter(prefix="/governance/audit", tags=["audit"])
AuditReader = Annotated[Principal, Depends(require("identity.audit"))]
GOVERNANCE = "治理与安全"
AuditKind = Literal["新增", "变更", "删除"]
KINDS = ("新增", "变更", "删除")
POLICY_KEY = ("audit", "policy")
POLICY_ACTION = "platform.audit_policy"

# Action code -> (label, operation board). The board mirrors the permission catalog groups.
ACTIONS: dict[str, tuple[str, str]] = {
    "role.create": ("新建角色", GOVERNANCE),
    "role.update": ("修改角色权限", GOVERNANCE),
    "role.delete": ("删除角色", GOVERNANCE),
    "user.create": ("新建用户", GOVERNANCE),
    "user.role": ("调整用户角色", GOVERNANCE),
    "user.status": ("启用或停用用户", GOVERNANCE),
    "user.delete": ("删除用户", GOVERNANCE),
    "user.department": ("调整用户部门", GOVERNANCE),
    "department.create": ("新建部门", GOVERNANCE),
    "department.update": ("修改部门", GOVERNANCE),
    "department.delete": ("删除部门", GOVERNANCE),
    "approval.decide": ("审批共享申请", GOVERNANCE),
    "approval.withdraw": ("撤回共享申请", GOVERNANCE),
    "agent.create": ("新建智能体", "智能体"),
    "agent.update": ("修改智能体", "智能体"),
    "agent.delete": ("删除智能体", "智能体"),
    "agent.copy_group": ("复制群智能体", "智能体"),
    "agent.instantiate": ("从草稿创建智能体", "智能体"),
    "agent.template": ("保存智能体草稿", "智能体"),
    "agent.publish_template": ("发布平台草稿", "智能体"),
    "agent.share": ("发布平台智能体", "智能体"),
    "automation.create": ("新建自动化任务", "智能体"),
    "automation.update": ("修改自动化任务", "智能体"),
    "automation.operation": ("执行自动化操作", "智能体"),
    "collaboration.create": ("新建任务看板", "智能体"),
    "collaboration.update": ("修改任务看板", "智能体"),
    "collaboration.action": ("推进任务看板", "智能体"),
    "collaboration.delete": ("删除任务看板", "智能体"),
    "evolution.correct": ("提交经验纠正", "智能体"),
    "evolution.review": ("审核经验", "智能体"),
    "evolution.delete": ("删除经验", "智能体"),
    "evolution.update": ("修改经验", "智能体"),
    "evolution.learning": ("提交学习任务", "智能体"),
    "evolution.settings": ("修改进化设置", "智能体"),
    "evolution.direction": ("添加学习方向", "智能体"),
    "team.create": ("新建专家团", "专家团"),
    "team.update": ("修改专家团", "专家团"),
    "team.share": ("发布平台专家团", "专家团"),
    "team.delete": ("删除专家团", "专家团"),
    "skill.import": ("导入技能", "技能库"),
    "skill.publish": ("共享技能到 SkillHub", "技能库"),
    "skill.add_personal": ("添加技能到个人库", "技能库"),
    "skill.delete": ("删除技能", "技能库"),
    "skill.bind": ("调整智能体技能", "技能库"),
    "knowledge.create": ("新建知识库", "知识库"),
    "knowledge.update": ("修改知识库", "知识库"),
    "knowledge.delete": ("删除知识库", "知识库"),
    "knowledge.unshare": ("取消共享知识库", "知识库"),
    "knowledge.folder": ("调整知识库目录", "知识库"),
    "knowledge.document": ("调整知识库文档", "知识库"),
    "knowledge.grant": ("调整知识库授权", "知识库"),
    "document.create": ("新建文档", "文档"),
    "upload.create": ("上传文件", "文件"),
    "upload.complete": ("完成文件上传", "文件"),
    "upload.delete": ("取消文件上传", "文件"),
    "file.folder": ("调整个人文件夹", "文件"),
    "file.update": ("整理个人文件", "文件"),
    "file.move": ("移动个人文件", "文件"),
    "file.delete": ("删除个人文件", "文件"),
    "platform.provider": ("调整模型供应商", "平台"),
    "platform.config": ("修改平台配置", "平台"),
    "platform.context": ("修改智能体上下文", "平台"),
    "platform.memory": ("调整租户记忆服务", "平台"),
    "platform.memory.agent": ("调整智能体长期记忆", "平台"),
    POLICY_ACTION: ("调整审计记录策略", "平台"),
    "platform.credential": ("调整密钥凭证", "平台"),
    "connector.delete": ("删除自定义连接器", "连接器"),
    "connector.publish": ("发布连接器工具", "连接器"),
}


class AuditPolicyInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool
    kinds: set[AuditKind]
    domains: set[str] = Field(max_length=64)
    version: int = Field(ge=0)


class AuditPolicyView(BaseModel):
    enabled: bool
    kinds: list[AuditKind]
    domains: list[str]
    version: int
    available_kinds: list[AuditKind]
    available_domains: list[str]


def audit_policy_view(row) -> AuditPolicyView:
    data = row.data if row else {}
    domains = boards()
    return AuditPolicyView(
        enabled=data.get("enabled", True),
        kinds=[kind for kind in KINDS if kind not in data.get("disabled_kinds", [])],
        domains=[domain for domain in domains if domain not in data.get("disabled_domains", [])],
        version=row.version if row else 0, available_kinds=list(KINDS), available_domains=domains,
    )


def records_event(db, tenant_id, kind, domains):
    from app.platform_domain import PlatformRecord

    with db.no_autoflush:
        row = db.get(PlatformRecord, (tenant_id, *POLICY_KEY), populate_existing=True)
    if row is None:
        return True
    data = row.data
    if not data.get("enabled", True) or kind in data.get("disabled_kinds", ()):
        return False
    disabled = set(data.get("disabled_domains", ()))
    return any(domain not in disabled for domain in domains) if domains else not disabled


class AuditActor(BaseModel):
    id: str
    username: str
    display_name: str
    role: str


class AuditItem(BaseModel):
    id: str
    created_at: datetime
    action: str
    kind: str
    target_type: str
    target_id: str
    target_name: str
    actor: AuditActor
    changes: dict[str, Any]
    domains: list[str]


class ActionItem(BaseModel):
    code: str
    label: str
    domain: str


class AuditPage(BaseModel):
    items: list[AuditItem]
    next_cursor: str | None
    permissions: dict[str, str]
    actions: list[ActionItem]
    domains: list[str]


def record(
    db: Session, request: Request, *, action: str, kind: str, target_type: str, target_id: str,
    target_name: str = "", changes: dict[str, Any] | None = None,
) -> None:
    """Add a change to the caller's transaction so a rejected change leaves no entry behind."""
    if kind not in KINDS:
        raise ValueError(f"未知的审计类型：{kind}")
    principal = getattr(request.state, "principal", None)
    if principal is None:
        return
    detail = changes or {}
    domains = resolve_domains(action, detail)
    # Policy changes stay auditable even when the resulting policy pauses recording.
    if action != POLICY_ACTION and not records_event(db, principal.tenant_id, kind, domains):
        return
    db.add(AuditEvent(
        id=uuid4().hex, tenant_id=principal.tenant_id, created_at=now(),
        actor_id=principal.user_id, actor_username=principal.username,
        actor_display_name=principal.display_name, actor_role=principal.role,
        action=action, kind=kind, domains=",".join(domains),
        target_type=target_type, target_id=target_id,
        target_name=target_name or target_id, changes=detail,
        request_id=getattr(request.state, "request_id", ""),
    ))


def permission_catalog() -> tuple[dict[str, str], dict[str, str], list[str]]:
    # Imported lazily: the catalog lives beside the role routes that record these entries.
    from .roles import PERMISSIONS

    return (
        {identifier: label for identifier, (_, label) in PERMISSIONS.items()},
        {identifier: group for identifier, (group, _) in PERMISSIONS.items()},
        list(dict.fromkeys(group for group, _ in PERMISSIONS.values())),
    )


def changed_permissions(changes: dict[str, Any]) -> list[str]:
    return [item for key in ("permissions", "added", "removed")
            for item in (changes.get(key) or []) if isinstance(item, str)]


def page_labels(events: list[AuditEvent], labels: dict[str, str]) -> dict[str, str]:
    identifiers = {item for event in events for item in changed_permissions(event.changes)}
    return {identifier: labels[identifier] for identifier in sorted(identifiers) if identifier in labels}


def resolve_domains(action: str, changes: dict[str, Any]) -> list[str]:
    # A role edit touches the boards of the permissions it grants or revokes.
    if action.startswith("role."):
        _, groups, order = permission_catalog()
        found = {groups[item] for item in changed_permissions(changes) if item in groups}
        return [group for group in order if group in found] or [GOVERNANCE]
    entry = ACTIONS.get(action)
    return [entry[1]] if entry else []


def boards() -> list[str]:
    _, _, order = permission_catalog()
    return list(dict.fromkeys([*order, *(domain for _, domain in ACTIONS.values())]))


def encode_cursor(event: AuditEvent) -> str:
    return f"{event.created_at.isoformat()}|{event.id}"


def decode_cursor(value: str) -> tuple[datetime, str]:
    created_at, _, event_id = value.partition("|")
    try:
        parsed = datetime.fromisoformat(created_at)
    except ValueError:
        raise HTTPException(422, "审计分页游标无效") from None
    if not event_id:
        raise HTTPException(422, "审计分页游标无效")
    return parsed, event_id


def view(event: AuditEvent) -> AuditItem:
    return AuditItem(
        id=event.id, created_at=event.created_at, action=event.action, kind=event.kind,
        target_type=event.target_type,
        target_id=event.target_id, target_name=event.target_name,
        actor=AuditActor(id=event.actor_id, username=event.actor_username,
                         display_name=event.actor_display_name, role=event.actor_role),
        changes=event.changes, domains=[item for item in event.domains.split(",") if item],
    )


def parse_moment(value: str, field: str) -> datetime:
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        raise HTTPException(422, f"审计{field}格式无效") from None


@router.get("", response_model=AuditPage)
def audit_events(
    actor: AuditReader, db: DatabaseSession, response: Response,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    before: str | None = None,
    action: Annotated[str | None, Query(pattern=r"^[a-z]+(?:\.[a-z_]+)+$")] = None,
    kind: Annotated[str | None, Query(pattern=r"^(新增|变更|删除)$")] = None,
    domain: str | None = None,
    start: str | None = None,
    end: str | None = None,
):
    response.headers["Cache-Control"] = "no-store"
    query = select(AuditEvent).where(AuditEvent.tenant_id == actor.tenant_id)
    if action is not None:
        query = query.where(AuditEvent.action == action)
    if kind is not None:
        query = query.where(AuditEvent.kind == kind)
    if domain is not None:
        if domain not in boards():
            raise HTTPException(422, "审计操作域无效")
        query = query.where((literal(",") + AuditEvent.domains + literal(",")).contains(f",{domain},", autoescape=True))
    if start is not None:
        query = query.where(AuditEvent.created_at >= parse_moment(start, "开始时间"))
    if end is not None:
        query = query.where(AuditEvent.created_at <= parse_moment(end, "结束时间"))
    if before is not None:
        created_at, event_id = decode_cursor(before)
        query = query.where(or_(
            AuditEvent.created_at < created_at,
            and_(AuditEvent.created_at == created_at, AuditEvent.id < event_id),
        ))
    records = db.scalars(query.order_by(
        AuditEvent.created_at.desc(), AuditEvent.id.desc(),
    ).limit(limit + 1)).all()
    page = records[:limit]
    labels, _, _ = permission_catalog()
    return AuditPage(
        items=[view(record) for record in page],
        next_cursor=encode_cursor(page[-1]) if len(records) > limit else None,
        permissions=page_labels(page, labels),
        actions=[ActionItem(code=code, label=label, domain=board)
                 for code, (label, board) in ACTIONS.items()],
        domains=boards(),
    )
