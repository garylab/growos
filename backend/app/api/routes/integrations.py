from __future__ import annotations

import hmac
import json
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import RedirectResponse
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from pydantic import AnyHttpUrl, BaseModel, Field
from typing import Literal
from sqlalchemy.orm import Session, undefer

from app.adapters.base import ProviderError
from app.adapters.registry import ADAPTERS, CATEGORIES, PLANNED_ADAPTERS, get_adapter_class
from app.adapters.google_auth import build_auth_url, exchange_code
from app.api.deps import require_admin
from app.core.config import get_settings
from app.core.db import get_db
from app.core.secrets import decrypt_credentials, encrypt_credentials, mask_secret
from app.services.credential_lists import credential_group, pool_entries
from app.models.account import INITIAL_ACCOUNT
from app.models.provider import CredentialCheck, VendorCredentials
from app.models import CrawlRun, Domain, OAuthState, Brand, ProviderConnection
from app.schemas.integrations import ConnectionIn, ConnectionOut, ConnectionTestIn, ConnectionUpdate
from app.services.providers import (GOOGLE_PROVIDERS, build_adapter, build_connectionless_adapter, credential_preview,
                                     ENV_CREDENTIALS, env_destination_matches, env_credential_vars, google_client_credentials,
                                     run_health_check, upsert_credentials, vendor_slots, vendor_values, resolved_credentials)

router = APIRouter(prefix="/integrations", tags=["integrations"], dependencies=[Depends(require_admin)])
# Google redirects the user's browser here, so this endpoint cannot require a session. It is protected instead by the
# one-time `state` token: random, stored hashed-by-value in the database, single use and valid for 15 minutes.
public_router = APIRouter(prefix="/integrations", tags=["integrations"])
OAUTH_STATE_TTL = timedelta(minutes=15)


def _out(conn: ProviderConnection) -> ConnectionOut:
    o = ConnectionOut.model_validate(conn)
    o.credential_preview = credential_preview(conn)
    return o


def _same_settings(db: Session, provider_key: str, config: dict[str, Any],
                   exclude_id: uuid.UUID | None = None) -> ProviderConnection | None:
    """An existing account connection for the same provider and the same settings, if there is one.

    What a connection *is* is the provider plus what it was set up to do — which AI surface, which SERP engine. Two
    rows that agree on both are not two connections, they are one added twice: every collection task would run them
    both and the account would be billed twice for identical calls.
    """
    rows = db.scalars(select(ProviderConnection).where(ProviderConnection.provider_key == provider_key,
                                                       ProviderConnection.brand_id.is_(None))).all()
    return next((c for c in rows if c.id != exclude_id and (c.config or {}) == config), None)


def _check_scope(brand_id: uuid.UUID | None) -> None:
    if brand_id is not None:
        raise HTTPException(400, "Set up provider connections at the account level under Integrations.")


@router.get("/providers")
def list_providers(db: Session = Depends(get_db)):
    """Every provider, plus which of its credentials this deployment already supplies from the environment.

    `env_credentials` is deployment state, not a property of the adapter, so it is attached here rather than in
    `describe()`: the same build reports different values depending on what the operator put in the environment.
    """
    providers = []
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    rows = db.scalars(select(VendorCredentials).where(VendorCredentials.account_id == account)).all()
    configured = {row.vendor: list(decrypt_credentials(row.encrypted)) for row in rows if not row.vendor.startswith("pool:")}
    catalog = list(ADAPTERS.values())
    if db.scalar(select(ProviderConnection.id).where(ProviderConnection.account_id == account,
                 ProviderConnection.provider_key == "ollama").limit(1)):
        catalog.append(get_adapter_class("ollama"))
    for cls in catalog:
        providers.append({**cls.describe(), "vendor_slots": vendor_slots(cls), "env_credentials": env_credential_vars(cls.key, db.info.get("account_id"))})
    return {"categories": CATEGORIES, "providers": providers, "planned": PLANNED_ADAPTERS, "configured_vendor_fields": configured}


class VendorKeysIn(BaseModel):
    credentials: dict[str, str]


class ListCredentialIn(VendorKeysIn):
    endpoint: AnyHttpUrl | None = None


def _credential_groups(db):
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    connections = db.scalars(select(ProviderConnection).where(ProviderConnection.account_id == account)
                             .order_by(ProviderConnection.created_at, ProviderConnection.id)).all()
    pools = db.scalars(select(VendorCredentials.vendor).where(VendorCredentials.account_id == account,
                       VendorCredentials.vendor.like("pool:%"))).all()
    catalog = list(ADAPTERS.values())
    if any(c.provider_key == "ollama" for c in connections) or any(
            key == "pool:Ollama" or key.startswith("pool:ollama-") for key in pools):
        catalog.append(get_adapter_class("ollama"))
    groups = {}
    for cls in catalog:
        base = credential_group(cls)
        if not base:
            continue
        variants = [(None, base)] + [(c, credential_group(cls, c.config)) for c in connections if c.provider_key == cls.key]
        for conn, key in variants:
            name = "Gemini" if cls.key == "gemini" else cls.vendor or cls.display_name
            if key != base:
                name += f" · {conn.display_name}"
            group = groups.setdefault(key, {"name": name, "cls": cls, "connections": []})
            if conn:
                group["connections"].append(conn)
    # Keep credentials removable even after their custom endpoint configuration was deleted.
    for key in pools:
        name = key.removeprefix("pool:")
        if name not in groups:
            for cls in catalog:
                if name.startswith(cls.key + "-"):
                    groups[name] = {"name": f"{cls.vendor} · previous endpoint", "cls": cls, "connections": []}
                    break
    for key in ("custom_source",):
        cls = ADAPTERS[key]
        base = credential_group(cls)
        # These adapters need a user-supplied destination before a key can be used.
        if base in groups and not groups[base]["connections"]:
            if any(s["cls"].key == key and s["connections"] for s in groups.values()) and not pool_entries(db, account, base):
                del groups[base]
            elif not pool_entries(db, account, base):
                groups[base]["needs_endpoint"] = True
    return groups


