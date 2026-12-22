from datetime import timedelta
from io import BytesIO
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from app.chat import ChatSession, ChatTurn
from app.uploads.service import Upload, expire_batch, now
from test_platform_providers import make_client


class MemoryObjects:
    def __init__(self):
        self.objects = {}
        self.writes = 0

    def put_object(self, bucket, key, stream, length, *, content_type):
        self.writes += 1
        self.objects[key] = stream.read(length)
        return SimpleNamespace(etag="saved")

    def get_object(self, bucket, key, *, length):
        class Body(BytesIO):
            def release_conn(self):
                pass

        return Body(self.objects[key][:length])

    def remove_object(self, bucket, key):
        self.objects.pop(key, None)


def test_save_file_is_durable_idempotent_and_scoped(tmp_path):
    from app.chat import read_session_references, read_uploads, FileReference
    from app.chat_files import SaveFileInput, replace_current_session_file, save_session_file

    app, _, engine = make_client(tmp_path)
    for table in (ChatSession, ChatTurn, Upload):
        table.__table__.create(engine)
    database = app.state.db
    caller = SimpleNamespace(tenant_id="tenant-a", user_id="owner", allows=lambda permission: True)
    session_id, turn_id = uuid4().hex, uuid4().hex
    with database.session() as db:
        db.add(ChatSession(id=session_id, tenant_id="tenant-a", owner_id="owner",
                           agent_id="agent", agent_name="Agent", title="会话"))
        db.flush()
        db.add(ChatTurn(id=turn_id, conversation_id=session_id, request_id=str(uuid4()),
                        text="保存文件", model="model", max_steps=8, skills=[], attachments=[]))
        db.commit()

    def authorize(db):
        return caller, db.get(ChatTurn, turn_id)

    sdk = MemoryObjects()
    store = SimpleNamespace(available=True, _client=sdk, bucket="test")
    args = SaveFileInput(name="计划.md", content="# 团队计划")
    checked = save_session_file(database, store, authorize, session_id, turn_id,
                                SaveFileInput(name="test.md", content="trial", validate_only=True))
    assert checked["validated"] and not checked["saved"] and "id" not in checked
    assert sdk.writes == 0
    with database.session() as db:
        assert not db.get(ChatTurn, turn_id).attachments
    created = save_session_file(database, store, authorize, session_id, turn_id, args)
    repeated = save_session_file(database, store, authorize, session_id, turn_id, args)
    assert created == repeated and sdk.writes == 1
    assert created["name"] == "计划.md" and created["origin"] == "generated"
    with database.session() as db:
        items = db.get(ChatTurn, turn_id).attachments
        assert len(items) == 1
        assert sdk.objects[items[0]["key"]] == "# 团队计划".encode()
        ref = FileReference(turn_id=turn_id, file_id=created["id"])
        assert read_session_references(db, caller, session_id, [ref])[0]["id"] == created["id"]
        with pytest.raises(HTTPException):
            read_session_references(db, caller, uuid4().hex, [ref])
        with pytest.raises(HTTPException):
            read_uploads(db, caller, [ref.file_id])

    replacement = save_session_file(database, store, authorize, session_id, turn_id,
                                    SaveFileInput(name="计划.md", content="新版"))
    assert replacement["id"] != created["id"]
    copy = save_session_file(database, store, authorize, session_id, turn_id,
                             SaveFileInput(name="副本.md", source_file_id=created["id"]))
    assert copy["size"] == created["size"]

    # A connector is published through the same durable session/personal-file path.
    from app.chat_files import ArchiveEntry
    from app.custom_connectors import read_catalog
    entries = connector_sources()
    package_args = SaveFileInput(name="connector-1.0.0.zip", entries=[ArchiveEntry(**entry) for entry in entries])
    package = save_session_file(database, store, authorize, session_id, turn_id, package_args)
    assert package["content_type"] == "application/zip"
    assert save_session_file(database, store, authorize, session_id, turn_id, package_args) == package
    with database.session() as db:
        from app.personal_files.entries import origin_entry
        from app.personal_files.sources import chat_origin
        entry = origin_entry(db, caller, chat_origin(session_id, package["id"]))
        assert entry is not None and entry.name == package["name"]
        upload = db.get(Upload, UUID(package["id"]))
        assert read_catalog(sdk.objects[upload.object_key], "1.0.0").id == "example_echo"

    with database.session() as db:
        source = db.get(ChatTurn, turn_id).attachments[0]
        count = len(db.get(ChatTurn, turn_id).attachments)
    edited = replace_current_session_file(database, store, authorize, session_id, turn_id,
                                          source, "text/markdown", b"Revised document")
    assert edited["id"] == created["id"]
    with database.session() as db:
        attachments = db.get(ChatTurn, turn_id).attachments
        assert len(attachments) == count
        assert sdk.objects[attachments[0]["key"]] == b"Revised document"
        assert db.get(Upload, UUID(edited["id"])).object_key == attachments[0]["key"]
    with pytest.raises(HTTPException, match="文件已发生变化"):
        replace_current_session_file(database, store, authorize, session_id, turn_id,
                                     source, "text/markdown", b"Stale revision")

    checks = 0

    def revoke_during_save(db):
        nonlocal checks
        checks += 1
        if checks == 2:
            raise HTTPException(403, "权限已撤销")
        return authorize(db)

    with pytest.raises(HTTPException, match="权限已撤销"):
        save_session_file(database, store, revoke_during_save, session_id, turn_id,
                          SaveFileInput(name="未授权.md", content="正文"))
    with database.session() as db:
        pending = db.query(Upload).filter_by(status="saving").one()
        pending.expires_at = now() - timedelta(seconds=1)
        key = pending.object_key
        assert key not in {item["key"] for item in db.get(ChatTurn, turn_id).attachments}
        db.commit()
    assert key in sdk.objects
    assert expire_batch(database, store) == 1
    assert key not in sdk.objects


def connector_sources():
    from pathlib import Path
    template = Path(__file__).parents[1] / "app/skills_domain/builtins/connector-template"
    return [{"path": path.name, "content": path.read_text().replace("__BUILD_ID__", "a" * 32)
             .replace("__CONNECTOR_ID__", "example_echo")} for path in sorted(template.iterdir())]


def test_connector_archive_rejects_incomplete_package():
    from app.chat_files import ArchiveEntry, connector_archive
    entries = [ArchiveEntry(**entry) for entry in connector_sources() if entry["path"] != "content.js"]
    with pytest.raises(HTTPException, match="引用文件缺失"):
        connector_archive(entries)
    entries = [ArchiveEntry(**entry) for entry in connector_sources() if entry["path"] != "team-agent-connector.json"]
    with pytest.raises(HTTPException):
        connector_archive(entries)


@pytest.mark.parametrize("path", ["../background.js", "/background.js", "a\\b.js", "a//b.js", "a/./b.js"])
def test_connector_entry_rejects_unsafe_paths(path):
    from app.chat_files import ArchiveEntry
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        ArchiveEntry(path=path, content="source")


def test_connector_save_has_unambiguous_input_and_bundled_guidance():
    from app.chat_files import SaveFileInput
    from app.skills_domain.builtins import connector_skill
    from pydantic import ValidationError
    sources = connector_sources()
    with pytest.raises(ValidationError):
        SaveFileInput(name="plugin.zip", content="fake ZIP", entries=sources)
    with pytest.raises(ValidationError):
        SaveFileInput(name="plugin.zip", entries=[sources[0], sources[0]])
    guidance = connector_skill("test").content
    assert "save_session_file" in guidance
    for source in sources:
        assert "### " + source["path"] in guidance
    assert "当前会话目录" in guidance
