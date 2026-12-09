"""Resolve provider connections into adapter instances; health checks; usage recording."""
from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session, object_session

from app.adapters.base import ProviderAdapter
from app.adapters.registry import get_adapter_class
from app.services.credential_lists import choose_credentials, credential_group, pool_entries
from app.core.config import get_settings
from app.core.secrets import decrypt_credentials, encrypt_credentials, mask_secret
from app.models.provider import VendorCredentials
from app.models.account import INITIAL_ACCOUNT
from app.models import ProviderConnection, ProviderUsage


class ProviderNotConfigured(RuntimeError):
    """Raised when a job needs a provider that has not been configured. Never substituted with mock data."""


GOOGLE_PROVIDERS = ("google_search_console", "google_analytics_4")

# Credentials an operator may supply from the environment instead of typing them into the UI, as
# provider key -> {credential field: env var}. Useful when the same key serves several providers, when secrets are
# managed outside the app (.env, a secrets mount, CI), or simply to avoid pasting a key into a browser.
#
# The environment is a *fallback*: a value stored on the connection always wins, so one brand can override the
# deployment-wide key. Connections are still required — they carry the per-connection config (which AI surface,
# which SERP engine, which render device) and are what the collection tasks enumerate — but with the key in the
# environment, creating one is just naming it and saving.
ENV_CREDENTIALS: dict[str, dict[str, str]] = {
    "pagespeed_insights": {"api_key": "GOOGLE_API_KEY"},
    "crux": {"api_key": "GOOGLE_API_KEY"},
    "gemini": {"api_key": "GEMINI_API_KEY"},
    "openai": {"api_key": "OPENAI_API_KEY"},
    "ahrefs_backlinks": {"api_token": "AHREFS_API_TOKEN"},
    "ahrefs_keywords": {"api_token": "AHREFS_API_TOKEN"},
    "semrush_backlinks": {"api_key": "SEMRUSH_API_KEY"},
    "semrush_keywords": {"api_key": "SEMRUSH_API_KEY"},
    "dataforseo_labs": {"login": "DATAFORSEO_LOGIN", "password": "DATAFORSEO_PASSWORD"},
    "dataforseo_backlinks": {"login": "DATAFORSEO_LOGIN", "password": "DATAFORSEO_PASSWORD"},
    "bluesky": {"handle": "BLUESKY_HANDLE", "app_password": "BLUESKY_APP_PASSWORD"},
    "instagram": {"user_id": "INSTAGRAM_USER_ID", "access_token": "INSTAGRAM_ACCESS_TOKEN"},
    "reddit": {"client_id": "REDDIT_CLIENT_ID", "client_secret": "REDDIT_CLIENT_SECRET"},
    "twitter": {"bearer_token": "X_BEARER_TOKEN"},
    "perplexity": {"api_key": "PERPLEXITY_API_KEY"},
    "claude": {"api_key": "ANTHROPIC_API_KEY"},
    "openrouter": {"api_key": "OPENROUTER_API_KEY"},
    "ollama": {"api_key": "OLLAMA_API_KEY"},
    "openai_compatible": {"api_key": "OPENAI_COMPATIBLE_API_KEY"},
    "bing_webmaster": {"api_key": "BING_API_KEY"},
    "serpapi_serp": {"api_key": "SERPAPI_API_KEY"},
    "serpapi_ai": {"api_key": "SERPAPI_API_KEY"},
    "serpapi_extract": {"api_key": "SERPAPI_API_KEY"},
    "serpapi_bing": {"api_key": "SERPAPI_API_KEY"},
    "serpapi_youtube": {"api_key": "SERPAPI_API_KEY"},
    "serpapi_tiktok": {"api_key": "SERPAPI_API_KEY"},
    "apify_semrush_backlinks": {"apify_token": "APIFY_API_TOKEN"},
    "apify_linkedin_posts": {"apify_token": "APIFY_API_TOKEN"},
}


