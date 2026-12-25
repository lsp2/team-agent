"""Tools supplied by deployment-configured local connectors."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
import json
import logging
from typing import Annotated

import anyio
import httpx2
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.types import PaginatedRequestParams
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, StringConstraints, TypeAdapter, field_validator

from .tool_trace import diagnostic

BROWSER_CONNECTOR = "local.browser"
BROWSER_TOOLSET = "browser.control"
ToolName = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,32}$")]
ConnectorId = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9-]{0,19}$")]
MCP_RESULT_LIMIT = 8000
_slots = anyio.CapacityLimiter(8)
logger = logging.getLogger(__name__)


class LocalMcpConnector(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True, frozen=True)

    id: ConnectorId
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    description: str = Field(default="", max_length=300)
    url: HttpUrl = Field(repr=False)
    tools: tuple[ToolName, ...] = Field(min_length=1, max_length=12)
    tenants: tuple[Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")], ...] = Field(
        default=(), max_length=32,
    )

    @field_validator("url")
    @classmethod
    def endpoint_without_credentials(cls, value):
        if value.username is not None or value.password is not None or value.fragment or value.query:
            raise ValueError("MCP 地址不能包含凭证、查询参数或片段")
        return value

    @property
    def key(self):
        return "local.mcp." + self.id

    def card(self):
        return {
            "id": self.key, "name": self.name, "description": self.description,
            "protocol": "mcp", "tools": self.tools,
        }


def parse_connectors(value):
    adapter = TypeAdapter(Annotated[tuple[LocalMcpConnector, ...], Field(max_length=4)])
    items = adapter.validate_json(value or "[]")
    if len({item.id for item in items}) != len(items):
        raise ValueError("本地 MCP 连接器标识不能重复")
    return items


def configured_connectors(request, tenant_id):
    connectors = getattr(getattr(request.app.state, "config", None), "local_mcp_connectors", ())
    return tuple(item for item in connectors if not item.tenants or tenant_id in item.tenants)


def connector_catalog(connectors):
    return [{
        "id": BROWSER_CONNECTOR,
        "name": "浏览器操作扩展",
        "description": "通过已连接的 Chrome 扩展读取或操作当前窗口中的网页。",
        "protocol": "browser",
        "tools": ["browser_action"],
    }, *(connector.card() for connector in connectors)]


def browser_connector_enabled(capabilities):
    return BROWSER_CONNECTOR in capabilities.get("mcp", ()) or BROWSER_TOOLSET in capabilities.get("tools", ())


@asynccontextmanager
async def mcp_session(connector):
    async with httpx2.AsyncClient(timeout=5, trust_env=False) as http:
        async with streamable_http_client(str(connector.url), http_client=http, max_sse_event_size=250_000) as streams:
            async with ClientSession(*streams, read_timeout_seconds=5) as session:
                await session.initialize()
                yield session


@dataclass(frozen=True)
class McpTool:
    connector: LocalMcpConnector
    name: str
    definition: dict


async def discover_mcp_tools(connector):
    tools = {}
    try:
        async with asyncio.timeout(6), _slots, mcp_session(connector) as session:
            cursor = None
            for _ in range(3):
                page = await session.list_tools(params=PaginatedRequestParams(cursor=cursor) if cursor else None)
                for tool in page.tools:
                    if tool.name not in connector.tools:
                        continue
                    schema = tool.input_schema
                    if schema.get("type") != "object" or len(json.dumps(schema)) > 16_384:
                        continue
                    name = f"mcp_{connector.id}__{tool.name}"
                    definition = {"type": "function", "function": {
                        "name": name,
                        "description": (tool.description or tool.name)[:800],
                        "parameters": schema,
                    }}
                    tools[name] = McpTool(connector, tool.name, definition)
                cursor = page.next_cursor
                if not cursor:
                    break
    except Exception as exc:
        logger.warning("Local MCP discovery failed for %s (%s)", connector.id, type(exc).__name__)
    return tools


async def call_mcp_tool(tool, arguments):
    if tool.name not in tool.connector.tools:
        return {"error": "此 MCP 工具尚未获准使用"}
    try:
        async with asyncio.timeout(12), _slots, mcp_session(tool.connector) as session:
            result = await session.call_tool(tool.name, arguments)
        if result.is_error:
            cause = next((diagnostic(block.text) for block in result.content if block.type == "text" and block.text), "")
            return {"error": cause or f"MCP 工具 {tool.name} 未返回错误详情"}
        remaining = MCP_RESULT_LIMIT
        texts = []
        for block in result.content:
            if block.type == "text" and remaining:
                text = block.text[:remaining]
                texts.append(text)
                remaining -= len(text)
        text = "\n".join(texts)[:MCP_RESULT_LIMIT]
        if not text and (structured := getattr(result, "structured_content", None)) is not None:
            text = json.dumps(structured, ensure_ascii=False)[:MCP_RESULT_LIMIT]
        return {"text": text, "name": "已收到 MCP 工具结果"}
    except Exception as exc:
        logger.warning("Local MCP call failed for %s (%s)", tool.connector.id, type(exc).__name__)
        return {"error": "MCP 工具暂时不可用或调用超时"}
