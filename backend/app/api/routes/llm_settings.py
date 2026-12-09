"""Account-level model choices for analysis, brand chat and AI visibility."""
import hmac
import json

from collections import defaultdict
from dataclasses import dataclass
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, StringConstraints
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.adapters.base import ProviderError
from app.adapters.registry import get_adapter_class
from app.core.config import get_settings
from app.core.db import get_db
from app.core.secrets import decrypt_credentials
from app.intelligence.analyst import ANALYST_PROVIDERS
from app.models import ProviderConnection
from app.models.account import INITIAL_ACCOUNT
from app.models.provider import ModelCatalog, VendorCredentials
from app.services.credential_lists import credential_group
from app.services.providers import is_preferred_analyst, resolved_credentials
from app.services.model_catalog import list_models
from app.tasks.geo import prefer_surfaces

router = APIRouter()
PROVIDERS = ("openai", "claude", "gemini", "openrouter", "perplexity", "openai_compatible", "ollama")
ModelName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class ModelChoice(BaseModel):
    source: str
    model: ModelName


class ModelChoices(BaseModel):
    analyst: ModelChoice | None
    chat: ModelChoice | None = None
    visibility: list[ModelChoice]


@dataclass
class Source:
    key: str
    config: dict
    label: str
    conn: ProviderConnection | None
    available: bool


def _sources(db, account, connections):
    sources = {}
    for key in PROVIDERS:
        cls = get_adapter_class(key)
        name = "Gemini" if key == "gemini" else cls.vendor
        saved = [c for c in connections if c.provider_key == key]
        for conn in saved:
            if conn.is_enabled:
                config = conn.config or {}
                label = name
                if len(saved) > 1 or conn.display_name != cls.display_name:
                    label += f" · {conn.display_name} · {str(conn.id)[:8]}"
                if key == "openai_compatible" and config.get("base_url"):
                    label += f" · {config['base_url']}"
                sources[str(conn.id)] = Source(key, config, label, conn, True)

        if key == "ollama":
            continue
        candidates = [{}]
        if key == "openai_compatible":
            pools = db.scalars(select(VendorCredentials).where(VendorCredentials.account_id == account,
                               VendorCredentials.vendor.like("pool:openai_compatible-%"))).all()
            endpoints = {entry["_endpoint"] for pool in pools for entry in decrypt_credentials(pool.encrypted).values()
                         if entry.get("_endpoint")}
            if account == INITIAL_ACCOUNT and get_settings().openai_compatible_base_url:
                endpoints.add(get_settings().openai_compatible_base_url.rstrip("/"))
            candidates = [{"base_url": url} for url in sorted(endpoints)]
        existing_groups = {credential_group(cls, c.config) for c in saved}
        for config in candidates:
            group = credential_group(cls, config)
            if group in existing_groups:
                continue
            creds = resolved_credentials(db, cls, account, config, rotate=False)
            available = all(creds.get(f.key) for f in cls.credential_fields if f.required)
            label = f"{name} · {config['base_url']}" if config else name
            sources["new:" + group] = Source(key, config, label, None, available)
    return sources


def _connections(db, account, lock=False):
    stmt = select(ProviderConnection).where(ProviderConnection.account_id == account,
        ProviderConnection.category == "ai").order_by(ProviderConnection.created_at, ProviderConnection.id)
    return db.scalars(stmt.with_for_update() if lock else stmt).all()


@router.get("/llm-settings")
def llm_settings(db: Session = Depends(get_db)):
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    connections = _connections(db, account)
    active, _ = prefer_surfaces([c for c in connections if c.is_enabled])
    options, visibility, analyst, chat = [], [], None, None
    for source, item in _sources(db, account, connections).items():
        config = get_adapter_class(item.key)(config=item.config).config
        conn = item.conn
        model = config.get("model") or ""
        analysis = (conn.analysis_model_choice if conn else None) or config.get("analysis_model") or model
        selected = conn.visibility_models if conn else []
        if selected is None:
            selected = [model] if conn in active and model else []
        options.append({"id": source, "label": item.label, "provider": item.key, "available": item.available,
                        "can_analyze": item.key in ANALYST_PROVIDERS, "model": model, "analysis_model": analysis})
        if conn and conn.chat_model_choice:
            chat = {"source": source, "model": conn.chat_model_choice}
        if conn and is_preferred_analyst(conn):
            analyst = {"source": source, "model": analysis}
        visibility.extend({"source": source, "model": m} for m in selected)
    return {"options": options, "analyst": analyst, "chat": chat, "visibility": visibility}


