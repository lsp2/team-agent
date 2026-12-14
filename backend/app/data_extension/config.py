"""Stored, shareable definitions for browser-session data tools."""

import json
from math import isfinite
import re
from typing import Annotated, Literal
from urllib.parse import parse_qsl, urlsplit

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, JsonValue, StrictBool, StrictFloat, StrictInt, StrictStr, StringConstraints, field_validator, model_validator

CONNECTOR = "local.data"
CONNECTOR_NAME = "数据接口扩展"
SCRIPT_CONNECTOR = "local.browser_scripts"
SCRIPT_CONNECTOR_NAME = "浏览器远程执行"
Identifier = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,27}$")]
Parameter = Annotated[str, StringConstraints(pattern=r"^[A-Za-z][A-Za-z0-9_.-]{0,48}$")]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Pointer = Annotated[str, StringConstraints(pattern=r"^(?:/(?:[^/~\x00-\x1f]|~[01])*){1,12}$", max_length=160)]
SECRET = re.compile(r"password|passwd|^passcode$|^totp$|code.?2fa|two.?factor|(^|_)otp($|_)|secret|credential|authorization|cookie|token|session.?id|api.?key|csrf|signature|^sid$|^jwt$", re.I)
PROTOTYPE_NAMES = frozenset({"__proto__", "prototype", "constructor"})
QueryScalar = StrictStr | StrictInt | StrictFloat | StrictBool
PUBLIC_HEADERS = frozenset({"accept", "accept-language", "content-type"})


def origin(url):
    parts = urlsplit(str(url))
    return parts.scheme, parts.netloc


def check_url(url, *, allow_fragment=False):
    parts = urlsplit(str(url))
    fragment = parts.fragment
    fragment_query = fragment.partition("?")[2] if "?" in fragment else fragment if "=" in fragment else ""
    if url.username is not None or url.password is not None or (parts.fragment and not allow_fragment):
        raise ValueError("地址不能包含凭据或接口片段")
    if any(SECRET.search(key) for query in (parts.query, fragment_query)
           for key, _ in parse_qsl(query, keep_blank_values=True)):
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


class DataRequest(Definition):
    url: HttpUrl
    method: Literal["GET", "POST"] = "GET"
    headers: dict[str, str] = Field(default_factory=dict, max_length=3)
    dynamic_headers: tuple[Literal["x-client"], ...] = Field(default=(), max_length=1)
    body: dict[str, JsonValue] | None = None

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
        if self.method == "GET" and self.body is not None:
            raise ValueError("GET 查询不能配置正文")
        if self.body is not None:
            json_without_secrets(self.body)
            if len(json.dumps(self.body, allow_nan=False)) > 12_000:
                raise ValueError("请求正文过大")
        return self


class LoginField(Definition):
    name: Parameter
    label: Label
    secret: bool = False
    required: bool = True
    one_time: bool = False


class APILogin(Definition):
    url: HttpUrl
    fields: tuple[LoginField, ...] | None = Field(default=None, min_length=1, max_length=16)
    username_field: Parameter | None = None
    password_field: Parameter | None = None
    code_field: Parameter | None = None
    token_pointer: Pointer | None = None
    dynamic_headers: tuple[Literal["x-client"], ...] = Field(default=(), max_length=1)

    @model_validator(mode="after")
    def valid_login(self):
        check_url(self.url)
        if self.fields is not None:
            if any((self.username_field, self.password_field, self.code_field)):
                raise ValueError("请选择一种登录字段配置")
            fields = [field.name for field in self.fields]
        else:
            if not self.username_field or not self.password_field:
                raise ValueError("请至少配置一个登录字段")
            fields = [self.username_field, self.password_field]
            if self.code_field:
                fields.append(self.code_field)
        if len(set(fields)) != len(fields) or PROTOTYPE_NAMES.intersection(fields):
            raise ValueError("登录字段名称无效或重复")
        return self


class ProbeSuccess(Definition):
    pointer: Pointer
    value: QueryScalar

    @model_validator(mode="after")
    def public_value(self):
        if SECRET.search(self.pointer) or (isinstance(self.value, str) and len(self.value) > 200):
            raise ValueError("请配置公开的验证结果字段和匹配值")
        if type(self.value) is float and not isfinite(self.value):
            raise ValueError("验证匹配值须为有效数字")
        return self


def same_endpoint(left, right):
    return origin(left) == origin(right) and urlsplit(str(left)).path == urlsplit(str(right)).path


