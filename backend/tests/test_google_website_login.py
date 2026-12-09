"""One consent grant drives both adapters while their website bindings remain independent."""
import os
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.api.routes import integrations
from app.core.db import get_engine, session_scope
from app.models import Base, ProviderConnection
from app.services.providers import GOOGLE_PROVIDERS, build_adapter

pytestmark = pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires PostgreSQL")


def test_combined_consent_reuses_one_login(monkeypatch):
    Base.metadata.create_all(get_engine())
    account = uuid4()
    scopes = {integrations.get_adapter_class(key).oauth_scope for key in GOOGLE_PROVIDERS}
    monkeypatch.setattr(integrations, "google_client_credentials", lambda *args: {"client_id": "app", "client_secret": "secret"})
    monkeypatch.setattr(integrations, "exchange_code", lambda *args: {
        "access_token": "access", "refresh_token": "refresh", "scope": " ".join(scopes)})
    monkeypatch.setattr(integrations, "fetch_userinfo", lambda token: {"sub": "signed-in-user"})
    monkeypatch.setattr(integrations, "run_health_check", lambda *args: {"ok": True})
    monkeypatch.setattr(integrations, "_auto_match_properties", lambda *args: {"matched": [], "unmatched": []})
    monkeypatch.setattr(integrations, "_property_options", lambda conn: {"error": None, "options": [{"value": conn.provider_key}]})

    with session_scope() as db:
        db.info["account_id"] = account
        for key in GOOGLE_PROVIDERS:
            authorization = integrations._start_oauth(db, key)
            query = parse_qs(urlsplit(authorization["auth_url"]).query)
            assert set(query["scope"][0].split()) == {"openid", *scopes}
            redirect = integrations._finish_oauth(db, "google", query["state"][0], "code", None)
            assert redirect.headers["location"] == "/integrations/connections?connected=google"
        services = db.scalars(select(ProviderConnection).where(ProviderConnection.account_id == account)).all()
        assert len(services) == 2
        parent, = [c for c in services if c.google_grant_id is None]
        child, = [c for c in services if c.google_grant_id == parent.id]
        assert child.credentials_encrypted is None
        for service in services:
            assert build_adapter(service).credentials["refresh_token"] == "refresh"
            assert service.property_options == [{"value": service.provider_key}]
        integrations.delete_connection(parent.id, db)
        assert not db.scalars(select(ProviderConnection).where(ProviderConnection.account_id == account)).all()
