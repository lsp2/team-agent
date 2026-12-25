"""Execute group tasks using the shared dialogue worker pool."""
import asyncio
import json
import logging
from time import monotonic
from contextlib import aclosing
from contextvars import ContextVar
from datetime import timedelta
from pathlib import PurePath
from types import SimpleNamespace
from uuid import uuid4, UUID

import anyio
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import exists, func, select, update
from sqlalchemy.orm import aliased

from app.agents_domain.models import AgentRecord, now
from app.identity.http import principal_for_account
from app.platform_domain import context_defaults, resolve_agent_model_for_state, agent_memory_source_enabled
from app.skills_domain.models import SkillRecord
from app.skills_domain.package import package_manifest
from app.skills_domain.builtins import connector_skill_id
from app.skills_domain.execution import prepare_skill_operation, execute_script, RUN_SKILL_NAME, sandbox_configured, script_io_slots
from app.chat_runtime import run_agent, system_prompt, MAX_ANSWER
from app.chat import authorized_knowledge
from app.chat_files import CONTENT_TYPES, connector_archive, file_content, publish_generated_file, validated_file_view
from app.office_tools import OFFICE_FORMATS, execute_office_tool
from app.office_writes import OFFICE_WRITE_INPUTS, build_office_file
from app.personal_files.entries import Entry, create_entry, list_entries, lock_tree, visible, source_folder, name_key, origin_entry
from app.personal_files.tools import FILE_TOOL_SPECS, ListFiles, ReadFile, DownloadFiles, OperateFiles, file_tool_operation
from app.chat_attachments import read_attachment_bytes, decode_text
from app.uploads.service import PERSONAL_UPLOAD_PREFIX
from app.model_usage import ModelUsageMeter
from app.browser_extension.jobs import execute_browser
from app.data_extension.jobs import configured_data_tools, PrivateDataCatalog, DataTool, call_data_tool
from app.local_file_extension.jobs import TOOLS as LOCAL_FILE_TOOLS, LocalFileTool, call_local_file_tool
from app.custom_connectors import configured_tools as custom_tools, CustomTool, call_tool as call_custom_tool
from app.local_connectors import configured_connectors, discover_mcp_tools, call_mcp_tool
from app.evolution.service import recall
from app.evolution.group_learning import queue_group_learning, submit_group_experience, group_memory_source
from app.evolution.schemas import Content
from .group_planning import advance, connection_inputs, execute_plan, execution_context, collaboration_rows
from .group_agents import QUESTION_WAIT, ACTIVE_STATES, lock_task_tree, notify_question
from .group_agents import GroupTask, agents_query, skills_query, group, group_scope, library_options, file_for_entry, skill_view
from .membership import group_cutoffs, utc
from .events import publish
from .models import Message, ShareSnapshot, TaskMessage
from .group_context import prepare_dialog
from .shares import copy_object, snapshot_skill

logger = logging.getLogger(__name__)
LEASE = 30
TERMINAL_TASKS = ("completed", "failed", "stopped")


class GroupAwaitReply(BaseException):
    """Unwind the current model invocation without failing the persisted task."""


def suspend_question(database, task_id, questions):
    with database.session() as db, db.begin():
        db.get(GroupTask, task_id, with_for_update=True)
        task, _ = live(db, task_id)
        lines = []
        for index, question in enumerate(questions, 1):
            lines.append(f"{index}. {question.prompt}" if len(questions) > 1 else question.prompt)
            lines.extend(f"  {i}. {option}" for i, option in enumerate(question.options, 1))
            if question.multiple:
                lines.append("可多选。")
            if question.allow_text:
                lines.append("也可以直接填写你的答案。")
        text = "\n".join(lines)
        message = bot_message(db, task, f"@{task.initiator_name} {text}", kind="question")
        task.run_input = {**(task.run_input or {}), "question": text, "question_message_id": message.id}
        task.status, task.lease_until = "awaiting_reply", now() + QUESTION_WAIT
        task.trace = [{**item, "status": "completed", "detail": "已向发起者发送问题"}
                      if item.get("name") == "ask_user" and item.get("status") in ("running", "pending") else item
                      for item in task.trace or []]


def resume_parent_locked(db, parent, child):
    if parent.status != "waiting_child" or (parent.run_input or {}).get("waiting_child") != child.id or child.status not in TERMINAL_TASKS:
        return
    inputs = dict(parent.run_input or {})
    inputs.pop("waiting_child", None)
    inputs["child_results"] = [*inputs.get("child_results", []), {
        "agent": child.agent_name, "instruction": child.instruction, "status": child.status,
        "answer": child.answer, "error": child.error, "files": child.artifact_ids or []}]
    parent.run_input = inputs
    parent.trace = [{**item, "status": "completed" if child.status == "completed" else "failed", "detail": child.answer[:500] or child.error}
                    if item.get("name") == "delegate_group_agent" and item.get("status") == "running" else item
                    for item in parent.trace or []]
    parent.status, parent.lease_until = "queued", None


