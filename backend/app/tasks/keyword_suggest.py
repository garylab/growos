"""Propose keywords from the brand's own website, so the first list does not have to be typed."""
from __future__ import annotations

from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from app.adapters.search_data.common import clean_keyword
from app.models import Domain, Keyword, Brand
from app.services import keyword_seeds as S
from app.adapters.base import ProviderError
from app.services.providers import ProviderNotConfigured
from app.services.usage import BudgetExceeded, check_budget
from app.tasks.context import TaskContext
from app.tasks.registry import task

# How many of the first run's proposals become actual targets. Targets are what gets priced and rank-checked, so
# the bootstrap stays small enough to be reviewable and cheap to track; the rest wait as inspiration.
BOOTSTRAP_TARGETS = 15


@task("suggest_keywords", "Propose keywords from the website itself (Search Console demand, page copy, AI)")
def suggest_keywords(ctx: TaskContext) -> dict[str, Any]:
    """Derive keyword candidates from the site and store the ones that are new.

    On a brand with no target keywords this bootstraps the target list, because a brand that has never typed a
    keyword has nothing for discovery, pricing, rank tracking or the growth plan to work from — the empty list is
    the blocker, not the quality of any individual term. Once targets exist, later runs only ever add inspiration,
    so a weekly schedule can keep proposing without quietly changing what the user chose to track.
    """
    brand = ctx.db.get(Brand, ctx.brand_id)
    if brand is None:
        raise ValueError("Brand not found")
    domains = list(ctx.db.scalars(select(Domain).where(Domain.brand_id == brand.id, Domain.role == "primary",
                                                       Domain.is_active.is_(True)).order_by(Domain.created_at)).all())
    if not domains:
        raise ValueError("Add a website under Settings first — the suggestions are read from it")

    limit = max(1, min(int(ctx.params.get("limit") or 40), 200))
    use_ai = ctx.params.get("use_ai", True)
    known_rows = ctx.db.scalars(select(Keyword.text).where(Keyword.brand_id == brand.id)).all()
    known = {clean_keyword(t) for t in known_rows}
    has_targets = bool(ctx.db.scalar(select(func.count()).select_from(Keyword).where(
        Keyword.brand_id == brand.id, Keyword.is_target.is_(True))))
    tokens = S.brand_tokens(brand)

    ctx.progress(15, "Reading Search Console demand")
    gsc = S.gsc_ideas(ctx.db, domains, tokens, limit)
    ctx.progress(35, "Reading the site's own page copy")
    copy = S.site_copy_ideas(ctx.db, domains, tokens, limit)
    ideas = S.merge([gsc, copy], known, limit)

    ai_meta: dict[str, Any] = {}
    if use_ai and len(ideas) < limit:
        ctx.progress(55, "Asking the AI to read the website")
        try:
            check_budget(ctx.db, brand)
            ai, ai_meta = S.ai_ideas(ctx.db, brand, domains, limit - len(ideas),
                                     sorted(known | {i["keyword"] for i in ideas}), job_id=ctx.job.id)
            ideas = S.merge([gsc, copy, ai], known, limit)
        except (ProviderNotConfigured, BudgetExceeded, ProviderError) as exc:
            # Not a failure: the free sources may already have produced a usable list, and saying why the AI step
            # was skipped — no provider, no budget left, or a provider that errored — is more useful than failing a
            # job that did most of its work.
            ai_meta = {"skipped": str(exc)[:300]}

    ctx.progress(80, f"Storing {len(ideas)} suggestion(s)")
    ctx.save_artifact("growos", "keyword_suggestions", ideas,
                      meta={"limit": limit, "bootstrap": not has_targets, "ai": ai_meta})
    stored = 0
    if ideas:
        values = []
        promoted = 0
        for idea in ideas:
            # Search Console terms lead the merged list, so the bootstrap picks measured demand before guesses —
            # but never a query the brand already wins (its own name, or anything it ranks top-three for). Those
            # would otherwise fill the target list on a brand whose search demand is mostly navigational, leaving
            # no room for the queries it has impressions for and no position.
            as_target = (not has_targets and promoted < BOOTSTRAP_TARGETS
                         and not {"brand", "won"} & set(idea["tags"]))
            promoted += 1 if as_target else 0
            values.append({"brand_id": brand.id, "text": idea["keyword"][:300],
                           "language": brand.default_language, "country": brand.default_country,
                           "is_target": as_target, "importance": 3 if as_target else 2,
                           "source": f"suggested:{idea['source']}"[:50],
                           "tags": [*idea["tags"], f"why:{idea['note']}"[:60]] if idea["note"] else idea["tags"]})
        for i in range(0, len(values), 500):
            # RETURNING rather than rowcount: a multi-row INSERT ... ON CONFLICT DO NOTHING reports -1 here, and
            # "stored: -1" in the job result reads as an error when it actually means "the driver did not say".
            stmt = insert(Keyword).values(values[i:i + 500]).on_conflict_do_nothing(constraint="uq_keyword").returning(Keyword.id)
            stored += len(ctx.db.execute(stmt).all())
    ctx.db.commit()
    by_source: dict[str, int] = {}
    for idea in ideas:
        by_source[idea["source"]] = by_source.get(idea["source"], 0) + 1
    targets = 0 if has_targets else min(sum(1 for i in ideas if not {"brand", "won"} & set(i["tags"])),
                                        BOOTSTRAP_TARGETS)
    return {"suggested": len(ideas), "stored": stored, "by_source": by_source, "ai": ai_meta or None,
            "targets_created": targets, "top": [i["keyword"] for i in ideas[:15]],
            "note": (f"{targets} became target keywords (the rest are inspiration to promote)." if targets
                     else "Saved as inspiration — promote the ones you want tracked under SEO → Target keywords.")}
