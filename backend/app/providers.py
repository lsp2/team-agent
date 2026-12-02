"""HTTP contracts shared by API handlers and future agent runtimes."""
import httpx
from fastapi import HTTPException
from pydantic import TypeAdapter, ValidationError

from .schemas import ChatResult, Created, EmbeddingResult, Health, Hits, Items, ModelList


class HttpService:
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
        except (httpx.HTTPError, httpx.InvalidURL):
            raise HTTPException(502, "上游服务请求失败") from None
        if schema is None:
            return None
        try:
            return TypeAdapter(schema).validate_json(result.content)
        except ValidationError:
            raise HTTPException(502, "上游响应与接口契约不符") from None


class ModelProvider(HttpService):
    async def list_models(self):
        return await self.call("GET", "/models", ModelList)

    async def chat(self, payload):
        return await self.call("POST", "/chat/completions", ChatResult, payload)

    async def embed(self, payload):
        return await self.call("POST", "/embeddings", EmbeddingResult, payload)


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
