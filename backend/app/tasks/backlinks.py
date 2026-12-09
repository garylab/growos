"""Backlink sync: referring domains from whichever backlink provider is connected → ReferringDomain snapshots."""
from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.adapters.base import ProviderError
from app.adapters.backlinks.common import link_hash
from app.adapters.registry import provider_features, providers_with_feature
from app.models import Backlink, BacklinkProfileSnapshot, Domain, ProviderConnection, ReferringDomain
from app.services.providers import ProviderNotConfigured, connection_features, get_adapter, record_usage
from app.tasks.context import TaskContext
from app.tasks.registry import task

FEATURE = "referring_domains"
APIFY_BACKUP = "apify_semrush_backlinks"
APIFY_PRIMARIES = {"ahrefs_backlinks", "semrush_backlinks"}


def connected_providers(db, brand_id: uuid.UUID) -> list[str]:
    """Prefer the direct Semrush API; keep Apify as the last fallback.

    Other providers retain brand/creation order. Within each provider, get_adapter resolves the brand's
    connection before a global one. Deduplication avoids retrying the same credentials under two scopes.
    """
    conns = [c for c in db.scalars(select(ProviderConnection).where(ProviderConnection.category == "backlinks")).all()
             if c.brand_id in (None, brand_id) and c.is_enabled]
    priority = {"semrush_backlinks": 0, "apify_semrush_backlinks": 2}
    conns.sort(key=lambda c: (priority.get(c.provider_key, 1), c.brand_id is None, c.created_at))
    providers = list(dict.fromkeys(c.provider_key for c in conns if FEATURE in connection_features(c)))
    if APIFY_BACKUP in providers and APIFY_PRIMARIES.isdisjoint(providers):
        providers.remove(APIFY_BACKUP)
    return providers


def connected_provider(db, brand_id: uuid.UUID) -> str | None:
    return next(iter(connected_providers(db, brand_id)), None)


def _collect_with_fallback(ctx: TaskContext, domain: Domain, providers: list[str], adapters: dict,
                           *, links: bool = False, backup_active: bool = False):
    """Try providers lazily, preserving the successful adapter (Apify reuses its paid Actor result for links).

    Empty results are successful. Only provider/configuration/transport failures cause another paid request;
    programming errors and database failures must not silently trigger a different provider.
    """
    operation = "individual links" if links else "referring domains"
    failures = []
    for provider in providers:
        if provider == APIFY_BACKUP and not backup_active:
            continue
        try:
            if provider not in adapters:
                adapters[provider] = get_adapter(ctx.db, domain.brand_id, provider)
            adapter, conn = adapters[provider]
            if links and not hasattr(adapter, "collect_links"):
                continue
            if failures:
                ctx.log(f"Falling back to {provider} for {operation}", level="warning")
            ctx.progress(70 if links else 10, f"Asking {provider} for {operation} of {domain.hostname}")
            request = {"target": domain.hostname, "limit": ctx.params.get("link_limit" if links else "limit")}
            result = adapter.collect_links(request) if links else adapter.collect(request)
            return provider, adapter, conn, result
        except (ProviderError, ProviderNotConfigured, httpx.RequestError) as exc:
            # Transport exceptions can include a URL containing an API key. Log the error type, not that URL.
            if provider in APIFY_PRIMARIES:
                backup_active = True
            reason = f"Request failed ({type(exc).__name__})" if isinstance(exc, httpx.RequestError) else str(exc)[:300]
            failures.append(f"{provider}: {reason}")
            ctx.log(f"{provider} could not fetch {operation}: {reason}", level="warning")
    if failures:
        raise ProviderError(f"All backlink providers failed for {operation}: {'; '.join(failures)}")
    raise ProviderError(f"No connected provider can fetch {operation}")


