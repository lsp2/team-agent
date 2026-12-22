from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, StringConstraints
from typing import Annotated

from app.identity.creator_names import UserIdentity

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class UrlImport(Payload):
    url: HttpUrl


class HubImport(Payload):
    id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]


class BindingUpdate(Payload):
    enabled: bool


class SkillSummary(Payload):
    creator: UserIdentity | None = None
    creator_username: str | None = None
    id: str
    name: str
    description: str
    source: Literal["personal", "team"]
    is_builtin: bool
    from_skillhub: bool = False
    from_share: bool = False
    is_added: bool = False
    can_delete: bool = False
    owner_id: str
    used: bool
    bound_agents: int = 0
    can_edit: bool
    created_at: datetime


class SkillPackageFile(Payload):
    path: str
    size: int


class SkillView(SkillSummary):
    content: str
    files: list[SkillPackageFile] = Field(default_factory=list)


class SkillList(Payload):
    items: list[SkillSummary]
    total: int


class AgentView(Payload):
    id: str
    name: str
    visibility: str
    bindings: int
    enabled_bindings: int
    can_edit: bool
    pending_action: str | None = None
    withdraw_approval_id: str | None = None


class AgentList(Payload):
    items: list[AgentView]
    total: int


class HubConflictQuery(Payload):
    skill_ids: list[str]


class HubConflict(Payload):
    skill_id: str
    name: str
    conflict_name: str
    owner: Literal["self", "other"]


class HubConflictList(Payload):
    items: list[HubConflict]


class PublishCheck(Payload):
    status: Literal["ok", "duplicate", "blocked"]
    conflict_name: str | None = None


class SkillBindingView(Payload):
    id: str
    name: str
    description: str
    enabled: bool
    source: Literal["personal", "team"]
    is_builtin: bool
    created_at: datetime


class AgentSkills(Payload):
    agent_id: str
    total: int
    items: list[SkillBindingView]
