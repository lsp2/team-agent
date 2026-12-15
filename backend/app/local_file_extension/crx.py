"""Build and verify the connector's single-signer Chrome CRX3 package."""
from io import BytesIO
import base64
import hashlib
import json
import struct
from zipfile import ZipFile

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

MAGIC = b"Cr24"
SIGNATURE_CONTEXT = b"CRX3 SignedData\x00"


def varint(value):
    encoded = bytearray()
    while value >= 128:
        encoded.append((value & 127) | 128)
        value >>= 7
    encoded.append(value)
    return bytes(encoded)


def field(number, contents):
    return varint(number << 3 | 2) + varint(len(contents)) + contents


def fields(data):
    stream = BytesIO(data)

    def integer():
        value = 0
        for shift in range(0, 35, 7):
            item = stream.read(1)
            if not item:
                raise ValueError("Truncated CRX protobuf")
            value |= (item[0] & 127) << shift
            if not item[0] & 128:
                return value
        raise ValueError("Invalid CRX protobuf integer")

    result = {}
    while stream.tell() < len(data):
        tag = integer()
        if tag & 7 != 2 or tag >> 3 in result:
            raise ValueError("Unexpected CRX protobuf field")
        size = integer()
        if size > len(data) - stream.tell():
            raise ValueError("Truncated CRX protobuf field")
        result[tag >> 3] = stream.read(size)
    return result


def signature_input(header, archive):
    return SIGNATURE_CONTEXT + struct.pack("<I", len(header)) + header + archive


def sign_crx(archive, private_key_pem, manifest_key):
    key = serialization.load_pem_private_key(private_key_pem, password=None)
    if not isinstance(key, rsa.RSAPrivateKey):
        raise ValueError("An RSA extension signing key is required")
    public = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    if public != base64.b64decode(manifest_key, validate=True):
        raise ValueError("The signing key does not match the connector extension ID")
    signed = field(1, hashlib.sha256(public).digest()[:16])
    signature = key.sign(signature_input(signed, archive), padding.PKCS1v15(), hashes.SHA256())
    header = field(2, field(1, public) + field(2, signature)) + field(10000, signed)
    return MAGIC + struct.pack("<II", 3, len(header)) + header + archive


def verify_crx(package, manifest_key):
    if len(package) < 12 or package[:4] != MAGIC:
        raise ValueError("Missing CRX signature header")
    version, length = struct.unpack_from("<II", package, 4)
    if version != 3 or not 0 < length <= 65_536 or length + 12 >= len(package):
        raise ValueError("Invalid CRX3 header")
    header = fields(package[12:12 + length])
    proof = fields(header[2])
    signed = header[10000]
    public = base64.b64decode(manifest_key, validate=True)
    if proof[1] != public or fields(signed)[1] != hashlib.sha256(public).digest()[:16]:
        raise ValueError("Extension ID does not match")
    archive = package[12 + length:]
    key = serialization.load_der_public_key(public)
    key.verify(proof[2], signature_input(signed, archive), padding.PKCS1v15(), hashes.SHA256())
    with ZipFile(BytesIO(archive)) as bundle:
        entries = [item for item in bundle.infolist() if item.filename == "manifest.json"]
        if len(entries) != 1 or entries[0].file_size > 16_384:
            raise ValueError("Invalid CRX manifest")
        manifest = json.loads(bundle.read(entries[0]))
    if manifest["key"] != manifest_key or manifest["manifest_version"] != 3:
        raise ValueError("Invalid CRX extension identity")
    return manifest["version"], archive
