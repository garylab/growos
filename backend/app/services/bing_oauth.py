"""Bing Webmaster OAuth client and encrypted per-connection token refresh."""
import base64
import json

from datetime import UTC, datetime
from urllib.parse import urlencode
from uuid import UUID

import httpx
from sqlalchemy.orm.attributes import flag_modified

from app.adapters.base import ProviderError
from app.core.config import get_settings
from app.core.db import session_scope
from app.core.secrets import decrypt_credentials, encrypt_credentials
from app.models import ProviderConnection

BASE = "https://www.bing.com/webmasters/oauth"


def authorize_url(redirect_uri: str, state: str) -> str:
    client = get_settings()
    if not client.bing_oauth_client_id or not client.bing_oauth_client_secret:
        raise ProviderError("Configure BING_OAUTH_CLIENT_ID and BING_OAUTH_CLIENT_SECRET first.")
    return BASE + "/authorize?" + urlencode({"client_id": client.bing_oauth_client_id, "response_type": "code",
                                             "scope": "webmaster.read", "redirect_uri": redirect_uri, "state": state})


def tokens(**grant: str) -> dict:
    client = get_settings()
    try:
        response = httpx.post(BASE + "/token", data={**grant, "client_id": client.bing_oauth_client_id,
                              "client_secret": client.bing_oauth_client_secret}, timeout=30)
        response.raise_for_status()
        result = response.json()
        if not result.get("access_token"):
            raise ValueError("Missing access token")
        result["expires_at"] = int(datetime.now(UTC).timestamp()) + int(result.get("expires_in", 3600))
        return {key: result[key] for key in ("access_token", "refresh_token", "expires_at") if result.get(key)}
    except (httpx.HTTPError, ValueError) as exc:
        raise ProviderError("Bing token authorization failed. Check the OAuth client or reconnect the account.") from exc


def webmaster_id(saved: dict) -> str | None:
    """Read optional metadata only from a token obtained directly from Bing's token endpoint.

    This labels a previously authorized grant. Bing may also issue opaque access tokens.
    """
    if saved.get("bing_subject"):
        return saved["bing_subject"]
    token = saved.get("access_token") or ""
    parts = token.split(".")
    payload = parts[1] if len(parts) == 3 else token
    try:
        claims = json.loads(base64.urlsafe_b64decode(payload + "==="))
    except (ValueError, UnicodeError):
        return None
    subject = claims.get("webmasteruid") if isinstance(claims, dict) else None
    return subject if isinstance(subject, str) and 0 < len(subject) <= 255 else None


def access_token(connection_id: UUID, account_id: UUID) -> str:
    # Serialize refreshes so concurrent syncs share a fresh token and preserve rotating refresh tokens.
    with session_scope() as db:
        db.info["account_id"] = account_id
        conn = db.get(ProviderConnection, connection_id, with_for_update=True)
        if not conn or conn.account_id != account_id or conn.provider_key != "bing_webmaster" or not conn.is_enabled:
            raise ProviderError("Bing connection unavailable.")
        saved = decrypt_credentials(conn.credentials_encrypted)
        if saved.get("access_token") and saved.get("expires_at", 0) > datetime.now(UTC).timestamp() + 60:
            return saved["access_token"]
        if not saved.get("refresh_token"):
            raise ProviderError("Reconnect the Bing account to authorize access.")
        refreshed = tokens(grant_type="refresh_token", refresh_token=saved["refresh_token"])
        previous = webmaster_id(saved)
        incoming = webmaster_id(refreshed)
        if previous and incoming and previous != incoming:
            raise ProviderError("Bing returned a different login during token refresh. Reconnect this login.")
        if previous or incoming:
            saved["bing_subject"] = previous or incoming
        saved.update(refreshed)
        # Renewing a token for the same grant does not invalidate in-flight site discovery.
        conn.credentials_encrypted = encrypt_credentials(saved)
        flag_modified(conn, "updated_at")
        return saved["access_token"]
