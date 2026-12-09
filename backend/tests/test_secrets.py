from app.core.secrets import decrypt_credentials, encrypt_credentials, mask_secret


def test_roundtrip_and_mask():
    blob = encrypt_credentials({"api_key": "sk-abcdefghijklmnop"})
    assert "sk-" not in blob
    assert decrypt_credentials(blob) == {"api_key": "sk-abcdefghijklmnop"}
    assert decrypt_credentials(None) == {}
    assert mask_secret("sk-abcdefghijklmnop") == "sk-…mnop"
    assert mask_secret("short") == "*****"


def test_post_quantum_envelopes_use_fresh_keys_and_reject_tampering():
    import base64
    import pytest
    from app.core.secrets import CREDENTIAL_PREFIX

    values = {"first": {"api_key": "sensitive"}}
    first, second = (encrypt_credentials(values) for _ in range(2))
    assert first.startswith(CREDENTIAL_PREFIX)
    payload = base64.b64decode(first[len(CREDENTIAL_PREFIX):])
    other = base64.b64decode(second[len(CREDENTIAL_PREFIX):])
    assert payload[:1088] != other[:1088]
    for offset in (0, 1088, -1):  # encapsulation, nonce, encrypted payload
        changed = bytearray(payload)
        changed[offset] ^= 1
        with pytest.raises(ValueError, match="cannot be decrypted"):
            decrypt_credentials(CREDENTIAL_PREFIX + base64.b64encode(changed).decode())


def test_legacy_credentials_remain_readable_and_wrong_master_key_fails(monkeypatch):
    from types import SimpleNamespace
    import pytest
    from app.core import secrets

    legacy = secrets._fernet().encrypt(b'{"api_key":"previous"}').decode()
    assert decrypt_credentials(legacy) == {"api_key": "previous"}
    upgraded = encrypt_credentials(decrypt_credentials(legacy))
    monkeypatch.setattr(secrets, "get_settings", lambda: SimpleNamespace(app_secret_key="another-master-key" * 3))
    secrets._recipient_key.cache_clear()
    try:
        with pytest.raises(ValueError, match="cannot be decrypted"):
            decrypt_credentials(upgraded)
    finally:
        secrets._recipient_key.cache_clear()
