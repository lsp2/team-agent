import hashlib
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4
import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from minio import Minio
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker

from app.identity import Principal, get_principal
from app.personal_files.entries import Entry
from app.personal_files.routes import router as files_router
from app.uploads import router
from app.uploads.service import MAX_SIZE, PART_SIZE, Upload, UploadPart, expire_batch


@pytest.fixture
def upload_environment():
    if os.getenv("UPLOAD_ISOLATED_TEST") != "1":
        pytest.skip("enable the isolated PostgreSQL/MinIO test with UPLOAD_ISOLATED_TEST=1")
    schema = f"uploads_test_{uuid4().hex}"
    admin = create_engine(os.environ["DATABASE_URL"])
    with admin.begin() as connection:
        connection.execute(text(f"CREATE SCHEMA {schema}"))
    engine = create_engine(os.environ["DATABASE_URL"], connect_args={"options": f"-csearch_path={schema}"})
    sessions = sessionmaker(engine)
    minio = Minio(
        os.environ["S3_ENDPOINT"],
        os.environ["S3_ACCESS_KEY"],
        os.environ["S3_SECRET_KEY"],
        secure=os.getenv("S3_SECURE", "").lower() in {"1", "true", "yes"},
    )
    bucket = f"uploads-test-{uuid4().hex}"
    created = False
    try:
        Upload.__table__.create(engine)
        UploadPart.__table__.create(engine)
        Entry.__table__.create(engine)
        minio.make_bucket(bucket)
        created = True
        database = SimpleNamespace(available=True, session=contextmanager(lambda: iter_session(sessions)))
        store = SimpleNamespace(available=True, _client=minio, bucket=bucket)
        app = FastAPI()
        app.state.db = database
        app.state.store = store
        principal = SimpleNamespace(tenant_id="tenant-a", user_id="user-a", permissions={"uploads.read", "uploads.write"})

        def get_test_principal():
            return Principal(principal.tenant_id, principal.user_id, frozenset(principal.permissions), "developer", "Test", "session-a")

        app.dependency_overrides[get_principal] = get_test_principal
        app.include_router(router)
        app.include_router(files_router)
        with TestClient(app) as client:
            yield client, principal, database, store
    finally:
        if created:
            for item in minio._list_multipart_uploads(bucket).uploads or []:
                minio._abort_multipart_upload(bucket, item.object_name, item.upload_id)
            for item in minio.list_objects(bucket, recursive=True):
                minio.remove_object(bucket, item.object_name)
            minio.remove_bucket(bucket)
        engine.dispose()
        with admin.begin() as connection:
            connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        admin.dispose()


def iter_session(sessions):
    with sessions() as session:
        yield session


def send_part(client, upload_id, number, data):
    return client.put(
        f"/uploads/{upload_id}/parts/{number}",
        content=data,
        headers={"X-Part-SHA256": hashlib.sha256(data).hexdigest()},
    )


def begin_upload(client, size, request_id=None, *, personal=False):
    return client.post("/uploads", json={
        "request_id": request_id or str(uuid4()),
        "name": "multipart.txt" if personal else "multipart.bin",
        "size": size, "personal": personal,
    })


def test_upload_resume_and_finalize(upload_environment, monkeypatch):
    client, principal, _, store = upload_environment
    request_id = str(uuid4())
    start = begin_upload(client, PART_SIZE + 4, request_id)
    assert start.status_code == 201, start.text
    upload_id = start.json()["id"]
    path = f"/uploads/{upload_id}"
    assert begin_upload(client, PART_SIZE + 4, request_id).json()["id"] == upload_id
    assert begin_upload(client, PART_SIZE + 5, request_id).status_code == 409

    first = b"A" * PART_SIZE
    assert send_part(client, upload_id, 1, b"short").status_code == 422
    assert send_part(client, upload_id, 2, b"tail").status_code == 200
    assert client.post(f"{path}/complete").status_code == 409
    assert send_part(client, upload_id, 1, first).status_code == 200
    assert send_part(client, upload_id, 1, first).status_code == 200
    assert send_part(client, upload_id, 1, b"B" * PART_SIZE).status_code == 409
    assert [item["number"] for item in client.get(path).json()["parts"]] == [1, 2]

    principal.tenant_id = "tenant-b"
    assert client.get(path).status_code == 404
    assert send_part(client, upload_id, 2, b"tail").status_code == 404
    assert client.delete(path).status_code == 404
    assert client.post(f"{path}/complete").status_code == 404
    principal.tenant_id = "tenant-a"
    principal.user_id = "user-b"
    assert client.get(path).status_code == 404
    principal.user_id = "user-a"
    principal.permissions = {"uploads.read"}
    assert client.post(f"{path}/complete").status_code == 403
    principal.permissions.add("uploads.write")

    original = store._client._complete_multipart_upload

    def lost_response(*args):
        original(*args)
        from urllib3.exceptions import ProtocolError
        raise ProtocolError("simulated response lost after MinIO committed")

    with monkeypatch.context() as patch:
        patch.setattr(store._client, "_complete_multipart_upload", lost_response)
        assert client.post(f"{path}/complete").status_code == 502
    finish = client.post(f"{path}/complete")
    assert finish.status_code == 200, finish.text
    assert finish.json()["status"] == "completed"
    assert client.post(f"{path}/complete").json() == finish.json()
    assert client.delete(path).status_code == 409
    response = store._client.get_object(store.bucket, finish.json()["object_key"])
    try:
        assert hashlib.sha256(response.read()).digest() == hashlib.sha256(first + b"tail").digest()
    finally:
        response.close()
        response.release_conn()


