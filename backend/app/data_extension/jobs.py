"""Bridge the enabled catalog's MCP tool contracts to the user's Chrome session."""

from dataclasses import dataclass
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.browser_extension.jobs import add_job, await_browser_job, poll_result, usable_turn
from app.identity.http import principal_for_digest
from .config import CONNECTOR, CONNECTOR_NAME, QueryParameter, QueryScalar
from .releases import catalog_from, fingerprint, latest, release_version


@dataclass(frozen=True)
class DataConnector:
    version: str
    fingerprint: str
    key: str = CONNECTOR
    name: str = CONNECTOR_NAME


@dataclass(frozen=True)
class DataTool:
    connector: DataConnector
    name: str
    definition: dict
    parameters: tuple[QueryParameter, ...]


class DataAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["data_call"] = "data_call"
    catalog: str = Field(pattern=r"^[0-9a-f]{64}$")
    tool_id: str = Field(pattern=r"^[a-z][a-z0-9_]{0,27}$")
    arguments: dict[str, QueryScalar] = Field(max_length=12)


class DataResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    error: str | None = Field(None, max_length=500)
    name: str | None = Field(None, max_length=250)
    text: str | None = Field(None, max_length=8000)


def configured_data_tools(db: Session, tenant_id):
    row = latest(db, tenant_id)
    catalog = catalog_from(row)
    if not catalog.tools:
        return {}
    version = release_version(row)
    connector = DataConnector(version, fingerprint(catalog, version))
    tools = {}
    for tool in catalog.tools:
        required = [parameter.name for parameter in tool.parameters if parameter.required]
        name = f"mcp_browserdata__{tool.id}"
        definition = {"type": "function", "function": {
            "name": name,
            "description": f"{tool.name}：{tool.description}。仅在用户要求查询该业务数据时调用。"
                           "如果提示登录，请让用户在打开的 Chrome 页面完成登录。",
            "parameters": {
                "type": "object",
                "properties": {parameter.name: parameter.input_schema() for parameter in tool.parameters},
                "additionalProperties": False,
                **({"required": required} if required else {}),
            },
        }}
        tools[name] = DataTool(connector, tool.id, definition, tool.parameters)
    return tools


def check_data_job(db, actor, session_id, turn_id, command):
    usable_turn(db, actor, session_id, turn_id, connector=CONNECTOR)
    row = latest(db, actor.tenant_id)
    if command["catalog"] != fingerprint(catalog_from(row), release_version(row)):
        raise HTTPException(409, "数据接口版本已更新，请安装最新版后重新执行")


async def call_data_tool(db, digest, client, session_id, turn_id, tool, arguments):
    if client is None:
        return {"error": "当前工作台标签页未识别到数据接口扩展。请打开扩展菜单连接当前工作台，确认连接器卡片状态后重试"}
    parameters = {parameter.name: parameter for parameter in tool.parameters}
    missing = [parameter.name for parameter in tool.parameters if parameter.required and parameter.name not in arguments]
    if missing:
        return {"error": "缺少必填查询参数 " + "、".join(missing)}
    if any(key not in parameters or not parameters[key].accepts(value) for key, value in arguments.items()):
        return {"error": "数据工具的查询参数无效"}
    command = DataAction(catalog=tool.connector.fingerprint, tool_id=tool.name, arguments=arguments)

    def submit():
        with db.session() as session, session.begin():
            actor = principal_for_digest(session, digest)
            if not actor.allows("agents.read"):
                raise HTTPException(403, "当前账号无权使用智能体对话")
            check_data_job(session, actor, session_id, turn_id, command.model_dump())
            return add_job(session, actor, str(client), session_id, turn_id, command, "data")

    return await await_browser_job(
        db, submit, lambda job_id: poll_result(db, digest, job_id),
        "数据接口扩展未响应，请保持已连接扩展的工作台页面打开",
    )
