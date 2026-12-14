from datetime import datetime
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, SecretStr, StringConstraints, field_validator, model_validator

from app.identity.creator_names import UserIdentity

Visibility = Literal["private", "team", "private_template", "template"]
PublishStatus = Literal["draft", "published"]
Runtime = Literal["agent", "user"]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
Reference = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]
Profile = Annotated[str, Field(max_length=100_000)]
Version = Annotated[int, Field(ge=1)]


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class ModelConfig(Payload):
    provider_id: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")] | None = None
    provider: str = Field(default="", max_length=128)
    name: str = Field(default="", max_length=128)
    url: HttpUrl | None = None
    multimodal: bool = False
    long_term_memory: bool = False

    @field_validator("url")
    @classmethod
    def url_without_credentials(cls, value):
        if value and (value.username is not None or value.password is not None):
            raise ValueError("模型 URL 不能包含凭证")
        return value


class ModelInput(ModelConfig):
    api_key: SecretStr | None = Field(default=None, max_length=4096)

    @field_validator("api_key")
    @classmethod
    def nonempty_key(cls, value):
        if value is not None and not value.get_secret_value().strip():
            raise ValueError("API Key 不能为空")
        return value


class ModelView(ModelConfig):
    api_key_configured: bool


class Capabilities(Payload):
    tools: list[Reference] = Field(default_factory=list, max_length=100)
    skills: list[Reference] = Field(default_factory=list, max_length=100)
    mcp: list[Reference] = Field(default_factory=list, max_length=100)
    knowledge_bases: list[Reference] = Field(default_factory=list, max_length=100)


    @field_validator("tools")
    @classmethod
    def remove_retired_memory_toolset(cls, value):
        return [tool for tool in value if tool != "memory.manage"]

    @field_validator("mcp")
    @classmethod
    def remove_retired_browser_connector(cls, value):
        return [connector for connector in value if connector != "local.browser_scripts"]


class Profiles(Payload):
    agents: Profile = ""


class AgentFields(Payload):
    name: Name
    description: str = Field(default="", max_length=4096)
    visibility: Visibility = "private"
    runtime: Runtime = "agent"
    tags: list[Reference] = Field(default_factory=list, max_length=100)
    status: PublishStatus = "draft"


class Definition(AgentFields):
    direct: bool = False
    model: ModelInput = Field(default_factory=ModelInput)
    capabilities: Capabilities = Field(default_factory=Capabilities)
    profiles: Profiles = Field(default_factory=Profiles)


class EditFields(Payload):
    version: Version
    name: Name | None = None
    description: Annotated[str, Field(max_length=4096)] | None = None
    visibility: Visibility | None = None
    runtime: Runtime | None = None
    tags: Annotated[list[Reference], Field(max_length=100)] | None = None
    status: PublishStatus | None = None
    model: ModelInput | None = None
    capabilities: Capabilities | None = None
    profiles: Profiles | None = None

    @model_validator(mode="after")
    def reject_null_fields(self) -> Self:
        if any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("配置字段不能为空")
        return self


class Instantiate(EditFields):
    direct: bool = False
    name: Name
    visibility: Literal["private", "team"] | None = None
    status: PublishStatus | None = None


class PublishTemplate(EditFields):
    direct: bool = False


class Summary(AgentFields):
    can_request_team_template: bool
    can_create_team_template: bool
    status: Literal["draft", "published", "pending", "rejected"] | None
    can_delete: bool
    delete_mode: Literal["direct", "approval"] | None = None
    can_share: bool
    can_create_team: bool
    pending_action: str | None = None
    withdraw_approval_id: str | None = None
    creator: UserIdentity | None = None
    creator_username: str | None = None
    id: str
    version: int
    can_edit: bool
    created_at: datetime
    updated_at: datetime


class Detail(Summary):
    model: ModelView
    capabilities: Capabilities
    profiles: Profiles


class AgentList(Payload):
    total: int | None = None
    items: list[Summary]
