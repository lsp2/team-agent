import base64
import pytest
import json
import struct
from zlib import crc32
from io import BytesIO
from types import SimpleNamespace
from zipfile import ZipFile

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Request
from fastapi.testclient import TestClient

from app.identity import Principal, get_principal
from app.identity.models import Tenant
from app.local_file_extension import package
from app.local_file_extension.crx import sign_crx
from test_platform_providers import make_client


@pytest.mark.parametrize("extension_format", ["crx", "zip"])
def test_local_file_version_downloads_bundle_and_rejects_invalid_package(tmp_path, monkeypatch, extension_format):
    app, _, engine = make_client(tmp_path)
    package.LocalFileRelease.__table__.create(engine)
    app.include_router(package.router, prefix="/api/v1")
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    public = base64.b64encode(key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo,
    )).decode()
    monkeypatch.setitem(package.MANIFEST, "key", public)
    version = package.next_release_number(package.version_order(package.builtin_version()))

    def actor(request: Request):
        permissions = {"agents.read"}
        if request.headers.get("x-publisher"):
            permissions |= {"connectors.browser.publish", "uploads.write"}
        return Principal(tenant_id="tenant-a", user_id="owner", username="owner", role="developer",
                         display_name="测试", session_id="session", permissions=frozenset(permissions))

    class ObjectReader(BytesIO):
        def release_conn(self):
            pass

    objects = {}
    app.dependency_overrides[get_principal] = actor
    app.state.store = SimpleNamespace(available=True, bucket="fixtures", _client=SimpleNamespace(
        put_object=lambda bucket, key, data, size, **kwargs: objects.update({key: data.read(size)}),
        remove_object=lambda bucket, key: objects.pop(key, None),
        get_object=lambda bucket, key: ObjectReader(objects[key]),
    ))
    with app.state.db.session() as db, db.begin():
        db.add(Tenant(id="tenant-a", name="测试"))
    def signed_extension(extension_version, unsafe=False):
        manifest_zip = BytesIO()
        with ZipFile(manifest_zip, "w") as bundle:
            bundle.writestr("manifest.json", json.dumps({
                "key": public, "version": extension_version, "manifest_version": 3,
            }))
            if unsafe:
                bundle.writestr("../outside.js", "invalid entry")
        payload = manifest_zip.getvalue()
        return payload, sign_crx(payload, private, public) if extension_format == "crx" else payload

    payload, extension = signed_extension(version)
    client = b"MZ" + bytes(58) + bytes([64, 0, 0, 0]) + b"PE\0\0" + payload

    def form(crx, installer=client):
        payload = BytesIO()
        with ZipFile(payload, "w") as bundle:
            bundle.writestr("TeamAgent.LocalFiles.exe", installer)
            bundle.writestr("TeamAgent.LocalFiles." + extension_format, crx)
        return {"package": ("release.zip", payload.getvalue(), "application/zip")}

    url = "/api/v1/connectors/local-files"
    description = {"version": version, "description": "测试发布"}
    headers = {"x-publisher": "1"}
    monkeypatch.setattr(package, "DIST", tmp_path)
    (tmp_path / "TeamAgent.LocalFiles.exe").write_bytes(client)
    _, builtin_extension = signed_extension(package.builtin_version())
    (tmp_path / ("TeamAgent.LocalFiles." + extension_format)).write_bytes(builtin_extension)

    def check_bundle(response, expected_version):
        assert response.status_code == 200
        assert response.headers["content-disposition"] == f'attachment; filename="local-file-processor-{expected_version}.zip"'
        expected_name = f"本地文件处理器-{expected_version}"
        extension_name = expected_name + ".zip"
        client_name = expected_name + ".exe"
        with ZipFile(BytesIO(response.content), metadata_encoding="gbk") as bundle:
            assert bundle.read(client_name) == client
            assert set(bundle.namelist()) == {client_name, extension_name}
            for item in bundle.infolist():
                assert not item.flag_bits & 0x0800
                field, length, version, checksum = struct.unpack_from("<HHBI", item.extra)
                assert (field, length, version) == (0x7075, len(item.extra) - 4, 1)
                assert checksum == crc32(item.filename.encode("gbk"))
                assert item.extra[9:].decode("utf-8") == item.filename
            with ZipFile(BytesIO(bundle.read(extension_name))) as extension_package:
                assert json.loads(extension_package.read("manifest.json"))["version"] == expected_version


    try:
        with TestClient(app) as api:
            assert not api.get(url).json()["can_publish"]
            check_bundle(api.get(url + "/download"), package.builtin_version())
            manifest = tmp_path / "built-in-manifest.json"
            manifest.write_text(json.dumps({"version": "1.0.0"}))
            with monkeypatch.context() as update:
                update.setattr(package, "ASSET_MANIFEST", manifest)
                assert api.get(url).json()["version"] == "1.0.0"

            assert api.post(url + "/releases", data=description, files=form(extension)).status_code == 403
            tampered = extension[:-1] + bytes([extension[-1] ^ 1]) if extension_format == "crx" else b"invalid ZIP"
            assert api.post(url + "/releases", data=description, files=form(tampered), headers=headers).status_code == 422
            unsafe_payload, unsafe_extension = signed_extension(version, unsafe=True)
            invalid_paths = form(unsafe_extension, client[:68] + unsafe_payload)
            assert api.post(url + "/releases", data=description, files=invalid_paths, headers=headers).status_code == 422
            wrong_pair = form(extension, client[:68])
            assert api.post(url + "/releases", data=description, files=wrong_pair, headers=headers).status_code == 422
            valid = api.post(url + "/releases", data=description, files=form(extension), headers=headers)
            assert valid.status_code == 201, valid.text
            assert valid.json()["version"] == version and valid.json()["description"] == "测试发布"
            check_bundle(api.get(url + "/download"), version)
            assert api.get(url + "/download/client").content == client
            assert api.get(url + "/download/extension").content == extension
    finally:
        engine.dispose()
