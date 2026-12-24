"""Capture feedback for one completed answer and queue personal learning."""

from typing import Literal
from uuid import uuid4

from fastapi import HTTPException
from pydantic import Field
from sqlalchemy import select

from app.chat_tool_markup import strip_tool_markup

from .models import LearningJob
from .schemas import Payload


class FeedbackInput(Payload):
    rating: Literal["good", "bad"]
    reason: str = Field(min_length=1, max_length=1500)


LABELS = {"good": "好的回答", "bad": "坏的回答"}


def feedback_source(session_id, turn_id, feedback):
    return {"kind": "feedback", "name": "对话反馈 · " + LABELS[feedback.rating],
            "session_id": session_id, "turn_id": turn_id,
            "rating": feedback.rating, "reason": feedback.reason}


def feedback_material(db, actor, source, *, include_text=False):
    from app.chat import ChatSession, ChatTurn

    columns = (ChatTurn.text, ChatTurn.answer) if include_text else (ChatTurn.id,)
    result = db.execute(select(*columns).join(ChatSession, ChatSession.id == ChatTurn.conversation_id).where(
        ChatSession.id == source["session_id"], ChatSession.tenant_id == actor.tenant_id,
        ChatSession.owner_id == actor.user_id, ChatTurn.id == source["turn_id"],
    )).one_or_none()
    if result is None:
        raise HTTPException(404, "原回答已不可用")
    if not include_text:
        return None
    question, answer = result
    return {"feedback": {"评价": LABELS[source["rating"]], "反馈原因": source["reason"],
                         "用户问题": question[:2500], "智能体回答": strip_tool_markup(answer)[:7500]}}


def queue_feedback(db, actor, session_id, turn_id, payload):
    from app.chat import ChatTurn, get_agent, owned_session
    from app.platform_domain import agent_memory_source_enabled

    session = owned_session(db, actor, session_id, lock=True)
    turn = db.scalar(select(ChatTurn).where(ChatTurn.id == turn_id,
                                            ChatTurn.conversation_id == session.id).with_for_update())
    if not turn:
        raise HTTPException(404, "会话消息不存在")
    if turn.status != "completed" or not strip_tool_markup(turn.answer).strip():
        raise HTTPException(409, "回复完成后才能提交反馈")
    source = feedback_source(session.id, turn.id, payload)
    if turn.feedback:
        job_id = turn.feedback.get("job_id")
        task = db.get(LearningJob, job_id) if job_id else None
        if (task and task.source == source) or (not job_id and turn.feedback.get("rating") == payload.rating
                                                and turn.feedback.get("reason") == payload.reason):
            return turn.feedback
        raise HTTPException(409, "此回答已有反馈")
    agent = get_agent(db, actor, session.agent_id)
    if agent_memory_source_enabled(db, agent, "feedback"):
        task = LearningJob(id=uuid4().hex, tenant_id=actor.tenant_id, owner_id=actor.user_id, agent_id=agent.id,
                           request_key="chat-feedback:" + turn.id, source=source)
        db.add(task)
        turn.feedback = {"rating": payload.rating, "job_id": task.id}
    else:
        turn.feedback = {"rating": payload.rating, "reason": payload.reason, "job_id": None}
    return turn.feedback
