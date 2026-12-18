from types import SimpleNamespace

from fastapi import HTTPException
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.uploads.service import Upload
from app.personal_files.entries import Entry, create_entry, move_entries, list_entries, validate_name


def test_move_rejects_cycles_and_cross_account_targets(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'files.db'}")
    Upload.__table__.create(engine)
    Entry.__table__.create(engine)
    actor = SimpleNamespace(tenant_id="tenant", user_id="owner")
    other = SimpleNamespace(tenant_id="tenant", user_id="other")
    with Session(engine) as db, db.begin():
        parent = create_entry(db, actor, "", "父目录")
        child = create_entry(db, actor, parent.id, "子目录")
        outsider = create_entry(db, other, "", "其他人的目录")
        with pytest.raises(HTTPException) as cycle:
            move_entries(db, actor, [parent.id], child.id)
        assert cycle.value.status_code == 409
        with pytest.raises(HTTPException) as forbidden:
            move_entries(db, actor, [child.id], outsider.id)
        assert forbidden.value.status_code == 404
        move_entries(db, actor, [child.id], "")
        assert {row["name"] for row in list_entries(db, actor, "")["items"]} == {"父目录", "子目录"}
    engine.dispose()


@pytest.mark.parametrize("name", ["..", "a/b", "C:秘密.txt", "CON.txt", "末尾.", "末尾 ", "x\x00y"])
def test_invalid_windows_names(name):
    with pytest.raises(HTTPException):
        validate_name(name)


def test_http_archive_contains_nested_files_and_empty_folders(tmp_path):
    from datetime import timedelta
    from io import BytesIO
    from uuid import uuid4
    from zipfile import ZipFile

    from fastapi.testclient import TestClient

    from app.personal_files.routes import router
    from app.uploads.service import PERSONAL_UPLOAD_PREFIX, now
    from test_platform_providers import make_client

    class Body(BytesIO):
        def stream(self, size):
            while block := self.read(size):
                yield block

        def release_conn(self):
            pass

    app, _, engine = make_client(tmp_path)
    Upload.__table__.create(engine)
    key = PERSONAL_UPLOAD_PREFIX + "test"
    objects = SimpleNamespace(get_object=lambda bucket, name, length=0: Body({key: b"report"}[name]))
    app.state.store = SimpleNamespace(available=True, bucket="test", _client=objects)

    from dataclasses import replace
    from fastapi import Request
    from app.identity import get_principal

    original = app.dependency_overrides[get_principal]

    def principal(request: Request):
        actor = original(request)
        return replace(actor, permissions=actor.permissions | {"uploads.read", "uploads.write"})

    app.dependency_overrides[get_principal] = principal
    app.include_router(router, prefix="/api/v1")
    upload_id = uuid4()
    with app.state.db.session() as db, db.begin():
        db.add(Upload(id=upload_id, tenant_id="tenant-a", user_id="owner", request_id=uuid4(),
                      name="原报告.txt", size=6, content_type="text/plain", status="completed",
                      object_key=key, expires_at=now() + timedelta(hours=1)))

    path = "/api/v1/personal-files"
    try:
        with TestClient(app) as api:
            root = api.post(path + "/folders", json={"name": "资料"}).json()
            sub = api.post(path + "/folders", json={"name": "子目录", "parent_id": root["id"]}).json()
            assert api.post(path + "/folders", json={"name": "空目录", "parent_id": sub["id"]}).status_code == 201
            result = api.post(path + "/uploads", json={"upload_id": str(upload_id), "parent_id": sub["id"]})
            assert result.status_code == 201, result.text
            file = result.json()
            assert api.post(path + "/uploads", json={"upload_id": str(upload_id), "parent_id": sub["id"]}).json()["id"] == file["id"]
            assert api.patch(path + "/entries/" + file["id"], json={"name": "报告.txt"}).status_code == 200
            current = api.get(path + "/entries", params={"parent_id": sub["id"], "q": "报告", "sort": "time", "reverse": True})
            assert [item["name"] for item in current.json()["items"]] == ["报告.txt"]
            recursive = api.get(path + "/entries", params={"parent_id": root["id"], "q": "报告"})
            assert [(item["id"], item["parent_id"]) for item in recursive.json()["items"]] == [(file["id"], sub["id"])]
            assert [item["name"] for item in api.get(path + "/entries", params={"q": "报告"}).json()["items"]] == ["报告.txt"]
            assert [item["name"] for item in api.get(path + "/entries", params={"parent_id": root["id"]}).json()["items"]] == ["子目录"]

            archive = api.get(path + "/archive", params=[("ids", root["id"]), ("ids", file["id"])])
            assert archive.status_code == 200, archive.text
            with ZipFile(BytesIO(archive.content)) as output:
                assert set(output.namelist()) == {"资料/", "资料/子目录/", "资料/子目录/空目录/", "资料/子目录/报告.txt"}
                assert output.read("资料/子目录/报告.txt") == b"report"

            download = path + "/entries/" + file["id"] + "/download"
            assert api.get(download).content == b"report"
            assert api.get(download, headers={"x-test-user": "reader"}).status_code == 404
            removed = api.post(path + "/delete", json={"ids": [root["id"], file["id"]]})
            assert removed.status_code == 200 and removed.json()["count"] == 4
            assert api.get(download).status_code == 404
            assert api.get(path + "/tree").json()["items"] == []
            with app.state.db.session() as db:
                assert db.get(Upload, upload_id).status == "deleting"
    finally:
        engine.dispose()


