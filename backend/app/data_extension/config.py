"""Stored, shareable definitions for browser-session data tools."""

import json
import re
from typing import Annotated, Literal
from urllib.parse import parse_qsl, urlsplit

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, JsonValue, StringConstraints, field_validator, model_validator

CONNECTOR = "local.data"
CONNECTOR_NAME = "数据接口扩展"
Identifier = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,27}$")]
Parameter = Annotated[str, StringConstraints(pattern=r"^[A-Za-z][A-Za-z0-9_.-]{0,48}$")]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Pointer = Annotated[str, StringConstraints(pattern=r"^(?:/(?:[^/~\x00-\x1f]|~[01])*){1,12}$", max_length=160)]
SECRET = re.compile(r"password|passwd|secret|credential|authorization|cookie|token|session.?id|api.?key|csrf|signature|^sid$|^jwt$", re.I)
PUBLIC_HEADERS = frozenset({"accept", "accept-language", "content-type"})


def origin(url):
    parts = urlsplit(str(url))
    return parts.scheme, parts.netloc


def check_url(url):
    parts = urlsplit(str(url))
    if url.username is not None or url.password is not None or url.fragment is not None:
        raise ValueError("地址不能包含凭据或片段")
    if any(SECRET.search(key) for key, _ in parse_qsl(parts.query)):
        raise ValueError("地址不能包含凭据参数")
    if len(str(url)) > 2048:
        raise ValueError("地址过长")
    return url


def json_without_secrets(value, depth=0):
    if depth > 12:
        raise ValueError("请求正文嵌套过深")
    if isinstance(value, dict):
        if any(SECRET.search(key) for key in value):
            raise ValueError("请求正文不能包含凭据字段")
        for item in value.values():
            json_without_secrets(item, depth + 1)
    elif isinstance(value, list):
        for item in value:
            json_without_secrets(item, depth + 1)


class Definition(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)


class Platform(Definition):
    id: Identifier
    name: Label
    login_url: HttpUrl
    probe_url: HttpUrl | None = None

    @model_validator(mode="after")
    def same_site(self):
        check_url(self.login_url)
        if self.probe_url and origin(check_url(self.probe_url)) != origin(self.login_url):
            raise ValueError("登录验证地址须和登录页同源")
        return self


class Tool(Definition):
    id: Identifier
    platform_id: Identifier
    name: Label
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
    url: HttpUrl
    method: Literal["GET", "POST"] = "GET"
    headers: dict[str, str] = Field(default_factory=dict, max_length=3)
    dynamic_headers: tuple[Literal["x-client"], ...] = Field(default=(), max_length=1)
    body: dict[str, JsonValue] | None = None
    parameters: tuple[Parameter, ...] = Field(default=(), max_length=12)
    fields: tuple[Pointer, ...] = Field(min_length=1, max_length=24)
    script: str = Field(default="", max_length=8000)

    @field_validator("url")
    @classmethod
    def check_url(cls, url):
        return check_url(url)

    @model_validator(mode="after")
    def safe_request(self):
        for key, value in self.headers.items():
            if key not in PUBLIC_HEADERS or not value or len(value) > 200 or re.search(r"[^ -~]", value):
                raise ValueError("只接受公开的内容协商请求头")
            if key == "content-type" and value.lower().split(";")[0].strip() != "application/json":
                raise ValueError("POST 查询仅支持 JSON 请求体")
        if len(set(self.parameters)) != len(self.parameters) or any(SECRET.search(key) for key in self.parameters):
            raise ValueError("输入字段不能重复或包含凭据")
        if len(set(self.fields)) != len(self.fields) or any(SECRET.search(field) for field in self.fields):
            raise ValueError("返回字段不能重复或包含凭据")
        if self.method == "GET" and self.body is not None:
            raise ValueError("GET 查询不能配置正文")
        if self.body is not None:
            json_without_secrets(self.body)
            if len(json.dumps(self.body, allow_nan=False)) > 12_000:
                raise ValueError("请求正文过大")
        return self


class Catalog(Definition):
    platforms: tuple[Platform, ...] = Field(default=(), max_length=12)
    tools: tuple[Tool, ...] = Field(default=(), max_length=32)

    @model_validator(mode="after")
    def associated_tools(self):
        platforms = {platform.id: platform for platform in self.platforms}
        if len(platforms) != len(self.platforms) or len({tool.id for tool in self.tools}) != len(self.tools):
            raise ValueError("平台或工具标识重复")
        for tool in self.tools:
            platform = platforms.get(tool.platform_id)
            if platform is None or origin(tool.url) != origin(platform.login_url):
                raise ValueError("业务接口须匹配已配置的平台来源")
        return self
