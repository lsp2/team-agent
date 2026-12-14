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
    r"(?:(?:以后|今后)\s*)?(?:记住|记下|牢记|保存为经验|存为经验|存到进化中心)"
    r"(?!了[吗么]|没[有]?|[吗么])|"
    r"^\s*(?:please\s+)?remember\s+(?:this\b|that\b|the\s+following\b|for\s+future\b)",
    re.IGNORECASE,
)
REFERENCE = re.compile(r"^(?:这(?:个|条|些|项)|以上|上面|前面|刚才|我说的|该规则|it\b|this\b)", re.IGNORECASE)
BEFORE_RULE = re.compile(r"^(?:以下|下面|这条|这个)?\s*(?:规则|偏好|要求|经验)?\s*[:：\n]\s*")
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


def requests_rule(text):
    return REQUEST.match(text) is not None


def inline_rule(text):
    match = REQUEST.match(text)
    if not match:
        return None
    remainder = text[match.end():].strip(" \t")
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
    from app.platform_domain import agent_memory_enabled
    from .service import candidate

    with database.session() as db, db.begin():
        actor = principal_for_digest(db, digest)
        if not all(actor.allows(key) for key in ("agents.read", "agents.write")):
            raise HTTPException(403, "当前账号没有提交个人经验的权限")
        session = owned_session(db, actor, session_id)
        agent = get_agent(db, actor, session.agent_id)
        if not agent_memory_enabled(db, agent):
            raise HTTPException(409, "当前智能体的长期记忆未启用")
        turn = db.scalar(select(ChatTurn).where(ChatTurn.id == turn_id, ChatTurn.conversation_id == session_id)
                         .with_for_update())
        if turn is None or turn.stop_requested or turn.status != "running" or not requests_rule(turn.text):
            raise HTTPException(409, "当前会话没有可提交的记忆请求")
        id_ = uuid5(NAMESPACE_URL, f"evolution-chat:{session_id}:{turn.retry_of or turn.id}").hex
        item = db.get(Experience, id_)
        if item is None:
            content = Content(**rule.model_dump()).model_dump()
            item = candidate(db, actor, agent, None, content, {
                "kind": "correction", "name": "对话记忆请求", "session_id": session_id, "turn_id": turn.id,
            }, id_=id_)
        return {"id": item.id, "name": item.draft["title"] if item.draft else rule.title,
                "status": item.status, "scope": "private"}
