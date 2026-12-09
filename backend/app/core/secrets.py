"""Authenticated encryption of provider credentials at rest."""
from __future__ import annotations

import base64
import hashlib
import json
import os
from functools import lru_cache
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.asymmetric.mlkem import MLKEM768PrivateKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import get_settings


@lru_cache
def _fernet() -> Fernet:
    secret = get_settings().app_secret_key.encode()
    key = hashlib.pbkdf2_hmac("sha256", secret, b"growos-credentials-v1", 200_000, dklen=32)
    return Fernet(base64.urlsafe_b64encode(key))


# v2 payload: 1088-byte ML-KEM-768 encapsulation, 12-byte nonce, then AES-GCM ciphertext and tag.
CREDENTIAL_PREFIX = "pq2:"
_KEM_BYTES = 1088
_NONCE_BYTES = 12


@lru_cache
def _recipient_key() -> MLKEM768PrivateKey:
    seed = hashlib.pbkdf2_hmac("sha512", get_settings().app_secret_key.encode(),
                               b"growos-credential-recipient-v2", 600_000, dklen=64)
    return MLKEM768PrivateKey.from_seed_bytes(seed)


def encrypt_credentials(data: dict[str, Any]) -> str:
    key, encapsulation = _recipient_key().public_key().encapsulate()
    nonce = os.urandom(_NONCE_BYTES)
    plaintext = json.dumps(data, separators=(",", ":")).encode()
    ciphertext = AESGCM(key).encrypt(nonce, plaintext, CREDENTIAL_PREFIX.encode() + encapsulation)
    return CREDENTIAL_PREFIX + base64.b64encode(encapsulation + nonce + ciphertext).decode()


def decrypt_credentials(blob: str | None) -> dict[str, Any]:
    if blob is None:
        return {}
    try:
        if not blob.startswith(CREDENTIAL_PREFIX):
            return json.loads(_fernet().decrypt(blob.encode()))
        payload = base64.b64decode(blob[len(CREDENTIAL_PREFIX):], validate=True)
        encapsulation = payload[:_KEM_BYTES]
        nonce = payload[_KEM_BYTES:_KEM_BYTES + _NONCE_BYTES]
        ciphertext = payload[_KEM_BYTES + _NONCE_BYTES:]
        key = _recipient_key().decapsulate(encapsulation)
        plaintext = AESGCM(key).decrypt(nonce, ciphertext, CREDENTIAL_PREFIX.encode() + encapsulation)
        return json.loads(plaintext)
    except (InvalidToken, InvalidTag, ValueError) as exc:
        raise ValueError("Stored credentials cannot be decrypted with the current APP_SECRET_KEY") from exc


def mask_secret(value: str | None) -> str:
    if not value:
        return ""
    if len(value) <= 8:
        return "*" * len(value)
    return f"{value[:3]}…{value[-4:]}"
