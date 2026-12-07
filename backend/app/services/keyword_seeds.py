"""The brand's first keyword list, derived from its own website instead of typed in.

Three sources, cheapest and most trustworthy first, because they are not equally good evidence:

1. **Search Console queries.** Terms real people already searched before landing on the site. Not a guess — it is
   measured demand the brand is already partly visible for, which makes it the best possible starting list.
2. **The site's own copy.** Page titles and H1s from the latest crawl, minus the brand name and the navigation
   furniture. Weaker: this is what the brand calls its products, which is not always what anyone searches for.
3. **An AI reading the site.** Only reached when the two free sources came up short, since it is the one source
   that costs tokens. It is also the only source that works on day one, before a crawl or a GSC sync has run —
   which is exactly when a new brand has no keywords at all.

Everything returns the same `Idea` shape so the task can merge, rank and store them in one pass, keeping the
provenance (`source`, `note`) that lets the user see why a term was proposed.
"""
from __future__ import annotations

import json
import re
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.adapters.search_data.common import clean_keyword
from app.core.content_extract import main_text
from app.core.safe_http import safe_get
from app.intelligence import data as D
from app.models import Domain, PageSnapshot, Brand
from app.services.content_studio import parse_json, pick_generator
from app.services.providers import build_adapter, record_usage, usage_tokens

# Title furniture: a segment that is only this is a navigation label, not something anyone searches for.
BOILERPLATE = {
    "home", "homepage", "about", "about us", "contact", "contact us", "blog", "news", "login", "log in", "sign in",
    "sign up", "register", "privacy policy", "privacy", "terms", "terms of service", "terms and conditions",
    "cookie policy", "faq", "faqs", "help", "support", "search", "cart", "checkout", "my account", "account",
    "dashboard", "404", "page not found", "sitemap", "pricing", "careers", "jobs", "team", "press", "legal",
}
# Separators publishers use between the page name and the site name: "Pricing | Acme", "Acme - Pricing".
TITLE_SPLIT = re.compile(r"\s*[|•·‧–—]\s*|\s+[-–—]\s+|\s*:\s+")
AI_OPERATION = "keyword_suggest"
# Average position at or above which a query counts as already won, so it is not spent as a growth target.
WON_POSITION = 3.0


def _idea(keyword: Any, source: str, note: str = "", score: float = 0.0, tags: list[str] | None = None) -> dict[str, Any] | None:
    kw = clean_keyword(keyword)
    # One word of three characters is almost always a fragment ("seo", "app" are the rare exceptions and they come
    # back from Search Console with impressions behind them, which this guard lets through on score).
    if not kw or len(kw) < 3 or len(kw) > 120 or kw in BOILERPLATE:
        return None
    if len(kw.split()) > 8:  # a sentence, not a query
        return None
    return {"keyword": kw, "source": source, "note": note, "score": float(score), "tags": tags or []}


def brand_tokens(brand: Brand) -> set[str]:
    """Lowercase words that identify the brand itself, used to strip it out of its own page titles."""
    names = [brand.brand_name or "", *(brand.brand_aliases or [])]
    out: set[str] = set()
    for n in names:
        cleaned = clean_keyword(n)
        if cleaned:
            out.add(cleaned)
            out.update(w for w in cleaned.split() if len(w) > 2)
    return out