@task("sync_backlinks", "Import referring domains from the connected backlink provider")
def sync_backlinks(ctx: TaskContext) -> dict[str, Any]:
    domain = ctx.db.get(Domain, uuid.UUID(ctx.params["domain_id"]))
    if domain is None:
        raise ValueError("Domain not found")
    requested = ctx.params.get("provider_key")
    providers = connected_providers(ctx.db, domain.brand_id)
    if requested and requested != APIFY_BACKUP:
        backup = requested in APIFY_PRIMARIES and APIFY_BACKUP in providers
        providers = [requested, APIFY_BACKUP] if backup else [requested]
    elif requested == APIFY_BACKUP:
        providers = [key for key in providers if key in APIFY_PRIMARIES or key == APIFY_BACKUP]
    if not providers:
        raise ValueError("No backlink provider is connected — add one under Configurations → Backlinks")
    if requested and FEATURE not in provider_features(requested):
        raise ValueError(f"{requested} cannot list referring domains. Providers that can: "
                         f"{', '.join(providers_with_feature(FEATURE))}.")
    adapters: dict[str, tuple[Any, Any]] = {}
    provider, adapter, conn, result = _collect_with_fallback(ctx, domain, providers, adapters)
    ctx.save_artifact(provider, "referring_domains", result.raw, meta=result.meta)
    rows = adapter.normalize(result)
    ctx.progress(60, f"Storing {len(rows)} referring domain(s)")

    today: date = datetime.now(UTC).date()
    if hasattr(adapter, "profile_totals"):
        profile = adapter.profile_totals(result)
        stmt = insert(BacklinkProfileSnapshot).values(brand_id=domain.brand_id, domain_id=domain.id,
            provider_key=provider, observed_on=today, **profile)
        stmt = stmt.on_conflict_do_update(constraint="uq_backlink_profile_day", set_={
            "authority_score": stmt.excluded.authority_score, "backlinks": stmt.excluded.backlinks,
            "referring_domains": stmt.excluded.referring_domains, "dofollow": stmt.excluded.dofollow,
            "nofollow": stmt.excluded.nofollow, "sampled_backlinks": stmt.excluded.sampled_backlinks,
            "sampled_referring_domains": stmt.excluded.sampled_referring_domains, "note": stmt.excluded.note,
            "collected_at": stmt.excluded.collected_at})
        ctx.db.execute(stmt)
    values = [{"brand_id": domain.brand_id, "domain_id": domain.id, "provider_key": provider,
               "observed_on": today, **r} for r in rows]
    for i in range(0, len(values), 500):
        stmt = insert(ReferringDomain).values(values[i:i + 500])
        # Re-running the same day refreshes that day's snapshot rather than failing or duplicating it.
        stmt = stmt.on_conflict_do_update(constraint="uq_referring_domain_day", set_={
            "backlinks": stmt.excluded.backlinks, "dofollow": stmt.excluded.dofollow,
            "domain_rating": stmt.excluded.domain_rating, "first_seen": stmt.excluded.first_seen,
            "last_seen": stmt.excluded.last_seen, "example_url": stmt.excluded.example_url,
            "collected_at": stmt.excluded.collected_at})
        ctx.db.execute(stmt)
    record_usage(ctx.db, brand_id=domain.brand_id, provider_key=provider, operation="referring_domains",
                 job_id=ctx.job.id, connection_id=conn.id if conn else None, units=1)

    # Individual links are a second, pricier call — skipped when the provider cannot do it or the caller opts out.
    links = 0
    link_error = None
    link_provider = None
    if ctx.params.get("include_links", True) and hasattr(adapter, "collect_links"):
        try:
            # Start with the provider that supplied domains; do not retry a provider that already failed.
            link_provider, link_adapter, link_conn, link_result = _collect_with_fallback(
                ctx, domain, providers[providers.index(provider):], adapters, links=True, backup_active=provider == APIFY_BACKUP)
            ctx.save_artifact(link_provider, "backlinks", link_result.raw, meta=link_result.meta)
            link_rows = link_adapter.normalize_links(link_result)
            link_values = [{"brand_id": domain.brand_id, "domain_id": domain.id, "provider_key": link_provider,
                            "observed_on": today, "link_hash": link_hash(r), **r} for r in link_rows]
            for i in range(0, len(link_values), 500):
                stmt = insert(Backlink).values(link_values[i:i + 500])
                stmt = stmt.on_conflict_do_update(constraint="uq_backlink_link", set_={
                    "url_to": stmt.excluded.url_to, "anchor": stmt.excluded.anchor,
                    "page_title": stmt.excluded.page_title, "dofollow": stmt.excluded.dofollow,
                    "domain_rating": stmt.excluded.domain_rating, "first_seen": stmt.excluded.first_seen,
                    "last_seen": stmt.excluded.last_seen, "observed_on": stmt.excluded.observed_on,
                    "collected_at": stmt.excluded.collected_at})
                ctx.db.execute(stmt)
            links = len(link_values)
            record_usage(ctx.db, brand_id=domain.brand_id, provider_key=link_provider, operation="backlinks",
                         job_id=ctx.job.id, connection_id=link_conn.id if link_conn else None, units=1)
        except Exception as exc:  # noqa: BLE001 — referring domains already succeeded; do not throw that away
            link_error = str(exc)[:300]
            ctx.log(f"Individual links unavailable: {link_error}", level="warning")

    ctx.db.commit()
    return {"provider": provider, "referring_domains": len(values), "backlinks": sum(r["backlinks"] for r in rows),
            "links_stored": links, "links_error": link_error, "links_provider": link_provider,
            "observed_on": today.isoformat(), "target": domain.hostname}
