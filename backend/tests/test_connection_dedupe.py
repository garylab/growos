"""Adding a connection that is already there must edit it, not leave a second copy behind.

Two rows for the same provider with the same settings are one connection added twice: every collection task
enumerates both and the vendor bills for both sets of identical calls.
"""
import uuid
from datetime import UTC, datetime
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from app.api.routes.integrations import create_connection, update_connection, _same_settings
from app.models import ProviderConnection
from app.schemas.integrations import ConnectionIn, ConnectionUpdate

SERP_CONFIG = {"gl": "us", "engine": "google", "serp_depth": 100}


def _conn(config: dict, provider_key: str = "serpapi_serp") -> ProviderConnection:
    now = datetime.now(UTC)
    return ProviderConnection(id=uuid.uuid4(), brand_id=None, provider_key=provider_key, category="search_data",
                              display_name="SerpApi", config=config, status="healthy", is_enabled=True,
                              last_checked_at=None, last_error=None, created_at=now, updated_at=now)


def _db(rows: list[ProviderConnection]) -> MagicMock:
    db = MagicMock()
    db.info = {}
    db.get.return_value = None
    db.scalars.return_value.all.return_value = rows
    return db


def test_same_settings_matches_only_identical_config():
    existing = _conn(SERP_CONFIG)
    db = _db([existing])
    assert _same_settings(db, "serpapi_serp", dict(SERP_CONFIG)) is existing
    assert _same_settings(db, "serpapi_serp", {**SERP_CONFIG, "engine": "bing"}) is None
    assert _same_settings(db, "serpapi_serp", dict(SERP_CONFIG), exclude_id=existing.id) is None


def test_adding_an_identical_connection_reuses_the_existing_row():
    existing = _conn(SERP_CONFIG)
    db = _db([existing])
    out = create_connection(ConnectionIn(provider_key="serpapi_serp", display_name="Renamed", config=SERP_CONFIG), db)
    assert out.id == existing.id
    assert existing.display_name == "SerpApi"
    db.add.assert_not_called()


def test_differing_settings_still_create_a_second_connection(monkeypatch):
    from app.api.routes import integrations
    monkeypatch.setattr(integrations, "_out", lambda row: row)   # the new row has no DB-assigned defaults yet
    db = _db([_conn({"surface": "google_ai_overview"}, "serpapi_ai")])
    create_connection(ConnectionIn(provider_key="serpapi_ai", credentials={"api_key": "k"},
                                   config={"surface": "bing_copilot"}), db)
    db.add.assert_called_once()


def test_editing_a_connection_onto_another_settings_is_rejected():
    overview, copilot = _conn({"surface": "google_ai_overview"}, "serpapi_ai"), _conn({"surface": "bing_copilot"}, "serpapi_ai")
    db = _db([overview, copilot])
    db.get.return_value = copilot
    with pytest.raises(HTTPException) as exc:
        update_connection(copilot.id, ConnectionUpdate(config={"surface": "google_ai_overview"}), db)
    assert exc.value.status_code == 409


def test_updating_provider_settings_preserves_the_saved_name():
    conn = _conn(SERP_CONFIG)
    db = _db([conn])
    db.get.return_value = conn
    from app.api.routes import integrations
    from unittest.mock import patch
    with patch.object(integrations, "_out", lambda row: row):
        update_connection(conn.id, ConnectionUpdate(display_name="Renamed"), db)
    assert conn.display_name == "SerpApi"


def test_website_grants_match_provider_identity_only():
    from app.api.routes.integrations import _matching_grant
    from app.core.secrets import encrypt_credentials

    google = _conn({"auth_mode": "oauth"}, "google_search_console")
    google.credentials_encrypted = encrypt_credentials({"google_subject": "google-123", "refresh_token": "first"})
    db = _db([google])
    assert _matching_grant(db, google.provider_key, {"google_subject": "google-123", "refresh_token": "new"}, True) is google
    assert _matching_grant(db, google.provider_key, {"google_subject": "google-456"}, True) is None

    bing = _conn({}, "bing_webmaster")
    bing.credentials_encrypted = encrypt_credentials({"api_key": "sample-key"})
    assert _matching_grant(_db([bing]), bing.provider_key, {"api_key": "sample-key"}, False) is bing
    assert _matching_grant(_db([bing]), bing.provider_key, {"api_key": "different-key"}, False) is None
