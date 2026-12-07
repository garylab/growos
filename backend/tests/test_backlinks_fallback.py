"""Provider ordering, fallback, and provenance for a backlink sync; no external requests or database writes."""
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest

from app.adapters.backlinks.common import link_row, row
from app.adapters.base import CollectResult, ProviderError
from app.services.providers import ProviderNotConfigured
from app.tasks import backlinks as B


def connection(key, brand_id=None, *, enabled=True, age=0):
    return SimpleNamespace(provider_key=key, brand_id=brand_id, is_enabled=enabled, config={},
                           created_at=datetime(2026, 1, 1, tzinfo=UTC) + timedelta(days=age))


def test_semrush_precedes_older_and_brand_scoped_apify_connections():
    pid = uuid4()
    db = Mock()
    db.scalars.return_value.all.return_value = [
        connection("apify_semrush_backlinks", pid), connection("semrush_backlinks", age=4),
        connection("ahrefs_backlinks", pid, age=2), connection("semrush_backlinks", pid, age=5),
        connection("semrush_backlinks", uuid4()), connection("dataforseo_backlinks", enabled=False),
    ]
    assert B.connected_providers(db, pid) == ["semrush_backlinks", "ahrefs_backlinks", "apify_semrush_backlinks"]
    assert B.connected_provider(db, pid) == "semrush_backlinks"


def test_disabled_unrelated_and_incapable_connections_are_not_used():
    pid = uuid4()
    db = Mock()
    db.scalars.return_value.all.return_value = [
        connection("semrush_backlinks", enabled=False), connection("semrush_backlinks", uuid4()),
        connection("custom_source", pid),  # default custom capability is mentions, not backlinks
        connection("apify_semrush_backlinks"),
    ]
    assert B.connected_providers(db, pid) == ["apify_semrush_backlinks"]
    db.scalars.return_value.all.return_value = []
    assert B.connected_provider(db, pid) is None


def adapter():
    result = CollectResult(raw={"test": True})
    return SimpleNamespace(
        collect=Mock(return_value=result), collect_links=Mock(return_value=result),
        normalize=Mock(return_value=[row("ref.example", backlinks=3)]),
        normalize_links=Mock(return_value=[link_row("https://ref.example/post", "https://audarai.com/")]),
    )


@pytest.fixture
def sync(monkeypatch):
    domain = SimpleNamespace(id=uuid4(), brand_id=uuid4(), hostname="audarai.com")
    ctx = SimpleNamespace(db=Mock(), job=SimpleNamespace(id=uuid4()),
                          params={"domain_id": str(domain.id)}, progress=Mock(), log=Mock(), save_artifact=Mock())
    ctx.db.get.return_value = domain
    direct, fallback = adapter(), adapter()
    conns = {key: SimpleNamespace(id=uuid4()) for key in ("semrush_backlinks", "apify_semrush_backlinks")}
    adapters = {"semrush_backlinks": direct, "apify_semrush_backlinks": fallback}
    resolver = Mock(side_effect=lambda db, pid, key: (adapters[key], conns[key]))
    usage = Mock()
    monkeypatch.setattr(B, "connected_providers", lambda db, pid: list(adapters))
    monkeypatch.setattr(B, "get_adapter", resolver)
    monkeypatch.setattr(B, "record_usage", usage)
    return ctx, direct, fallback, resolver, usage, conns


def test_success_uses_semrush_for_domains_and_links_without_touching_apify(sync):
    ctx, direct, fallback, resolver, usage, conns = sync
    result = B.sync_backlinks(ctx)
    assert result["provider"] == result["links_provider"] == "semrush_backlinks"
    assert result["referring_domains"] == result["links_stored"] == 1
    fallback.collect.assert_not_called()
    fallback.collect_links.assert_not_called()
    assert [call.args[2] for call in resolver.call_args_list] == ["semrush_backlinks"]
    assert all(call.kwargs["connection_id"] == conns["semrush_backlinks"].id for call in usage.call_args_list)


@pytest.mark.parametrize("failure", [ProviderError("Invalid API key"), ProviderError("API units exhausted"),
                                     httpx.ReadTimeout("Timed out on https://example.com/?key=private-key")])