def _credential_preview(values):
    return " · ".join(mask_secret(str(v)).replace("…", "............") for k, v in values.items() if v and k != "_endpoint")


def _credential_fingerprint(values):
    payload = json.dumps({k: v for k, v in values.items() if k != "_endpoint"}, sort_keys=True)
    return hmac.digest(get_settings().app_secret_key.encode(), payload.encode(), "sha256").hex()


@router.get("/credential-lists")
def credential_lists(db: Session = Depends(get_db)):
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    result = []
    compatible_entries = []
    checks = {(c.provider_group, c.entry): c for c in db.scalars(
        select(CredentialCheck).where(CredentialCheck.account_id == account))}

    def listed_entry(group, entry, values, **details):
        item = {"id": entry, "preview": _credential_preview(values), **details}
        check = checks.get((group, entry))
        if check and check.fingerprint == _credential_fingerprint(values):
            item["last_test"] = {"ok": check.ok, "checked_at": check.checked_at}
        return item

    for group, spec in _credential_groups(db).items():
        cls = spec["cls"]
        if cls.vendor == "Custom JSON API":
            continue
        entries = [listed_entry(group, entry, values, endpoint=values.get("_endpoint"))
                   for entry, values in pool_entries(db, account, group).items()]
        vendor = vendor_values(db, cls, account)
        if vendor:
            entries.insert(0, listed_entry(group, "vendor", vendor))
        for conn in spec["connections"]:
            values = decrypt_credentials(conn.credentials_encrypted)
            legacy = {k: v for k, v in values.items() if v and vendor.get(k) != v}
            if legacy:
                entries.append(listed_entry(group, str(conn.id), values, preview=_credential_preview(legacy)))
        env = env_credential_vars(cls.key, account)
        supported = list(ENV_CREDENTIALS.get(cls.key, {}).values()) if account == INITIAL_ACCOUNT else []
        if cls.key in {"openai_compatible", "ollama"} and supported:
            endpoint_var = cls.key.upper() + "_BASE_URL"
            supported.append(endpoint_var)
            if getattr(get_settings(), endpoint_var.lower()):
                env["base_url"] = endpoint_var
        if cls.key != "openai_compatible":
            config = spec["connections"][0].config if spec["connections"] else {}
            if group != credential_group(cls, config) or not env_destination_matches(cls.key, config):
                env = {}

        if cls.key == "openai_compatible":
            endpoint = next((c.config.get("base_url") for c in spec["connections"] if c.config.get("base_url")), None)
            for entry in entries:
                compatible_entries.append({**entry, "endpoint": entry.get("endpoint") or endpoint, "group": group})
            if group != credential_group(cls):
                continue
            entries = compatible_entries
        result.append({"id": group, "name": spec["name"], "entries": entries, "environment": list(env.values()),
                       "environment_variables": supported,
                       "needs_endpoint": spec.get("needs_endpoint", False),
                       "fields": [{"key": f.key, "label": f.label, "secret": f.secret} for f in cls.credential_fields]})
    return sorted(result, key=lambda r: r["name"].casefold())


@router.post("/credential-lists/{group}", status_code=201)
def add_list_credential(group: str, body: ListCredentialIn, db: Session = Depends(get_db)):
    spec = _credential_groups(db).get(group)
    if not spec:
        raise HTTPException(404, "Unknown provider")
    if spec.get("needs_endpoint"):
        raise HTTPException(400, "Set the endpoint in Configurations first.")
    values = {k: v.strip() for k, v in body.credentials.items() if v.strip()}
    if set(values) != {f.key for f in spec["cls"].credential_fields}:
        raise HTTPException(400, "Complete all fields for this credential.")
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    endpoint = None
    if spec["cls"].key == "openai_compatible":
        url = body.endpoint
        if not url or url.username or url.password or url.query or url.fragment:
            raise HTTPException(400, "Enter an HTTP or HTTPS endpoint without credentials, query parameters or a fragment.")
        endpoint = str(url).rstrip("/")
        group = credential_group(spec["cls"], {"base_url": endpoint})
    elif getattr(body, "endpoint", None):
        raise HTTPException(400, "This provider does not use a custom endpoint.")
    key = "pool:" + group
    db.execute(insert(VendorCredentials).values(account_id=account, vendor=key, encrypted=encrypt_credentials({}))
               .on_conflict_do_nothing())
    row = db.get(VendorCredentials, (account, key), with_for_update=True, populate_existing=True)
    entries = decrypt_credentials(row.encrypted)
    if (any(values == {k: v for k, v in item.items() if k != "_endpoint"} for item in entries.values()) or values == vendor_values(db, spec["cls"], account)
            or any(values == decrypt_credentials(c.credentials_encrypted) for c in spec["connections"])):
        raise HTTPException(409, "This credential is already saved.")
    id_ = str(uuid.uuid4())
    row.encrypted = encrypt_credentials({**entries, id_: {**values, "_endpoint": endpoint} if endpoint else values})
    db.commit()
    return {"id": id_}


