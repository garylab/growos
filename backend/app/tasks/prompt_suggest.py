"""Propose GEO prompts from People Also Ask, falling back to an AI writing buyer-style questions."""
from __future__ import annotations

from typing import Any

from sqlalchemy import select

from app.adapters.base import ProviderError
from app.adapters.search_data.common import clean_keyword
from app.models import Domain, Keyword, Brand, PromptDefinition
from app.services import prompt_seeds as S
from app.services.providers import ProviderNotConfigured
from app.services.usage import BudgetExceeded, check_budget
from app.tasks.context import TaskContext
from app.tasks.registry import task
from app.tasks.search_data import FEATURE_LABELS, connected_provider, get_adapter

FEATURE_LABELS.setdefault("serp_questions", "return People Also Ask questions")


@task("suggest_prompts", "Propose AI visibility prompts from People Also Ask and the website")
def suggest_prompts(ctx: TaskContext) -> dict[str, Any]:
    """Create the prompt list GEO sampling needs, from the questions people really ask.

    Seeds are the brand's target keywords, so the chain is: the website gives keywords, the keywords give the
    questions Google groups around them, and those questions are what gets asked of the assistants. Prompts are
    created inactive-safe — active, but sampling only runs when the user asks — and deduped on the question text,
    so re-running is cheap and never duplicates a prompt the user edited.
    """
    brand = ctx.db.get(Brand, ctx.brand_id)
    if brand is None:
        raise ValueError("Brand not found")
    limit = max(1, min(int(ctx.params.get("limit") or 20), 100))
    use_ai = ctx.params.get("use_ai", True)
    budget = max(1, int(ctx.params.get("max_searches") or 8))
    known = {p.text for p in ctx.db.scalars(select(PromptDefinition).where(
        PromptDefinition.brand_id == brand.id)).all()}

    seeds = [clean_keyword(s) for s in (ctx.params.get("seeds") or [])]
    if not any(seeds):
        seeds = [clean_keyword(k.text) for k in ctx.db.scalars(
            select(Keyword).where(Keyword.brand_id == brand.id, Keyword.is_target.is_(True))
            .order_by(Keyword.importance.desc())).all()]
    seeds = [s for s in dict.fromkeys(seeds) if s][:budget]

    paa: list[dict[str, Any]] = []
    spent, failures, provider = 0, {}, None
    if seeds:
        provider = ctx.params.get("provider_key") or connected_provider(ctx.db, brand.id, "serp_questions")
        if provider:
            ctx.progress(20, f"People Also Ask for {len(seeds)} keyword(s)")
            adapter, conn = get_adapter(ctx.db, brand.id, provider)
            paa, spent, failures = S.paa_prompts(ctx.db, brand, adapter, seeds, budget, known)
            if spent:
                from app.services.providers import record_usage
                record_usage(ctx.db, brand_id=brand.id, provider_key=provider, operation="serp_questions",
                             job_id=ctx.job.id, connection_id=conn.id if conn else None, units=spent)
    found = S.merge([paa], known, limit)

    ai_meta: dict[str, Any] = {}
    domains = list(ctx.db.scalars(select(Domain).where(Domain.brand_id == brand.id, Domain.role == "primary",
                                                       Domain.is_active.is_(True)).order_by(Domain.created_at)).all())
    if use_ai and len(found) < limit and domains:
        ctx.progress(55, "Asking the AI for buyer-style prompts")
        try:
            check_budget(ctx.db, brand)
            ai, ai_meta = S.ai_prompts(ctx.db, brand, domains, limit - len(found),
                                       sorted(known | {r["text"] for r in found}), job_id=ctx.job.id)
            found = S.merge([paa, ai], known, limit)
        except (ProviderNotConfigured, BudgetExceeded, ProviderError) as exc:
            # People Also Ask may already have filled the list; losing the job over the optional half would throw
            # away searches that were already billed.
            ai_meta = {"skipped": str(exc)[:300]}

    ctx.progress(85, f"Storing {len(found)} prompt(s)")
    ctx.save_artifact("growos", "prompt_suggestions", found,
                      meta={"seeds": seeds, "searches": spent, "provider": provider, "ai": ai_meta})
    for row in found:
        ctx.db.add(PromptDefinition(brand_id=brand.id, text=row["text"], intent=row["intent"],
                                    topic=(row["topic"] or None), language=brand.default_language,
                                    country=brand.default_country, is_active=True,
                                    tags=[f"suggested:{row['source']}"[:60]]))
    ctx.db.commit()
    by_source: dict[str, int] = {}
    for row in found:
        by_source[row["source"]] = by_source.get(row["source"], 0) + 1
    return {"created": len(found), "by_source": by_source, "searches_used": spent, "seeds": seeds[:10],
            "provider": provider, "ai": ai_meta or None, "failures": failures or None,
            "prompts": [r["text"] for r in found[:15]],
            "note": ("Review them under AI visibility → Prompts, then run the sampling." if found
                     else "Nothing new found. Add target keywords first, or connect a SERP provider.")}