def test_provider_errors_and_network_failures_fall_back_to_apify(sync, failure):
    ctx, direct, fallback, resolver, usage, conns = sync
    direct.collect.side_effect = failure
    result = B.sync_backlinks(ctx)
    assert result["provider"] == result["links_provider"] == "apify_semrush_backlinks"
    direct.collect_links.assert_not_called()
    fallback.collect.assert_called_once()
    fallback.collect_links.assert_called_once()
    assert [call.args[2] for call in resolver.call_args_list] == ["semrush_backlinks", "apify_semrush_backlinks"]
    assert all(call.kwargs["provider_key"] == "apify_semrush_backlinks" for call in usage.call_args_list)
    assert all(call.kwargs["connection_id"] == conns["apify_semrush_backlinks"].id for call in usage.call_args_list)
    assert "Falling back to apify_semrush_backlinks" in str(ctx.log.call_args_list)
    assert "private-key" not in str(ctx.log.call_args_list)


def test_empty_primary_result_is_success_and_does_not_spend_on_fallback(sync):
    ctx, direct, fallback, *_ = sync
    direct.normalize.return_value = []
    ctx.params["include_links"] = False
    result = B.sync_backlinks(ctx)
    assert result["provider"] == "semrush_backlinks" and result["referring_domains"] == 0
    fallback.collect.assert_not_called()
    direct.collect_links.assert_not_called()


def test_configuration_failure_also_uses_fallback(sync):
    ctx, direct, fallback, resolver, *_ = sync
    resolver.side_effect = [ProviderNotConfigured("Semrush connection no longer enabled"), (fallback, None)]
    assert B.sync_backlinks(ctx)["provider"] == "apify_semrush_backlinks"
    direct.collect.assert_not_called()


def test_explicit_provider_stays_pinned(sync):
    ctx, direct, fallback, resolver, *_ = sync
    ctx.params["provider_key"] = "apify_semrush_backlinks"
    assert B.sync_backlinks(ctx)["provider"] == "apify_semrush_backlinks"
    direct.collect.assert_not_called()
    assert [call.args[2] for call in resolver.call_args_list] == ["apify_semrush_backlinks"]


def test_pinned_provider_failure_does_not_call_another_provider(sync):
    ctx, direct, fallback, *_ = sync
    ctx.params["provider_key"] = "semrush_backlinks"
    direct.collect.side_effect = ProviderError("API units exhausted")
    with pytest.raises(ProviderError, match="API units exhausted"):
        B.sync_backlinks(ctx)
    fallback.collect.assert_not_called()


def test_both_failures_remain_visible_and_nothing_is_stored(sync):
    ctx, direct, fallback, _, usage, _ = sync
    direct.collect.side_effect = ProviderError("API units exhausted")
    fallback.collect.side_effect = ProviderError("Apify token invalid")
    with pytest.raises(ProviderError) as err:
        B.sync_backlinks(ctx)
    assert "semrush_backlinks: API units exhausted" in str(err.value)
    assert "apify_semrush_backlinks: Apify token invalid" in str(err.value)
    ctx.save_artifact.assert_not_called()
    ctx.db.execute.assert_not_called()
    usage.assert_not_called()


def test_individual_link_fallback_preserves_each_providers_provenance(sync):
    ctx, direct, fallback, _, usage, conns = sync
    direct.collect_links.side_effect = ProviderError("Links request unavailable")
    result = B.sync_backlinks(ctx)
    assert result["provider"] == "semrush_backlinks" and result["links_provider"] == "apify_semrush_backlinks"
    assert result["links_error"] is None and result["links_stored"] == 1
    assert [(c.args[0], c.args[1]) for c in ctx.save_artifact.call_args_list] == [
        ("semrush_backlinks", "referring_domains"), ("apify_semrush_backlinks", "backlinks")]
    assert [c.kwargs["connection_id"] for c in usage.call_args_list] == [
        conns["semrush_backlinks"].id, conns["apify_semrush_backlinks"].id]
    statements = [call.args[0].compile().params for call in ctx.db.execute.call_args_list]
    assert statements[0]["provider_key_m0"] == "semrush_backlinks"
    assert statements[1]["provider_key_m0"] == "apify_semrush_backlinks"


def test_link_failures_keep_successful_referring_domains(sync):
    ctx, direct, fallback, *_ = sync
    direct.collect_links.side_effect = ProviderError("Semrush links unavailable")
    fallback.collect_links.side_effect = ProviderError("Apify token invalid")
    result = B.sync_backlinks(ctx)
    assert result["provider"] == "semrush_backlinks" and result["referring_domains"] == 1
    assert result["links_stored"] == 0 and "Apify token invalid" in result["links_error"]
    ctx.db.commit.assert_called_once()


def test_programming_error_does_not_trigger_a_paid_fallback(sync):
    ctx, direct, fallback, *_ = sync
    direct.collect.side_effect = TypeError("Implementation bug")
    with pytest.raises(TypeError, match="Implementation bug"):
        B.sync_backlinks(ctx)
    fallback.collect.assert_not_called()