def link_legacy_question(db, task):
    """Only link an unambiguous bot prompt generated by the previous worker."""
    inputs = task.run_input or {}
    if not inputs.get("question") or inputs.get("question_message_id"):
        return
    old_text = inputs["question"] + "\n\n请再次 @" + task.agent_name + " 回复。"
    matches = db.scalars(select(Message.id).where(
        Message.tenant_id == task.tenant_id, Message.conversation_id == "group:" + task.group_id,
        Message.sender_is_agent.is_(True), Message.sender_id == task.agent_id,
        Message.id > task.message_id, Message.created_at >= (task.started_at or task.created_at),
        Message.text == old_text).limit(2)).all()
    if len(matches) == 1:
        task.run_input = {**inputs, "question_message_id": matches[0]}


def recover_waiting(database):
    with database.session() as db, db.begin():
        # Include pre-upgrade timeouts whose parents were never released.
        expired = select(GroupTask.root_id).where(
            ((GroupTask.status == "awaiting_reply") & (GroupTask.lease_until < now())) |
            ((GroupTask.status == "timed_out") & GroupTask.finished_at.is_(None)))
        roots = db.scalars(select(GroupTask.id).where(GroupTask.parent_id.is_(None),
            GroupTask.id.in_(expired), GroupTask.status.in_((*ACTIVE_STATES, "timed_out")))
            .order_by(GroupTask.id).limit(32).with_for_update(skip_locked=True)).all()
        for root_id in roots:
            tree = lock_task_tree(db, root_id)
            # Never replay a running sibling. Wait for it to reach a durable boundary.
            if any(row.status == "running" for row in tree):
                continue
            stamp = now()
            if not any((row.status == "awaiting_reply" and row.lease_until and utc(row.lease_until) < stamp) or
                       (row.status == "timed_out" and not row.finished_at) for row in tree):
                continue
            for row in tree:
                if row.status not in (*ACTIVE_STATES, "timed_out"):
                    continue
                link_legacy_question(db, row)
                previous = "awaiting_reply" if row.status == "timed_out" else row.status
                row.run_input = {**row.run_input, "paused_status": previous}
                row.status, row.finished_at, row.lease_until = "timed_out", stamp, None
                row.error = "等待发起者答复超时" if row.run_input.get("question") else "协作任务等待答复超时"
                notify_question(db, row)
        child_row = aliased(GroupTask)
        parents = db.scalars(select(GroupTask).where(
            GroupTask.status == "waiting_child",
            # Do not let indefinitely parked children block recovery of later parents.
            exists(select(child_row.id).where(
                child_row.parent_id == GroupTask.id, child_row.status.in_(TERMINAL_TASKS),
                child_row.id == GroupTask.run_input["waiting_child"].as_string(),
            )),
        ).order_by(GroupTask.created_at).limit(32).with_for_update(skip_locked=True))
        for parent in parents:
            child = db.get(GroupTask, (parent.run_input or {}).get("waiting_child"))
            if child:
                resume_parent_locked(db, parent, child)


# Scoped to the current coroutine and its AnyIO threads, including heartbeat and finalization.
_execution = ContextVar("group_execution", default=None)


def stale(task):
    expected = _execution.get()
    return (expected is not None and expected[0] == task.id
            and expected[1] != (task.run_input or {}).get("execution_version"))


def live(db, task_id):
    row = db.get(GroupTask, task_id)
    if not row or stale(row) or row.status != "running" or not row.lease_until or utc(row.lease_until) <= now():
        raise HTTPException(409, "群任务已经结束")
    actor = principal_for_account(db, row.tenant_id, row.initiator)
    group(db, actor, row.group_id)
    message = db.get(Message, row.message_id)
    if message is None or utc(message.created_at) < group_cutoffs(db, actor, [row.group_id])[row.group_id]:
        raise HTTPException(403, "群任务所属成员资格已失效")
    agent = db.scalar(agents_query(row.tenant_id, row.group_id).where(AgentRecord.id == row.agent_id))
    if not agent:
        raise HTTPException(409, "群智能体不存在")
    return row, agent


_next_plan_recovery = 0.0


def claim(database, admission=None):
    global _next_plan_recovery
    other = aliased(GroupTask)
    with database.session() as db, db.begin():
        expired = db.scalars(update(GroupTask).where(GroupTask.status == "running", GroupTask.lease_until < now())
                   .values(status="failed", error="执行进程已断开", finished_at=now()).returning(GroupTask.root_id)).all()
    if expired:
        recover_waiting(database)
        for root_id in set(expired):
            advance(database, root_id)
    if monotonic() >= _next_plan_recovery:
        _next_plan_recovery = monotonic() + 2
        recover_waiting(database)
        advance(database)
    with database.session() as db, db.begin():
        candidates = db.scalars(select(GroupTask).where(GroupTask.status == "queued",
            admission.eligible(GroupTask.tenant_id, GroupTask.initiator, GroupTask.group_id) if admission else True,
            ~exists(select(other.id).where(other.root_id == GroupTask.root_id, other.status == "awaiting_reply",
                                           other.lease_until < now())),
            ~exists(select(other.id).where(other.agent_id == GroupTask.agent_id, other.status == "running")))
            .order_by(GroupTask.created_at).limit(1).with_for_update(skip_locked=True)).all()
        for row in candidates:
            agent = db.scalar(select(AgentRecord).where(AgentRecord.id == row.agent_id).with_for_update(skip_locked=True))
            if agent is None:
                continue
            if db.scalar(select(GroupTask.id).where(GroupTask.agent_id == row.agent_id, GroupTask.status == "running").limit(1)):
                continue
            if admission and not admission.reserve(db, row.tenant_id, row.initiator, row.group_id):
                return None
            row.run_input = {**row.run_input, "execution_version": row.run_input.get("execution_version", 0) + 1}
            row.status, row.started_at, row.lease_until = "running", row.started_at or now(), now() + timedelta(seconds=LEASE)
            return row.id, row.tenant_id
    return None


