"""Execute a board step as an Agent, scoped to its owner and explicit dependencies."""

import asyncio
import json
import logging
from contextlib import aclosing
from functools import partial
from pathlib import PurePath
from types import SimpleNamespace
from uuid import uuid4

import anyio
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select

from .agent_guidance import runtime_soul
from .automation.schedule import utc
from .chat import (
    authorized_knowledge,
    available_chat_libraries,
    bound_skills,
    require_chat_library,
)
from .chat_attachments import read_attachment_bytes
from .chat_files import (
    CONTENT_TYPES,
    connector_archive,
    file_content,
    publish_generated_file,
    validated_file_view,
)
from .chat_runtime import run_agent, system_prompt
from .collaboration import Board, now
from .collaboration_worker import STEP_TIMEOUT, authorized_board
from .evolution.service import recall
from .local_connectors import call_mcp_tool, configured_connectors, discover_mcp_tools
from .model_usage import ModelUsageMeter
from .office_tools import OFFICE_FORMATS, OFFICE_TOOLSET, execute_office_tool
from .office_writes import OFFICE_WRITE_INPUTS, build_office_file
from .personal_files.entries import (
    Entry,
    attach_upload,
    lock_tree,
    source_folder,
    visible,
)
from .personal_files.tools import (
    FILE_TOOL_SPECS,
    FILE_TOOLSETS,
    PERSONAL_FILE_TOOLS,
    ListFiles,
    ReadFile,
)
from .platform_domain import (
    agent_memory_enabled,
    context_defaults,
    resolve_agent_model_for_state,
)
from .skills_domain.execution import (
    RUN_SKILL_NAME,
    TERMINAL_TOOLSET,
    execute_script,
    prepare_skill_operation,
    sandbox_configured,
    script_io_slots,
)
from .skills_domain.package import attachment_manifest
from .tool_trace import redact_text
from .uploads.service import PERSONAL_UPLOAD_PREFIX, Upload

logger = logging.getLogger(__name__)
MAX_WRITE_FAILURES = 3


