from contextlib import asynccontextmanager
import json
from pathlib import Path
import re
from uuid import uuid4

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
import httpx

from .integrations import router as integrations
from .providers import KnowledgeProvider, ModelProvider
from .settings import Settings

MODULES = json.loads(Path(__file__).with_name("catalog.json").read_text(encoding="utf-8"))
BY_ID = {item["id"]: item for item in MODULES}
core = APIRouter()


@core.get("/health")
def health():
    return {"status": "ok", "version": "0.1.0"}


@core.get("/modules")
def modules():
    return MODULES


@core.get("/modules/{module_id}")
def module(module_id: str):
    if module_id not in BY_ID:
        raise HTTPException(404, "模块不存在")
    return BY_ID[module_id]


@core.get("/connectors/local")
def connectors():
    return {"enabled": False, "providers": ["desktop", "browser-extension"], "capabilities": []}


@core.get("/integrations/status")
def integrations_status(request: Request):
    config = request.app.state.config
    return {"model_configured": bool(config.model_url), "knowledge_configured": bool(config.kb_url)}


def create_app(config=None, transport=None):
    config = config or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app):
        async with httpx.AsyncClient(timeout=httpx.Timeout(30, connect=5), transport=transport,
                                     follow_redirects=False, trust_env=False) as client:
            app.state.model = ModelProvider(client, config.model_url, config.model_key)
            app.state.kb = KnowledgeProvider(client, config.kb_url, config.kb_key)
            yield

    app = FastAPI(title="智能体工作台 API", version="0.1.0", lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url="/api/v1/openapi.json")
    app.state.config = config

    @app.middleware("http")
    async def request_context(request, call_next):
        incoming = request.headers.get("x-request-id", "")
        request.state.request_id = incoming if re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", incoming) else uuid4().hex
        response = await call_next(request)
        response.headers["X-Request-Id"] = request.state.request_id
        return response

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request, exc):
        return JSONResponse({"detail": exc.detail, "request_id": request.state.request_id},
                            status_code=exc.status_code, headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def invalid(request, exc):
        return JSONResponse({"detail": "请求参数无效", "request_id": request.state.request_id}, status_code=422)

    for router in (core, integrations):
        app.include_router(router, prefix="/api/v1")
    return app


app = create_app()