def _squash(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", clean_keyword(text))


def is_brand_query(text: str, brand: set[str]) -> bool:
    """Whether a query is only the brand's own name, however the searcher spaced or punctuated it.

    Search Console is full of these — "audarai", "audar ai", "audar.ai", "auda ai" are one query four ways — and
    word-by-word matching catches none of them, because the brand is one token and the query is two. They are
    worth keeping as inspiration (they show how people misspell the name) but they are not growth targets: the
    site already ranks first for its own name, so promoting them spends the target list on nothing.
    """
    squashed = {_squash(b) for b in brand if _squash(b)}
    if not squashed:
        return False
    whole = _squash(text)
    if whole in squashed:
        return True
    # Also brand-only when every word belongs to the brand, e.g. "acme analytics" for brand "Acme Analytics".
    words = [w for w in clean_keyword(text).split() if w]
    return bool(words) and all(w in brand or _squash(w) in squashed for w in words)


def _strip_brand(text: str, brand: set[str]) -> str:
    words = [w for w in clean_keyword(text).split() if w not in brand]
    return " ".join(words)


def gsc_ideas(db: Session, domains: list[Domain], brand: set[str], limit: int) -> list[dict[str, Any]]:
    """Queries the site already receives impressions for, strongest first."""
    out: list[dict[str, Any]] = []
    for d in domains:
        if not D.gsc_available(db, d.id):
            continue
        for row in D.gsc_top_queries(db, d.id, days=90, limit=limit * 3):
            kw = row["query"]
            # A query that is only the brand name is already won and tells the user nothing; one that *contains*
            # the brand plus something else (“acme pricing”) is kept, because the something else is the intent.
            tags = ["brand"] if is_brand_query(kw, brand) else []
            # Already ranking top-three is the measurement that string matching was trying to approximate: the
            # query is won, so it is inspiration (worth watching) rather than a growth target. It also catches the
            # brand's own name, its product names and its misspellings without having to guess at any of them.
            if 0 < row["position"] <= WON_POSITION:
                tags.append("won")
            idea = _idea(kw, "search_console",
                         f"{row['impressions']} impressions, avg. position {row['position']:.0f} (90d)",
                         score=row["impressions"], tags=tags)
            if idea:
                out.append(idea)
    return out


def site_copy_ideas(db: Session, domains: list[Domain], brand: set[str], limit: int) -> list[dict[str, Any]]:
    """Phrases the site uses about itself: page titles and H1s from the latest crawl, brand name removed."""
    out: list[dict[str, Any]] = []
    for d in domains:
        run = D.latest_crawl_run(db, d.id)
        if run is None:
            continue
        pages = db.scalars(select(PageSnapshot).where(PageSnapshot.crawl_run_id == run.id,
                                                      PageSnapshot.content_type == "html",
                                                      PageSnapshot.status_code == 200).limit(500)).all()
        for p in pages:
            for raw in (p.title, p.h1):
                for segment in TITLE_SPLIT.split(raw or ""):
                    phrase = _strip_brand(segment, brand)
                    if len(phrase.split()) < 2:  # a lone word out of a title is a section label, not a query
                        continue
                    idea = _idea(phrase, "site_copy", f"from the page copy of {p.path[:80]}")
                    if idea:
                        out.append(idea)
    # Repetition across pages is the only quality signal available here, so count it and keep the common ones.
    counts: dict[str, int] = {}
    for i in out:
        counts[i["keyword"]] = counts.get(i["keyword"], 0) + 1
    for i in out:
        i["score"] = counts[i["keyword"]]
    return sorted(out, key=lambda i: -i["score"])[:limit * 2]


def site_context(db: Session, domains: list[Domain]) -> dict[str, Any]:
    """What the AI is allowed to read: the crawl's own page titles, or the live homepage when there is no crawl."""
    titles: list[str] = []
    for d in domains:
        run = D.latest_crawl_run(db, d.id)
        if run is None:
            continue
        for p in db.scalars(select(PageSnapshot).where(PageSnapshot.crawl_run_id == run.id,
                                                       PageSnapshot.content_type == "html",
                                                       PageSnapshot.status_code == 200).limit(60)).all():
            line = " — ".join(filter(None, [(p.title or "").strip(), (p.meta_description or "").strip()[:160]]))
            if line:
                titles.append(f"{p.path[:80]}: {line}"[:300])
    if titles:
        return {"titles": titles[:40], "homepage_text": None, "fetched": None}
    # No crawl yet — this is the day-one case the whole feature exists for, so read the homepage directly.
    for d in domains:
        try:
            resp = safe_get(d.base_url, max_bytes=2_000_000)
        except Exception:  # noqa: BLE001 — unreachable, blocked or refusing us just means no context from here
            continue
        if resp.status_code >= 400:
            continue
        extracted = main_text(resp.text, resp.final_url)
        if extracted.text:
            return {"titles": [], "homepage_text": extracted.text[:4000], "fetched": resp.final_url}
    return {"titles": [], "homepage_text": None, "fetched": None}


def _ai_prompt(brand: Brand, domains: list[Domain], ctx: dict[str, Any], want: int,
               already: list[str], competitors: list[str]) -> list[dict[str, str]]:
    system = ("You are an SEO strategist. You propose search queries real people type into Google — not slogans, "
              "not product names, not marketing copy. You never invent search volumes.")
    user = (
        f"Brand: {brand.brand_name}\n"
        f"What the business does: {brand.description or '(not provided)'}\n"
        f"Website: {domains[0].base_url if domains else '(unknown)'}\n"
        f"Audience country: {brand.default_country} | Language: {brand.default_language}\n"
        + (f"Competitors: {', '.join(competitors)}\n" if competitors else "")
        + (f"\nPages on the site (path: title — description):\n" + "\n".join(ctx["titles"]) + "\n" if ctx["titles"] else "")
        + (f"\nHomepage text:\n{ctx['homepage_text']}\n" if ctx["homepage_text"] else "")
        + (f"\nAlready covered, do NOT repeat these or near-duplicates:\n{', '.join(already[:120])}\n" if already else "")
        + f"\nPropose {want} keywords this business should try to rank for, based ONLY on what the site above is "
          f"actually about. Rules:\n"
          "- Write them in the audience's language, lowercase, as someone would search them.\n"
          "- Mix: a few broad category terms, mostly specific long-tail queries (3-6 words) with clear intent.\n"
          "- No brand or competitor names unless people genuinely search the brand plus something else.\n"
          "- Nothing the site has no business ranking for.\n"
          '- intent is one of: informational, commercial, transactional, navigational.\n'
          'Return ONLY valid JSON: {"keywords": [{"keyword": "...", "intent": "...", "why": "one short clause"}]}')
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def ai_ideas(db: Session, brand: Brand, domains: list[Domain], want: int, known: list[str],
             job_id: uuid.UUID | None = None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Ask the configured AI provider to read the site and propose queries. Raises ProviderNotConfigured."""
    conn = pick_generator(db, brand.id)
    adapter = build_adapter(conn)
    ctx = site_context(db, domains)
    if not ctx["titles"] and not ctx["homepage_text"]:
        return [], {"provider": conn.provider_key, "skipped": "could not read the website"}
    competitors = [c.name for c in D.competitors(db, brand.id)][:8]
    turn = adapter.chat(_ai_prompt(brand, domains, ctx, want, known, competitors))  # type: ignore[attr-defined]
    payload = parse_json(turn.text or "")
    tin, tout = usage_tokens(turn.usage)
    model = adapter.config.get("analysis_model") or adapter.config.get("model")
    record_usage(db, brand_id=brand.id, provider_key=conn.provider_key, operation=AI_OPERATION,
                 connection_id=conn.id, job_id=job_id, units=tin + tout, unit_type="tokens",
                 tokens_in=tin, tokens_out=tout, details={"model": model})
    out: list[dict[str, Any]] = []
    for row in (payload.get("keywords") or []):
        if isinstance(row, str):
            row = {"keyword": row}
        if not isinstance(row, dict):
            continue
        intent = str(row.get("intent") or "").strip().lower()[:30]
        idea = _idea(row.get("keyword"), f"ai:{conn.provider_key}", str(row.get("why") or "")[:160],
                     tags=[f"intent:{intent}"] if intent else [])
        if idea:
            out.append(idea)
    return out, {"provider": conn.provider_key, "model": model, "tokens": tin + tout,
                 "read": "page titles" if ctx["titles"] else f"homepage ({ctx['fetched']})",
                 "unparsed": bool(payload.get("_unparsed"))}


def merge(groups: list[list[dict[str, Any]]], known: set[str], limit: int) -> list[dict[str, Any]]:
    """One row per keyword, first source to propose it wins, ordered by source priority then by that source's score.

    Priority is the order the groups arrive in, not the score, because the scores are not comparable: Search
    Console scores are impression counts, site-copy scores are page counts, and the AI has no score at all.
    """
    seen = set(known)
    out: list[dict[str, Any]] = []
    for group in groups:
        for idea in sorted(group, key=lambda i: -i["score"]):
            if idea["keyword"] in seen:
                continue
            seen.add(idea["keyword"])
            out.append(idea)
            if len(out) >= limit:
                return out
    return out