class StepRuntime:
    def __init__(self, state, board_id, claim_id, index, agent_id):
        self.state, self.board_id, self.claim_id = state, board_id, claim_id
        self.index, self.agent_id = index, agent_id
        self.run_id = uuid4().hex
        self.prefix = f"{PERSONAL_UPLOAD_PREFIX}collaboration/{board_id}/{self.run_id}/"

    def live(self, db, *, lock=False):
        query = select(Board).where(Board.id == self.board_id, Board.claim_id == self.claim_id)
        row = db.scalar(query.with_for_update() if lock else query)
        if (
            not row
            or row.state not in ("running", "paused")
            or not row.lease_until
            or utc(row.lease_until) <= now()
            or self.index >= len(row.steps)
            or row.steps[self.index]["state"] != "running"
            or row.steps[self.index]["agent_id"] != self.agent_id
        ):
            raise HTTPException(409, "协作步骤已变更或停止")
        actor, members, _ = authorized_board(db, row)
        return actor, members[self.agent_id], row

    def prepare(self, prompt):
        with self.state.db.session() as db, db.begin():
            actor, agent, board = self.live(db)
            service, model = resolve_agent_model_for_state(self.state, db, agent)
            service.usage_meter = ModelUsageMeter(
                self.state.db,
                actor.tenant_id,
                actor.user_id,
                runtime=getattr(self.state, "runtime_monitor", None),
            )
            context = context_defaults(db, actor)
            skills = db.scalars(bound_skills(db, agent, actor)).all()
            packages = attachment_manifest(db, [skill.id for skill in skills])
            memory_on = agent_memory_enabled(db, agent)
            memory = recall(db, actor, agent, prompt, "board", self.run_id, board.id) if memory_on else ""
            from .context_manager import bind
            bind(service, "board", self.run_id, self.state.db, lambda session: self.live(session)[:2],
                 agent, memory=memory)
            soul = runtime_soul(context.soul, memory_enabled=memory_on, memory_requests_enabled=False)
            instructions = system_prompt(
                agent, skills, soul=soul, user=context.user, memory=memory, skill_files=packages
            )
            instructions += (
                "\n执行分配给你的协作步骤。只使用本步骤和直接前置步骤的交付文件。"
                "文件操作失败时，根据工具错误修正参数后重试同一份文件。只重做失败的操作，不能把试写或失败当成交付。"
                "通过工具实际生成用户要求的成果。后台任务无法等待人工答复，遇到需授权的操作请停止并说明。"
            )
            tools = set(agent.capabilities.get("tools", []))
            can_read = actor.allows("uploads.read")
            can_write = can_read and actor.allows("uploads.write")
            connectors = [
                c
                for c in configured_connectors(
                    SimpleNamespace(app=SimpleNamespace(state=self.state)), actor.tenant_id
                )
                if c.key in agent.capabilities.get("mcp", [])
            ]
            return (
                service,
                model,
                instructions,
                connectors,
                dict(
                    knowledge=self.knowledge
                    if "knowledge.search" in tools and actor.allows("knowledge.read")
                    else None,
                    skill_names=[s.name for s in skills] if skills else None,
                    skill_operation=self.skill if skills else None,
                    run_skill_enabled=bool(packages and TERMINAL_TOOLSET in tools and sandbox_configured()),
                    save_file=self.save if can_write and tools & FILE_TOOLSETS else None,
                    personal_files=self.files if can_read and tools & FILE_TOOLSETS else None,
                    file_tools=[
                        tool
                        for tool in PERSONAL_FILE_TOOLS
                        if tool["function"]["name"] in ("list_personal_files", "read_personal_file")
                    ],
                    read_office=self.read_office if can_read and OFFICE_TOOLSET in tools else None,
                    write_office=self.write_office if can_write and OFFICE_TOOLSET in tools else None,
                    office_tools=tuple(info[0] for info in OFFICE_FORMATS.values()),
                ),
            )

    def checked(self, operation):
        with self.state.db.session() as db:
            return operation(db, *self.live(db))

    async def knowledge(self, query=None, library_id=None):
        def lookup(db, actor, agent, board):
            def authorize():
                actor, agent, _ = self.live(db)
                if not actor.allows("knowledge.read") or "knowledge.search" not in agent.capabilities.get(
                    "tools", []
                ):
                    raise HTTPException(403, "知识库授权已失效")
                if not library_id:
                    return available_chat_libraries(db, actor, agent)
                lib = require_chat_library(db, actor, agent, library_id)
                return [{"id": lib.id, "name": lib.name}]

            return authorized_knowledge(db, authorize, query)

        return await anyio.to_thread.run_sync(self.checked, lookup)

    async def skill(self, name, args):
        def prepare(db, actor, agent, board):
            skill = next(
                (s for s in db.scalars(bound_skills(db, agent, actor)) if s.id == args.skill_id), None
            )
            if not skill:
                raise HTTPException(403, "此技能已解除绑定")
            return prepare_skill_operation(db, skill, name, args, agent.capabilities.get("tools", []))

        if name == RUN_SKILL_NAME:
            async with script_io_slots:
                return await execute_script(await anyio.to_thread.run_sync(self.checked, prepare))
        return await anyio.to_thread.run_sync(self.checked, prepare)

    async def mcp(self, tool, args):
        def check(db, actor, agent, board):
            if tool.connector.key not in agent.capabilities.get("mcp", []):
                raise HTTPException(403, "连接器已停用")

        await anyio.to_thread.run_sync(self.checked, check)
        result = await call_mcp_tool(tool, args)
        await anyio.to_thread.run_sync(self.checked, check)
        return result

    @staticmethod
    def file_access(actor, agent, office, write=False):
        tools = set(agent.capabilities.get("tools", []))
        allowed = OFFICE_TOOLSET in tools if office else bool(FILE_TOOLSETS & tools)
        if not allowed or not actor.allows("uploads.read") or (write and not actor.allows("uploads.write")):
            raise HTTPException(403, "此步骤无权处理文件")

    def sources(self, db, actor, agent, board, *, office=False):
        self.file_access(actor, agent, office)
        step = board.steps[self.index]
        items = list(step.get("artifacts", []))
        if step["parent"] is not None:
            items.extend(board.steps[step["parent"]].get("artifacts", []))
        ids = {f["entry_id"]: f["id"] for f in items}
        rows = db.execute(
            select(Entry, Upload)
            .join(Upload, Upload.id == Entry.upload_id)
            .where(
                *visible(actor),
                Entry.id.in_(ids),
                Upload.status == "completed",
                Upload.tenant_id == actor.tenant_id,
                Upload.user_id == actor.user_id,
            )
        )
        return [
            dict(entry_id=e.id, id=str(u.id), name=e.name, key=u.object_key, size=u.size)
            for e, u in rows
            if ids[e.id] == str(u.id)
        ]

    async def files(self, name, raw):
        try:
            args = FILE_TOOL_SPECS[name][0].model_validate_json(raw)
        except ValidationError:
            return {"error": "文件操作参数无效"}
        items = await anyio.to_thread.run_sync(self.checked, self.sources)
        if isinstance(args, ListFiles):
            return {
                "items": [
                    {
                        "id": f["entry_id"],
                        "name": f["name"],
                        "size": f["size"],
                        "office_attachment_id": f["id"],
                    }
                    for f in items
                    if args.q.casefold() in f["name"].casefold()
                ][args.offset :]
            }
        if isinstance(args, ReadFile):
            for f in items:
                if f["entry_id"] == args.entry_id:
                    if PurePath(f["name"]).suffix.lower() not in CONTENT_TYPES:
                        return {"name": f["name"], "office_attachment_id": f["id"]}
                    data = await anyio.to_thread.run_sync(
                        read_attachment_bytes, self.state.store, f["key"], f["size"]
                    )
                    return {"name": f["name"], "text": data.decode("utf-8", errors="replace")}
        return {"error": "文件不属于本步骤或直接前置步骤"}

    async def office_source(self, id_):
        items = await anyio.to_thread.run_sync(self.checked, partial(self.sources, office=True))
        for f in items:
            if f["id"] == str(id_):
                return f
        raise HTTPException(403, "此步骤无权访问该 Office 文件")

    async def read_office(self, name, args):
        source = await self.office_source(args.attachment_id)
        return await execute_office_tool(self.state.store, source, name, args.model_dump(exclude_none=True))

    async def write_office(self, name, args):
        source = await self.office_source(args.source_file_id) if args.source_file_id else None
        # These failures precede publication. Only the model may choose a corrected call.
        try:
            data = await build_office_file(self.state.store, source, args)
        except HTTPException as exc:
            if exc.status_code not in (422, 502, 504):
                raise
            return {"error": str(exc.detail), "status_code": exc.status_code}
        return await anyio.to_thread.run_sync(self.publish, args, name, data)

    async def save(self, args):
        try:
            return await anyio.to_thread.run_sync(self.publish, args, None, None)
        except HTTPException as exc:
            if exc.status_code != 422:
                raise
            return {"error": str(exc.detail), "status_code": 422, "hint": "修正文件内容或参数后重新保存。"}

    def publish(self, args, tool, data):
        def authorize(db):
            actor, agent, board = self.live(db, lock=True)
            self.file_access(actor, agent, bool(tool), write=True)
            return actor, board

        def attach(db, actor, board, upload, entry):
            lock_tree(db, actor)
            folder = source_folder(
                db,
                actor,
                "board:" + self.run_id,
                board.definition["name"] + "-" + board.steps[self.index]["title"],
            )
            saved = attach_upload(db, actor, folder.id, upload, "board-file:" + str(upload.id))
            upload.name = entry["name"] = saved.name
            artifact = dict(id=str(upload.id), entry_id=saved.id, name=saved.name, size=upload.size)
            steps = list(board.steps)
            step = steps[self.index]
            steps[self.index] = {**step, "artifacts": [*step.get("artifacts", []), artifact]}
            board.steps = steps

        if tool:
            mime = OFFICE_WRITE_INPUTS[tool][1]
        elif args.entries is not None:
            data, mime = connector_archive(args.entries), "application/zip"
        else:
            mime = CONTENT_TYPES[PurePath(args.name).suffix.lower()]
            data = file_content(self.state.db, self.state.store, authorize, self.prefix, args, mime)
        if args.validate_only:
            with self.state.db.session() as db:
                authorize(db)
            return validated_file_view(args.name, mime, data)
        return publish_generated_file(
            self.state.db, self.state.store, authorize, self.prefix, self.run_id, args.name, mime, data, attach
        )