@router.post("/credential-lists/{group}/{entry}/test")
def check_list_credential(group: str, entry: str, db: Session = Depends(get_db)):
    spec = _credential_groups(db).get(group)
    if not spec:
        raise HTTPException(404, "Unknown provider")
    cls = spec["cls"]
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    conn = next((c for c in spec["connections"] if str(c.id) == entry), None)
    config = {}
    if conn:
        cls = get_adapter_class(conn.provider_key)
        config = conn.config or {}
        values = decrypt_credentials(conn.credentials_encrypted)
    elif entry == "vendor":
        values = vendor_values(db, cls, account)
    else:
        values = dict(pool_entries(db, account, group).get(entry, {}))
        endpoint = values.pop("_endpoint", None)
        if endpoint:
            config = {"base_url": endpoint}
        elif spec["connections"]:
            conn = spec["connections"][0]
            cls = get_adapter_class(conn.provider_key)
            config = conn.config or {}
    if not values:
        raise HTTPException(404, "Credential no longer available")
    if credential_group(cls, config) != group:
        raise HTTPException(409, "The endpoint for this credential is no longer configured")
    # Check this entry directly. Rotation or an environment fallback could test a different key.
    # Provider error messages can contain request URLs or echoed secrets; expose only the outcome.
    started = datetime.now(UTC)
    try:
        ok = cls(credentials=values, config=config).health_check().ok
    except Exception:
        ok = False
    stmt = insert(CredentialCheck).values(account_id=account, provider_group=group, entry=entry,
        fingerprint=_credential_fingerprint(values), ok=ok, checked_at=started)
    db.execute(stmt.on_conflict_do_update(
        index_elements=["account_id", "provider_group", "entry"],
        set_={k: stmt.excluded[k] for k in ("fingerprint", "ok", "checked_at")},
        where=CredentialCheck.checked_at <= started))
    db.commit()
    return {"ok": ok}


@router.delete("/credential-lists/{group}/{entry}", status_code=204)
def delete_list_credential(group: str, entry: str, db: Session = Depends(get_db)):
    spec = _credential_groups(db).get(group)
    if not spec:
        raise HTTPException(404, "Unknown provider")
    cls = spec["cls"]
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    if entry == "vendor":
        row = db.get(VendorCredentials, (account, cls.vendor), with_for_update=True)
        if not row:
            raise HTTPException(404, "Unknown credential")
        stored = decrypt_credentials(row.encrypted)
        for field, slot in vendor_slots(cls).items():
            old = stored.pop(slot, None)
            if old:
                for conn in spec["connections"]:
                    if decrypt_credentials(conn.credentials_encrypted).get(field) == old:
                        _remove_stored_field(conn, field)
        row.encrypted = encrypt_credentials(stored)
    else:
        conn = next((c for c in spec["connections"] if str(c.id) == entry), None)
        if conn:
            for field in cls.credential_fields:
                _remove_stored_field(conn, field.key)
        else:
            row = db.get(VendorCredentials, (account, "pool:" + group), with_for_update=True)
            entries = decrypt_credentials(row.encrypted) if row else {}
            if entry not in entries:
                raise HTTPException(404, "Unknown credential")
            del entries[entry]
            if entries:
                row.encrypted = encrypt_credentials(entries)
            else:
                db.delete(row)
    db.execute(delete(CredentialCheck).where(CredentialCheck.account_id == account,
               CredentialCheck.provider_group == group, CredentialCheck.entry == entry))
    db.commit()


@router.put("/vendors/{vendor}/credentials")
def save_vendor_keys(vendor: str, body: VendorKeysIn, db: Session = Depends(get_db)):
    allowed = {slot for cls in ADAPTERS.values() if cls.vendor == vendor for slot in vendor_slots(cls).values()}
    values = {key: value.strip() for key, value in body.credentials.items() if value.strip()}
    if not values or values.keys() - allowed:
        raise HTTPException(400, "Enter a credential supported by this vendor.")
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    db.execute(insert(VendorCredentials).values(account_id=account, vendor=vendor, encrypted=encrypt_credentials({}))
               .on_conflict_do_nothing())
    row = db.scalar(select(VendorCredentials).where(VendorCredentials.account_id == account,
                    VendorCredentials.vendor == vendor).with_for_update())
    row.encrypted = encrypt_credentials({**decrypt_credentials(row.encrypted), **values})
    db.commit()
    return {"saved": True}


