from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.adapters.base import CollectResult, ProviderError
from app.tasks import brand


@pytest.mark.parametrize("primary, fails, use_backup", [
    (None, False, False), ("reddit", True, False),
    ("linkedin_primary", False, False), ("linkedin_primary", True, True),
])
def test_apify_requires_failed_linkedin_search(monkeypatch, primary, fails, use_backup):
    monkeypatch.setattr(brand, "CONNECTIONLESS_SOURCES", ())
    keys = [brand.LINKEDIN_BACKUP] + ([primary] if primary else [])
    connections = [SimpleNamespace(id=i, provider_key=k) for i, k in enumerate(keys)]
    monkeypatch.setattr(brand, "list_connections_for", lambda *_: connections)
    monkeypatch.setattr(brand, "connection_features", lambda c:
                        {"mentions"} if c.provider_key == "reddit" else {"mentions", "linkedin"})
    adapters = {k: MagicMock() for k in keys}
    for adapter in adapters.values():
        adapter.collect.return_value = CollectResult(raw=[])
        adapter.normalize.return_value = []
    if fails:
        adapters[primary].collect.side_effect = ProviderError("Unavailable")
    monkeypatch.setattr(brand, "build_adapter", lambda conn: adapters[conn.provider_key])
    monkeypatch.setattr(brand, "record_usage", lambda *a, **kw: None)
    ctx = MagicMock(params={})
    ctx.db.get.return_value = SimpleNamespace(id=1, brand_name="Test", brand_aliases=[], settings={})
    result = brand.monitor_brand_mentions(ctx)
    assert adapters[brand.LINKEDIN_BACKUP].collect.called == use_backup
    assert (brand.LINKEDIN_BACKUP in result["sources"]) == use_backup
