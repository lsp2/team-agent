"""Built-in skills available directly from the conversation composer."""

from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
from pathlib import Path

CONNECTOR_SKILL_NAME = "连接器插件开发"
CONNECTOR_SKILL_DESCRIPTION = "为 Team Agent 开发和发布兼容 Win7 Chrome 109 的自定义连接器。"


def connector_skill_id(tenant_id: str) -> str:
    # Preserve IDs saved in conversations created before the skill moved out of the library.
    return sha256(f"builtin:connector-development:{tenant_id}".encode()).hexdigest()[:32]


@dataclass(frozen=True)
class ConversationSkill:
    id: str
    name: str
    content: str


@lru_cache(maxsize=1)
def _connector_skill_content() -> str:
    base = Path(__file__).parent
    instructions = (base / "connector-development.md").read_text(encoding="utf-8")
    template = base / "connector-template"
    examples = []
    for path in sorted(template.iterdir()):
        language = "json" if path.suffix == ".json" else "html" if path.suffix == ".html" else "javascript"
        examples.append(f"### {path.name}\n```{language}\n{path.read_text(encoding='utf-8')}\n```")
    return instructions + "\n\n" + "\n\n".join(examples)


def connector_skill(tenant_id: str) -> ConversationSkill:
    return ConversationSkill(connector_skill_id(tenant_id), CONNECTOR_SKILL_NAME, _connector_skill_content())