def _remove_stored_field(conn, field):
    values = decrypt_credentials(conn.credentials_encrypted)
    if field in values:
        del values[field]
        if conn.provider_key in GOOGLE_PROVIDERS:
            conn.property_options = None
        conn.credentials_encrypted = encrypt_credentials(values) if values else None
        conn.status = "unverified"


@router.delete("/vendors/{vendor}/credentials/{slot}", status_code=204)
def remove_vendor_override(vendor: str, slot: str, db: Session = Depends(get_db)):
    fields = {cls.key: field for cls in ADAPTERS.values() if cls.vendor == vendor
              for field, name in vendor_slots(cls).items() if name == slot}
    if not fields:
        raise HTTPException(404, "Unknown credential")
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    row = db.get(VendorCredentials, (account, vendor), with_for_update=True)
    if row:
        values = decrypt_credentials(row.encrypted)
        values.pop(slot, None)
        row.encrypted = encrypt_credentials(values)
    # Older connections may contain a copy predating vendor-level overrides.
    for conn in db.scalars(select(ProviderConnection).where(ProviderConnection.account_id == account,
                           ProviderConnection.provider_key.in_(fields)).order_by(ProviderConnection.id).with_for_update()):
        _remove_stored_field(conn, fields[conn.provider_key])
    db.commit()


@router.delete("/connections/{connection_id}/credentials/{field}", status_code=204)
def remove_connection_override(connection_id: uuid.UUID, field: str, db: Session = Depends(get_db)):
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    conn = db.scalar(select(ProviderConnection).where(ProviderConnection.id == connection_id,
                     ProviderConnection.account_id == account).with_for_update())
    if not conn:
        raise HTTPException(404, "Connection not found")
    cls = get_adapter_class(conn.provider_key)
    if field not in {f.key for f in cls.credential_fields} or field in vendor_slots(cls):
        raise HTTPException(400, "Unknown connection credential")
    _remove_stored_field(conn, field)
    db.commit()


@router.get("/connections", response_model=list[ConnectionOut])
def list_connections(brand_id: uuid.UUID | None = None, db: Session = Depends(get_db)):
    stmt = select(ProviderConnection).order_by(ProviderConnection.category, ProviderConnection.created_at)
    conns = db.scalars(stmt).all()
    return [_out(c) for c in conns if brand_id is None or c.brand_id in (None, brand_id)]


@router.post("/connections", response_model=ConnectionOut, status_code=201)
def create_connection(body: ConnectionIn, db: Session = Depends(get_db)):
    try:
        cls = get_adapter_class(body.provider_key)
    except KeyError as exc:
        raise HTTPException(400, str(exc)) from exc
    _check_scope(body.brand_id)
    allowed_cred_keys = {f.key for f in cls.credential_fields}
    creds = {k: v for k, v in body.credentials.items() if k in allowed_cred_keys}
    shared = resolved_credentials(db, cls, db.info.get("account_id"), body.config, rotate=False)
    missing = [f.key for f in cls.credential_fields
               if f.required and not creds.get(f.key) and f.key not in shared]
    if missing and credential_group(cls, body.config) == credential_group(cls):
        raise HTTPException(400, f"Missing required credentials: {', '.join(missing)}")
    # The category comes from the config, not the class: a custom endpoint is filed under the job it was set up
    # for, which is what decides who collects from it.
    config = {k: v for k, v in (body.config or {}).items() if k != "use_for_analysis"}
    # Adding what is already there is a no-op on the row count: the existing connection takes any name or key
    # typed this time, so a second Add behaves like an edit rather than leaving a duplicate behind.
    existing = _same_settings(db, cls.key, config)
    if existing is not None:
        if body.display_name:
            existing.display_name = body.display_name
        if upsert_credentials(existing, creds):
            existing.status = "unverified"
        db.commit()
        db.refresh(existing)
        return _out(existing)
    conn = ProviderConnection(brand_id=body.brand_id, provider_key=cls.key,
                              category=cls.category_for_config(config),
                              display_name=body.display_name or cls.display_name, config=config)
    upsert_credentials(conn, creds)
    db.add(conn)
    db.commit()
    db.refresh(conn)
    return _out(conn)


@router.patch("/connections/{connection_id}", response_model=ConnectionOut)
def update_connection(connection_id: uuid.UUID, body: ConnectionUpdate, db: Session = Depends(get_db)):
    conn = db.get(ProviderConnection, connection_id, with_for_update=True)
    if conn is None:
        raise HTTPException(404, "Connection not found")
    if body.display_name is not None:
        conn.display_name = body.display_name
    changes = {k: v for k, v in (body.config or {}).items() if k != "use_for_analysis"}
    merged_config = {**(conn.config or {}), **changes}
    if merged_config != (conn.config or {}):
        if _same_settings(db, conn.provider_key, merged_config, exclude_id=connection_id) is not None:
            raise HTTPException(409, "Another connection for this provider already uses these settings. "
                                     "Edit that one, or remove this duplicate.")
        if merged_config != conn.config and conn.provider_key in GOOGLE_PROVIDERS:
            conn.property_options = None
        conn.config = merged_config
        # Changing what the endpoint returns moves the connection to the matching category, and so hands it to a
        # different collection task. Re-derived here rather than left stale on the row.
        conn.category = get_adapter_class(conn.provider_key).category_for_config(conn.config)
        conn.status = "unverified"
    if body.is_enabled is not None:
        conn.is_enabled = body.is_enabled
    _check_scope(body.brand_id)
    if body.credentials:
        cls = get_adapter_class(conn.provider_key)
        allowed = {f.key for f in cls.credential_fields}
        if upsert_credentials(conn, {k: v for k, v in body.credentials.items() if k in allowed}):
            conn.status = "unverified"
    db.commit()
    db.refresh(conn)
    return _out(conn)


