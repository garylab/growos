from uuid import uuid4

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.routes.integrations import VendorKeysIn, save_vendor_keys
from app.models import ProviderConnection
from app.models.provider import CredentialCheck, VendorCredentials
from app.services.providers import build_adapter, build_connectionless_adapter, vendor_slots
from app.adapters.registry import get_adapter_class


def test_parent_key_used_by_siblings_and_rotation_keeps_service_config():
    engine = create_engine("sqlite://")
    VendorCredentials.__table__.create(engine)
    CredentialCheck.__table__.create(engine)
    account = uuid4()
    with Session(engine, autoflush=False) as db:
        db.info["account_id"] = account
        for value in ("original", "rotated"):
            save_vendor_keys("SerpApi", VendorKeysIn(credentials={"api_key": value}), db)
            for provider in ("serpapi_bing", "serpapi_ai"):
                conn = ProviderConnection(provider_key=provider, account_id=account, config={"location": "Dubai"})
                db.add(conn)
                adapter = build_adapter(conn)
                assert adapter.credentials["api_key"] == value
                assert adapter.config["location"] == "Dubai"
                db.expunge(conn)
        save_vendor_keys("Google", VendorKeysIn(credentials={"api_key": "cloud", "gemini_api_key": "studio"}), db)
        assert build_connectionless_adapter("crux", account_id=account, db=db).credentials == {"api_key": "cloud"}
        assert build_connectionless_adapter("gemini", account_id=account, db=db).credentials == {"api_key": "studio"}
        assert build_connectionless_adapter("crux", account_id=uuid4(), db=db).credentials == {}
        for provider in ("openrouter", "openai", "openai_compatible", "perplexity"):
            assert vendor_slots(get_adapter_class(provider)) == {}


def test_removing_shared_override_also_clears_legacy_copies_in_this_account():
    from unittest.mock import MagicMock
    from app.api.routes.integrations import remove_vendor_override
    from app.core.secrets import decrypt_credentials, encrypt_credentials

    db = MagicMock()
    account = uuid4()
    db.info = {"account_id": account}
    vendor = VendorCredentials(account_id=account, vendor="Google",
                               encrypted=encrypt_credentials({"api_key": "cloud", "gemini_api_key": "studio"}))
    db.get.return_value = vendor
    legacy = ProviderConnection(provider_key="crux", account_id=account,
                                credentials_encrypted=encrypt_credentials({"api_key": "older"}))
    db.scalars.return_value = [legacy]
    remove_vendor_override("Google", "api_key", db)
    assert decrypt_credentials(vendor.encrypted) == {"gemini_api_key": "studio"}
    assert decrypt_credentials(legacy.credentials_encrypted) == {}
    db.get.assert_called_once_with(VendorCredentials, (account, "Google"), with_for_update=True)
    db.commit.assert_called_once()


def test_credential_list_rotation_isolation_and_environment_fallback(monkeypatch):
    from app.api.routes import integrations
    from app.services import providers
    from app.models.account import INITIAL_ACCOUNT

    engine = create_engine("sqlite://")
    VendorCredentials.__table__.create(engine)
    CredentialCheck.__table__.create(engine)
    cls = get_adapter_class("gemini")
    monkeypatch.setattr(integrations, "_credential_groups", lambda db: {
        "Gemini": {"cls": cls, "name": "Gemini", "connections": []}})
    monkeypatch.setattr(providers, "env_credentials", lambda key, account: {"api_key": "server"} if account == INITIAL_ACCOUNT else {})
    with Session(engine) as db:
        db.info["account_id"] = INITIAL_ACCOUNT
        ids = [integrations.add_list_credential("Gemini", VendorKeysIn(credentials={"api_key": k}), db)["id"]
               for k in ("first-key", "second-key")]
        def next_key():
            return build_connectionless_adapter("gemini", account_id=INITIAL_ACCOUNT, db=db).credentials["api_key"]

        first, second, third = next_key(), next_key(), next_key()
        assert {first, second} == {"first-key", "second-key"} and first == third
        assert build_connectionless_adapter("gemini", account_id=uuid4(), db=db).credentials == {}
        assert "first-key" not in str(integrations.credential_lists(db))
        integrations.delete_list_credential("Gemini", ids[0], db)
        assert next_key() == "second-key"
        integrations.delete_list_credential("Gemini", ids[1], db)
        assert next_key() == "server"


