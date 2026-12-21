from dataclasses import dataclass, field
import os
from zoneinfo import ZoneInfo

from sqlalchemy.engine import URL

from .local_connectors import LocalMcpConnector, parse_connectors


DEFAULT_USER_PASSWORD = "beida@2026"


@dataclass(frozen=True)
class Settings:
    model_url: str = ""
    model_key: str = ""
    kb_url: str = ""
    kb_key: str = ""
    token: str = ""
    tenant: str = "workspace"
    actor: str = "integration-client"
    database_url: str | URL = ""
    s3_endpoint: str = ""
    s3_access_key: str = ""
    s3_secret_key: str = ""
    s3_bucket: str = "agent-dev"
    s3_secure: bool = False
    skills_hub_url: str = ""
    skills_url_allowlist: str = ""
    local_mcp_connectors: tuple[LocalMcpConnector, ...] = field(default=(), repr=False)
    initial_admin_username: str = "admin"
    initial_department_name: str = "总部"
    initial_department_code: str = "default"
    initial_admin_password: str = field(default="", repr=False)
    automation_timezone: str = "Asia/Shanghai"
    default_user_password: str = field(default=DEFAULT_USER_PASSWORD, repr=False)
    app_name: str = "智能体工作台"

    def __post_init__(self):
        ZoneInfo(self.automation_timezone)
        if not 1 <= len(self.initial_department_name.strip()) <= 128:
            raise ValueError("INITIAL_DEPARTMENT_NAME 长度必须为 1 到 128 个字符")
        if not 1 <= len(self.initial_department_code.strip()) <= 64:
            raise ValueError("INITIAL_DEPARTMENT_CODE 长度必须为 1 到 64 个字符")

    @classmethod
    def from_env(cls):
        database_url = os.getenv("DATABASE_URL", "")
        if not database_url and (database_host := os.getenv("POSTGRES_HOST")):
            database_url = URL.create(
                "postgresql+psycopg",
                username=os.environ["POSTGRES_USER"],
                password=os.environ["POSTGRES_PASSWORD"],
                host=database_host,
                database=os.environ["POSTGRES_DB"],
            )
        return cls(
            model_url=os.getenv("MODEL_BASE_URL", ""),
            model_key=os.getenv("MODEL_API_KEY", ""),
            kb_url=os.getenv("KB_BASE_URL", ""),
            kb_key=os.getenv("KB_API_KEY", ""),
            token=os.getenv("INTEGRATION_TOKEN", ""),
            tenant=os.getenv("TENANT_ID", "workspace"),
            actor=os.getenv("SERVICE_ACTOR", "integration-client"),
            database_url=database_url,
            s3_endpoint=os.getenv("S3_ENDPOINT", ""),
            s3_access_key=os.getenv("S3_ACCESS_KEY", ""),
            s3_secret_key=os.getenv("S3_SECRET_KEY", ""),
            s3_bucket=os.getenv("S3_BUCKET", "agent-dev"),
            s3_secure=os.getenv("S3_SECURE", "").lower() in {"1", "true", "yes"},
            skills_hub_url=os.getenv("SKILLS_HUB_URL", ""),
            skills_url_allowlist=os.getenv("SKILLS_URL_ALLOWLIST", ""),
            local_mcp_connectors=parse_connectors(os.getenv("LOCAL_MCP_CONNECTORS", "")),
            initial_admin_username=os.getenv("INITIAL_ADMIN_USERNAME", "admin"),
            initial_department_name=os.getenv("INITIAL_DEPARTMENT_NAME", "总部").strip(),
            initial_department_code=os.getenv("INITIAL_DEPARTMENT_CODE", "default").strip(),
            initial_admin_password=os.getenv("INITIAL_ADMIN_PASSWORD", ""),
            automation_timezone=os.getenv("AUTOMATION_TIMEZONE", "Asia/Shanghai"),
            default_user_password=os.getenv("DEFAULT_USER_PASSWORD", DEFAULT_USER_PASSWORD),
            app_name=os.getenv("APP_NAME", "").strip() or "智能体工作台",
        )