@router.delete("/connections/{connection_id}", status_code=204)
def delete_connection(connection_id: uuid.UUID, db: Session = Depends(get_db)):
    conn = db.get(ProviderConnection, connection_id)
    if conn is None:
        raise HTTPException(404, "Connection not found")
    db.delete(conn)
    db.commit()


@router.post("/connections/{connection_id}/check")
def check_connection(connection_id: uuid.UUID, db: Session = Depends(get_db)):
    conn = db.get(ProviderConnection, connection_id)
    if conn is None:
        raise HTTPException(404, "Connection not found")
    return run_health_check(db, conn)


@router.post("/providers/{provider_key}/check")
def check_connectionless(provider_key: str, db: Session = Depends(get_db)):
    """Health check for bundled/public providers that need no stored credentials.

    One provider cannot answer for itself here: the crawler binary ships only in the crawl worker's image, so the
    API has nothing to execute. Rather than report a working deployment as broken, the last crawl that actually
    ran is used as the evidence — which is a better check anyway, since it proves the path end to end.
    """
    try:
        cls = get_adapter_class(provider_key)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    if cls.requires_connection:
        raise HTTPException(400, "This provider requires a configured connection")
    adapter = build_connectionless_adapter(provider_key, account_id=db.info.get("account_id"), db=db)
    if provider_key == "siteone" and not adapter.installed():  # type: ignore[attr-defined]
        return _last_crawl_evidence(db)
    res = adapter.health_check()
    return {"ok": res.ok, "message": res.message, "details": res.details}


@router.post("/providers/{provider_key}/test")
def test_provider_configuration(provider_key: str, body: ConnectionTestIn, db: Session = Depends(get_db)):
    """Test credentials and config from the Add/Edit form without saving a temporary connection."""
    try:
        cls = get_adapter_class(provider_key)
    except KeyError as exc:
        raise HTTPException(404, str(exc)) from exc
    stored_credentials: dict[str, Any] = {}
    stored_config: dict[str, Any] = {}
    conn: ProviderConnection | None = None
    if body.connection_id is not None:
        conn = db.get(ProviderConnection, body.connection_id)
        if conn is None or conn.provider_key != provider_key:
            raise HTTPException(404, "Connection not found")
        stored_credentials = decrypt_credentials(conn.credentials_encrypted)
        stored_config = conn.config or {}
    allowed = {field.key for field in cls.credential_fields}
    entered = {key: value for key, value in body.credentials.items() if key in allowed and value not in (None, "")}
    credentials = {**resolved_credentials(db, cls, db.info.get("account_id"), {**stored_config, **body.config}, stored_credentials), **entered}
    if provider_key in GOOGLE_PROVIDERS:
        credentials = {**credentials, **{key: value for key, value in google_client_credentials(credentials).items() if value}}
    try:
        result = cls(credentials=credentials, config={**stored_config, **body.config}).health_check()
        # A test of the currently saved values is the connection's health check, so persist its outcome. Tests with
        # unsaved credential/config edits stay provisional: saving those edits resets the row to unverified and the
        # user can test the newly saved connection once, without us silently saving form input from a Test action.
        testing_saved_values = conn is not None and not entered and body.config == stored_config
        if testing_saved_values:
            conn.status = "healthy" if result.ok else "error"
            conn.last_error = None if result.ok else result.message[:2000]
            conn.last_checked_at = datetime.now(UTC)
            db.commit()
        return {"ok": result.ok, "message": result.message, "details": result.details}
    except Exception as exc:  # noqa: BLE001 — a failed pre-save check is returned as a result, not a server error
        return {"ok": False, "message": str(exc), "details": {}}


def _last_crawl_evidence(db: Session) -> dict[str, Any]:
    """What the most recent crawl proves about the out-of-process crawler."""
    run = db.scalars(select(CrawlRun).where(CrawlRun.finished_at.isnot(None))
                     .order_by(CrawlRun.started_at.desc()).limit(1)).first()
    if run is None:
        return {"ok": False, "details": {},
                "message": "Crawling runs in the crawler service and no crawl has completed yet — run “Run crawl & "
                           "audit” on a website to verify it."}
    age = datetime.now(UTC) - run.started_at
    return {"ok": True,
            "message": f"Runs in the crawler service · SiteOne {run.provider_version or 'unknown'} · last crawl "
                       f"{run.total_urls} URL(s), {age.days}d ago",
            "details": {"provider_version": run.provider_version, "total_urls": run.total_urls,
                        "last_crawl": run.started_at.isoformat()}}


