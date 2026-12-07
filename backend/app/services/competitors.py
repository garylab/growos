"""Who the brand is actually up against, found instead of typed.

Two sources, in order of how much they are worth:

1. **Who AI assistants cite for the brand's own prompts.** The GEO runs already store every citation behind every
   sampled answer. A domain that keeps appearing there is, by definition, what a buyer asking about this category
   is being pointed at — competition measured at the exact moment of a purchase decision, not asserted.
2. **An AI reading the website.** The fallback for a brand with no GEO runs yet, which is every brand on day one.

The hard part is not finding domains, it is throwing away the ones that are not competitors: AI answers cite
YouTube, Reddit, review aggregators and the odd library website far more often than they cite rivals. Hence the
platform list below and the evidence thresholds — a wrong competitor is worse than a missing one, because it
silently pollutes the AI-visibility share, the keyword gap and the growth plan.
"""
from __future__ import annotations

import re
import uuid
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.safe_http import UnsafeURLError, validate_url
from app.intelligence import data as D
from app.models import AIAnswerObservation, Competitor, Domain, Brand
from app.services.content_studio import parse_json, pick_generator
from app.services.keyword_seeds import TITLE_SPLIT, brand_tokens, site_context
from app.services.providers import build_adapter, record_usage, usage_tokens

# Cited constantly, never a competitor: social, video, forums, encyclopaedias, code hosts, docs, news, job boards,
# app stores, review aggregators and the big platforms. Matched on the registrable host, so subdomains are covered.
PLATFORMS = {
    "youtube.com", "youtu.be", "reddit.com", "quora.com", "medium.com", "substack.com", "linkedin.com", "x.com",
    "twitter.com", "facebook.com", "instagram.com", "tiktok.com", "pinterest.com", "threads.net", "discord.com",
    "wikipedia.org", "wikimedia.org", "fandom.com", "github.com", "gitlab.com", "stackoverflow.com",
    "stackexchange.com", "news.ycombinator.com", "producthunt.com", "g2.com", "capterra.com", "getapp.com",
    "trustpilot.com", "trustradius.com", "softwareadvice.com", "sourceforge.net", "alternativeto.net", "slant.co",
    "glassdoor.com", "indeed.com", "amazon.com", "ebay.com", "etsy.com", "walmart.com", "apple.com", "google.com",
    "microsoft.com", "apps.apple.com", "play.google.com", "forbes.com", "techcrunch.com", "businessinsider.com",
    "nytimes.com", "theguardian.com", "bbc.co.uk", "cnn.com", "notion.so", "docs.google.com", "cal.com",
    "calendly.com", "zoom.us", "openai.com", "anthropic.com", "gemini.google.com", "perplexity.ai", "bing.com",
}
# Not businesses competing for the same customer.
PUBLIC_SUFFIXES = (".gov", ".edu", ".ac.uk", ".gov.uk", ".mil", ".int", ".museum")
AI_OPERATION = "competitor_suggest"
MIN_CITATIONS = 3      # a single stray citation is noise
MIN_PROMPTS = 2        # cited for two different questions, not just one odd answer


def registrable(host: str) -> str:
    """The host without `www.` — enough to compare citations against one another and against our own domains."""
    return (host or "").lower().strip().removeprefix("www.")


def is_platform(host: str) -> bool:
    h = registrable(host)
    if not h or h.endswith(PUBLIC_SUFFIXES):
        return True
    # Match the host and each of its parent domains, so "support.g2.com" is excluded along with "g2.com".
    parts = h.split(".")
    return any(".".join(parts[i:]) in PLATFORMS for i in range(len(parts) - 1))