def bot_message(db, task, text="", *, kind="event", **fields):
    message = Message(tenant_id=task.tenant_id, conversation_id="group:" + task.group_id,
                      sender_id=task.agent_id, sender_name=task.agent_name, sender_is_agent=True, client_id=str(uuid4()), text=text, **fields)
    db.add(message)
    db.flush()
    db.add(TaskMessage(message_id=message.id, task_id=task.id, kind=kind))
    publish(db, task.tenant_id, "message", conversation_id=message.conversation_id, message_id=message.id)
    return message


def announce_assignment(db, parent, child):
    if child.agent_id != parent.agent_id:
        bot_message(db, parent, f"@{child.agent_name} {child.instruction.strip()}")


def stage(database, task_id, text, message_ids=(), final=True):
    """Flush public prose only, updating the last chunk in place while it grows."""
    text = text.strip()
    if not text:
        return message_ids
    ids = list(message_ids)
    with database.session() as db, db.begin():
        db.get(GroupTask, task_id, with_for_update=True)
        task, _ = live(db, task_id)
        for index in range(max(0, len(ids) - 1), (len(text) + 11999) // 12000):
            chunk = text[index*12000:(index+1)*12000]
            if index == len(ids):
                ids.append(bot_message(db, task, chunk, kind="answer" if final else "stream").id)
            else:
                row = db.get(Message, ids[index])
                if not row or not row.sender_is_agent or row.sender_id != task.agent_id or (
                        row.tenant_id, row.conversation_id) != (task.tenant_id, "group:" + task.group_id):
                    raise HTTPException(409, "智能体消息已失效")
                row.text = chunk
                publish(db, task.tenant_id, "message" if final else "progress",
                        conversation_id=row.conversation_id, message_id=row.id)
        if final:
            db.execute(update(TaskMessage).where(TaskMessage.task_id == task_id,
                TaskMessage.message_id.in_(ids), TaskMessage.kind == "stream").values(kind="answer"))
            task.answer = (task.answer + "\n\n" + text).strip()[:MAX_ANSWER]
    return ids


def persist_trace(database, task_id, trace):
    with database.session() as db, db.begin():
        db.get(GroupTask, task_id, with_for_update=True)
        task, _ = live(db, task_id)
        task.trace = list(trace.values())[-150:]


def finish(database, task_id, status, error=None):
    root_id = None
    with database.session() as db, db.begin():
        task = db.scalar(select(GroupTask).where(GroupTask.id == task_id).with_for_update())
        if task and task.status == "running" and not stale(task):
            task.status, task.error, task.finished_at, task.lease_until = status, error, now(), None
            root_id = task.root_id if task.parent_id else None
            if status == "failed" and not task.answer:
                bot_message(db, task, "本次任务未完成，请在群任务中查看详情。")
            if status in ("completed", "failed") and (task.answer or task.trace):
                agent = db.get(AgentRecord, task.agent_id)
                if agent and agent.visibility == "group" and agent.owner_id == task.group_id:
                    queue_group_learning(db, task, agent)
    if root_id:
        recover_waiting(database)
        advance(database, root_id)


async def heartbeat(database, task_id, worker):
    while True:
        await asyncio.sleep(5)
        try:
            def renew():
                with database.session() as db, db.begin():
                    row, _ = live(db, task_id)
                    row.lease_until = now() + timedelta(seconds=LEASE)
            await anyio.to_thread.run_sync(renew)
        except HTTPException:
            worker.cancel()
            return


def prepare(state, task_id):
    with state.db.session() as db, db.begin():
        task, agent = live(db, task_id)
        service, model = resolve_agent_model_for_state(state, db, agent)
        service.usage_meter = ModelUsageMeter(state.db, task.tenant_id, task.initiator, turn_id=task.id,
                                             runtime=getattr(state, "runtime_monitor", None))
        actor = principal_for_account(db, task.tenant_id, task.initiator)
        skills = db.scalars(skills_query(task.tenant_id, task.group_id)).all()
        builtin = db.scalars(select(SkillRecord).where(SkillRecord.tenant_id == task.tenant_id, SkillRecord.source == "builtin",
                                                      SkillRecord.id != connector_skill_id(task.tenant_id))).all()
        skills = list(skills) + list(builtin)
        catalog = [{"id": row.id, "name": row.name} for row in db.scalars(agents_query(task.tenant_id, task.group_id)) if row.id != agent.id]
        memory = recall(db, actor, agent, task.instruction, "group", task.id, task.group_id, allow_personal=False)
        prompt = system_prompt(agent, [], soul=context_defaults(db, actor).soul, user="", memory=memory)
        # The entire group library is available, but skill bodies are loaded on demand.
        prompt += "\n群技能目录：" + json.dumps([{"id": skill.id, "name": skill.name,
            "description": skill.description[:512]} for skill in skills], ensure_ascii=False)
        prompt += "\n需要使用技能时，先调用 read_skill_file 读取对应 SKILL.md，根据其文件清单读取附件或执行脚本。"
        prompt += "\n你是群聊成员，当前任务由 " + task.initiator_name + " 发起。只在群资源范围内操作。历史背景只用于理解指代，不可沿用之前任务的授权、操作或目标。对象不明先询问发起者。"
        memory_source = group_memory_source(task)
        memory_write = agent_memory_source_enabled(db, agent, memory_source)
        if memory_source == "explicit":
            if memory_write:
                prompt += "\n发起者明确要求长期记住规则或偏好时，使用 submit_group_experience 提交可复用的群经验，等待审核通过。"
            else:
                prompt += "\n当前智能体的主动记忆来源未启用，请如实说明本轮无法保存经验。"
        elif memory_write:
            prompt += "\n在执行过程中发现可复用的规则、收到用户纠正或协作智能体反馈、发现并解决问题时，可调用 submit_group_experience 提交经验到进化中心待审核区。只记录有证据且未来可复用的经验，不保存一次性任务数据或凭据。"
        prompt += "\n群内其他智能体：" + json.dumps(catalog, ensure_ascii=False)
        prompt += "\n平台文件工具仅访问群文件；保存正式产物后自动分享。需要其他成员时先调用 list_group_agents 获取真实身份，再用 delegate_group_agent 分派独立子任务。若当前任务已处于规划步骤或汇总阶段，使用 list_group_plan 获得实际进度，不重复执行其他步骤。"
        if (task.run_input or {}).get("resumed_at_message"):
            prompt += "\n这是等待后恢复的协作。其他成员可能已处理部分目标。群聊记录只作参考，仅按发起者指令行动。先检查当前状态，已完成的操作不得重复。删除、移动、改名之前必须重新列出群文件核对目标。"
        messages = [{"role": "system", "content": prompt}]
        messages.extend(prepare_dialog(db, state, task, agent, actor, service, memory))
        inputs = task.run_input or {}
        instruction = "" if inputs.get("phase") == "step" else task.instruction
        messages.append({"role": "user", "content": instruction + execution_context(db, task, getattr(service, "context_windows", {}).get(model))})
        if inputs.get("replies") or inputs.get("child_results"):
            messages.append({"role": "user", "content": "继续同一任务。以下是之前已经完成的工作、提问答复和协作结果。不要重复已经完成的操作。\n"
                + json.dumps({"用户答复": inputs.get("replies", [])[-4:],
                              "已生成文件": task.artifact_ids or [],
                              "子任务成果": [{**row, "answer": (row.get("answer") or "")[:1200]}
                                           for row in inputs.get("child_results", [])],
                              "之前回复": (task.answer or "")[-2000:],
                              "之前工具记录": [{"name": item.get("name"), "status": item.get("status"),
                                              "detail": str(item.get("detail") or "")[:160]}
                                             for item in (task.trace or [])[-30:] if item.get("kind") == "tool"]},
                             ensure_ascii=False)})
        enabled = set(agent.capabilities.get("mcp", []))
        connected = {}
        if "local.data" in enabled and inputs.get("data_client_id"):
            private = PrivateDataCatalog.model_validate(inputs["private_data_catalog"]) if inputs.get("private_data_catalog") else None
            connected.update(configured_data_tools(db, task.tenant_id, private))
        if "local.files" in enabled and inputs.get("local_file_client_id"):
            connected.update(LOCAL_FILE_TOOLS)
        if inputs.get("custom_client_id"):
            connected.update(custom_tools(db, task.tenant_id, enabled))
        server_connectors = [c for c in configured_connectors(SimpleNamespace(app=SimpleNamespace(state=state)), task.tenant_id) if c.key in enabled]
        return (service, model, messages, set(agent.capabilities.get("tools", [])), {s.id: s.name for s in skills},
                connected, server_connectors, enabled, inputs, task.authorization_digest, task.group_id, memory_write)


def task_file(database, store, task_id, name, content_type, data, required_tool):
    def authorize(db):
        task, agent = live(db, task_id)
        if required_tool not in agent.capabilities.get("tools", []):
            raise HTTPException(403, "群文件能力已停用")
        return group_scope(task.tenant_id, task.group_id), task

    def on_publish(db, scope, task, upload, entry):
        lock_tree(db, scope)
        folder = source_folder(db, scope, "group-task:" + task.id, task.agent_name, task.created_at, restore=True)
        item = db.scalar(select(Entry).where(*visible(scope), Entry.parent_id == folder.id,
                                             Entry.name_key == name_key(name), Entry.upload_id.is_not(None)))
        if item is None:
            item = create_entry(db, scope, folder.id, name, upload_id=upload.id, unique=True)
        else:
            item.upload_id = upload.id
            item.updated_at = now()
        upload.name = entry["name"] = item.name
        task.artifact_ids = list(dict.fromkeys([*(task.artifact_ids or []), item.id]))

    return publish_generated_file(database, store, authorize, PERSONAL_UPLOAD_PREFIX + "group/" + task_id + "/",
                                  task_id, name, content_type, data, on_publish)


def publish_artifacts(database, store, task_id):
    with database.session() as db:
        task, _ = live(db, task_id)
        ids = list(task.artifact_ids or [])
    for id_ in ids:
        with database.session() as db:
            task, _ = live(db, task_id)
            scope = group_scope(task.tenant_id, task.group_id)
            try:
                file = file_for_entry(db, scope, id_)
            except HTTPException:
                continue
        key = "message-shares/" + uuid4().hex
        try:
            copy_object(store, file["key"], key)
            with database.session() as db, db.begin():
                task, _ = live(db, task_id)
                current = file_for_entry(db, group_scope(task.tenant_id, task.group_id), id_)
                if current["key"] != file["key"]:
                    raise HTTPException(409, "群文件已更新")
                message = bot_message(db, task, share_kind="file", share_name=file["name"], share_size=file["size"],
                                      share_content_type=file["content_type"])
                db.add(ShareSnapshot(message_id=message.id, data={"key": key, "name": file["name"],
                    "size": file["size"], "content_type": file["content_type"]}))
        except Exception:
            try:
                store._client.remove_object(store.bucket, key)
            except Exception:
                pass
            raise


def tool(name, description, properties, required):
    return SimpleNamespace(connector=SimpleNamespace(name=name), definition={"type": "function", "function": {
        "name": name, "description": description, "parameters": {"type": "object", "properties": properties,
                                                                 "required": required, "additionalProperties": False}}})


def child_task(database, parent_id, agent_id, instruction):
    with database.session() as db, db.begin():
        root_id = db.scalar(select(GroupTask.root_id).where(GroupTask.id == parent_id))
        db.scalar(select(GroupTask.id).where(GroupTask.id == root_id).with_for_update())
        db.scalar(select(GroupTask.id).where(GroupTask.id == parent_id).with_for_update())
        parent, agent = live(db, parent_id)
        if "agents.delegate" not in agent.capabilities.get("tools", []):
            raise HTTPException(403, "子智能体能力已停用")
        ancestors = {parent.agent_id}
        ancestor = parent
        depth = 0
        while ancestor.parent_id:
            ancestor = db.get(GroupTask, ancestor.parent_id)
            if ancestor is None:
                raise HTTPException(409, "父任务已不存在")
            ancestors.add(ancestor.agent_id)
            depth += 1
        if depth >= 3:
            raise HTTPException(422, "已达到委派深度上限")
        if len(instruction) > 12000 or not instruction.strip():
            raise HTTPException(422, "子任务指令无效")
        target = db.scalar(agents_query(parent.tenant_id, parent.group_id).where(AgentRecord.id == agent_id).with_for_update())
        if not target or target.id in ancestors:
            raise HTTPException(422, "请选择同群其他智能体")
        root = db.get(GroupTask, parent.root_id, with_for_update=True)
        selected = (root.run_input or {}).get("selected_agents", []) if root else []
        if root and (root.run_input or {}).get("plan") and target.id not in selected:
            raise HTTPException(403, "目标智能体不在此次协作候选中")
        if db.scalar(select(func.count()).select_from(GroupTask).where(GroupTask.root_id == parent.root_id)) >= 32:
            raise HTTPException(429, "已达到子任务数量上限")
        id_ = uuid4().hex
        child = GroupTask(id=id_, root_id=parent.root_id, parent_id=parent.id, group_id=parent.group_id,
            tenant_id=parent.tenant_id, agent_id=target.id, agent_name=target.name, initiator=parent.initiator,
            initiator_name=parent.initiator_name, message_id=parent.message_id, instruction=instruction,
            status="queued",
            run_input={**connection_inputs(parent.run_input), "phase": "delegate",
                **({"resumed_at_message": parent.run_input["resumed_at_message"]} if parent.run_input.get("resumed_at_message") else {}), "selected_agents": (parent.run_input or {}).get("selected_agents", [])}, authorization_digest=parent.authorization_digest)
        parent.status, parent.lease_until = "waiting_child", None
        parent.run_input = {**(parent.run_input or {}), "waiting_child": child.id}
        db.add(child)
        announce_assignment(db, parent, child)
        return id_


async def execute(state, task_id):
    with state.db.session() as db:
        task = db.get(GroupTask, task_id)
        if not task or task.status != "running":
            return
        token = _execution.set((task_id, (task.run_input or {}).get("execution_version")))
        planning = (task.run_input or {}).get("phase") == "planning"
        trace = {item["id"]: item for item in (task.trace or [])}
    try:
        await _execute(state, task_id, planning, trace)
    finally:
        _execution.reset(token)


async def _execute(state, task_id, planning, trace):
    database, store = state.db, state.store
    worker = asyncio.current_task()
    monitor = asyncio.create_task(heartbeat(database, task_id, worker))
    pending = ""
    message_ids, next_flush = [], 0.0
    status, error = "failed", None
    suspended = False
    trace_prefix = uuid4().hex[:8] + "-" if trace else ""
    try:
        if planning:
            await execute_plan(state, task_id)
            return
        (service, model, messages, tools, skills, connected, server_connectors, enabled,
         inputs, digest, group_id, memory_write) = await anyio.to_thread.run_sync(prepare, state, task_id)

        def with_group_file(fn):
            with database.session() as db, db.begin():
                task, agent = live(db, task_id)
                scope = group_scope(task.tenant_id, task.group_id)
                return fn(db, scope, task, agent)

        async def guarded(fn, *args):
            try:
                return await anyio.to_thread.run_sync(fn, *args)
            except (HTTPException, ValidationError) as exc:
                return {"error": str(exc.detail) if isinstance(exc, HTTPException) else "工具参数无效"}

        inspected = {}

        async def files_tool(name, raw):
            def operation(db, scope, task, agent):
                if "platform.files" not in agent.capabilities.get("tools", []) and not (name in ("list_personal_files", "read_personal_file") and "office.read" in agent.capabilities.get("tools", [])):
                    raise HTTPException(403, "群文件工具已停用")
                args = FILE_TOOL_SPECS[name][0].model_validate_json(raw)
                if isinstance(args, ListFiles):
                    folder = origin_entry(db, scope, "group-task:" + task.id) if args.workspace and not args.parent_id else None
                    page = list_entries(db, scope, args.parent_id or (folder.id if folder and folder.deleted_at is None else ""), query=args.q, sort=args.sort, reverse=args.reverse, offset=args.offset)
                    if inputs.get("resumed_at_message"):
                        inspected.update({item["id"]: item["updated_at"] for item in page["items"]})
                    return page
                if isinstance(args, OperateFiles):
                    if inputs.get("resumed_at_message") and args.action in ("rename", "move", "delete"):
                        from app.personal_files.entries import get_entry, entry_view
                        lock_tree(db, scope)
                        for target in ([args.entry_id] if args.action == "rename" else args.ids):
                            if target not in inspected or inspected[target] != entry_view(get_entry(db, scope, target))["updated_at"]:
                                raise HTTPException(409, "请重新列出群文件核对目标，已完成的操作无需重复")
                    parent = args.parent_id or ""
                    if args.workspace and not args.parent_id and args.action in ("mkdir", "move"):
                        parent = source_folder(db, scope, "group-task:" + task.id, task.agent_name, task.created_at, restore=True).id
                    result = file_tool_operation(db, scope, args, parent)
                    if "name" in result:
                        result["name"] = result["name"].replace("个人网盘", "群文件")
                    return result
                if isinstance(args, ReadFile):
                    return file_for_entry(db, scope, args.entry_id)
                if isinstance(args, DownloadFiles):
                    items = []
                    for id_ in args.ids:
                        file = file_for_entry(db, scope, id_)
                        items.append({"name": file["name"], "download_url": f"/api/v1/messenger/groups/{task.group_id}/files/{id_}/download"})
                    return {"files": items}
                return {"error": "群文件操作不可用"}
            result = await guarded(with_group_file, operation)
            if name == "read_personal_file" and "key" in result:
                key = result.pop("key")
                if PurePath(result["name"]).suffix.lower() in OFFICE_FORMATS:
                    result["office_attachment_id"] = result["id"]
                else:
                    try:
                        result["text"] = decode_text(read_attachment_bytes(store, key, min(result["size"], 12000)) if result["size"] else b"", truncated=result["size"] > 12000, tabular=PurePath(result["name"]).suffix.lower() in (".csv", ".tsv"))[:6000]
                    except (ValueError, UnicodeError, HTTPException):
                        result["note"] = "文件正文无法解析"
            return result

        async def save_file(args):
            def save():
                if args.source_file_id is not None:
                    raise HTTPException(422, "请使用群文件管理工具复制文件")
                if args.entries:
                    data, mime = connector_archive(args.entries), "application/zip"
                else:
                    mime = CONTENT_TYPES[PurePath(args.name).suffix.lower()]
                    data = file_content(database, store, None, "", args, mime)
                if args.validate_only:
                    return validated_file_view(args.name, mime, data)
                return task_file(database, store, task_id, args.name, mime, data, "platform.files")
            return await guarded(save)

        async def knowledge(query=None, library_id=None):
            def lookup(db, scope, task, agent):
                def authorize():
                    _, a = live(db, task_id)
                    if "knowledge.search" not in a.capabilities.get("tools", []):
                        raise HTTPException(403, "知识库工具已停用")
                    allowed = set(a.capabilities.get("knowledge_bases", []))
                    return [lib for lib in library_options(db, a) if lib["id"] in allowed and (not library_id or lib["id"] == library_id)]
                return authorized_knowledge(db, authorize, query)
            return await guarded(with_group_file, lookup)

        async def skill_op(name, args):
            def prepare_skill(db, scope, task, agent):
                current = db.get(SkillRecord, args.skill_id)
                if not current or current.tenant_id != scope.tenant_id or not (
                    current.source == "builtin" and args.skill_id != connector_skill_id(scope.tenant_id) or
                    current.visibility == "group" and current.owner_id == task.group_id
                ):
                    raise HTTPException(403, "技能不可用")
                result = prepare_skill_operation(db, current, name, args, agent.capabilities.get("tools", []))
                if name != RUN_SKILL_NAME and args.path == "SKILL.md":
                    result["files"] = package_manifest(db, current)
                return result
            if name == RUN_SKILL_NAME:
                async with script_io_slots:
                    result = await guarded(with_group_file, prepare_skill)
                    return result if "error" in result else await execute_script(result)
            return await guarded(with_group_file, prepare_skill)

        def office_source(db, scope, agent, id_):
            if "office.read" not in agent.capabilities.get("tools", []):
                raise HTTPException(403, "Office 工具已停用")
            entry = db.scalar(select(Entry).where(*visible(scope), Entry.upload_id == UUID(str(id_))))
            if not entry:
                raise HTTPException(404, "群文件不存在")
            return file_for_entry(db, scope, entry.id)

        async def read_office(name, args):
            file = await guarded(with_group_file, lambda db, scope, task, agent: office_source(db, scope, agent, args.attachment_id))
            return file if "error" in file else await execute_office_tool(store, file, name, args.model_dump(exclude_none=True))

        async def write_office(name, args):
            def source(db, scope, task, agent):
                if "office.read" not in agent.capabilities.get("tools", []):
                    raise HTTPException(403, "Office 工具已停用")
                return office_source(db, scope, agent, args.source_file_id) if args.source_file_id else {}
            file = await guarded(with_group_file, source)
            if "error" in file:
                return file
            data = await build_office_file(store, file or None, args)
            mime = OFFICE_WRITE_INPUTS[name][1]
            if args.validate_only:
                return validated_file_view(args.name, mime, data)
            return await guarded(task_file, database, store, task_id, args.name, mime, data, "office.read")

        async def browser(command):
            return await execute_browser(database, digest, inputs.get("browser_client_id"), group_id, task_id, command)

        async def invoke(tool_, args):
            if isinstance(tool_, LocalFileTool):
                return await call_local_file_tool(database, digest, inputs.get("local_file_client_id"), group_id, task_id, tool_, args)
            if isinstance(tool_, DataTool):
                return await call_data_tool(database, digest, inputs.get("data_client_id"), group_id, task_id, tool_, args)
            if isinstance(tool_, CustomTool):
                return await call_custom_tool(database, digest, inputs.get("custom_client_id"), group_id, task_id, tool_, args)
            if getattr(tool_.connector, "key", None):
                def check(db, scope, task, agent):
                    if tool_.connector.key not in agent.capabilities.get("mcp", []):
                        raise HTTPException(403, "群智能体连接器已停用")
                    return True
                allowed = await guarded(with_group_file, check)
                if allowed is not True:
                    return allowed
                result = await call_mcp_tool(tool_, args)
                allowed = await guarded(with_group_file, check)
                return result if allowed is True else allowed
            name = tool_.definition["function"]["name"]
            if name == "list_group_agents":
                def catalog(db, scope, task, agent):
                    if "agents.delegate" not in agent.capabilities.get("tools", []):
                        raise HTTPException(403, "子智能体能力已停用")
                    agents = db.scalars(agents_query(task.tenant_id, task.group_id)).all()
                    active = set(db.scalars(select(GroupTask.agent_id).where(GroupTask.group_id == task.group_id,
                        GroupTask.status == "running", GroupTask.tenant_id == task.tenant_id)))
                    return {"agents": [{"id": item.id, "name": item.name, "description": item.description,
                        "status": "running" if item.id in active else "idle"} for item in agents if item.id != agent.id]}
                return await guarded(with_group_file, catalog)
            if name == "list_group_plan":
                def plan(db, scope, task, agent):
                    if "tasks.planning" not in agent.capabilities.get("tools", []):
                        raise HTTPException(403, "任务规划能力已停用")
                    return {"steps": collaboration_rows(db, task)}
                return await guarded(with_group_file, plan)
            if name == "delegate_group_agent":
                if not isinstance(args.get("agent_id"), str) or not isinstance(args.get("instruction"), str):
                    return {"error": "请选择智能体和任务内容"}
                child = await guarded(child_task, database, task_id, args["agent_id"], args["instruction"])
                if isinstance(child, dict):
                    return child
                # Commit child enqueue and parent suspension together. On resume the
                # model receives the result, not a replay of prior tool calls.
                nonlocal suspended
                suspended = True
                raise GroupAwaitReply()
            if tool_.definition["function"]["name"] == "submit_group_experience":
                def remember(db, scope, task, agent):
                    actor = principal_for_account(db, task.tenant_id, task.initiator)
                    row = submit_group_experience(db, actor, task, agent, args)
                    return {"id": row.id, "status": row.status}
                return await guarded(with_group_file, remember)
            def create_skill(db, scope, task, agent):
                if "skills.manage" not in agent.capabilities.get("tools", []):
                    raise HTTPException(403, "技能管理已停用")
                name, content = args.get("name"), args.get("content")
                if not isinstance(name, str) or not 0 < len(name.strip()) <= 128 or not isinstance(content, str) or not 0 < len(content) <= 32000:
                    raise HTTPException(422, "技能名称或正文无效")
                skill = SkillRecord(id=uuid4().hex, tenant_id=scope.tenant_id, owner_id=task.group_id, visibility="group",
                                    name=name.strip(), description=str(args.get("description", ""))[:512], content=content, source="tenant")
                db.add(skill)
                db.flush()
                msg = bot_message(db, task, share_kind="skill", share_name=skill.name, share_description=skill.description)
                snapshot = snapshot_skill(db, msg.id, skill)
                db.add(ShareSnapshot(message_id=msg.id, data={"skill_id": snapshot.id}))
                return skill_view(skill)
            return await guarded(with_group_file, create_skill)

        mcp = dict(connected)
        for connector in server_connectors:
            mcp.update(await discover_mcp_tools(connector))
        if "agents.delegate" in tools and inputs.get("phase") != "synthesis":
            mcp["list_group_agents"] = tool("list_group_agents", "List current group agents and whether they are busy.", {}, [])
            mcp["delegate_group_agent"] = tool("delegate_group_agent", "Delegate one independent task to another agent in this group and await its answer.",
                {"agent_id": {"type": "string"}, "instruction": {"type": "string"}}, ["agent_id", "instruction"])
        if "tasks.planning" in tools:
            mcp["list_group_plan"] = tool("list_group_plan", "Read the real collaborative task plan, dependency relationships, statuses and results.", {}, [])
        if memory_write:
            schema = Content.model_json_schema()
            mcp["submit_group_experience"] = tool("submit_group_experience", "Submit a reusable rule supported by user feedback, collaborator feedback or verified self-correction for human review.",
                schema["properties"], schema["required"])
        if "skills.manage" in tools:
            mcp["publish_group_skill"] = tool("publish_group_skill", "Create and share a complete SKILL.md in the group skill library.",
                {"name": {"type": "string"}, "description": {"type": "string"}, "content": {"type": "string"}}, ["name", "content"])
        async def ask_user(questions):
            nonlocal suspended
            monitor.cancel()
            await asyncio.gather(monitor, return_exceptions=True)
            await anyio.to_thread.run_sync(suspend_question, database, task_id, questions)
            suspended = True
            raise GroupAwaitReply()

        async with asyncio.timeout(240) as deadline, aclosing(run_agent(service, model, messages, [], False, difficulty="medium",
            remaining=lambda: deadline.when() - asyncio.get_running_loop().time(), ask_user=ask_user,
            personal_files=files_tool if "platform.files" in tools or "office.read" in tools else None, group_files=True,
            save_file=save_file if "platform.files" in tools else None,
            read_office=read_office if "office.read" in tools else None,
            write_office=write_office if "office.read" in tools else None,
            office_tools=tuple(f[0] for f in OFFICE_FORMATS.values()),
            knowledge=knowledge if "knowledge.search" in tools else None, skill_names=skills if "skills.manage" in tools else None,
            skill_operation=skill_op if skills else None, run_skill_enabled="terminal.access" in tools and sandbox_configured(),
            mcp_tools=mcp, invoke_mcp=invoke if mcp else None,
            browser=browser if "local.browser" in enabled and inputs.get("browser_client_id") and digest else None)) as updates:
            async for kind, value in updates:
                if kind == "delta":
                    pending += value
                    if len(pending) > MAX_ANSWER:
                        raise HTTPException(502, "答复超出长度限制")
                    if pending.strip() and monotonic() >= next_flush:
                        message_ids = await anyio.to_thread.run_sync(stage, database, task_id, pending, message_ids, False)
                        next_flush = monotonic() + 0.45
                elif kind == "trace":
                    if value.get("kind") == "tool" and value.get("status") == "running" and pending.strip():
                        await anyio.to_thread.run_sync(stage, database, task_id, pending, message_ids)
                        pending, message_ids, next_flush = "", [], 0.0
                    value = {**value, "id": trace_prefix + value["id"]}
                    trace[value["id"]] = value
                    await anyio.to_thread.run_sync(persist_trace, database, task_id, trace)
                elif kind == "failure":
                    raise HTTPException(502, str(value))
        if pending.strip():
            await anyio.to_thread.run_sync(stage, database, task_id, pending, message_ids)
        await anyio.to_thread.run_sync(publish_artifacts, database, store, task_id)
        status = "completed"
    except GroupAwaitReply:
        pass
    except asyncio.CancelledError:
        status = "stopped"
        raise
    except (HTTPException, TimeoutError) as exc:
        error = str(exc.detail) if isinstance(exc, HTTPException) else "群任务执行超时"
    except Exception:
        logger.exception("Group task failed: %s", task_id)
        error = "群任务执行失败"
    finally:
        monitor.cancel()
        await asyncio.gather(monitor, return_exceptions=True)
        if not planning and not suspended:
            await anyio.to_thread.run_sync(finish, database, task_id, status, error)