def env_destination_matches(provider_key, config):
    if provider_key not in {"openai", "openai_compatible", "ollama", "perplexity", "bluesky"}:
        return True
    cls = get_adapter_class(provider_key)
    expected = {}
    if provider_key in {"openai_compatible", "ollama"}:
        endpoint = getattr(get_settings(), provider_key + "_base_url", "")
        if endpoint:
            expected["base_url"] = endpoint
        elif provider_key == "openai_compatible":
            return False
    return credential_group(cls, config) == credential_group(cls, expected)


def env_credential_vars(provider_key: str, account_id=None) -> dict[str, str]:
    """{credential field: env var} for the fields this deployment actually has a value for."""
    if account_id not in (None, INITIAL_ACCOUNT):
        return {}
    s = get_settings()
    return {field: var for field, var in ENV_CREDENTIALS.get(provider_key, {}).items()
            if getattr(s, var.lower(), "")}


def env_credentials(provider_key: str, account_id=None) -> dict[str, str]:
    """{credential field: value} supplied by the environment for this provider."""
    s = get_settings()
    return {field: getattr(s, var.lower()) for field, var in env_credential_vars(provider_key, account_id).items()}


# Adapter field -> vendor credential slot. Google Cloud and Gemini have separate keys.
def vendor_slots(cls) -> dict[str, str]:
    if cls.vendor in {"SerpApi", "Apify", "Ahrefs", "Semrush", "DataForSEO"}:
        return {f.key: f.key for f in cls.credential_fields}
    if cls.key in {"pagespeed_insights", "crux", "gemini"}:
        return {"api_key": "gemini_api_key" if cls.key == "gemini" else "api_key"}
    return {}


def vendor_values(db, cls, account_id):
    slots = vendor_slots(cls)
    row = db.get(VendorCredentials, (account_id or INITIAL_ACCOUNT, cls.vendor)) if slots and db is not None else None
    stored = decrypt_credentials(row.encrypted) if row else {}
    return {field: stored[slot] for field, slot in slots.items() if stored.get(slot)}


def google_client_credentials(stored: dict[str, Any] | None = None) -> dict[str, str]:
    """OAuth client id/secret: per-connection values win, otherwise the app-level client from the environment."""
    stored = stored or {}
    s = get_settings()
    return {"client_id": stored.get("client_id") or s.google_oauth_client_id,
            "client_secret": stored.get("client_secret") or s.google_oauth_client_secret}


# Reserved legacy settings key. New connections always use the account configuration.
OVERRIDES_KEY = "provider_overrides"
# Legacy brand settings key. The account analyst now applies to every brand.
ANALYST_KEY = "analyst_connection_id"


def is_preferred_analyst(conn) -> bool:
    choice = getattr(conn, "analysis_model_choice", None)
    return bool(choice) if choice is not None else bool((conn.config or {}).get("use_for_analysis"))


def connection_credentials(conn: ProviderConnection) -> dict:
    # Older linked Google logins retain separate, single-scope grants until consent is renewed.
    if not conn.credentials_encrypted and getattr(conn, "google_grant_id", None):
        parent = object_session(conn).get(ProviderConnection, conn.google_grant_id)
        if parent is None or parent.account_id != conn.account_id or parent.provider_key != "google_search_console":
            raise ProviderNotConfigured("Google login unavailable.")
        return decrypt_credentials(parent.credentials_encrypted)
    return decrypt_credentials(conn.credentials_encrypted)


