"""Invoke the standalone extension through the account-bound browser job transport."""

from dataclasses import dataclass
from pydantic import BaseModel
from fastapi import HTTPException

from app.browser_extension.jobs import add_job, await_browser_job, poll_result, usable_turn
from app.identity.http import principal_for_digest
from .catalog import CONNECTOR, NAME, Program, Tool, catalog_from, latest, revision

PREFIX = "mcp_browserscript__"


@dataclass(frozen=True)
class ScriptConnector:
    name: str = NAME


@dataclass(frozen=True)
class ScriptTool:
    tool: Tool
    revision: int
    connector = ScriptConnector()

    @property
    def definition(self):
        return tool_definition(self.tool)


class ScriptAction(BaseModel):
    action: str = "browser_script"
    revision: int
    tool_id: str
    page_url: str
    script: str
    table_number: int | None = None
    program: Program | None = None
    arguments: dict[str, str] | None = None


def configured_tools(db, tenant_id):
    row = latest(db, tenant_id)
    if row is None:
        return {}
    return {PREFIX + tool.id: ScriptTool(tool, row.patch) for tool in catalog_from(row).tools}


def tool_definition(tool):
    table = tool.script == "table_rows"
    properties = {"table_number": {"type": "integer", "minimum": 1, "maximum": 20, "description": "可见表格序号，从 1 开始"}} if table else {}
    if tool.program:
        properties = {name: {"type": "string", "maxLength": 512, "description": description}
                      for name, description in tool.program.parameters.items()}
    return {
        "type": "function", "function": {"name": PREFIX + tool.id, "description": tool.name + "：" + tool.description,
        "parameters": {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}},
    }


def normalized_program(value):
    return Program.model_validate(value) if value is not None else None


def check_script_job(db, actor, session_id, turn_id, command, client_id):
    turn = usable_turn(db, actor, session_id, turn_id, connector=CONNECTOR)
    if str((turn.run_input or {}).get("script_client_id")) != client_id:
        raise HTTPException(409, "浏览器远程执行连接已变更，请重新发送消息")
    entry = configured_tools(db, actor.tenant_id).get(PREFIX + command["tool_id"])
    if entry and entry.tool.program and normalized_program(command.get("program")) != entry.tool.program:
        raise HTTPException(409, "脚本已更新")
    if (not entry or command["revision"] != entry.revision
            or command["script"] != entry.tool.script or command["page_url"] != str(entry.tool.page_url)):
        raise HTTPException(409, "浏览器脚本工具已更新，请重新发送消息")


async def call_script_tool(db, digest, client, session_id, turn_id, entry, arguments):
    tool = entry.tool
    if not client:
        return {"error": "请安装浏览器远程执行扩展，并在当前工作台页面启用。"}
    if tool.program:
        if (set(arguments) != set(tool.program.parameters)
                or any(not isinstance(value, str) or len(value) > 512 for value in arguments.values())):
            return {"error": "参数须与已发布的脚本工具定义一致"}
    elif tool.script == "table_rows":
        index = arguments.get("table_number")
        if set(arguments) != {"table_number"} or type(index) is not int or not 1 <= index <= 20:
            return {"error": "表格序号须为 1 至 20 的整数"}
    elif arguments:
        return {"error": "此脚本不需要参数"}
    command = ScriptAction(revision=entry.revision, tool_id=tool.id, page_url=str(tool.page_url),
                           script=tool.script, program=tool.program, arguments=arguments if tool.program else None,
                           table_number=arguments.get("table_number") if not tool.program else None)

    def submit():
        with db.session() as session, session.begin():
            actor = principal_for_digest(session, digest)
            if not actor.allows("agents.read"):
                raise HTTPException(403, "当前账号无权使用智能体对话")
            check_script_job(session, actor, session_id, turn_id, command.model_dump(), str(client))
            return add_job(session, actor, str(client), session_id, turn_id, command, "script")

    return await await_browser_job(
        db, submit, lambda job_id: poll_result(db, digest, job_id),
        "浏览器远程执行扩展未响应，请保持工作台标签页打开",
    )
