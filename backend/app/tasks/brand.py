"""Brand & competitor mention monitoring across authorized sources (RSS, Hacker News, Bluesky)."""
from __future__ import annotations

from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.adapters.base import ProviderError
from app.adapters.brand.instagram import hashtag_entity
from app.models import BrandMention, Competitor, Brand
from app.services.providers import (build_adapter, build_connectionless_adapter, connection_features,
                                     list_connections_for, record_usage)
from app.services.text_analysis import DEFAULT_TOPICS, classify_topics, detect_intent, extract_mentions
from app.tasks.context import TaskContext
from app.tasks.registry import task

LINKEDIN_BACKUP = "apify_linkedin_posts"
CONNECTIONLESS_SOURCES = ("hackernews", "bluesky")


@task("monitor_brand_mentions", "Collect brand and competitor mentions from configured sources")
def monitor_brand_mentions(ctx: TaskContext) -> dict[str, Any]:
    brand = ctx.db.get(Brand, ctx.brand_id)
    if brand is None:
        raise ValueError("Brand not found")
    competitors = ctx.db.scalars(select(Competitor).where(Competitor.brand_id == brand.id)).all()
    comp_lookup = {c.name: c.id for c in competitors}
    queries = [brand.brand_name, *[a for a in (brand.brand_aliases or []) if len(a) > 2]] + [c.name for c in competitors]
    queries = list(dict.fromkeys(q for q in queries if q))
    topics = {**DEFAULT_TOPICS, **(brand.settings or {}).get("topics", {})}

    sources: list[tuple[str, Any, Any]] = []
    wanted = set(ctx.params.get("provider_keys") or [])
    for key in CONNECTIONLESS_SOURCES:
        if not wanted or key in wanted:
            sources.append((key, build_connectionless_adapter(key, db=ctx.db, account_id=ctx.db.info.get("account_id")), None))
    linkedin_backup = None
    linkedin_primaries = set()
    for conn in list_connections_for(ctx.db, brand.id, "brand"):
        # Any brand provider that declares it finds mentions takes part, so adding a source is registering an
        # adapter rather than also remembering to extend a list here.
        features = connection_features(conn)
        if conn.provider_key == LINKEDIN_BACKUP:
            if linkedin_backup is None:
                linkedin_backup = conn
            continue
        linkedin = "linkedin" in features
        if "mentions" not in features or (wanted and conn.provider_key not in wanted and not (linkedin and LINKEDIN_BACKUP in wanted)):
            continue
        if linkedin:
            linkedin_primaries.add(conn.provider_key)
        if conn.provider_key in CONNECTIONLESS_SOURCES:
            # a configured connection (e.g. Bluesky with app password) replaces the keyless default
            sources = [s for s in sources if s[0] != conn.provider_key] + [(conn.provider_key, build_adapter(conn), conn)]
        else:
            sources.append((conn.provider_key, build_adapter(conn), conn))

    if linkedin_backup and linkedin_primaries:
        sources.append((LINKEDIN_BACKUP, None, linkedin_backup))
    linkedin_succeeded = False
    attempted = []
    inserted = 0
    scanned = 0
    errors: list[dict[str, str]] = []
    for idx, (key, adapter, conn) in enumerate(sources):
        if key == LINKEDIN_BACKUP:
            if linkedin_succeeded:
                continue
            ctx.log("LinkedIn post search failed; using the Apify backup.", level="warning")
            adapter = build_adapter(conn)
        attempted.append(key)
        ctx.progress(int(90 * idx / max(1, len(sources))), f"Collecting from {key}")
        try:
            result = adapter.collect({"queries": queries})
        except (ProviderError, httpx.RequestError) as exc:
            message = str(exc) if isinstance(exc, ProviderError) else f"Request failed ({type(exc).__name__})"
            errors.append({"source": key, "error": message})
            ctx.log(f"{key}: {message}", "warning")
            continue
        if key in linkedin_primaries:
            linkedin_succeeded = True
        artifact = ctx.save_artifact(key, "brand_mentions", result.raw, meta=result.meta)
        items = adapter.normalize(result)
        scanned += len(items)
        brand_entity = (brand.brand_name, brand.brand_aliases or [])
        competitor_entities = [(c.name, c.aliases or []) for c in competitors]
        if key == "instagram":
            brand_entity = hashtag_entity(*brand_entity)
            competitor_entities = [hashtag_entity(*entity) for entity in competitor_entities]
        for it in items:
            text = " ".join(x for x in (it.get("title"), it.get("content")) if x)
            mentions = extract_mentions(text, brand_entity, competitor_entities)
            for m in mentions:
                row = {"brand_id": brand.id, "job_id": ctx.job.id, "artifact_id": artifact.id, "provider_key": key,
                       "source_id": it["source_id"][:500], "source_url": it.get("source_url"), "source_name": it.get("source_name"),
                       "title": it.get("title"), "content_excerpt": (m.context_snippet or it.get("content") or "")[:1500],
                       "author": it.get("author"), "published_at": it.get("published_at"), "entity_type": m.entity_type,
                       "entity_name": m.entity_name, "competitor_id": comp_lookup.get(m.entity_name), "sentiment": m.sentiment,
                       "sentiment_method": "lexicon", "topics": classify_topics(text, topics), "intent": detect_intent(text),
                       "engagement": it.get("engagement") or {}, "language": it.get("language")}
                stmt = insert(BrandMention).values(**row).on_conflict_do_nothing(constraint="uq_brand_mention")
                inserted += ctx.db.execute(stmt).rowcount or 0
        # Most sources run one request per tracked query, but not all: TikTok Discover reads the pages it was
        # configured with and ignores the queries entirely, so the adapter's own count wins where it reports one.
        record_usage(ctx.db, brand_id=brand.id, provider_key=key, operation="search", job_id=ctx.job.id,
                     connection_id=conn.id if conn else None,
                     units=int(result.meta.get("searches") or len(queries)))
        ctx.db.commit()
    return {"sources": attempted, "queries": queries, "items_scanned": scanned, "new_mentions": inserted, "errors": errors}