# ------------------------------------------------------------------ Google Search Console helpers
@router.get("/connections/{connection_id}/gsc/sites")
def gsc_sites(connection_id: uuid.UUID, db: Session = Depends(get_db)):
    conn = db.get(ProviderConnection, connection_id)
    if conn is None or conn.provider_key != "google_search_console":
        raise HTTPException(404, "Search Console connection not found")
    try:
        return build_adapter(conn).list_sites()  # type: ignore[attr-defined]
    except ProviderError as exc:
        raise HTTPException(400, str(exc)) from exc


def _google_conn(db: Session, connection_id: uuid.UUID) -> ProviderConnection:
    conn = db.get(ProviderConnection, connection_id)
    if conn is None or conn.provider_key not in GOOGLE_PROVIDERS:
        raise HTTPException(404, "Google connection not found")
    return conn


def _redirect_uri() -> str:
    return f"{get_settings().public_base_url.rstrip('/')}/api/integrations/google/oauth/callback"


@router.get("/google/status")
def google_status():
    """Whether the app-level Google OAuth client is configured (enables one-click Connect)."""
    s = get_settings()
    return {"configured": bool(s.google_oauth_client_id and s.google_oauth_client_secret), "redirect_uri": _redirect_uri(),
            "client_id": s.google_oauth_client_id, "api_key_configured": bool(s.google_api_key)}


def _start_oauth(db: Session, conn: ProviderConnection, brand_id: uuid.UUID | None) -> dict[str, str]:
    creds = google_client_credentials(decrypt_credentials(conn.credentials_encrypted))
    if not creds["client_id"] or not creds["client_secret"]:
        raise HTTPException(400, "No Google OAuth client configured. Set GOOGLE_OAUTH_CLIENT_ID/SECRET in .env (one-time) "
                                 "or enter a client ID and secret on this connection.")
    now = datetime.now(UTC)
    db.execute(delete(OAuthState).where(OAuthState.expires_at < now))  # housekeeping
    state = secrets.token_urlsafe(24)
    db.add(OAuthState(state=state, provider_key=conn.provider_key, connection_id=conn.id, brand_id=brand_id,
                      expires_at=now + OAUTH_STATE_TTL))
    db.commit()
    scope = getattr(get_adapter_class(conn.provider_key), "oauth_scope")
    return {"auth_url": build_auth_url(creds["client_id"], _redirect_uri(), state, scope), "redirect_uri": _redirect_uri()}


@router.get("/google/connect")
def google_connect(provider_key: str = Query(...), db: Session = Depends(get_db)):
    """One-click connect: creates (or reuses) the account-level connection for a Google provider and returns the consent URL.

    A Google grant is to an account, which holds properties for any number of brands, so there is one connection
    shared by all of them; which property each website reads from is chosen per brand afterwards.
    """
    if provider_key not in GOOGLE_PROVIDERS:
        raise HTTPException(400, "Not a Google provider")
    cls = get_adapter_class(provider_key)
    conn = db.scalar(select(ProviderConnection).where(ProviderConnection.provider_key == provider_key,
                                                      ProviderConnection.brand_id.is_(None)))
    if conn is None:
        conn = ProviderConnection(brand_id=None, provider_key=provider_key, category=cls.category,
                                  display_name=cls.display_name, config={"auth_mode": "oauth"}, status="unverified")
        db.add(conn)
        db.commit()
        db.refresh(conn)
    return _start_oauth(db, conn, None)


@router.get("/connections/{connection_id}/google/oauth/start")
def google_oauth_start(connection_id: uuid.UUID, db: Session = Depends(get_db)):
    conn = _google_conn(db, connection_id)
    return _start_oauth(db, conn, conn.brand_id)


# Backwards-compatible alias
@router.get("/connections/{connection_id}/gsc/oauth/start")
def gsc_oauth_start(connection_id: uuid.UUID, db: Session = Depends(get_db)):
    return google_oauth_start(connection_id, db)


@public_router.get("/google/oauth/callback")
def google_oauth_callback(code: str | None = None, state: str = Query(...), error: str | None = None, db: Session = Depends(get_db)):
    st = db.get(OAuthState, state)
    if st is not None:
        db.delete(st)  # single use
        db.commit()
    if st is None or st.expires_at < datetime.now(UTC):
        raise HTTPException(400, "Invalid or expired OAuth state. Click Connect again.")
    conn = db.get(ProviderConnection, st.connection_id)
    if conn is None:
        raise HTTPException(404, "Connection not found")
    # Integrations is an account page; after connecting, the properties still to be picked are pointed out per brand.
    db.info["account_id"] = conn.account_id
    return_path = "/integrations/connections"
    if error or not code:
        return RedirectResponse(url=f"{return_path}?error={error or 'access_denied'}", status_code=302)
    creds = google_client_credentials(decrypt_credentials(conn.credentials_encrypted))
    try:
        token = exchange_code(creds["client_id"], creds["client_secret"], code, _redirect_uri())
    except ProviderError as exc:
        raise HTTPException(400, str(exc)) from exc
    if not token.get("refresh_token"):
        raise HTTPException(400, "Google did not return a refresh token; remove the app's access in your Google account and retry.")
    upsert_credentials(conn, {"refresh_token": token["refresh_token"]})
    conn.config = {**(conn.config or {}), "auth_mode": "oauth"}
    db.commit()
    result = run_health_check(db, conn)
    match = _auto_match_properties(db, conn, st.brand_id) if result["ok"] else {"matched": [], "unmatched": []}
    qs = f"connected={conn.provider_key}"
    if match["matched"]:
        qs += f"&matched={len(match['matched'])}"
    if match["unmatched"]:
        qs += f"&unmatched={len(match['unmatched'])}"
    return RedirectResponse(url=f"{return_path}?{qs}", status_code=302)


