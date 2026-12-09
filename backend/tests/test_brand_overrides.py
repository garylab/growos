"""All brands use the account provider configuration and analyst."""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

from app.intelligence.analyst import pick_analyst_connection
from app.services.providers import ANALYST_KEY, OVERRIDES_KEY, get_adapter


def _db(brand_settings):
    db = MagicMock()
    db.get.return_value = SimpleNamespace(settings=brand_settings)
    return db


def test_common_connection_config_applies_to_every_brand(monkeypatch):
    from app.services import providers
    shared = SimpleNamespace(account_id=uuid.uuid4(), provider_key="dataforseo_labs", credentials_encrypted=None,
                             config={"location_name": "Germany"})
    monkeypatch.setattr(providers, "find_connection", lambda *args: shared)
    for settings in ({}, {OVERRIDES_KEY: {"dataforseo_labs": {"location_name": "France"}}}):
        adapter, conn = get_adapter(_db(settings), uuid.uuid4(), "dataforseo_labs")
        assert conn is shared
        assert adapter.config["location_name"] == "Germany"


def test_account_analyst_applies_even_with_a_legacy_brand_choice(monkeypatch):
    import app.intelligence.analyst as analyst
    a = SimpleNamespace(id=uuid.uuid4(), provider_key="openai", config={"use_for_analysis": True})
    b = SimpleNamespace(id=uuid.uuid4(), provider_key="gemini", config={})
    monkeypatch.setattr(analyst, "list_connections_for", lambda db, bid, cat: [a, b])
    assert pick_analyst_connection(_db({}), uuid.uuid4()) is a
    assert pick_analyst_connection(_db({ANALYST_KEY: str(b.id)}), uuid.uuid4()) is a
    # A stale choice (connection removed) falls back rather than failing.
    assert pick_analyst_connection(_db({ANALYST_KEY: str(uuid.uuid4())}), uuid.uuid4()) is a


def test_connectionless_provider_uses_account_defaults(monkeypatch):
    from app.services import providers
    from app.adapters.registry import get_adapter_class
    monkeypatch.setattr(providers, "find_connection", lambda *args: None)
    adapter, conn = providers.get_adapter(_db({OVERRIDES_KEY: {"siteone": {"max_urls": 23}}}), uuid.uuid4(), "siteone")
    assert conn is None
    assert adapter.config == get_adapter_class("siteone")().config


def test_set_account_analyst_replaces_previous_choice(monkeypatch):
    from app.api.routes import integrations
    first = SimpleNamespace(id=uuid.uuid4(), config={"use_for_analysis": True}, is_enabled=True, analysis_model_choice=None)
    second = SimpleNamespace(id=uuid.uuid4(), provider_key="openai", config={"analysis_model": "example"}, is_enabled=True, analysis_model_choice=None)
    monkeypatch.setattr(integrations, "_analyst_connections", lambda db, lock: [first, second])
    db = MagicMock()
    integrations.set_analyst(integrations.AnalystChoice(connection_id=second.id), db)
    assert first.analysis_model_choice == ""
    assert second.analysis_model_choice == "example"
    integrations.set_analyst(integrations.AnalystChoice(connection_id=None), db)
    assert second.analysis_model_choice == ""


def test_website_sync_uses_the_grant_selected_for_its_property(monkeypatch):
    from app.api.routes import integrations
    from app.models import Domain
    from app.services import providers
    grant = SimpleNamespace(id=uuid.uuid4(), provider_key="google_search_console", is_enabled=True)
    site = SimpleNamespace(id=uuid.uuid4(), role="primary")
    db = MagicMock()
    db.get.side_effect = lambda model, key: site if model is Domain else grant if key == grant.id else None
    binding = integrations.BindingUpdate(field="gsc_property", value="sc-domain:example.com", connection_id=grant.id)
    integrations.set_binding(site.id, binding, db)
    monkeypatch.setattr(providers, "build_adapter", lambda conn: conn.id)
    assert site.gsc_property == binding.value
    assert providers.website_adapter(db, grant.provider_key, site.gsc_connection_id) == (grant.id, grant)
