"""Authenticated encryption for write-only agent model credentials."""
from base64 import urlsafe_b64decode, urlsafe_b64encode
from hashlib import sha256
import os

from Crypto.Cipher import AES
from Crypto.Random import get_random_bytes
from fastapi import HTTPException


def _cipher(nonce: bytes):
    key = os.getenv("AGENT_SECRET_KEY")
    if not key:
        raise HTTPException(503, "尚未配置智能体密钥存储")
    return AES.new(sha256(key.encode()).digest(), AES.MODE_GCM, nonce=nonce)


def seal(secret: str, *, context: str) -> str:
    nonce = get_random_bytes(12)
    cipher = _cipher(nonce)
    cipher.update(context.encode())
    ciphertext, tag = cipher.encrypt_and_digest(secret.encode())
    return urlsafe_b64encode(nonce + tag + ciphertext).decode()


def unseal(value: str, *, context: str) -> str:
    encrypted = urlsafe_b64decode(value)
    nonce, tag, ciphertext = encrypted[:12], encrypted[12:28], encrypted[28:]
    cipher = _cipher(nonce)
    cipher.update(context.encode())
    return cipher.decrypt_and_verify(ciphertext, tag).decode()