class Platform(Definition):
    id: Identifier
    name: Label
    login_url: HttpUrl
    probe_url: HttpUrl | None = None
    probe: DataRequest | None = None
    api_login: APILogin | None = None
    probe_success: ProbeSuccess | None = None

    @model_validator(mode="after")
    def same_site(self):
        login = check_url(self.login_url, allow_fragment=True)
        if self.probe is not None and self.probe_url is not None:
            raise ValueError("只能配置一个登录验证请求")
        probe = self.probe.url if self.probe else self.probe_url
        if probe and origin(check_url(probe)) != origin(login):
            raise ValueError("登录验证地址须和登录页同源")
        if self.probe_success and not probe:
            raise ValueError("请配置验证接口")
        if self.api_login:
            if origin(self.api_login.url) != origin(login):
                raise ValueError("登录接口须与登录页同源")
            if not probe or not self.probe_success or same_endpoint(self.api_login.url, probe):
                raise ValueError("接口登录须配置独立的验证接口和成功条件")
        return self


class QueryParameter(Definition):
    name: Parameter
    type: Literal["string", "integer", "number", "boolean"] = "string"
    required: bool = False
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)] = ""
    default: QueryScalar | None = None
    body_pointer: Pointer | None = None

    @property
    def body_path(self):
        if self.body_pointer is None:
            return ()
        return tuple(part.replace("~1", "/").replace("~0", "~") for part in self.body_pointer[1:].split("/"))

    def accepts(self, value):
        if self.type == "string":
            return isinstance(value, str) and (not self.required or bool(value)) and len(value) <= 500
        if self.type == "boolean":
            return isinstance(value, bool)
        if type(value) is int:
            return abs(value) <= 2**53 - 1
        if type(value) is not float or not isfinite(value):
            return False
        if value.is_integer():
            return abs(value) <= 2**53 - 1
        return self.type == "number"

    @model_validator(mode="after")
    def public_parameter(self):
        if self.name in PROTOTYPE_NAMES or SECRET.search(self.name):
            raise ValueError("请求参数不能包含凭据或保留字段")
        if any(not part or part in PROTOTYPE_NAMES or SECRET.search(part) for part in self.body_path):
            raise ValueError("正文参数路径不能包含凭据、保留或空字段")
        if self.default is not None and not self.accepts(self.default):
            raise ValueError("默认值必须与查询参数类型一致")
        return self

    def input_schema(self):
        schema = {"type": self.type}
        if self.type == "string":
            schema["maxLength"] = 500
            if self.required:
                schema["minLength"] = 1
        if self.description:
            schema["description"] = self.description
        if self.default is not None and not self.required:
            schema["default"] = self.default
        return schema


class ReturnField(Definition):
    pointer: Pointer
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)] | None = None

    @model_validator(mode="after")
    def public_result(self):
        if SECRET.search(self.pointer) or (self.name and (self.name in PROTOTYPE_NAMES or SECRET.search(self.name))):
            raise ValueError("返回字段不能包含凭据或保留名称")
        return self

    @property
    def output_name(self):
        return self.name or self.pointer


class Tool(DataRequest):
    id: Identifier
    platform_id: Identifier
    name: Label
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
    parameters: tuple[QueryParameter, ...] = Field(default=(), max_length=32)
    fields: tuple[ReturnField, ...] = Field(min_length=1, max_length=24)
    script: str = Field(default="", max_length=8000)
    browser_script: Literal["page_headings", "table_rows"] | None = None

    @field_validator("url")
    @classmethod
    def check_url(cls, url):
        return url

    @field_validator("parameters", "fields", mode="before")
    @classmethod
    def accept_legacy_fields(cls, value, info):
        if not isinstance(value, (list, tuple)):
            return value
        key = "name" if info.field_name == "parameters" else "pointer"
        return [{key: item} if isinstance(item, str) else item for item in value]

    @model_validator(mode="after")
    def unique_fields(self):
        check_url(self.url, allow_fragment=self.browser_script is not None)
        if self.browser_script:
            if self.method != "GET" or self.headers or self.dynamic_headers or self.body is not None or self.script:
                raise ValueError("浏览器脚本工具只接受扩展内置入口和页面地址")
            expected = () if self.browser_script == "page_headings" else ("table_number",)
            if (tuple(parameter.name for parameter in self.parameters) != expected or any(
                    parameter.type != "integer" or parameter.body_pointer is not None or not parameter.required
                    or parameter.default is not None for parameter in self.parameters)):
                raise ValueError("浏览器脚本参数必须匹配内置入口")
        if len({parameter.name for parameter in self.parameters}) != len(self.parameters):
            raise ValueError("请求参数名称不能重复")
        body_paths = [parameter.body_path for parameter in self.parameters if parameter.body_pointer is not None]
        if body_paths and self.method != "POST":
            raise ValueError("仅 POST 可以配置正文参数")
        for index, path in enumerate(body_paths):
            if any(path[:len(existing)] == existing or existing[:len(path)] == path for existing in body_paths[:index]):
                raise ValueError("正文参数路径不能重复或互相包含")
        if (len({field.pointer for field in self.fields}) != len(self.fields) or
                len({field.output_name for field in self.fields}) != len(self.fields)):
            raise ValueError("返回路径和输出名称不能重复")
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
            if any(other.api_login and same_endpoint(tool.url, other.api_login.url) for other in self.platforms):
                raise ValueError("登录接口不能作为业务工具发布")
        return self