def test_upload_abort_and_expiry(upload_environment):
    client, _, database, store = upload_environment
    aborted = begin_upload(client, 4).json()["id"]
    expired = begin_upload(client, 4).json()["id"]
    assert send_part(client, aborted, 1, b"data").status_code == 200
    assert client.delete(f"/uploads/{aborted}").json()["status"] == "aborted"
    assert client.delete(f"/uploads/{aborted}").json()["status"] == "aborted"
    assert send_part(client, aborted, 1, b"data").status_code == 409
    with database.session() as session:
        session.scalar(select(Upload).where(Upload.id == expired)).expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        session.commit()
    assert send_part(client, expired, 1, b"data").status_code == 410
    assert expire_batch(database, store) == 1
    assert client.get(f"/uploads/{expired}").json()["status"] == "expired"
    assert expire_batch(database, store) == 0
    assert not store._client._list_multipart_uploads(store.bucket).uploads

def test_upload_512_mib_resume_and_object_digest(upload_environment):
    client, _, _, store = upload_environment
    assert begin_upload(client, MAX_SIZE + 1).status_code == 422

    start = begin_upload(client, MAX_SIZE, personal=True)
    assert start.status_code == 201, start.text
    upload = start.json()
    upload_id = upload["id"]
    part_count = upload["part_count"]
    assert part_count == 103
    expected_digest = hashlib.sha256()

    # Interrupt after the first three accepted pieces; resume from a fresh HTTP
    # client using only the server's accepted part list.
    for number in range(1, 4):
        data = bytes([number]) * PART_SIZE
        expected_digest.update(data)
        reply = send_part(client, upload_id, number, data)
        assert reply.status_code == 200, reply.text

    with TestClient(client.app) as resumed:
        view = resumed.get(f"/uploads/{upload_id}").json()
        assert [part["number"] for part in view["parts"]] == [1, 2, 3]
        assert sum(part["size"] for part in view["parts"]) == 3 * PART_SIZE

        for number in range(4, part_count + 1):
            size = min(PART_SIZE, MAX_SIZE - (number - 1) * PART_SIZE)
            data = bytes([number]) * size
            expected_digest.update(data)
            reply = send_part(resumed, upload_id, number, data)
            assert reply.status_code == 200, reply.text
        complete = resumed.post(f"/uploads/{upload_id}/complete")
        assert complete.status_code == 200, complete.text
        attached = resumed.post("/personal-files/uploads", json={"upload_id": upload_id})
        assert attached.status_code == 201 and attached.json()["size"] == MAX_SIZE

    response = store._client.get_object(store.bucket, complete.json()["object_key"])
    try:
        actual_digest = hashlib.sha256()
        actual_size = 0
        for chunk in response.stream(1024**2):
            actual_digest.update(chunk)
            actual_size += len(chunk)
        assert actual_size == MAX_SIZE
        assert actual_digest.digest() == expected_digest.digest()
    finally:
        response.close()
        response.release_conn()


def test_upload_concurrent_calls_and_rejected_bytes(upload_environment):
    from concurrent.futures import ThreadPoolExecutor

    client, _, _, _ = upload_environment
    request_id = str(uuid4())
    with ThreadPoolExecutor(max_workers=4) as workers:
        starts = list(workers.map(lambda _: begin_upload(client, 4, request_id), range(4)))
    assert all(response.status_code == 201 for response in starts), [response.text for response in starts]
    upload_ids = {response.json()["id"] for response in starts}
    assert len(upload_ids) == 1
    upload_id = upload_ids.pop()
    path = f"/uploads/{upload_id}"
    assert send_part(client, upload_id, 2, b"data").status_code == 422
    assert client.put(f"{path}/parts/1", content=b"data", headers={"X-Part-SHA256": "0" * 64}).status_code == 422
    assert client.put(
        f"{path}/parts/1", content=iter((b"12", b"345")), headers={"X-Part-SHA256": "0" * 64},
    ).status_code == 413
    assert client.get(path).json()["parts"] == []

    with ThreadPoolExecutor(max_workers=4) as workers:
        results = list(workers.map(lambda _: send_part(client, upload_id, 1, b"data"), range(4)))
    assert all(response.status_code == 200 for response in results), [response.text for response in results]
    assert len(client.get(path).json()["parts"]) == 1

    with ThreadPoolExecutor(max_workers=4) as workers:
        results = list(workers.map(lambda _: client.post(f"{path}/complete"), range(4)))
    assert all(response.status_code == 200 for response in results), [response.text for response in results]
    assert len({response.json()["etag"] for response in results}) == 1



def test_personal_tree_concurrent_moves_cannot_form_cycle(upload_environment):
    from concurrent.futures import ThreadPoolExecutor

    client, _, _, _ = upload_environment
    endpoint = "/personal-files"
    one = client.post(endpoint + "/folders", json={"name": "One"}).json()["id"]
    two = client.post(endpoint + "/folders", json={"name": "Two"}).json()["id"]
    choices = [(one, two), (two, one)]

    def move(pair):
        return client.post(endpoint + "/move", json={"ids": [pair[0]], "parent_id": pair[1]})

    with ThreadPoolExecutor(max_workers=2) as workers:
        responses = list(workers.map(move, choices))
    assert sorted(response.status_code for response in responses) == [200, 409]
    folders = client.get(endpoint + "/tree").json()["items"]
    assert sum(folder["parent_id"] is None for folder in folders) == 1
