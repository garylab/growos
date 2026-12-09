"""Single source of truth for the jobs a user can trigger from the Overview "Run jobs" dialog.

Each entry is tagged `free` (only compute / provider free quota) or `paid` (consumes provider credits or AI tokens),
and is only offered when its prerequisite is met (provider connected, property set, prompts exist). The dialog
defaults free jobs on and paid jobs off, so a careless click never spends credits.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Domain, Brand, PromptDefinition
from app.services.providers import list_connections_for
from app.tasks.brand import LINKEDIN_BACKUP
from app.tasks.backlinks import connected_provider as backlinks_provider
from app.tasks.search_data import search_data_connections

FREE, PAID = "free", "paid"


def _primary_domains(db: Session, brand: Brand) -> list[Domain]:
    return list(db.scalars(select(Domain).where(Domain.brand_id == brand.id, Domain.role == "primary",
                                                 Domain.is_active.is_(True)).order_by(Domain.created_at)).all())


def build_catalog(db: Session, brand: Brand) -> list[dict[str, Any]]:
    """Runnable jobs for this brand, filtered to what is actually configured."""
    domains = _primary_domains(db, brand)
    active_prompts = db.scalar(select(func.count()).select_from(PromptDefinition).where(
        PromptDefinition.brand_id == brand.id, PromptDefinition.is_active.is_(True))) or 0
    # (task_type, label, cost, scope, available)
    specs = [
        ("crawl_domain", "Website crawl & SEO audit", FREE, "domain", bool(domains)),
        ("measure_performance", "Page speed (Lighthouse / PageSpeed)", FREE, "domain", bool(domains)),
        ("sync_search_console", "Google Search Console", FREE, "domain", any(d.gsc_property for d in domains)),
        ("sync_bing_webmaster", "Bing Webmaster Tools", FREE, "domain", any(d.bing_site_url for d in domains) and any(
            c.provider_key == "bing_webmaster" for c in list_connections_for(db, brand.id, "search_performance"))),
        ("sync_analytics", "Website analytics (GA4)", FREE, "domain", any(d.ga4_property for d in domains)),
        ("build_growth_plan", "Rebuild growth plan", FREE, "brand", True),
        ("measure_outcomes", "Verify tasks and measure results", FREE, "brand", True),
        ("snapshot_scorecard", "Scorecard snapshot", FREE, "brand", True),
        ("run_ai_visibility", "AI visibility sampling (LLM tokens)", PAID, "brand",
         any(c.visibility_models != [] for c in list_connections_for(db, brand.id, "ai")) and active_prompts > 0),
        # Free when Search Console or a crawl can answer it, but it falls back to an AI read of the site, so it is
        # filed as paid: the dialog defaults it off and the user decides.
        ("suggest_keywords", "Suggest keywords from your website (may use AI tokens)", PAID, "brand", bool(domains)),
        ("suggest_competitors", "Suggest competitors (may use AI tokens)", PAID, "brand", bool(domains)),
        ("suggest_prompts", "Suggest AI visibility prompts (SERP credits / AI tokens)", PAID, "brand", bool(domains)),
        ("sync_rankings", "Keyword rankings (SERP credits)", PAID, "brand",
         bool(search_data_connections(db, brand.id))),
        ("sync_keyword_metrics", "Keyword metrics (credits)", PAID, "brand",
         bool(search_data_connections(db, brand.id))),
        ("sync_backlinks", "Backlinks (credits)", PAID, "domain",
         backlinks_provider(db, brand.id) is not None),
        ("monitor_brand_mentions", "Brand mentions (credits)", PAID, "brand",
         any(c.provider_key != LINKEDIN_BACKUP for c in list_connections_for(db, brand.id, "brand"))),
    ]
    return [{"task_type": t, "label": label, "cost": cost, "scope": scope, "default": cost == FREE}
            for (t, label, cost, scope, available) in specs if available]


def enqueue_selected(db: Session, brand: Brand, task_types: list[str],
                     run_label: str = "Manual run") -> list[str]:
    """Enqueue the chosen jobs, expanding domain-scoped ones to each primary domain. Unknown/unavailable keys are
    skipped. An idempotency key per (task, domain) means a double-click will not double-spend on paid providers.

    Everything enqueued by one call shares a run_id, so the Jobs page shows it as a single pipeline."""
    from app.queue import get_queue

    catalog = {j["task_type"]: j for j in build_catalog(db, brand)}
    domains = _primary_domains(db, brand)
    q = get_queue()
    run_id = uuid.uuid4()
    enqueued: list[str] = []
    for t in task_types:
        spec = catalog.get(t)
        if spec is None:
            continue
        if spec["scope"] == "domain":
            for d in domains:
                if t == "sync_bing_webmaster" and not d.bing_site_url:
                    continue
                params: dict[str, Any] = {"domain_id": str(d.id)}
                if t == "sync_search_console":
                    params["days"] = 90
                q.enqueue(db, task_type=t, params=params, brand_id=brand.id, triggered_by="user",
                          idempotency_key=f"{t}:{brand.id}:{d.id}", run_id=run_id, run_label=run_label)
                enqueued.append(t)
        else:
            q.enqueue(db, task_type=t, params={}, brand_id=brand.id, triggered_by="user",
                      idempotency_key=f"{t}:{brand.id}", run_id=run_id, run_label=run_label)
            enqueued.append(t)
    db.commit()
    return enqueued