def build_adapter(conn: ProviderConnection) -> ProviderAdapter:
    cls = get_adapter_class(conn.provider_key)
    creds = connection_credentials(conn)
    if conn.provider_key in GOOGLE_PROVIDERS:
        creds = {**creds, **{k: v for k, v in google_client_credentials(creds).items() if v}}
    db = object_session(conn) if isinstance(conn, ProviderConnection) else None
    creds = resolved_credentials(db, cls, conn.account_id, conn.config, creds)
    config = conn.config or {}
    if getattr(conn, "analysis_model_choice", None):
        config = {**config, "analysis_model": conn.analysis_model_choice}
    adapter = cls(credentials=creds, config=config)
    if conn.provider_key == "bing_webmaster" and config.get("auth_mode") == "oauth":
        from functools import partial
        from app.services.bing_oauth import access_token
        adapter.oauth_token = partial(access_token, conn.id, conn.account_id)
    return adapter


def resolved_credentials(db, cls, account_id, config=None, stored=None, *, rotate=True):
    saved = {k: v for k, v in (stored or {}).items() if v}
    saved.update(vendor_values(db, cls, account_id))
    chosen = choose_credentials(db, account_id, cls, config, saved, rotate=rotate)
    env = env_credentials(cls.key, account_id)
    if not env_destination_matches(cls.key, config):
        env = {}
    return {**env, **chosen}


def build_connectionless_adapter(provider_key: str, config: dict[str, Any] | None = None, *, account_id=None, db=None) -> ProviderAdapter:
    cls = get_adapter_class(provider_key)
    return cls(credentials=resolved_credentials(db, cls, account_id, config), config=config or {})


def connection_features(conn: ProviderConnection) -> set[str]:
    """What this particular connection can do.

    Read from the connection's own config rather than from the class, because a provider that is a blank slate is
    whatever it was pointed at: one custom JSON endpoint returns mentions, another returns referring domains, and
    only the saved config says which. `get_capabilities()` already takes `self.config` into account, so this just
    stops throwing that config away. Credentials are not needed and not decrypted.

    `ProviderAdapter.declared_features()` remains the class-level answer — everything the provider could do — and
    is what the Integrations page lists and what error messages suggest.
    """
    try:
        cls = get_adapter_class(conn.provider_key)
    except KeyError:
        return set()
    try:
        return set(cls(config=conn.config or {}).get_capabilities().features)
    except Exception:  # noqa: BLE001 — a provider that cannot describe itself must not break job selection
        return set(cls.declared_features())


def find_connection(db: Session, brand_id: uuid.UUID | None, provider_key: str, enabled_only: bool = True) -> ProviderConnection | None:
    """Brand-scoped connection first, then a global one (brand_id NULL)."""
    stmt = select(ProviderConnection).where(ProviderConnection.provider_key == provider_key)
    if enabled_only:
        stmt = stmt.where(ProviderConnection.is_enabled.is_(True))
    conns = db.scalars(stmt.order_by(ProviderConnection.created_at, ProviderConnection.id)).all()
    for c in conns:
        if brand_id and c.brand_id == brand_id:
            return c
    for c in conns:
        if c.brand_id is None:
            return c
    return None


def get_adapter(db: Session, brand_id: uuid.UUID | None, provider_key: str) -> tuple[ProviderAdapter, ProviderConnection | None]:
    conn = find_connection(db, brand_id, provider_key)
    if conn is not None:
        return build_adapter(conn), conn
    cls = get_adapter_class(provider_key)
    if not cls.requires_connection:
        return build_connectionless_adapter(provider_key, account_id=db.info.get("account_id"), db=db), None
    raise ProviderNotConfigured(f"Provider '{cls.display_name}' is not configured. Add it under Integrations.")


def website_adapter(db: Session, provider_key: str, connection_id: uuid.UUID | None):
    if connection_id is None:
        return get_adapter(db, None, provider_key)
    conn = db.get(ProviderConnection, connection_id)
    if conn is None or conn.provider_key != provider_key or not conn.is_enabled:
        raise ProviderNotConfigured("Choose an enabled connection under Integrations → Website data sources.")
    return build_adapter(conn), conn