def _name_from(host: str, titles: list[str]) -> str:
    """The company's own spelling of its name, recovered from a page title it served.

    The titles are used to fix capitalisation, not to invent a name: a segment that matches the domain once
    letters and digits are compared ("MockIF" for mockif.com) is how the company writes itself, whereas any
    other segment is a page name — "AI Mock Interview: Free Practice | MockIF" would otherwise be read as the
    company's name, and whether the brand sits at the front or the back of a title is pure house style.
    """
    full = registrable(host)
    root = full.split(".")[0]
    # Both spellings count: plenty of companies are called "interviewing.io", TLD included.
    keys = {re.sub(r"[^a-z0-9]", "", root), re.sub(r"[^a-z0-9]", "", full)}
    for title in titles:
        for segment in TITLE_SPLIT.split(title or ""):
            candidate = segment.strip()
            if candidate and re.sub(r"[^a-z0-9]", "", candidate.lower()) in keys:
                return candidate[:200]
    return root[:1].upper() + root[1:]


def citation_candidates(db: Session, brand: Brand, own_hosts: set[str], limit: int) -> list[dict[str, Any]]:
    """Domains cited across the brand's AI answers, strongest evidence first."""
    runs = D.latest_runs(db, brand.id, n=4)
    if not runs:
        return []
    obs = db.scalars(select(AIAnswerObservation).where(AIAnswerObservation.brand_id == brand.id,
                                                       AIAnswerObservation.run_id.in_(runs),
                                                       AIAnswerObservation.error.is_(None))).all()
    agg: dict[str, dict[str, Any]] = {}
    for o in obs:
        for cite in (o.citations or []):
            host = registrable((cite or {}).get("domain") or urlsplit((cite or {}).get("url") or "").hostname or "")
            if not host or host in own_hosts or is_platform(host):
                continue
            row = agg.setdefault(host, {"host": host, "citations": 0, "prompts": set(), "titles": []})
            row["citations"] += 1
            row["prompts"].add(o.prompt_id)
            if cite.get("title"):
                row["titles"].append(str(cite["title"])[:200])
    out = []
    for row in agg.values():
        prompts = len(row["prompts"])
        if row["citations"] < MIN_CITATIONS or prompts < MIN_PROMPTS:
            continue
        out.append({"name": _name_from(row["host"], row["titles"]), "domain": row["host"],
                    "source": "ai_citations", "score": row["citations"],
                    "why": f"Cited in {row['citations']} AI answers across {prompts} prompts"})
    out.sort(key=lambda r: -r["score"])
    return out[:limit]