def _auto_match_properties(db: Session, conn: ProviderConnection, brand_id: uuid.UUID | None) -> dict[str, list[str]]:
    """After connecting, fill gsc_property / ga4_property on the brand's primary domains when a match is unambiguous.

    Returns the hostnames it decided and the ones it could not: an account with two properties for the same site, or
    a site that was never verified, is not something to guess at, and the caller turns the leftovers into a prompt to
    pick by hand.
    """
    stmt = select(Domain).where(Domain.role == "primary", Domain.is_active.is_(True))
    if brand_id:
        stmt = stmt.where(Domain.brand_id == brand_id)
    domains = db.scalars(stmt).all()
    adapter = build_adapter(conn)
    matched: list[str] = []
    unmatched: list[str] = []
    try:
        if conn.provider_key == "google_search_console":
            sites = [s.get("siteUrl", "") for s in adapter.list_sites()]  # type: ignore[attr-defined]
            for d in domains:
                if d.gsc_property:
                    continue
                host = d.hostname.removeprefix("www.")
                candidates = [s for s in sites if s == f"sc-domain:{host}" or s.rstrip("/").lower() in (d.base_url.rstrip("/").lower(), f"https://{d.hostname}", f"http://{d.hostname}", f"https://www.{host}", f"https://{host}")]
                if candidates:
                    d.gsc_connection_id = conn.id
                    d.gsc_property = sorted(candidates, key=lambda s: 0 if s.startswith("sc-domain:") else 1)[0]
                    matched.append(d.hostname)
                else:
                    unmatched.append(d.hostname)
        elif conn.provider_key == "google_analytics_4":
            streams = adapter.list_web_streams()  # type: ignore[attr-defined]
            for d in domains:
                if d.ga4_property:
                    continue
                host = d.hostname.removeprefix("www.")
                props = {s["property"] for s in streams if (s.get("host") or "").removeprefix("www.") == host}
                if len(props) == 1:
                    d.ga4_connection_id = conn.id
                    d.ga4_property = props.pop().removeprefix("properties/")
                    matched.append(d.hostname)
                else:
                    unmatched.append(d.hostname)
    except Exception:  # noqa: BLE001 — matching is best-effort
        db.rollback()
        return {"matched": [], "unmatched": [d.hostname for d in domains]}
    db.commit()
    return {"matched": matched, "unmatched": unmatched}


@router.get("/connections/{connection_id}/ga4/properties")
def ga4_properties(connection_id: uuid.UUID, db: Session = Depends(get_db)):
    conn = db.get(ProviderConnection, connection_id)
    if conn is None or conn.provider_key != "google_analytics_4":
        raise HTTPException(404, "Google Analytics connection not found")
    try:
        return build_adapter(conn).list_properties()  # type: ignore[attr-defined]
    except ProviderError as exc:
        raise HTTPException(400, str(exc)) from exc


def _property_options(conn: ProviderConnection | None) -> dict[str, Any]:
    """What a Google connection could be pointed at, in a form a dropdown can show.

    Listing goes through the live API, so it can fail for reasons the operator needs to see (consent revoked, the
    Admin API not enabled). That is returned as `error` rather than raised: the other provider's list, and the
    bindings already stored, are still worth rendering.
    """
    if conn is None:
        return {"connected": False, "connection_id": None, "scope": None, "error": None, "options": []}
    out: dict[str, Any] = {"connected": True, "connection_id": str(conn.id),
                           "scope": "brand" if conn.brand_id else "global", "error": None, "options": []}
    try:
        adapter = build_adapter(conn)
        if conn.provider_key == "google_search_console":
            for site in adapter.list_sites():  # type: ignore[attr-defined]
                url = site.get("siteUrl") or ""
                if not url:
                    continue
                domain_property = url.startswith("sc-domain:")
                out["options"].append({"value": url, "label": url.removeprefix("sc-domain:"),
                                       "detail": " · ".join(filter(None, ["domain property" if domain_property else "URL prefix",
                                                                          site.get("permissionLevel")]))})
        else:
            # Hosts come from the data streams and are what actually distinguishes two properties with the same
            # name. They cost one request per property, so a failure here just drops the hint.
            properties = adapter.list_properties()  # type: ignore[attr-defined]
            hosts: dict[str, list[str]] = {}
            try:
                for stream in adapter.list_web_streams(properties=properties):  # type: ignore[attr-defined]
                    if stream.get("host"):
                        hosts.setdefault(stream["property"], []).append(stream["host"])
            except Exception:  # noqa: BLE001 — the labels are a nicety
                pass
            for prop in properties:
                name = prop.get("property") or ""
                numeric = name.removeprefix("properties/")
                if not numeric:
                    continue
                out["options"].append({"value": numeric, "label": f"{prop.get('display_name') or numeric} ({numeric})",
                                       "detail": " · ".join(filter(None, [prop.get("account"),
                                                                          ", ".join(sorted(set(hosts.get(name, []))))]))})
    except Exception as exc:  # noqa: BLE001 — surfaced in the response
        out["error"] = str(exc)
    out["options"].sort(key=lambda o: o["label"].lower())
    return out


