from dataclasses import dataclass
import os


@dataclass(frozen=True)
class Settings:
    model_url: str = ""
    model_key: str = ""
    kb_url: str = ""
    kb_key: str = ""
    token: str = ""
    tenant: str = "workspace"
    actor: str = "integration-client"

    @classmethod
    def from_env(cls):
        return cls(model_url=os.getenv("MODEL_BASE_URL", ""), model_key=os.getenv("MODEL_API_KEY", ""),
                   kb_url=os.getenv("KB_BASE_URL", ""), kb_key=os.getenv("KB_API_KEY", ""),
                   token=os.getenv("INTEGRATION_TOKEN", ""), tenant=os.getenv("TENANT_ID", "workspace"),
                   actor=os.getenv("SERVICE_ACTOR", "integration-client"))
