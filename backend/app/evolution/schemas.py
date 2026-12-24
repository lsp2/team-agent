from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Content(Payload):
    title: str = Field(min_length=1, max_length=128)
    trigger: str = Field(min_length=1, max_length=320)
    guidance: str = Field(min_length=1, max_length=2000)
    exceptions: str = Field(default="", max_length=480)
    verification: str = Field(default="", max_length=480)
    evidence: str = Field(default="", max_length=1000)


class Target(Payload):
    agent_id: str = Field(min_length=1, max_length=64)
    direction_id: str | None = Field(default=None, max_length=32)


class Correction(Target):
    content: Content


class Learn(Target):
    kind: Literal["upload", "personal", "knowledge"]
    source_id: UUID
    library_id: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def validate_library(self):
        if (self.library_id is not None) != (self.kind == "knowledge"):
            raise ValueError("请提供资料所属知识库")
        return self


class Decision(Payload):
    action: Literal["approve", "reject", "return"]
    content: Content | None = None
    note: str = Field(default="", max_length=600)


class Release(Target):
    content: Content
    source_note: str = Field(min_length=1, max_length=500)


class ReviewDelete(Payload):
    ids: list[str] = Field(min_length=1, max_length=100)


class Toggle(Payload):
    enabled: bool


class SettingsInput(Payload):
    provider_id: str | None = Field(default=None, max_length=64)
    model: str | None = Field(default=None, max_length=128)
    strategy: Literal["compact", "standard", "full"] = "standard"

    @model_validator(mode="after")
    def validate_model(self):
        if bool(self.provider_id) != bool(self.model):
            raise ValueError("请同时选择供应商和模型")
        return self


class DirectionInput(Payload):
    business: str = Field(default="", max_length=128)
    name: str = Field(min_length=1, max_length=128)
    description: str = Field(min_length=1, max_length=2000)
    method: Literal["criteria", "procedure", "example", "quality"]
