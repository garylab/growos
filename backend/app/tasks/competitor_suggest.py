"""Propose competitors from what AI assistants cite and from the brand's website."""
from __future__ import annotations

from typing import Any

from sqlalchemy import select

from app.core.safe_http import UnsafeURLError
from app.models import Competitor, Domain, Brand
from app.services import competitors as C
from app.adapters.base import ProviderError
from app.services.providers import ProviderNotConfigured
from app.services.usage import BudgetExceeded, check_budget
from app.tasks.context import TaskContext
from app.tasks.registry import task


@task("suggest_competitors", "Propose competitors from AI answer citations and the website")
def suggest_competitors(ctx: TaskContext) -> dict[str, Any]:
    """Create competitors the brand is not tracking yet, each carrying the evidence that found it.

    They are created rather than parked in a shortlist because a competitor is only useful once it is tracked —
    the AI-visibility share, the keyword gap and the page watcher all key off the list. `source` records that
    nobody typed it, the evidence goes in `notes`, and the user removes what does not belong.
    """
    brand = ctx.db.get(Brand, ctx.brand_id)
    if brand is None:
        raise ValueError("Brand not found")
    domains = list(ctx.db.scalars(select(Domain).where(Domain.brand_id == brand.id, Domain.role == "primary",
                                                       Domain.is_active.is_(True)).order_by(Domain.created_at)).all())
    limit = max(1, min(int(ctx.params.get("limit") or 8), 25))
    use_ai = ctx.params.get("use_ai", True)
    known_names, known_hosts = C.existing_keys(ctx.db, brand)
    own_hosts = {C.registrable(d.hostname) for d in domains}

    ctx.progress(20, "Reading who AI answers cite")
    cited = C.citation_candidates(ctx.db, brand, own_hosts, limit * 4)
    found = C.merge([cited], known_names, known_hosts, limit)

    ai_meta: dict[str, Any] = {}
    if use_ai and len(found) < limit and domains:
        ctx.progress(50, "Asking the AI to read the website")
        try:
            check_budget(ctx.db, brand)
            ai, ai_meta = C.ai_candidates(ctx.db, brand, domains, limit - len(found),
                                          sorted(known_names | {r["name"] for r in found}), own_hosts,
                                          job_id=ctx.job.id)
            found = C.merge([cited, ai], known_names, known_hosts, limit)
        except (ProviderNotConfigured, BudgetExceeded, ProviderError) as exc:
            # The citation evidence may already be enough; say why the AI step did not run (or failed) rather
            # than losing it along with the job.
            ai_meta = {"skipped": str(exc)[:300]}

    ctx.progress(80, f"Storing {len(found)} competitor(s)")
    ctx.save_artifact("growos", "competitor_suggestions", found, meta={"limit": limit, "ai": ai_meta})
    created, sites = [], 0
    for row in found:
        c = Competitor(brand_id=brand.id, name=row["name"][:200],
                       aliases=[row["domain"]] if row.get("domain") else [],
                       notes=row["why"] or None, source=f"suggested:{row['source']}"[:50])
        ctx.db.add(c)
        ctx.db.flush()
        if row.get("domain"):
            try:
                sites += 1 if C.attach_website(ctx.db, brand.id, c, row["domain"]) else 0
            except UnsafeURLError as exc:
                # A domain we must not fetch is still a real competitor; keep the name, drop the site.
                ctx.log(f"{row['name']}: not tracking {row['domain']} ({exc})", level="warning")
        created.append(row["name"])
    ctx.db.commit()
    by_source: dict[str, int] = {}
    for row in found:
        by_source[row["source"]] = by_source.get(row["source"], 0) + 1
    return {"created": len(created), "websites_added": sites, "by_source": by_source, "ai": ai_meta or None,
            "competitors": created,
            "note": ("Added with the evidence that found them — remove any that do not belong under Competitors."
                     if created else "Nothing new found. Run AI visibility first, or add competitors by hand.")}
