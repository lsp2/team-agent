from typing import Annotated
from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from .schemas import Chat, ChatResult, Created, Document, Embedding, EmbeddingResult, Health, Hits, Items, ModelList, Search
from secrets import compare_digest

bearer = HTTPBearer(auto_error=False)
ResourceId = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{1,128}$")]


def authorize(request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(bearer)):
    config = request.app.state.config
    if not config.token:
        raise HTTPException(503, "集成调用凭证未配置")
    if not credentials or not compare_digest(credentials.credentials.encode(), config.token.encode()):
        raise HTTPException(401, "集成调用凭证无效", headers={"WWW-Authenticate": "Bearer"})
    request.state.tenant = config.tenant
    request.state.actor = config.actor


router = APIRouter(dependencies=[Depends(authorize)], tags=["服务集成"])


@router.get("/models", response_model=ModelList)
async def models(request: Request):
    return await request.app.state.model.list_models()


@router.post("/chat", response_model=ChatResult)
async def chat(request: Request, payload: Chat):
    return await request.app.state.model.chat(payload)


@router.post("/embeddings", response_model=EmbeddingResult)
async def embeddings(request: Request, payload: Embedding):
    return await request.app.state.model.embed(payload)


@router.get("/knowledge/health", response_model=Health)
async def kb_health(request: Request):
    return await request.app.state.kb.health()


@router.get("/knowledge/bases", response_model=Items)
async def bases(request: Request):
    return await request.app.state.kb.list_bases()


@router.get("/knowledge/bases/{base_id}/documents", response_model=Items)
async def documents(request: Request, base_id: ResourceId):
    return await request.app.state.kb.documents(base_id)


@router.post("/knowledge/bases/{base_id}/documents", response_model=Created)
async def add_document(request: Request, base_id: ResourceId, payload: Document):
    return await request.app.state.kb.add_document(base_id, payload)


@router.delete("/knowledge/bases/{base_id}/documents/{document_id}", status_code=204)
async def remove_document(request: Request, base_id: ResourceId, document_id: ResourceId):
    await request.app.state.kb.remove_document(base_id, document_id)
    return Response(status_code=204)


@router.post("/knowledge/search", response_model=Hits)
async def search(request: Request, payload: Search):
    return await request.app.state.kb.search(payload)
