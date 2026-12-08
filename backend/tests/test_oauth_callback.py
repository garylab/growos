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
    import uuid
    from datetime import UTC, datetime, timedelta
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from app.api.routes.integrations import google_oauth_callback
    from app.models import OAuthState, ProviderConnection

    cid = uuid.uuid4()
    state = SimpleNamespace(connection_id=cid, brand_id=None, expires_at=datetime.now(UTC) + timedelta(minutes=5))
    db = MagicMock()
    db.get.side_effect = lambda model, key: {OAuthState: state, ProviderConnection: SimpleNamespace(id=cid, account_id=uuid.uuid4())}[model]
    response = google_oauth_callback(state="test-state", error="access_denied", db=db)
    assert response.headers["location"] == "/integrations/connections?error=access_denied"
    db.delete.assert_called_once_with(state)


def test_one_click_connect_creates_the_account_level_connection(monkeypatch):
    """A Google grant covers every brand's properties, so Connect never produces a brand-scoped connection."""
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from app.api.routes import integrations

    start = MagicMock(return_value={"auth_url": "https://accounts.google.com/"})
    monkeypatch.setattr(integrations, "_start_oauth", start)
    db = MagicMock()
    db.scalar.return_value = None
    integrations.google_connect("google_search_console", db)
    created = db.add.call_args.args[0]
    assert created.brand_id is None and created.provider_key == "google_search_console"
    start.assert_called_once_with(db, created, None)
