"""Turn an explicit conversation request into a private review candidate."""

import re
from uuid import NAMESPACE_URL, uuid5

from fastapi import HTTPException
from pydantic import Field
from sqlalchemy import select

from app.identity.http import principal_for_digest

from .models import Experience
from .schemas import Content, Payload

REQUEST = re.compile(
    r"^\s*(?:请|麻烦)?\s*(?:你|帮我|替我|帮忙|我希望你|我想让你)?\s*"
    r"(?:(?:以后|今后|长期)\s*)?(?:记住|记下|牢记|保存为经验|存为经验|存到进化中心)"
    r"(?!了[吗么]|没[有]?|[吗么])|"
    r"^\s*(?:please\s+)?remember\s+(?:this\b|that\b|the\s+following\b|for\s+future\b)",
    re.IGNORECASE,
)
REFERENCE = re.compile(r"^(?:这(?:个|条|些|项)|以上|上面|前面|刚才|我说的|该规则|it\b|this\b)", re.IGNORECASE)
POLITE_REQUEST = re.compile(
    r"^\s*(?:请问[，,：:]?\s*)?(?:你)?\s*(?:能不能|能否|能|可不可以|可以)\s*"
    r"(?:帮我|替我)?\s*(?:以后|今后|长期)?\s*(?:记住|记下|牢记)\s*[：:，,]?\s*"
    r"(?P<rule>.+?)(?:可以吗|行吗|好吗|吗|么)?[?？。！!]?\s*$",
)
TRAILING_REQUEST = re.compile(
    r"(?:请|麻烦)?(?:你)?(?:可以|能不能|能否|能)?(?:帮我|替我)?(?:长期|以后|今后)?"
    r"(?:记住|记下来|记下|记一下|牢记|保存为经验|存到进化中心)"
    r"(?:它|这(?:条|个)(?:规则|偏好|经验)?)?(?:可以吗|行吗|好吗|吗|么)?",
)
POLITE_RULE = re.compile(r"^(?:我(?:喜欢|不喜欢|偏好|习惯|希望|讨厌|不吃|不喝)|(?:以后|今后|每次|永远|始终))")
SENSITIVE_RULE = re.compile(
    r"(?i)(?:密码|口令|验证码|访问令牌|api[_ -]?key|password|access[_ -]?token)\s*(?:是|为|[:：=])\s*\S"
)
BEFORE_RULE = re.compile(r"^(?:以下|下面|这条|这个)?\s*(?:规则|偏好|要求|经验)?\s*[:：，,、\n]+\s*")
ENGLISH_PREFIX = re.compile(r"^(?:rule\s*)?[:：]\s*", re.IGNORECASE)
ALWAYS = re.compile(r"始终|每次|每轮|永远|任何时候|所有回复|一直|\balways\b|\bevery (?:reply|time|turn)\b", re.IGNORECASE)


class RuleInput(Payload):
    title: str = Field(min_length=1, max_length=128)
    trigger: str = Field(min_length=1, max_length=320)
    guidance: str = Field(min_length=1, max_length=2000)


TOOL_NAME = "submit_memory_rule"
TOOL = {
    "type": "function",
    "function": {
        "name": TOOL_NAME,
        "description": (
            "仅在当前用户明确要求记住规则或偏好时使用。根据本轮或前文用户明示的规则，"
            "提交当前用户在此智能体下的个人候选经验。只有明确要求每次都适用时，trigger 填「始终适用」。"
            "规则指代不清时先请用户补充。请勿提交口令或凭据。"
        ),
        "parameters": RuleInput.model_json_schema(),
    },
}


def request_content(text):
    match = REQUEST.match(text)
    if match:
        return text[match.end():].strip()
    match = POLITE_REQUEST.match(text)
    if match:
        rule = match["rule"].strip()
        if POLITE_RULE.match(rule) or REFERENCE.match(rule):
            return rule
    sentence = text.rstrip().rstrip("?？。！!").rstrip()
    boundary = max(sentence.rfind(mark) for mark in "，,。；;\n")
    if boundary > 0 and TRAILING_REQUEST.fullmatch("".join(sentence[boundary + 1:].split())):
        return sentence[:boundary].strip()
    return None


def requests_rule(text):
    content = request_content(text)
    return content is not None and not SENSITIVE_RULE.search(content)


def inline_rule(text):
    remainder = request_content(text)
    if remainder is None or SENSITIVE_RULE.search(remainder):
        return None
    prefix = BEFORE_RULE.match(remainder) or ENGLISH_PREFIX.match(remainder)
    if prefix:
        remainder = remainder[prefix.end():].strip()
    rule = remainder.strip()
    if (len(rule) < 4 or len(rule) > 2000 or rule.endswith(("?", "？"))
            or REFERENCE.match(rule) or rule.rstrip("。！!") in {"一条规则", "一个规则", "一条经验"}):
        return None
    return RuleInput(title=" ".join(rule.split())[:128],
                     trigger="始终适用" if ALWAYS.search(rule) else "执行与这条规则相关的任务时",
                     guidance=rule)


def submit_rule(database, digest, session_id, turn_id, rule):
    from app.chat import ChatTurn, get_agent, owned_session
    from app.platform_domain import agent_memory_source_enabled
    from .service import candidate

    with database.session() as db, db.begin():
        actor = principal_for_digest(db, digest)
        if not all(actor.allows(key) for key in ("agents.read", "agents.write")):
            raise HTTPException(403, "当前账号没有提交个人经验的权限")
        session = owned_session(db, actor, session_id)
        agent = get_agent(db, actor, session.agent_id)
        if not agent_memory_source_enabled(db, agent, "explicit"):
            raise HTTPException(409, "主动记忆来源或智能体长期记忆未启用")
        turn = db.scalar(select(ChatTurn).where(ChatTurn.id == turn_id, ChatTurn.conversation_id == session_id)
                         .with_for_update())
        if turn is None or turn.stop_requested or turn.status != "running" or not requests_rule(turn.text):
            raise HTTPException(409, "当前会话没有可提交的记忆请求")
        id_ = uuid5(NAMESPACE_URL, f"evolution-chat:{session_id}:{turn.retry_of or turn.id}").hex
        item = db.get(Experience, id_)
        if item is None:
            if any(SENSITIVE_RULE.search(value) for value in rule.model_dump().values()):
                raise HTTPException(422, "长期记忆不能保存口令或访问凭据")
            content = Content(**rule.model_dump()).model_dump()
            item = candidate(db, actor, agent, None, content, {
                "kind": "correction", "name": "对话记忆请求", "session_id": session_id, "turn_id": turn.id,
            }, id_=id_)
        return {"id": item.id, "name": item.draft["title"] if item.draft else rule.title,
                "status": item.status, "scope": "private"}