@router.get("/llm-settings/models")
def model_catalog(source: str, refresh: bool = False, db: Session = Depends(get_db)):
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    item = _sources(db, account, _connections(db, account)).get(source)
    if not item or not item.available:
        raise HTTPException(404, "Provider connection unavailable.")
    cls = get_adapter_class(item.key)
    stored = decrypt_credentials(item.conn.credentials_encrypted) if item.conn else {}
    credentials = resolved_credentials(db, cls, account, item.config, stored, rotate=False)
    adapter = cls(credentials=credentials, config=item.config)
    identity = json.dumps([item.key, adapter.config.get("base_url"), credentials], sort_keys=True)
    fingerprint = hmac.digest(get_settings().app_secret_key.encode(), identity.encode(), "sha256").hex()
    cached = db.get(ModelCatalog, (account, fingerprint))
    if cached is not None and cached.models and not refresh:
        return cached.models
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
               {"key": f"model-catalog:{account}:{fingerprint}"})
    cached = db.get(ModelCatalog, (account, fingerprint), populate_existing=True)
    if cached is not None and cached.models and not refresh:
        return cached.models
    try:
        models = list_models(adapter)
    except (httpx.HTTPError, KeyError, ValueError, TypeError, AttributeError, ProviderError):
        raise HTTPException(502, "Could not load models from this provider. Check its credentials or enter a model ID.") from None
    if cached is None:
        db.add(ModelCatalog(account_id=account, fingerprint=fingerprint, models=models))
    else:
        cached.models = models
    db.commit()
    return models


@router.put("/llm-settings", status_code=204)
def save_llm_settings(body: ModelChoices, db: Session = Depends(get_db)):
    account = db.info.get("account_id") or INITIAL_ACCOUNT
    # Also serialize initial setup when the account has no connection rows to lock yet.
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": f"llm-settings:{account}"})
    connections = _connections(db, account, lock=True)
    sources = _sources(db, account, connections)
    models = defaultdict(list)
    for choice in body.visibility:
        if choice.model in models[choice.source]:
            raise HTTPException(422, "Choose each visibility model once per provider connection.")
        models[choice.source].append(choice.model)
    chosen = set(models)
    for choice in (body.analyst, body.chat):
        if choice:
            chosen.add(choice.source)
    for source in chosen:
        item = sources.get(source)
        if not item or not item.available:
            raise HTTPException(409, "A selected provider is unavailable. Check its credentials and reopen LLM settings.")
    for choice in (body.analyst, body.chat):
        if choice and sources[choice.source].key not in ANALYST_PROVIDERS:
            raise HTTPException(422, "Analysis and brand chat require a provider that supports tool calling.")
    for source, item in sources.items():
        conn = item.conn
        if conn is None:
            if source not in chosen:
                continue
            cls = get_adapter_class(item.key)
            conn = ProviderConnection(account_id=account, provider_key=item.key, category="ai",
                                      display_name=cls.display_name, config=item.config)
            db.add(conn)
        conn.analysis_model_choice = body.analyst.model if body.analyst and body.analyst.source == source else ""
        if "chat" in body.model_fields_set:
            conn.chat_model_choice = body.chat.model if body.chat and body.chat.source == source else None
        conn.visibility_models = models[source]
    for conn in connections:
        if not conn.is_enabled and conn.provider_key in PROVIDERS:
            conn.analysis_model_choice = ""
            if "chat" in body.model_fields_set:
                conn.chat_model_choice = None
            conn.visibility_models = []
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "The provider configuration changed. Reopen LLM settings and try again.") from exc