def test_agent_personal_tools_use_live_owner_and_legacy_toolset(tmp_path, monkeypatch):
    from dataclasses import replace
    from uuid import uuid4

    from app.agents_domain.models import AgentRecord
    from app.chat import ChatSession, ChatTurn
    from app.identity import Principal
    from app.personal_files.tools import execute_personal_tool
    from test_platform_providers import make_client

    app, _, engine = make_client(tmp_path)
    for table in (Upload.__table__, ChatSession.__table__, ChatTurn.__table__):
        table.create(engine)
    actor = Principal("tenant-a", "owner", frozenset({"agents.read", "uploads.read", "uploads.write"}),
                      "owner", "Owner", "session")
    monkeypatch.setattr("app.personal_files.tools.principal_for_digest", lambda db, digest: actor)
    with app.state.db.session() as db, db.begin():
        db.add(AgentRecord(id="agent", tenant_id="tenant-a", owner_id="owner", name="Agent", description="",
                           visibility="private", status="published", tags=[], runtime="agent", model={}, profiles={},
                           capabilities={"tools": ["documents.process"]}))
        db.add(ChatSession(id="conversation", tenant_id="tenant-a", owner_id="owner", agent_id="agent", agent_name="Agent"))
        db.flush()
        db.add(ChatTurn(id="turn", conversation_id="conversation", request_id=str(uuid4()), text="files", model="model",
                        max_steps=1, skills=[], attachments=[]))
        create_entry(db, replace(actor, user_id="other"), "", "其他账号的目录")

    def tool(name, arguments):
        return execute_personal_tool(app.state.db, None, "digest", "conversation", "turn", name, arguments)

    try:
        from app.personal_files.sources import conversation_folder
        with app.state.db.session() as db:
            session = db.get(ChatSession, "conversation")
            assert conversation_folder(db, actor, session) is None
        assert tool("list_personal_files", "{}")["items"] == []
        created = tool("operate_personal_files", '{"action":"mkdir","name":"我的目录"}')
        assert created["name"] == "我的目录"
        visible = tool("list_personal_files", "{}")
        assert [item["name"] for item in visible["items"]] == ["我的目录"]
        with app.state.db.session() as db, db.begin():
            session = db.get(ChatSession, "conversation")
            automatic = conversation_folder(db, actor, session)
            assert automatic.parent_id == ""
            assert db.get(Entry, created["id"]).parent_id == automatic.id
            chosen = create_entry(db, actor, "", "Chosen workspace")
            session.workspace_folder_id = chosen.id
            chosen_id = chosen.id
        assert tool("list_personal_files", "{}")["items"] == []
        another = tool("operate_personal_files", '{"action":"mkdir","name":"child"}')
        with app.state.db.session() as db:
            assert db.get(Entry, another["id"]).parent_id == chosen_id
        assert [item["name"] for item in tool("list_personal_files", "{}")["items"]] == ["child"]
        root_items = tool("list_personal_files", '{"workspace":false}')["items"]
        assert {item["id"] for item in root_items} == {automatic.id, chosen_id}
        download = tool("download_personal_files", '{"ids":["' + created["id"] + '"]}')
        assert download["download_url"].endswith("/archive?ids=" + created["id"])
        actor = replace(actor, permissions=frozenset({"agents.read", "uploads.read"}))
        deletion = tool("operate_personal_files", '{"action":"delete","ids":["' + created["id"] + '"]}')
        assert deletion["error"] == "当前账号无权修改个人网盘"
        assert len(tool("list_personal_files", "{}")["items"]) == 1
    finally:
        engine.dispose()


def test_personal_upload_accepts_platform_formats_only():
    from uuid import uuid4

    from pydantic import ValidationError

    from app.uploads import InitiateUpload

    InitiateUpload(request_id=uuid4(), name="data.XLSX", size=123, personal=True)
    InitiateUpload(request_id=uuid4(), name="connector.zip", size=123)
    with pytest.raises(ValidationError, match="平台暂不支持"):
        InitiateUpload(request_id=uuid4(), name="unsupported.exe", size=123, personal=True)



def test_mentions_are_file_only_tenant_scoped_and_limited(tmp_path):
    from datetime import timedelta
    from uuid import uuid4

    from app.personal_files.entries import mention_files, read_file_references
    from app.uploads.service import now

    engine = create_engine(f"sqlite:///{tmp_path / 'mentions.db'}")
    Upload.__table__.create(engine)
    Entry.__table__.create(engine)
    owner = SimpleNamespace(tenant_id="tenant", user_id="owner", allows=lambda permission: True)
    guest = SimpleNamespace(tenant_id="tenant", user_id="guest", allows=lambda permission: True)
    with Session(engine) as db, db.begin():
        folder = create_entry(db, owner, "", "匹配目录")
        sub = create_entry(db, owner, folder.id, "二级")
        outsider = create_entry(db, guest, "", "其他账号")
        for index in range(12):
            upload_id = uuid4()
            db.add(Upload(id=upload_id, tenant_id=owner.tenant_id, user_id=owner.user_id, request_id=uuid4(),
                          name=f"匹配{index}.txt", size=1, content_type="text/plain", status="completed",
                          object_key=f"sample/{index}", expires_at=now() + timedelta(hours=1)))
            create_entry(db, owner, sub.id, f"匹配{index}.txt", upload_id=upload_id)
        results = mention_files(db, owner, "匹配")
        assert len(results) == 10
        assert all(item["name"].endswith(".txt") and item["content_type"] == "text/plain" for item in results)
        assert all(item["location"] == "根目录 / 匹配目录 / 二级" for item in results)
        assert mention_files(db, guest, "匹配") == []
        with pytest.raises(HTTPException) as denied:
            read_file_references(db, guest, [results[0]["id"]])
        assert denied.value.status_code == 404
        with pytest.raises(HTTPException):
            read_file_references(db, guest, [outsider.id])
    engine.dispose()
