"""The Google OAuth callback must stay reachable without a session: Google redirects the browser there.

This broke once when router-level authentication was introduced, so it is pinned by a test.
"""
from app.api.router import api_router

CALLBACK = "/api/integrations/google/oauth/callback"


def _dependency_names(path: str) -> list[set[str]]:
    """Dependency names for every route registered at this path (one entry per HTTP method)."""
    return [{getattr(d.call, "__name__", "") for d in r.dependant.dependencies}
            for r in api_router.routes if getattr(r, "path", None) == path]


def test_callback_is_public():
    deps = _dependency_names(CALLBACK)
    assert deps, "the OAuth callback route is missing"
    for names in deps:
        assert "get_principal" not in names, "the callback must not require a signed-in session"


def test_protected_integration_routes_still_require_auth():
    for path in ("/api/integrations/connections", "/api/integrations/google/connect", "/api/integrations/providers"):
        deps = _dependency_names(path)
        assert deps, f"{path} is missing"
        for names in deps:
            assert "get_principal" in names, f"{path} must require authentication"


def test_health_and_login_stay_public():
    for path in ("/api/health", "/api/auth/login"):
        for names in _dependency_names(path):
            assert "get_principal" not in names


def test_oauth_cancellation_returns_to_the_account_integrations_page():
    from types import SimpleNamespace
    from unittest.mock import MagicMock
    from app.api.routes.integrations import google_oauth_callback
    from app.models.account import INITIAL_ACCOUNT

    db = MagicMock()
    db.scalar.return_value = SimpleNamespace(account_id=INITIAL_ACCOUNT)
    response = google_oauth_callback(state="test-state", error="access_denied", db=db)
    assert response.headers["location"] == "/integrations/connections?error=access_denied"
    db.commit.assert_called_once()
    db.add.assert_not_called()


def test_connect_new_only_creates_a_pending_state(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import MagicMock
    from urllib.parse import parse_qs, urlsplit
    from app.api.routes import integrations
    from app.models import OAuthState
    from app.models.account import INITIAL_ACCOUNT

    db = MagicMock()
    db.info = {"account_id": INITIAL_ACCOUNT}
    monkeypatch.setattr(integrations.bing_oauth, "get_settings", lambda: SimpleNamespace(
        bing_oauth_client_id="client", bing_oauth_client_secret="secret"))
    result = integrations.bing_connect(db)
    state = db.add.call_args.args[0]
    assert isinstance(state, OAuthState) and state.connection_id is None and state.account_id == INITIAL_ACCOUNT
    params = parse_qs(urlsplit(result["auth_url"]).query)
    assert params["scope"] == ["webmaster.read"] and params["state"] == [state.state]
    assert params["redirect_uri"][0].endswith("/api/integrations/bing/oauth/callback")


def test_bing_oauth_refresh_saves_rotated_token_and_reuses_access_token(monkeypatch):
    from contextlib import nullcontext
    from datetime import UTC, datetime
    from unittest.mock import MagicMock
    from uuid import uuid4
    from app.services import bing_oauth
    from app.core.secrets import decrypt_credentials, encrypt_credentials
    from app.models import ProviderConnection
    from app.models.account import INITIAL_ACCOUNT

    conn = ProviderConnection(id=uuid4(), account_id=INITIAL_ACCOUNT, provider_key="bing_webmaster", is_enabled=True, updated_at=datetime.now(UTC),
                              credentials_encrypted=encrypt_credentials({"refresh_token": "old"}))
    db = MagicMock()
    db.get.return_value = conn
    monkeypatch.setattr(bing_oauth, "session_scope", lambda: nullcontext(db))
    refresh = MagicMock(return_value={"access_token": "current", "refresh_token": "rotated", "expires_at": 9999999999})
    monkeypatch.setattr(bing_oauth, "tokens", refresh)
    for _ in range(2):
        assert bing_oauth.access_token(conn.id, INITIAL_ACCOUNT) == "current"
    refresh.assert_called_once_with(grant_type="refresh_token", refresh_token="old")
    assert decrypt_credentials(conn.credentials_encrypted)["refresh_token"] == "rotated"


def test_bing_webmaster_id_from_provider_token():
    import base64
    from app.services.bing_oauth import webmaster_id

    payload = base64.urlsafe_b64encode(b'{"webmasteruid":"provider-id"}').decode().rstrip("=")
    assert webmaster_id({"access_token": f"header.{payload}.signature"}) == "provider-id"
    assert webmaster_id({"access_token": "opaque"}) is None
    assert webmaster_id({"api_key": "secret"}) is None
