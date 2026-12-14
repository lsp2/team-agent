"""Bridge the enabled catalog's MCP tool contracts to the user's Chrome session."""

from dataclasses import dataclass
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.browser_extension.jobs import add_job, await_browser_job, poll_result, usable_turn
from app.identity.http import principal_for_digest
from .config import CONNECTOR, CONNECTOR_NAME, SCRIPT_CONNECTOR, SCRIPT_CONNECTOR_NAME, Identifier, QueryParameter, QueryScalar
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
    browser_script: bool = False
    arguments: dict[str, QueryScalar] = Field(max_length=32)


class PrivateDataTool(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    id: Identifier
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(min_length=1, max_length=600)
    browser_script: bool = False
    parameters: tuple[QueryParameter, ...] = Field(default=(), max_length=32)


class PrivateDataCatalog(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    tools: tuple[PrivateDataTool, ...] = Field(max_length=32)


class DataResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    error: str | None = Field(None, max_length=500)
    name: str | None = Field(None, max_length=250)
    text: str | None = Field(None, max_length=8000)


def configured_data_tools(db: Session, tenant_id, private_catalog: PrivateDataCatalog | None = None,
                          connector_ids=frozenset({CONNECTOR})):
    if private_catalog is not None:
        entries = private_catalog.tools
        version, revision = "local", private_catalog.revision
    else:
        row = latest(db, tenant_id)
        catalog = catalog_from(row)
        if not catalog.tools:
            return {}
        version = release_version(row)
        revision = fingerprint(catalog, version)
        entries = catalog.tools
    tools = {}
    for tool in entries:
        browser_script = bool(tool.browser_script)
        key = SCRIPT_CONNECTOR if browser_script else CONNECTOR
        if key not in connector_ids:
            continue
        connector = DataConnector(version, revision, key, SCRIPT_CONNECTOR_NAME if browser_script else CONNECTOR_NAME)
        required = [parameter.name for parameter in tool.parameters if parameter.required]
        prefix = "mcp_browserscript" if browser_script else "mcp_browserdata"
        name = f"{prefix}__{tool.id}"
        definition = {"type": "function", "function": {
            "name": name,
            "description": f"{tool.name}：{tool.description}。仅在用户要求查询该业务数据时调用。"
                           "如果提示未连接，请让用户在数据接口扩展中连接平台。",
            "parameters": {
                "type": "object",
                "properties": {parameter.name: parameter.input_schema() for parameter in tool.parameters},
                "additionalProperties": False,
                **({"required": required} if required else {}),
            },
        }}
        tools[name] = DataTool(connector, tool.id, definition, tool.parameters)
    return tools


def check_data_job(db, actor, session_id, turn_id, command, client_id=None):
    browser_script = command.get("browser_script", False)
    connector = SCRIPT_CONNECTOR if browser_script else CONNECTOR
    turn = usable_turn(db, actor, session_id, turn_id, connector=connector)
    inputs = turn.run_input or {}
    if local := inputs.get("private_data_catalog"):
        catalog = PrivateDataCatalog.model_validate(local)
        if (client_id == inputs.get("data_client_id") and command["catalog"] == catalog.revision
                and any(tool.id == command["tool_id"] and tool.browser_script == browser_script for tool in catalog.tools)):
            return
        raise HTTPException(409, "本机工具配置或浏览器连接已变更，请重新发送消息")
    row = latest(db, actor.tenant_id)
    catalog = catalog_from(row)
    if (command["catalog"] != fingerprint(catalog, release_version(row))
            or not any(tool.id == command["tool_id"] and bool(tool.browser_script) == browser_script for tool in catalog.tools)):
        raise HTTPException(409, "数据接口版本已更新，请安装最新版后重新执行")


async def call_data_tool(db, digest, client, session_id, turn_id, tool, arguments):
    if client is None:
        return {"error": "当前工作台标签页未识别到数据接口扩展。请打开扩展菜单连接当前工作台，确认连接器卡片状态后重试"}
    parameters = {parameter.name: parameter for parameter in tool.parameters}
    missing = [parameter.name for parameter in tool.parameters if parameter.required and parameter.name not in arguments]
    if missing:
        return {"error": "缺少必填请求参数 " + "、".join(missing)}
    if any(key not in parameters or not parameters[key].accepts(value) for key, value in arguments.items()):
        return {"error": "数据工具的请求参数无效"}
    command = DataAction(catalog=tool.connector.fingerprint, tool_id=tool.name, arguments=arguments,
                         browser_script=tool.connector.key == SCRIPT_CONNECTOR)

    def submit():
        with db.session() as session, session.begin():
            actor = principal_for_digest(session, digest)
            if not actor.allows("agents.read"):
                raise HTTPException(403, "当前账号无权使用智能体对话")
            check_data_job(session, actor, session_id, turn_id, command.model_dump(), str(client))
            return add_job(session, actor, str(client), session_id, turn_id, command, "data")

    return await await_browser_job(
        db, submit, lambda job_id: poll_result(db, digest, job_id),
        "数据接口扩展未响应，请保持已连接扩展的工作台页面打开",
    )
