"""HTTP contracts shared by API handlers and future agent runtimes."""
from typing import Any

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from .agents_domain.models import now
from .runtime import model_slot
from .context_manager import OutputLimit, UpstreamLimit, overflow, prepare_request
from .chat_usage import context_text_size, estimated_context_usage, provider_context_usage
from .schemas import Chat, ChatResult, Created, Embedding, EmbeddingResult, Health, Hits, Items, ModelList


UPSTREAM_STATUS_MESSAGES = {
    400: "模型供应商拒绝了请求，请检查模型标识和接口配置",
    401: "模型供应商拒绝认证，请检查平台配置中的 API Key",
    402: "模型供应商账户余额不足，请检查账户状态",
    403: "模型供应商拒绝访问，请检查 API Key 和模型权限",
    404: "模型供应商未找到接口或模型，请检查 API 基础地址和模型标识",
    422: "模型供应商无法处理请求，请检查模型和接口兼容性",
    429: "模型供应商请求过于频繁，请稍后重试",
}


def model_status_message(status):
    return UPSTREAM_STATUS_MESSAGES.get(status, "模型供应商暂时不可用，请检查配置后重试")


class ChatProbe(Chat):
    max_tokens: int = 8
    stream: bool = False


class PlannedChat(Chat):
    max_tokens: int


class MeteredChatResult(ChatResult):
    usage: Any = None


class ChatProbeResult(BaseModel):
    choices: list[dict] = Field(min_length=1)


class HttpService:
    @staticmethod
    def status_message(status):
        return "上游服务请求失败"

    def __init__(self, client: httpx.AsyncClient, base: str, key: str):
        self.client = client
        self.base = base.rstrip("/")
        self.headers = {"Authorization": "Bearer " + key} if key else {}

    async def call(self, method, path, schema=None, body=None):
        if not self.base:
            raise HTTPException(503, "上游服务未配置")
        try:
            kwargs = {"json": body.model_dump()} if body is not None else {}
            result = await self.client.request(method, self.base + path, headers=self.headers,
                                               follow_redirects=False, **kwargs)
            result.raise_for_status()
        except httpx.TimeoutException:
            raise HTTPException(504, "上游服务响应超时") from None
        except httpx.HTTPStatusError as exc:
            if isinstance(self, ModelProvider) and exc.response.status_code in (400, 413, 422):
                try:
                    if overflow(exc.response.status_code, exc.response.json()):
                        raise UpstreamLimit()
                except (ValueError, RecursionError):
                    pass
            raise HTTPException(502, self.status_message(exc.response.status_code)) from None
        except (httpx.HTTPError, httpx.InvalidURL):
            raise HTTPException(502, "上游服务请求失败") from None
        if schema is None:
            return None
        try:
            return TypeAdapter(schema).validate_json(result.content)
        except ValidationError:
            raise HTTPException(502, "上游响应与接口契约不符") from None


class ModelProvider(HttpService):
    status_message = staticmethod(model_status_message)

    async def list_models(self):
        return await self.call("GET", "/models", ModelList)

    usage_meter = None
    resources = None

    async def call(self, *args, **kwargs):
        async with model_slot(self):
            return await super().call(*args, **kwargs)

    async def chat(self, payload):
        if type(payload) is not Chat or not getattr(self, "context", None):
            return await self._request_chat(payload)
        rows = [item.model_dump() for item in payload.messages]
        for retry in (False, True):
            plan = await prepare_request(self, payload.model, rows, {}, retry=retry)
            request_type = PlannedChat if plan.options else Chat
            request = request_type(model=payload.model, messages=plan.messages, **plan.options)
            try:
                result = await self._request_chat(request)
            except UpstreamLimit:
                if retry or plan.stats.get("mode") == "shadow":
                    raise
                continue
            if any(choice.finish_reason in ("length", "max_tokens") for choice in result.choices):
                raise OutputLimit()
            return result

    async def _request_chat(self, payload):
        if self.usage_meter is None:
            return await self.call("POST", "/chat/completions", ChatResult, payload)
        requested_at, usage = now(), None
        try:
            result = await self.call("POST", "/chat/completions", MeteredChatResult, payload)
            usage = provider_context_usage(result.usage) or estimated_context_usage(
                [message.model_dump() for message in payload.messages], None,
                sum(context_text_size(choice.message.content) for choice in result.choices),
            )
            return ChatResult(choices=result.choices)
        finally:
            await self.usage_meter.record(requested_at, usage)

    async def embed(self, payload):
        return await self.call("POST", "/embeddings", EmbeddingResult, payload)

    async def test_model(self, name, kind):
        if kind == "embedding":
            result = await self.embed(Embedding(model=name, input=["Connection test"]))
            if not result.data or not result.data[0].embedding:
                raise HTTPException(502, "模型供应商未返回有效向量")
            return
        await self.call("POST", "/chat/completions", ChatProbeResult, ChatProbe(
            model=name, messages=[{"role": "user", "content": "Reply OK."}],
        ))


class KnowledgeProvider(HttpService):
    async def health(self):
        return await self.call("GET", "/health", Health)

    async def list_bases(self):
        return await self.call("GET", "/bases", Items)

    async def documents(self, base_id):
        return await self.call("GET", f"/bases/{base_id}/documents", Items)

    async def add_document(self, base_id, payload):
        return await self.call("POST", f"/bases/{base_id}/documents", Created, payload)

    async def remove_document(self, base_id, document_id):
        await self.call("DELETE", f"/bases/{base_id}/documents/{document_id}")

    async def search(self, payload):
        return await self.call("POST", "/search", Hits, payload)