def _ai_prompt(brand: Brand, domains: list[Domain], ctx: dict[str, Any], want: int,
               known: list[str]) -> list[dict[str, str]]:
    system = ("You are a market analyst. You name real, existing companies that compete for the same customer, with "
              "their real primary domain. You never invent a company or a domain you are not confident exists.")
    user = (
        f"Brand: {brand.brand_name}\n"
        f"What the business does: {brand.description or '(not provided)'}\n"
        f"Website: {domains[0].base_url if domains else '(unknown)'}\n"
        f"Market: {brand.default_country} | Language: {brand.default_language}\n"
        + ("\nPages on the site (path: title — description):\n" + "\n".join(ctx["titles"]) + "\n" if ctx["titles"] else "")
        + (f"\nHomepage text:\n{ctx['homepage_text']}\n" if ctx["homepage_text"] else "")
        + (f"\nAlready tracked, do NOT repeat: {', '.join(known[:60])}\n" if known else "")
        + f"\nName up to {want} companies that compete with this business for the same buyer. Rules:\n"
          "- Direct competitors only: same product category, same kind of customer.\n"
          "- No marketplaces, review sites, app stores, forums, news or social platforms.\n"
          "- No company you are not sure exists, and no guessed domains — omit it instead.\n"
          "- Prefer ones that matter in the market named above.\n"
          'Return ONLY valid JSON: {"competitors": [{"name": "...", "domain": "example.com", '
          '"why": "one short clause on how they overlap"}]}')
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def ai_candidates(db: Session, brand: Brand, domains: list[Domain], want: int, known: list[str],
                  own_hosts: set[str], job_id: uuid.UUID | None = None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Ask the configured AI provider who the competitors are. Raises ProviderNotConfigured."""
    conn = pick_generator(db, brand.id)
    adapter = build_adapter(conn)
    ctx = site_context(db, domains)
    if not ctx["titles"] and not ctx["homepage_text"]:
        return [], {"provider": conn.provider_key, "skipped": "could not read the website"}
    turn = adapter.chat(_ai_prompt(brand, domains, ctx, want, known))  # type: ignore[attr-defined]
    payload = parse_json(turn.text or "")
    tin, tout = usage_tokens(turn.usage)
    model = adapter.config.get("analysis_model") or adapter.config.get("model")
    record_usage(db, brand_id=brand.id, provider_key=conn.provider_key, operation=AI_OPERATION,
                 connection_id=conn.id, job_id=job_id, units=tin + tout, unit_type="tokens",
                 tokens_in=tin, tokens_out=tout, details={"model": model})
    out: list[dict[str, Any]] = []
    for row in (payload.get("competitors") or []):
        if not isinstance(row, dict):
            continue
        name = re.sub(r"\s+", " ", str(row.get("name") or "")).strip()[:200]
        host = registrable(urlsplit(str(row.get("domain") or "")).hostname or str(row.get("domain") or ""))
        if not name or host in own_hosts or (host and is_platform(host)):
            continue
        out.append({"name": name, "domain": host or None, "source": f"ai:{conn.provider_key}", "score": 0,
                    "why": str(row.get("why") or "")[:200]})
    return out, {"provider": conn.provider_key, "model": model, "tokens": tin + tout,
                 "read": "page titles" if ctx["titles"] else f"homepage ({ctx['fetched']})",
                 "unparsed": bool(payload.get("_unparsed"))}


def merge(groups: list[list[dict[str, Any]]], known_names: set[str], known_hosts: set[str],
          limit: int) -> list[dict[str, Any]]:
    """One row per company, earlier (better-evidenced) sources winning, deduped by name and by domain."""
    names, hosts = set(known_names), set(known_hosts)
    out: list[dict[str, Any]] = []
    for group in groups:
        for row in group:
            name_key = row["name"].lower()
            host = row.get("domain")
            if name_key in names or (host and host in hosts):
                continue
            names.add(name_key)
            if host:
                hosts.add(host)
            out.append(row)
            if len(out) >= limit:
                return out
    return out


def existing_keys(db: Session, brand: Brand) -> tuple[set[str], set[str]]:
    """What is already tracked — competitor names (plus aliases) and every host the brand knows about."""
    names = set()
    for c in D.competitors(db, brand.id):
        names.add(c.name.lower())
        names.update(a.lower() for a in (c.aliases or []) if a)
    hosts = {registrable(d.hostname) for d in db.scalars(select(Domain).where(Domain.brand_id == brand.id)).all()}
    names.update(t for t in brand_tokens(brand))
    return names, hosts


def attach_website(db: Session, brand_id: uuid.UUID, competitor: Competitor, website: str) -> bool:
    """Register a competitor's site as a competitor domain. False when the brand already tracks that host.

    Raises UnsafeURLError for a URL we must not fetch later — the watcher follows these, so a bad one cannot be
    stored and discovered at crawl time.
    """
    url = validate_url(website if website.startswith("http") else "https://" + website)
    parts = urlsplit(url)
    if db.scalar(select(Domain).where(Domain.brand_id == brand_id, Domain.hostname == parts.hostname)):
        return False
    db.add(Domain(brand_id=brand_id, hostname=parts.hostname or "", base_url=f"{parts.scheme}://{parts.netloc}/",
                  role="competitor", competitor_id=competitor.id))
    return True


__all__ = ["attach_website", "ai_candidates", "citation_candidates", "existing_keys", "is_platform", "merge",
           "registrable", "UnsafeURLError"]