@router.post("/property-bindings/refresh")
def refresh_property_options(db: Session = Depends(get_db)):
    connections = db.scalars(select(ProviderConnection).where(
        ProviderConnection.provider_key.in_(GOOGLE_PROVIDERS), ProviderConnection.is_enabled.is_(True)
    ).order_by(ProviderConnection.id)).all()
    errors = []
    for conn in connections:
        result = _property_options(conn)
        if result["error"]:
            errors.append(f"{conn.display_name}: {result['error']}")
            continue
        # Discard results if another request changed the grant or refreshed this row during discovery.
        db.execute(update(ProviderConnection).where(ProviderConnection.id == conn.id,
                   ProviderConnection.updated_at == conn.updated_at).values(property_options=result["options"])
                   .execution_options(synchronize_session=False))
    db.commit()
    return {"errors": errors}


@router.get("/property-bindings")
def property_bindings(db: Session = Depends(get_db)):
    domains = db.execute(select(Domain, Brand.brand_name).join(Brand, Brand.id == Domain.brand_id)
                         .where(Domain.role == "primary", Domain.is_active.is_(True))
                         .order_by(Brand.brand_name, Domain.hostname)).all()
    providers = {}
    for key in GOOGLE_PROVIDERS:
        options = []
        connections = db.scalars(select(ProviderConnection).options(undefer(ProviderConnection.property_options)).where(
            ProviderConnection.provider_key == key, ProviderConnection.is_enabled.is_(True)
        ).order_by(ProviderConnection.created_at, ProviderConnection.id)).all()
        for conn in connections:
            for option in conn.property_options or []:
                options.append({**option, "connection_id": str(conn.id), "connection_name": conn.display_name})
        providers[key] = {"connected": bool(connections), "error": None, "options": options,
                          "needs_refresh": any(c.property_options is None for c in connections)}
    return {"domains": [{"id": d.id, "brand_name": brand_name, "hostname": d.hostname, "base_url": d.base_url,
                         "gsc_property": d.gsc_property, "ga4_property": d.ga4_property, "bing_site_url": d.bing_site_url,
                         "gsc_connection_id": d.gsc_connection_id, "ga4_connection_id": d.ga4_connection_id}
                        for d, brand_name in domains], "providers": providers}


class BindingUpdate(BaseModel):
    field: Literal["gsc_property", "ga4_property", "bing_site_url"]
    value: str | None = Field(max_length=500)
    connection_id: uuid.UUID | None = None


@router.patch("/property-bindings/{domain_id}", status_code=204)
def set_binding(domain_id: uuid.UUID, body: BindingUpdate, db: Session = Depends(get_db)):
    domain = db.get(Domain, domain_id)
    if domain is None or domain.role != "primary":
        raise HTTPException(404, "Website not found")
    if body.field != "bing_site_url":
        key = "google_search_console" if body.field == "gsc_property" else "google_analytics_4"
        if body.value:
            conn = db.get(ProviderConnection, body.connection_id) if body.connection_id else None
            if not conn or conn.provider_key != key or not conn.is_enabled:
                raise HTTPException(400, "Choose an enabled Google connection for this property")
            if body.field == "ga4_property" and len(body.value) > 100:
                raise HTTPException(400, "Analytics property ID is too long")
        setattr(domain, body.field.replace("_property", "_connection_id"), body.connection_id if body.value else None)
    setattr(domain, body.field, body.value or None)
    db.commit()


def _analyst_connections(db, lock=False):
    from app.intelligence.analyst import ANALYST_PROVIDERS
    stmt = select(ProviderConnection).where(ProviderConnection.provider_key.in_(ANALYST_PROVIDERS)).order_by(
        ProviderConnection.created_at, ProviderConnection.id)
    return db.scalars(stmt.with_for_update() if lock else stmt).all()


@router.get("/analyst-options")
def analyst_options(db: Session = Depends(get_db)):
    return [{"id": c.id, "display_name": c.display_name, "model": c.config.get("analysis_model") or c.config.get("model"),
             "is_default": bool(c.config.get("use_for_analysis"))} for c in _analyst_connections(db) if c.is_enabled]


class AnalystChoice(BaseModel):
    connection_id: uuid.UUID | None


@router.put("/analyst", status_code=204)
def set_analyst(body: AnalystChoice, db: Session = Depends(get_db)):
    connections = _analyst_connections(db, lock=True)
    if body.connection_id and not any(c.id == body.connection_id and c.is_enabled for c in connections):
        raise HTTPException(400, "Choose an enabled AI analyst connection")
    for c in connections:
        config = dict(c.config or {})
        config.pop("use_for_analysis", None)
        if c.id == body.connection_id:
            config["use_for_analysis"] = True
        c.config = config
    db.commit()
