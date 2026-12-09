"""Scope changes on an existing connection: omitting brand_id must not be read as 'make it global'."""
import uuid

from app.schemas.integrations import ConnectionUpdate


def test_omitted_brand_id_is_distinguishable_from_explicit_null():
    assert "brand_id" not in ConnectionUpdate(display_name="x").model_fields_set
    assert "brand_id" in ConnectionUpdate.model_validate({"brand_id": None}).model_fields_set
    assert ConnectionUpdate.model_validate({"brand_id": None}).brand_id is None


def test_explicit_brand_id_is_parsed():
    pid = "d64a2305-2e08-4b58-b530-18a8770939c2"
    body = ConnectionUpdate.model_validate({"brand_id": pid})
    assert str(body.brand_id) == pid


# ------------------------------------------------------------------ where a connection may live
import pytest
from fastapi import HTTPException
from types import SimpleNamespace
from unittest.mock import MagicMock

from app.adapters.registry import ADAPTERS
from app.api.routes.integrations import _check_scope


def test_all_providers_use_account_setup():
    assert {cls.scope for cls in ADAPTERS.values()} == {"account"}
    _check_scope(None)
    with pytest.raises(HTTPException) as exc:
        _check_scope(uuid.uuid4())
    assert exc.value.status_code == 400


def test_brand_owner_cannot_manage_integrations():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.deps import get_principal
    from app.api.routes.integrations import router
    from app.core.db import get_db
    app = FastAPI()
    app.include_router(router)
    db = MagicMock()
    db.scalar.return_value = "owner"
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_principal] = lambda: SimpleNamespace(is_admin=False)
    connection = f"/integrations/connections/{uuid.uuid4()}"
    with TestClient(app) as client:
        for method, path, body in [
            ("GET", "/integrations/property-bindings", None),
            ("PATCH", f"/integrations/property-bindings/{uuid.uuid4()}", {"field": "bing_site_url", "value": None}),
            ("GET", "/integrations/analyst-options", None),
            ("PUT", "/integrations/analyst", {"connection_id": None}),
            ("GET", "/integrations/connections", None),
            ("POST", "/integrations/connections", {"provider_key": "rss"}),
            ("PATCH", connection, {"display_name": "Feed"}),
            ("DELETE", connection, None),
            ("POST", connection + "/check", None),
            ("POST", "/integrations/providers/rss/test", {}),
            ("GET", connection + "/google/oauth/start", None),
        ]:
            assert client.request(method, path, json=body).status_code == 403


@pytest.mark.parametrize(("config", "key", "expected"), [
    ({"row_limit": 5000}, "", "healthy"),
    ({"row_limit": 5000}, "original", "healthy"),
    ({"row_limit": 4000}, "", "unverified"),
    ({}, "replacement", "unverified"),
])
def test_edit_preserves_health_until_saved_values_change(monkeypatch, config, key, expected):
    from app.api.routes import integrations
    from app.services import providers
    conn = SimpleNamespace(id=uuid.uuid4(), provider_key="bing_webmaster", status="healthy", brand_id=None,
                           config={"row_limit": 5000}, credentials_encrypted="ciphertext")
    db = MagicMock()
    db.get.return_value = conn
    db.scalars.return_value.all.return_value = []   # no other connection already using these settings
    monkeypatch.setattr(integrations, "_out", lambda row: row)
    monkeypatch.setattr(providers, "decrypt_credentials", lambda _: {"api_key": "original"})
    monkeypatch.setattr(providers, "encrypt_credentials", lambda _: "new ciphertext")
    body = ConnectionUpdate(config=config, credentials={"api_key": key})
    integrations.update_connection(conn.id, body, db)
    assert conn.status == expected