def test_compatible_credential_keeps_endpoint_and_only_resolves_for_that_destination(monkeypatch):
    from app.api.routes import integrations
    from app.services.credential_lists import credential_group

    cls = get_adapter_class("openai_compatible")
    endpoint = "https://llm.example.org/v1"
    base = credential_group(cls)
    scoped = credential_group(cls, {"base_url": endpoint})
    groups = {k: {"cls": cls, "name": base, "connections": []} for k in [base, scoped]}
    monkeypatch.setattr(integrations, "_credential_groups", lambda db: groups)
    engine = create_engine("sqlite://")
    VendorCredentials.__table__.create(engine)
    CredentialCheck.__table__.create(engine)
    with Session(engine) as db:
        account = db.info["account_id"] = uuid4()
        body = integrations.ListCredentialIn(credentials={"api_key": "long-secret-value"}, endpoint=endpoint)
        entry = integrations.add_list_credential(base, body, db)
        listed, = integrations.credential_lists(db)
        assert listed["entries"] == [{"id": entry["id"], "group": scoped, "preview": "lon............alue", "endpoint": endpoint}]
        assert build_connectionless_adapter(cls.key, {"base_url": endpoint}, account_id=account, db=db).credentials == body.credentials
        assert build_connectionless_adapter(cls.key, {"base_url": "https://other.example/v1"}, account_id=account, db=db).credentials == {}
        integrations.delete_list_credential(scoped, entry["id"], db)
        assert not integrations.credential_lists(db)[0]["entries"]


def test_selected_key_check_never_rotates_or_falls_back(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import MagicMock
    from fastapi import HTTPException
    import pytest
    from app.api.routes import integrations

    cls = get_adapter_class("openai_compatible")
    from app.services.credential_lists import credential_group
    endpoint = "https://example.org/v1"
    group = credential_group(cls, {"base_url": endpoint})
    monkeypatch.setattr(integrations, "_credential_groups", lambda db: {group: {"cls": cls, "connections": []}})
    monkeypatch.setattr(integrations, "pool_entries", lambda *args: {
        "one": {"api_key": "first", "_endpoint": endpoint}, "two": {"api_key": "second", "_endpoint": endpoint}})
    def check(adapter):
        assert adapter.config["base_url"] == endpoint
        return SimpleNamespace(ok=adapter.credentials == {"api_key": "second"})
    monkeypatch.setattr(cls, "health_check", check)
    db = MagicMock()
    assert integrations.check_list_credential(group, "two", db) == {"ok": True}
    assert integrations.check_list_credential(group, "one", db) == {"ok": False}
    with pytest.raises(HTTPException) as error:
        integrations.check_list_credential(group, "missing", db)
    assert error.value.status_code == 404


def test_check_survives_new_session_and_resets_when_vendor_key_changes(monkeypatch):
    from types import SimpleNamespace
    from app.api.routes import integrations
    cls = get_adapter_class("gemini")
    monkeypatch.setattr(integrations, "_credential_groups", lambda db: {
        "Gemini": {"cls": cls, "name": "Gemini", "connections": []}})
    healthy = True
    monkeypatch.setattr(cls, "health_check", lambda self: SimpleNamespace(ok=healthy))
    engine = create_engine("sqlite://")
    VendorCredentials.__table__.create(engine)
    CredentialCheck.__table__.create(engine)
    account = uuid4()
    with Session(engine) as db:
        db.info["account_id"] = account
        save_vendor_keys("Google", VendorKeysIn(credentials={"gemini_api_key": "first"}), db)
        integrations.check_list_credential("Gemini", "vendor", db)
    with Session(engine) as db:
        db.info["account_id"] = account

        def status():
            return integrations.credential_lists(db)[0]["entries"][0].get("last_test")

        assert status()["ok"] and status()["checked_at"]
        healthy = False
        integrations.check_list_credential("Gemini", "vendor", db)
        assert status()["ok"] is False
        save_vendor_keys("Google", VendorKeysIn(credentials={"gemini_api_key": "replacement"}), db)
        assert status() is None
        db.info["account_id"] = uuid4()
        save_vendor_keys("Google", VendorKeysIn(credentials={"gemini_api_key": "first"}), db)
        assert status() is None


def test_every_listed_provider_has_scoped_environment_fallback(monkeypatch):
    from app.adapters.registry import ADAPTERS
    from app.core.config import get_settings
    from app.models.account import INITIAL_ACCOUNT
    from app.services.credential_lists import credential_group
    from app.services.providers import ENV_CREDENTIALS

    settings = get_settings()
    endpoint = "https://llm.example.org/v1"
    monkeypatch.setattr(settings, "openai_compatible_base_url", endpoint)
    for cls in ADAPTERS.values():
        if not credential_group(cls) or cls.key == "custom_source":
            continue
        variables = ENV_CREDENTIALS[cls.key]
        assert variables.keys() == {field.key for field in cls.credential_fields}
        for var in variables.values():
            monkeypatch.setattr(settings, var.lower(), var + "-test")
        config = {"base_url": endpoint} if cls.key == "openai_compatible" else {}
        assert build_connectionless_adapter(cls.key, config, account_id=INITIAL_ACCOUNT).credentials == {
            field: var + "-test" for field, var in variables.items()}
        assert build_connectionless_adapter(cls.key, config, account_id=uuid4()).credentials == {}
        for field in cls.config_fields:
            if field.key in {"base_url", "pds"}:
                assert build_connectionless_adapter(cls.key, {field.key: "https://other.example"},
                                                    account_id=INITIAL_ACCOUNT).credentials == {}