def list_connections_for(db: Session, brand_id: uuid.UUID | None, category: str) -> list[ProviderConnection]:
    stmt = select(ProviderConnection).where(ProviderConnection.category == category, ProviderConnection.is_enabled.is_(True))
    conns = db.scalars(stmt.order_by(ProviderConnection.created_at, ProviderConnection.id)).all()
    return [c for c in conns if c.brand_id is None or c.brand_id == brand_id]


def upsert_credentials(conn: ProviderConnection, new_values: dict[str, Any]) -> bool:
    """Merge new credential values with stored ones; empty strings leave existing values untouched."""
    current = decrypt_credentials(conn.credentials_encrypted)
    merged = {**current, **{k: v for k, v in new_values.items() if v is not None and v != ""}}
    if merged == current:
        return False
    if conn.provider_key in (*GOOGLE_PROVIDERS, "bing_webmaster"):
        conn.property_options = None
    conn.credentials_encrypted = encrypt_credentials(merged)
    return True


def credential_preview(conn: ProviderConnection) -> dict[str, str]:
    """What each credential field holds, safe to return over the API.

    A field served by the environment reports where it came from rather than a masked value: the operator set it
    outside the app, and naming the variable is the useful thing to say — it explains why a connection with no
    stored key works, and which variable to change.
    """
    cls = get_adapter_class(conn.provider_key)
    creds = connection_credentials(conn)
    from_env = env_credential_vars(conn.provider_key, conn.account_id) if env_destination_matches(cls.key, conn.config) else {}
    db = object_session(conn) if isinstance(conn, ProviderConnection) else None
    shared = vendor_values(db, cls, conn.account_id)
    pool = pool_entries(db, conn.account_id, credential_group(cls, conn.config))
    out = {}
    for f in cls.credential_fields:
        v = creds.get(f.key)
        if pool and any(f.key in values for values in pool.values()):
            out[f.key] = "from Credentials"
        elif f.key in shared:
            out[f.key] = f"from {cls.vendor}"
        elif v:
            out[f.key] = mask_secret(str(v)) if f.secret else str(v)
        elif f.key in from_env:
            out[f.key] = f"from {from_env[f.key]}"
        else:
            out[f.key] = ""
    return out


def run_health_check(db: Session, conn: ProviderConnection) -> dict[str, Any]:
    try:
        adapter = build_adapter(conn)
        res = adapter.health_check()
        if res.ok and conn.provider_key == "bing_webmaster":
            conn.property_options = res.details["property_options"]
        conn.status = "healthy" if res.ok else "error"
        conn.last_error = None if res.ok else res.message[:2000]
        payload = {"ok": res.ok, "message": res.message, "details": res.details}
    except Exception as exc:  # noqa: BLE001
        conn.status = "error"
        conn.last_error = str(exc)[:2000]
        payload = {"ok": False, "message": str(exc), "details": {}}
    conn.last_checked_at = datetime.now(UTC)
    db.commit()
    return payload


def record_usage(db: Session, *, brand_id: uuid.UUID | None, provider_key: str, operation: str,
                 connection_id: uuid.UUID | None = None, job_id: uuid.UUID | None = None, units: float = 1,
                 unit_type: str = "requests", tokens_in: int = 0, tokens_out: int = 0, details: dict[str, Any] | None = None) -> None:
    db.add(ProviderUsage(brand_id=brand_id, connection_id=connection_id, provider_key=provider_key, operation=operation,
                         units=units, unit_type=unit_type, tokens_in=tokens_in, tokens_out=tokens_out, job_id=job_id,
                         details=details or {}))


def usage_tokens(usage: dict[str, Any]) -> tuple[int, int]:
    """Normalize token counts across OpenAI (prompt_tokens/input_tokens) and Gemini (promptTokenCount)."""
    tin = usage.get("prompt_tokens") or usage.get("input_tokens") or usage.get("promptTokenCount") or 0
    tout = usage.get("completion_tokens") or usage.get("output_tokens") or usage.get("candidatesTokenCount") or 0
    return int(tin), int(tout)
