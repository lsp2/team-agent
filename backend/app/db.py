"""PostgreSQL 持久化：模块目录与平台文档元数据。

数据库不可用时保持 available=False，调用方回退到 catalog.json 与 503 响应，
不阻塞服务启动。
"""
from contextlib import contextmanager
from datetime import datetime, timezone
import json
from typing import Iterator

from sqlalchemy import DateTime, Integer, String, Text, create_engine, func, inspect, or_, select, update
from sqlalchemy.engine import Connection, URL
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker


class Base(DeclarativeBase):
    pass


class Module(Base):
    __tablename__ = "modules"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    title: Mapped[str] = mapped_column(String(128))
    group: Mapped[str] = mapped_column(String(64))
    entries: Mapped[str] = mapped_column(Text)
    stage: Mapped[str] = mapped_column(String(32))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )


class Document(Base):
    __tablename__ = "documents"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(256))
    object_key: Mapped[str] = mapped_column(String(256))
    size: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )


class Database:
    def __init__(self, url: str | URL):
        self.url = url
        self.available = False
        self._factory: sessionmaker[Session] | None = None

    def connect(
        self, *, initial_admin_tenant: str = "", initial_admin_password: str = "",
        initial_admin_username: str = "admin",
        initial_department_name: str = "总部", initial_department_code: str = "default",
    ) -> bool:
        if not self.url:
            return False
        try:
            from app.platform_domain import initialize_shared_soul

            engine = create_engine(
                self.url, pool_pre_ping=True, connect_args={"connect_timeout": 3}
            )
            with engine.begin() as connection:
                if engine.dialect.name == "postgresql":
                    connection.exec_driver_sql("SELECT pg_advisory_xact_lock(7305173)")
                new_group_memberships = not inspect(connection).has_table("messenger_group_memberships")
                Base.metadata.create_all(connection)
                if inspect(connection).has_table("model_usage_events") and not any(
                    c["name"] == "context_plan" for c in inspect(connection).get_columns("model_usage_events")
                ):
                    connection.exec_driver_sql("ALTER TABLE model_usage_events ADD COLUMN context_plan JSON")
                if inspect(connection).has_table("messenger_messages"):
                    if "sender_is_agent" not in {column["name"] for column in inspect(connection).get_columns("messenger_messages")}:
                        connection.exec_driver_sql("ALTER TABLE messenger_messages ADD COLUMN sender_is_agent BOOLEAN NOT NULL DEFAULT false")
                        connection.exec_driver_sql(
                            "UPDATE messenger_messages SET sender_is_agent = true WHERE EXISTS ("
                            "SELECT 1 FROM messenger_group_tasks t WHERE t.tenant_id = messenger_messages.tenant_id "
                            "AND t.agent_id = messenger_messages.sender_id AND messenger_messages.conversation_id = 'group:' || t.group_id)")
                    connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_messenger_conversation_time "
                                               "ON messenger_messages (tenant_id, conversation_id, created_at, id)")
                if inspect(connection).has_table("skills") and not any(
                    column["name"] == "copied_from" for column in inspect(connection).get_columns("skills")
                ):
                    connection.exec_driver_sql("ALTER TABLE skills ADD COLUMN copied_from VARCHAR(32)")
                if inspect(connection).has_table("skills") and not any(
                    column["name"] == "shared_from" for column in inspect(connection).get_columns("skills")
                ):
                    connection.exec_driver_sql("ALTER TABLE skills ADD COLUMN shared_from VARCHAR(32)")
                if inspect(connection).has_table("modules"):
                    connection.execute(update(Module).where(Module.id.in_(("skills", "evolution"))).values(stage="已接入"))
                if engine.dialect.name == "postgresql" and inspect(connection).has_table("identity_users"):
                    self._migrate_identity_users(
                        connection, initial_admin_tenant, initial_department_name, initial_department_code,
                    )
                if engine.dialect.name == "postgresql":
                    connection.exec_driver_sql("ALTER TABLE IF EXISTS messenger_group_tasks ADD COLUMN IF NOT EXISTS artifact_ids JSON NOT NULL DEFAULT '[]'")
                    connection.exec_driver_sql("ALTER TABLE IF EXISTS messenger_group_tasks ADD COLUMN IF NOT EXISTS run_input JSON NOT NULL DEFAULT '{}'")
                    connection.exec_driver_sql("ALTER TABLE IF EXISTS messenger_group_tasks ADD COLUMN IF NOT EXISTS authorization_digest VARCHAR(64)")
                    from app.evolution.group_learning import migrate_legacy_group_memories
                    migrate_legacy_group_memories(connection)
                    self._migrate_knowledge(connection)
                    self._migrate_sharing_roles(connection)
                    self._migrate_template_permissions(connection)
                    self._merge_platform_draft_permissions(connection)
                    self._migrate_browser_publish_permission(connection)
                    self._retire_duplicate_sharing_actions(connection)
                    initialize_shared_soul(connection)
                    connection.exec_driver_sql("ALTER TABLE IF EXISTS local_file_processing_records ADD COLUMN IF NOT EXISTS status VARCHAR(16) NOT NULL DEFAULT 'success'")
                    connection.exec_driver_sql("ALTER TABLE IF EXISTS local_file_processing_records ALTER COLUMN status SET DEFAULT 'running'")
                    connection.exec_driver_sql("ALTER TABLE IF EXISTS browser_extension_jobs ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'chat'")
                    connection.exec_driver_sql("ALTER TABLE IF EXISTS automation_runs ADD COLUMN IF NOT EXISTS browser_client_id VARCHAR(36)")
                    connection.exec_driver_sql(
                        "ALTER TABLE IF EXISTS collaboration_boards ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ"
                    )
                    inspector = inspect(connection)
                    if inspector.has_table("identity_audit_events"):
                        audit_columns = {column["name"] for column in inspector.get_columns("identity_audit_events")}
                        if "kind" not in audit_columns:
                            connection.exec_driver_sql(
                                "ALTER TABLE identity_audit_events ADD COLUMN kind VARCHAR(8) NOT NULL DEFAULT '变更'"
                            )
                        if "domains" not in audit_columns:
                            connection.exec_driver_sql(
                                "ALTER TABLE identity_audit_events ADD COLUMN domains VARCHAR(128) NOT NULL DEFAULT ''"
                            )
                            connection.exec_driver_sql(
                                "UPDATE identity_audit_events SET domains = '治理与安全' WHERE domains = ''"
                            )
                    if inspector.has_table("chat_sessions"):
                        session_columns = {column["name"] for column in inspector.get_columns("chat_sessions")}
                        if "unread_turn_id" not in session_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_sessions ADD COLUMN unread_turn_id VARCHAR(32)")
                        if "custom_title" not in session_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_sessions ADD COLUMN custom_title BOOLEAN NOT NULL DEFAULT false")
                        for column in ("branch_from_id", "branch_turn_id"):
                            if column not in session_columns:
                                connection.exec_driver_sql(f"ALTER TABLE chat_sessions ADD COLUMN {column} VARCHAR(32)")
                        if "deleted_at" not in session_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_sessions ADD COLUMN deleted_at TIMESTAMPTZ")
                        if "workspace_folder_id" not in session_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_sessions ADD COLUMN workspace_folder_id VARCHAR(32)")
                        if "pinned_at" not in session_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_sessions ADD COLUMN pinned_at TIMESTAMPTZ")
                    if inspector.has_table("chat_turns"):
                        turn_columns = {column["name"] for column in inspector.get_columns("chat_turns")}
                        if "feedback" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN feedback JSON")
                        if "failure_message" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN failure_message TEXT")
                        if "retry_of" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN retry_of VARCHAR(32)")
                        if "run_input" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN run_input JSON")
                        connection.exec_driver_sql(
                            "CREATE INDEX IF NOT EXISTS ix_chat_turn_retry ON chat_turns "
                            "(conversation_id, retry_of, created_at, id)"
                        )
                        if "context_usage" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN context_usage JSON")
                        if "run_trace" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN run_trace JSON NOT NULL DEFAULT '[]'")
                        if "stop_requested" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN stop_requested BOOLEAN NOT NULL DEFAULT false")
                        if "libraries" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN libraries JSON NOT NULL DEFAULT '[]'")
                        if "questions" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN questions JSON NOT NULL DEFAULT '[]'")
                        if "supplements" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN supplements JSON NOT NULL DEFAULT '{}'")
                        for column in ("started_at", "finished_at"):
                            if column not in turn_columns:
                                connection.exec_driver_sql(f"ALTER TABLE chat_turns ADD COLUMN {column} TIMESTAMPTZ")
                        if "lease_until" not in turn_columns:
                            connection.exec_driver_sql("ALTER TABLE chat_turns ADD COLUMN lease_until TIMESTAMPTZ")
                    self._backfill_skill_bindings(connection)
                from app.identity.service import seed_initial_admin
                from app.skills_domain.builtins import sync_builtin_skills

                with Session(bind=connection) as session:
                    if initial_admin_password:
                        seed_initial_admin(
                            session, initial_admin_tenant, initial_admin_password, initial_admin_username,
                            department_name=initial_department_name, department_code=initial_department_code,
                        )
                        session.flush()
                    if inspect(connection).has_table("messenger_group_memberships"):
                        from app.identity.models import Tenant
                        from app.messenger.membership import sync_memberships
                        from app.messenger.models import GroupMembership
                        if new_group_memberships or session.scalar(select(GroupMembership.user_id).limit(1)) is None:
                            for tenant_id in session.scalars(select(Tenant.id)).all():
                                sync_memberships(session, tenant_id, legacy=True)
                    if inspect(connection).has_table("skills") and inspect(connection).has_table("identity_tenants"):
                        sync_builtin_skills(session)
                        session.flush()
            self._factory = sessionmaker(engine, expire_on_commit=False)
            self.available = True
        except Exception as error:  # 网络、认证或权限问题都退化为不可用
            print(f"[db] 初始化失败，模块目录回退到 catalog.json：{error}", flush=True)
            self.available = False
        return self.available

    @staticmethod
    def _migrate_sharing_roles(connection: Connection) -> None:
        from app.identity.models import Role, User
        from app.identity.service import DEFAULT_PERMISSIONS
        from app.sharing_permissions import DIRECT_TEAM_PERMISSIONS, TEAM_PERMISSIONS
        from uuid import uuid4

        # Mark the permission expansion once per tenant so later explicit role edits remain effective.
        connection.exec_driver_sql("""
            CREATE TABLE IF NOT EXISTS sharing_role_policy_v1 (tenant_id VARCHAR(64) PRIMARY KEY)
        """)
        tenants = connection.exec_driver_sql("""
            INSERT INTO sharing_role_policy_v1 (tenant_id)
            SELECT DISTINCT tenant_id FROM identity_roles
            ON CONFLICT DO NOTHING RETURNING tenant_id
        """).scalars().all()
        for tenant in tenants:
            roles = dict(connection.execute(select(Role.slug, Role.permissions).where(
                Role.tenant_id == tenant, Role.slug.in_(("owner", "developer", "admin")),
            )).all())
            # Legacy bootstrap used the owner slug for an account with unrestricted access.
            # Preserve an existing administrator before turning the legacy owner role into a user role.
            active = (User.tenant_id == tenant, User.enabled.is_(True), User.deleted_at.is_(None))
            if "*" in roles.get("owner", []) and "admin" in roles:
                admin_id = connection.scalar(select(User.id).where(*active, User.role == "admin").limit(1))
                if admin_id is None:
                    legacy = connection.scalar(select(User.id).where(*active, User.role == "owner").order_by(
                        (User.username == "admin").desc(), User.id,
                    ).limit(1))
                    if legacy:
                        connection.execute(update(User).where(User.id == legacy).values(role="admin"))
            for slug, permissions in roles.items():
                baseline = set(permissions)
                if slug == "owner":
                    desired = (set(DEFAULT_PERMISSIONS["owner"]) if "*" in baseline
                               else baseline)
                elif slug == "admin":
                    desired = set(DEFAULT_PERMISSIONS["admin"])
                else:
                    desired = baseline | (TEAM_PERMISSIONS.keys() - DIRECT_TEAM_PERMISSIONS)
                if desired == baseline:
                    continue
                connection.execute(update(Role).where(
                    Role.tenant_id == tenant, Role.slug == slug,
                ).values(permissions=sorted(desired)))
                connection.exec_driver_sql(
                    "INSERT INTO identity_role_revisions (tenant_id, slug, version) VALUES (%s, %s, %s) "
                    "ON CONFLICT (tenant_id, slug) DO UPDATE SET version = EXCLUDED.version",
                    (tenant, slug, uuid4().hex),
                )

    @staticmethod
    def _migrate_template_permissions(connection: Connection) -> None:
        from uuid import uuid4

        from app.identity.models import Role
        from app.identity.service import DEFAULT_PERMISSIONS

        connection.exec_driver_sql("""
            CREATE TABLE IF NOT EXISTS team_template_permission_defaults (tenant_id VARCHAR(64) PRIMARY KEY)
        """)
        tenants = connection.exec_driver_sql("""
            INSERT INTO team_template_permission_defaults (tenant_id)
            SELECT DISTINCT tenant_id FROM identity_roles
            ON CONFLICT DO NOTHING RETURNING tenant_id
        """).scalars().all()
        for tenant in tenants:
            roles = connection.execute(select(Role.slug, Role.permissions).where(Role.tenant_id == tenant)).all()
            for slug, permissions in roles:
                desired = set(permissions) - {"agents.create_template"}
                if slug == "developer":
                    desired.add("agents.request_team_template")
                elif slug == "admin":
                    desired = set(DEFAULT_PERMISSIONS["admin"])
                elif slug != "owner" and "agents.create_template" in permissions:
                    desired.add("agents.create_team_template")
                if desired == set(permissions):
                    continue
                connection.execute(update(Role).where(
                    Role.tenant_id == tenant, Role.slug == slug,
                ).values(permissions=sorted(desired)))
                connection.exec_driver_sql(
                    "INSERT INTO identity_role_revisions (tenant_id, slug, version) VALUES (%s, %s, %s) "
                    "ON CONFLICT (tenant_id, slug) DO UPDATE SET version = EXCLUDED.version",
                    (tenant, slug, uuid4().hex),
                )

    @staticmethod
    def _merge_platform_draft_permissions(connection: Connection) -> None:
        from uuid import uuid4

        from sqlalchemy.dialects.postgresql import JSONB, insert

        from app.identity.models import Role, RoleRevision
        from app.sharing_permissions import PLATFORM_DRAFT_PERMISSION_ALIASES

        aliases = PLATFORM_DRAFT_PERMISSION_ALIASES
        roles = connection.execute(select(Role.tenant_id, Role.slug, Role.permissions).where(or_(*(
            Role.permissions.cast(JSONB).contains([permission]) for permission in aliases
        ))).with_for_update()).all()
        for tenant_id, slug, permissions in roles:
            merged = sorted({aliases.get(permission, permission) for permission in permissions})
            connection.execute(update(Role).where(
                Role.tenant_id == tenant_id, Role.slug == slug,
            ).values(permissions=merged))
            revision = insert(RoleRevision).values(tenant_id=tenant_id, slug=slug, version=uuid4().hex)
            connection.execute(revision.on_conflict_do_update(
                index_elements=[RoleRevision.tenant_id, RoleRevision.slug],
                set_={"version": revision.excluded.version},
            ))

    @staticmethod
    def _migrate_browser_publish_permission(connection: Connection) -> None:
        from uuid import uuid4

        from sqlalchemy.dialects.postgresql import insert

        from app.identity.models import Role, RoleRevision

        tenants = connection.exec_driver_sql("""
            INSERT INTO browser_extension_publish_v1 (tenant_id)
            SELECT tenant_id FROM identity_roles WHERE slug = 'developer'
            ON CONFLICT DO NOTHING RETURNING tenant_id
        """).scalars().all()
        for tenant_id in tenants:
            criteria = (Role.tenant_id == tenant_id, Role.slug == "developer")
            permissions = set(connection.scalar(select(Role.permissions).where(*criteria)))
            if "connectors.browser.publish" in permissions:
                continue
            permissions.add("connectors.browser.publish")
            connection.execute(update(Role).where(*criteria).values(permissions=sorted(permissions)))
            revision = insert(RoleRevision).values(tenant_id=tenant_id, slug="developer", version=uuid4().hex)
            connection.execute(revision.on_conflict_do_update(
                index_elements=[RoleRevision.tenant_id, RoleRevision.slug],
                set_={"version": revision.excluded.version},
            ))

        from sqlalchemy.dialects.postgresql import JSONB

        former = "connectors.data.config.publish"
        roles = connection.execute(select(Role.tenant_id, Role.slug, Role.permissions).where(
            Role.permissions.cast(JSONB).contains([former])
        )).all()
        for tenant_id, slug, permissions in roles:
            merged = (set(permissions) - {former}) | {"connectors.browser.publish"}
            connection.execute(update(Role).where(Role.tenant_id == tenant_id, Role.slug == slug).values(
                permissions=sorted(merged),
            ))
            revision = insert(RoleRevision).values(tenant_id=tenant_id, slug=slug, version=uuid4().hex)
            connection.execute(revision.on_conflict_do_update(
                index_elements=[RoleRevision.tenant_id, RoleRevision.slug],
                set_={"version": revision.excluded.version},
            ))

    @staticmethod
    def _retire_duplicate_sharing_actions(connection: Connection) -> None:
        from uuid import uuid4

        from sqlalchemy.dialects.postgresql import JSONB, insert

        from app.identity.models import Role, RoleRevision
        from app.sharing import Approval
        from app.sharing_permissions import RETIRED_DUPLICATE_SHARING_PERMISSIONS

        # An old unshare approval requested a visibility change. Never convert it into a deletion.
        connection.execute(update(Approval).where(
            Approval.kind.in_(("agent", "team")), Approval.action == "unshare", Approval.status == "pending",
        ).values(
            status="withdrawn", note="平台版取消共享已并入删除，请重新提交删除申请。",
            version=Approval.version + 1, updated_at=datetime.now(timezone.utc),
        ))
        roles = connection.execute(select(Role.tenant_id, Role.slug, Role.permissions).where(or_(*(
            Role.permissions.cast(JSONB).contains([permission])
            for permission in RETIRED_DUPLICATE_SHARING_PERMISSIONS
        )))).all()
        for tenant_id, slug, permissions in roles:
            connection.execute(update(Role).where(Role.tenant_id == tenant_id, Role.slug == slug).values(
                permissions=sorted(set(permissions) - RETIRED_DUPLICATE_SHARING_PERMISSIONS),
            ))
            revision = insert(RoleRevision).values(tenant_id=tenant_id, slug=slug, version=uuid4().hex)
            connection.execute(revision.on_conflict_do_update(
                index_elements=[RoleRevision.tenant_id, RoleRevision.slug],
                set_={"version": revision.excluded.version},
            ))

    @staticmethod
    def _backfill_skill_bindings(connection: Connection) -> None:
        inspector = inspect(connection)
        if not all(inspector.has_table(table) for table in ("agent_definitions", "skills", "skill_agent_bindings")):
            return
        connection.exec_driver_sql("""
            INSERT INTO skill_agent_bindings (tenant_id, agent_id, skill_id, enabled, updated_at)
            SELECT agent.tenant_id, agent.id, skill.id, true, now()
            FROM agent_definitions AS agent
            CROSS JOIN LATERAL jsonb_array_elements_text(
                CASE WHEN jsonb_typeof(agent.capabilities::jsonb -> 'skills') = 'array'
                     THEN agent.capabilities::jsonb -> 'skills' ELSE '[]'::jsonb END
            ) AS configured(skill_id)
            JOIN skills AS skill ON skill.id = configured.skill_id AND skill.tenant_id = agent.tenant_id
                AND (skill.owner_id = agent.owner_id OR skill.visibility = 'team')
            ON CONFLICT (tenant_id, agent_id, skill_id) DO NOTHING
        """)

    @staticmethod
    def _migrate_knowledge(connection: Connection) -> None:
        """Apply knowledge-library migrations while startup holds the advisory lock."""
        inspector = inspect(connection)
        if not inspector.has_table("knowledge_libraries"):
            return
        if inspector.has_table("knowledge_library_documents"):
            connection.exec_driver_sql(
                "CREATE INDEX IF NOT EXISTS ix_knowledge_documents_object_key ON knowledge_library_documents (object_key)"
            )
        if inspector.has_table("knowledge_deliveries"):
            connection.exec_driver_sql("DROP TABLE knowledge_deliveries")
        columns = {column["name"] for column in inspector.get_columns("knowledge_libraries")}
        if "sync_destination" in columns:
            connection.exec_driver_sql("ALTER TABLE knowledge_libraries DROP COLUMN sync_destination")

    @staticmethod
    def _migrate_identity_users(
        connection: Connection, initial_tenant: str = "",
        initial_department_name: str = "总部", initial_department_code: str = "default",
    ) -> None:
        identity = inspect(connection)
        columns = {column["name"]: column for column in identity.get_columns("identity_users")}
        if "department_id" not in columns:
            connection.exec_driver_sql("ALTER TABLE identity_users ADD COLUMN department_id VARCHAR(32)")
        if "deleted_at" not in columns:
            connection.exec_driver_sql("ALTER TABLE identity_users ADD COLUMN deleted_at TIMESTAMPTZ")
        if "archived_role" not in columns:
            connection.exec_driver_sql("ALTER TABLE identity_users ADD COLUMN archived_role VARCHAR(64)")
        if not columns["role"]["nullable"]:
            connection.exec_driver_sql("ALTER TABLE identity_users ALTER COLUMN role DROP NOT NULL")
        if not any(index["name"] == "uq_identity_users_active_username"
                   for index in identity.get_indexes("identity_users")):
            connection.exec_driver_sql(
                "CREATE UNIQUE INDEX uq_identity_users_active_username "
                "ON identity_users (tenant_id, username) WHERE deleted_at IS NULL"
            )
        for constraint in identity.get_unique_constraints("identity_users"):
            if constraint["column_names"] == ["tenant_id", "username"]:
                name = connection.dialect.identifier_preparer.quote(constraint["name"])
                connection.exec_driver_sql(f"ALTER TABLE identity_users DROP CONSTRAINT {name}")
        from uuid import uuid4
        from app.identity.models import Department, Tenant

        departments = Department.__table__
        existing = connection.execute(
            select(departments.c.id, departments.c.tenant_id, departments.c.code,
                   departments.c.parent_id).order_by(departments.c.tenant_id, departments.c.id)
        ).all()
        reserved = {row.code for row in existing if row.code and row.code.strip()}
        seen = set()

        def available_code(identifier: str, preferred: str) -> str:
            code = preferred
            if code in reserved:
                code = f"D-{identifier}"
            while code in reserved:
                code = f"D-{uuid4().hex}"
            reserved.add(code)
            return code

        # Keep existing valid codes and repair missing or duplicate codes before
        # introducing the global uniqueness constraint.
        for row in existing:
            if row.code and row.code.strip() and row.code not in seen:
                seen.add(row.code)
                continue
            preferred = f"D-{row.id}"
            if row.parent_id is None:
                preferred = initial_department_code if row.tenant_id == initial_tenant else "HQ"
            code = available_code(row.id, preferred)
            connection.execute(departments.update().where(departments.c.id == row.id).values(code=code))

        # On upgrades from versions before departments existed, create_all()
        # has already created the new table with a NOT NULL code column.
        roots = {row.tenant_id for row in existing if row.parent_id is None}
        tenant_ids = connection.execute(select(Tenant.id).order_by(Tenant.id)).scalars().all()
        for tenant_id in sorted(tenant_ids, key=lambda value: value != initial_tenant):
            if tenant_id in roots:
                continue
            identifier = uuid4().hex
            name = initial_department_name if tenant_id == initial_tenant else "总部"
            preferred = initial_department_code if tenant_id == initial_tenant else "HQ"
            connection.execute(departments.insert().values(
                id=identifier, tenant_id=tenant_id, name=name,
                code=available_code(identifier, preferred), parent_id=None, manager_user_id=None,
            ))

        connection.exec_driver_sql("""
            UPDATE identity_users u SET department_id = (
                SELECT d.id FROM identity_departments d
                WHERE d.tenant_id = u.tenant_id AND d.parent_id IS NULL
                ORDER BY (d.name = '总部') DESC, d.created_at, d.id
                LIMIT 1
            )
            WHERE u.department_id IS NULL
        """)
        connection.exec_driver_sql("ALTER TABLE identity_users ALTER COLUMN department_id SET NOT NULL")
        connection.exec_driver_sql("ALTER TABLE identity_departments ALTER COLUMN code SET NOT NULL")
        connection.exec_driver_sql(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_identity_department_code ON identity_departments (code)"
        )
        connection.exec_driver_sql("""
            UPDATE identity_departments d
            SET manager_user_id = (
                SELECT u.id FROM identity_users u
                WHERE u.tenant_id = d.tenant_id AND u.enabled = true AND u.deleted_at IS NULL
                ORDER BY (u.role = 'admin') DESC, (u.department_id = d.id) DESC,
                         (u.username = 'admin') DESC, u.username
                LIMIT 1
            )
            WHERE d.manager_user_id IS NULL OR NOT EXISTS (
                SELECT 1 FROM identity_users u
                WHERE u.id = d.manager_user_id AND u.tenant_id = d.tenant_id
                  AND u.enabled = true AND u.deleted_at IS NULL
            )
        """)

    @contextmanager
    def session(self) -> Iterator[Session]:
        if self._factory is None:
            raise RuntimeError("数据库未连接")
        with self._factory() as session:
            yield session

    def seed_modules(self, catalog: list[dict]) -> None:
        if not self.available:
            return
        try:
            with self.session() as session:
                existing = session.scalar(select(func.count()).select_from(Module))
                if existing:
                    for item in catalog:
                        if item["id"] not in ("overview", "chat", "agents", "platform", "approvals", "audit", "departments", "users", "automation", "collaboration", "personal-files", "knowledge", "skills"):
                            continue
                        entries = json.dumps(item["entries"], ensure_ascii=False)
                        if session.get(Module, item["id"]) is None:
                            session.add(Module(id=item["id"], title=item["title"], group=item["group"],
                                               entries=entries, stage=item["stage"]))
                            continue
                        session.execute(update(Module).where(
                            Module.id == item["id"],
                            or_(Module.title != item["title"], Module.stage != item["stage"], Module.entries != entries),
                        ).values(title=item["title"], stage=item["stage"], entries=entries,
                                 updated_at=datetime.now(timezone.utc)))
                    session.commit()
                    return
                for item in catalog:
                    session.add(
                        Module(
                            id=item["id"],
                            title=item["title"],
                            group=item["group"],
                            entries=json.dumps(item["entries"], ensure_ascii=False),
                            stage=item["stage"],
                        )
                    )
                session.commit()
        except Exception as error:
            print(f"[db] 写入模块目录失败：{error}", flush=True)
            self.available = False

    def list_modules(self) -> list[dict] | None:
        if not self.available:
            return None
        try:
            with self.session() as session:
                rows = session.scalars(select(Module).order_by(Module.id)).all()
                return [
                    {
                        "id": row.id,
                        "title": row.title,
                        "group": row.group,
                        "entries": json.loads(row.entries),
                        "stage": row.stage,
                    }
                    for row in rows
                ]
        except Exception as error:
            print(f"[db] 读取模块目录失败：{error}", flush=True)
            return None

    def add_document(self, document_id: str, name: str, object_key: str, size: int) -> None:
        with self.session() as session:
            session.add(
                Document(id=document_id, name=name, object_key=object_key, size=size)
            )
            session.commit()

    def list_documents(self) -> list[dict]:
        with self.session() as session:
            rows = session.scalars(select(Document).order_by(Document.created_at.desc())).all()
            return [
                {
                    "id": row.id,
                    "name": row.name,
                    "size": row.size,
                    "created_at": row.created_at.isoformat(),
                }
                for row in rows
            ]

    def document(self, document_id: str) -> dict | None:
        with self.session() as session:
            row = session.get(Document, document_id)
            if row is None:
                return None
            return {"id": row.id, "name": row.name, "object_key": row.object_key}