async def execute_step(state, board_id, claim_id, index, agent_id, prompt):
    run = StepRuntime(state, board_id, claim_id, index, agent_id)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + STEP_TIMEOUT
    tools, output = {}, ""
    failures = {}

    def record_write(name, raw, result):
        # Track the actual target, independently of display redaction and truncation.
        try:
            args = json.loads(raw)
        except (ValueError, RecursionError):
            args = None
        target = args.get("name") if isinstance(args, dict) else None
        key = (name, target if isinstance(target, str) else None)
        if reason := result.get("error"):
            count = failures.get(key, (0, ""))[0] + 1
            failures[key] = (count, str(reason))
            if count >= MAX_WRITE_FAILURES:
                raise HTTPException(422, f"{name} 连续失败 {count} 次。{reason}")
        elif result.get("id") and not result.get("validated"):
            failures.pop(key, None)
            failures.pop((name, None), None)

    def failed(reason):
        reason = redact_text(reason)[:500]
        for item in tools.values():
            if item["status"] == "running":
                item.update(status="failed", detail=reason)
            elif item["status"] == "pending":
                item.update(status="interrupted", detail="步骤已停止，未执行")
        return index, None, reason, list(tools.values())

    try:
        service, model, instructions, connectors, options = await anyio.to_thread.run_sync(run.prepare, prompt)
        mcp = {}
        for connector in connectors:
            mcp.update(await discover_mcp_tools(connector))
        messages = [{"role": "system", "content": instructions}, {"role": "user", "content": prompt}]
        async with aclosing(
            run_agent(
                service,
                model,
                messages,
                [],
                False,
                mcp_tools=mcp,
                remaining=lambda: deadline - loop.time(),
                invoke_mcp=run.mcp if mcp else None,
                on_file_result=record_write,
                **options,
            )
        ) as updates:
            async for kind, value in updates:
                if kind == "failure":
                    raise HTTPException(502, str(value))
                if kind == "delta":
                    output += value[: max(0, 24000 - len(output))]
                if kind == "trace" and value.get("kind") == "tool":
                    tools[value["id"]] = dict(value)
        if failures:
            return failed(next(iter(failures.values()))[1])
        answer = output.strip()
        if not answer:
            raise HTTPException(502, "智能体未返回步骤结果")
        return index, answer, None, list(tools.values())
    except HTTPException as exc:
        return failed(str(exc.detail))
    except Exception:
        logger.exception("Board step execution failed: %s/%s", board_id, index)
        return failed("智能体步骤执行失败")
