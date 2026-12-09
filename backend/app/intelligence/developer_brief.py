"""Developer brief: the plan items a developer can close by changing the website's source code or server config,
bundled into one checklist and exported as Markdown that can be handed to a person or pasted into an AI coding
assistant in one go.

Membership is decided by the playbook rule that produced the item (``PlanItem.source``), so it needs no schema
change and follows the rules as they evolve. Rules that need content writing, analytics configuration, listings,
or work inside GrowOS itself are deliberately left out.
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.intelligence import data as D
from app.intelligence.playbook import FIX_RULES, SITE_RULES
from app.models import AuditFinding, PlanItem, Brand

# Everything the crawler flags page by page is a code (or template / server) fix. ``crawl:limit`` is a GrowOS setting.
DEVELOPER_SOURCES: frozenset[str] = frozenset(
    {f"crawl:{code}" for code in (*FIX_RULES, *SITE_RULES)}
    | {
        "signal:contact", "signal:whatsapp", "signal:jsonld", "signal:og", "signal:social", "signal:analytics",
        "lighthouse", "robots:unreadable", "robots:ai_crawlers",
        "gsc:hreflang", "gsc:staging", "gsc:crawl_gap",
        "business:favicon", "business:logo", "business:capture",
    }
)

OPEN_STATUSES = ("todo", "in_progress")
# Keep the file useful in an AI context window: a page table longer than this is summarised instead.
MAX_ROWS_PER_TASK = 300
# Suggestion keys that are either rendered by name above or are internal bookkeeping, not developer input.
_SKIP_SUGGESTION_KEYS = {"pages", "count", "page", "success_criteria", "measurement", "topics", "prompts", "queries",
                         "threads", "search_phrases", "ai_cited_domains", "generic_targets", "checks", "coverage",
                         "missing_areas", "share_of_voice", "keywords", "new_in_last_24h", "last_run", "outreach_template",
                         "changes", "watched_pages_hint"}


def is_developer_item(item: PlanItem) -> bool:
    """True when a developer can close this item by changing the site's code, templates, headers or server config."""
    return item.cadence == "once" and item.section in ("fix", "business") and item.source in DEVELOPER_SOURCES


def developer_items(db: Session, brand_id: uuid.UUID, *, include_done: bool = False) -> list[PlanItem]:
    rows = db.scalars(select(PlanItem).where(PlanItem.brand_id == brand_id).order_by(PlanItem.priority.desc())).all()
    out = [i for i in rows if is_developer_item(i) and i.status != "skipped"]
    if not include_done:
        out = [i for i in out if i.status in OPEN_STATUSES]
    return out


# =====================================================================================  evidence enrichment
def _crawl_code(item: PlanItem) -> str | None:
    return item.source.removeprefix("crawl:") if item.source.startswith("crawl:") and item.source != "crawl:limit" else None


def _domain_id(item: PlanItem) -> uuid.UUID | None:
    # keys look like "fix:<domain uuid>:<code>"
    parts = item.key.split(":")
    if len(parts) >= 3:
        try:
            return uuid.UUID(parts[1])
        except ValueError:
            return None
    return None


def full_pages(db: Session, item: PlanItem) -> list[dict[str, Any]] | None:
    """The complete list of affected pages for a crawl-derived item. The plan item itself keeps only the first 60 so
    the UI stays light; a developer wants every one. Returns None when the item is not crawl-derived or the crawl is gone."""
    code, domain_id = _crawl_code(item), _domain_id(item)
    if not code or not domain_id:
        return None
    run = D.latest_crawl_run(db, domain_id)
    if not run:
        return None
    findings = db.scalars(select(AuditFinding).where(AuditFinding.crawl_run_id == run.id, AuditFinding.code == code)
                          .order_by(AuditFinding.url)).all()
    if not findings:
        return None
    seen, out = set(), []
    for f in findings:
        if not f.url or f.url in seen:
            continue
        seen.add(f.url)
        row = {"url": f.url, "detail": f.message}
        for k in ("length", "source_page", "target_url", "count", "title", "response_time_ms", "status_code"):
            if k in (f.details or {}):
                row[k] = f.details[k]
        out.append(row)
    return out


# =====================================================================================  markdown
def _esc(v: Any) -> str:
    return str(v if v is not None else "").replace("|", "\\|").replace("\n", " ").strip()


def _slug(s: str) -> str:
    return re.sub(r"-+", "-", re.sub(r"[^a-z0-9]+", "-", s.lower())).strip("-") or "site"


def _pages_table(pages: list[dict[str, Any]], heading: str) -> list[str]:
    if not pages:
        return []
    shown = pages[:MAX_ROWS_PER_TASK]
    extra_cols = [c for c in ("length", "title", "source_page", "target_url", "status_code", "response_time_ms", "score", "impressions", "audits")
                  if any(c in p and p[c] not in (None, "", []) for p in shown)]
    has_detail = any(p.get("detail") for p in shown)
    head = ["URL", *(["Finding"] if has_detail else []), *[c.replace("_", " ") for c in extra_cols]]
    lines = [f"**{heading} ({len(pages)}):**", "", "| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    for p in shown:
        cells = [_esc(p.get("url") or p.get("page")), *([_esc(p.get("detail") or "")] if has_detail else [])]
        for c in extra_cols:
            v = p.get(c)
            cells.append(_esc(", ".join(map(str, v)) if isinstance(v, list) else v))
        lines.append("| " + " | ".join(cells) + " |")
    if len(pages) > len(shown):
        lines.append(f"| … {len(pages) - len(shown)} more page(s) with the same finding — see the full audit in GrowOS |" + " |" * (len(head) - 1))
    return [*lines, ""]


def _generic_details(sugg: dict[str, Any]) -> list[str]:
    """Any other structured hints the rule attached (robots URL, missing tags, blocked crawlers, detected signals…)."""
    rows = []
    for k, v in sugg.items():
        if k.startswith("verification_") or k in _SKIP_SUGGESTION_KEYS or v in (None, "", [], {}):
            continue
        label = k.replace("_", " ")
        if isinstance(v, (str, int, float, bool)):
            rows.append(f"- {label}: {v}")
        elif isinstance(v, list) and all(isinstance(x, (str, int, float)) for x in v):
            rows.append(f"- {label}: {', '.join(map(str, v))}")
        else:
            rows.append(f"- {label}:")
            rows.append("  ```json")
            rows.extend("  " + ln for ln in json.dumps(v, indent=2, ensure_ascii=False, default=str).splitlines())
            rows.append("  ```")
    return rows


def _done_when(item: PlanItem) -> str:
    code = _crawl_code(item)
    if code:
        return f"The next GrowOS site audit reports no `{code}` findings on these pages."
    if item.source.startswith("robots:"):
        return "robots.txt is served as text/plain with HTTP 200 and no longer disallows the crawlers listed above; the next audit confirms it."
    if item.source == "lighthouse":
        return "Lighthouse performance is 50 or above on every page listed; the next GrowOS performance run confirms it."
    if item.source.startswith("signal:") or item.source.startswith("business:"):
        return "The home page HTML returned by the server contains the element described above; the next audit detects it and closes this task automatically."
    return "Deploy, then re-run the site audit in GrowOS; the task is verified from the new crawl."


def render_task(item: PlanItem, n: int, pages: list[dict[str, Any]] | None = None) -> str:
    sugg = item.suggestions or {}
    pages = pages if pages is not None else (sugg.get("pages") if isinstance(sugg.get("pages"), list) else [])
    label = f"GrowOS task #{item.seq}" if item.seq is not None else "GrowOS task"
    L = [f"### {n}. {item.title}", "",
         f"- {label} · status: {item.status.replace('_', ' ')} · impact {round(item.impact)}/100 · effort {item.effort}/5 · category: {item.category}", ""]
    if item.why:
        L += [f"**Why it matters:** {item.why}", ""]
    if item.steps:
        L += ["**What to do:**", "", *[f"{k}. {s}" for k, s in enumerate(item.steps, 1)], ""]
    page = sugg.get("page")
    if page and not pages:
        L += [f"**Page:** {page}", ""]
    L += _pages_table(pages, "Affected pages")
    if item.target_urls and not pages:
        L += ["**Target URLs:**", "", *[f"- {u}" for u in item.target_urls], ""]
    details = _generic_details(sugg)
    if details:
        L += ["**Details from the audit:**", "", *details, ""]
    if item.note:
        L += [f"**Note from the team:** {item.note}", ""]
    L += [f"**Done when:** {_done_when(item)}", ""]
    return "\n".join(L)


def render_brief(items: list[PlanItem], *, brand: str, site_url: str | None, pages_by_id: dict[uuid.UUID, list[dict[str, Any]]] | None = None,
                 done_count: int = 0, generated_at: datetime | None = None) -> str:
    """The whole developer brief: a preamble an AI assistant can act on, a checklist, then one section per task."""
    now = (generated_at or datetime.now(UTC)).strftime("%Y-%m-%d")
    pages_by_id = pages_by_id or {}
    L = [f"# Website fixes for {brand} — developer brief", "",
         f"Site: {site_url or 'see task URLs below'}  ", f"Generated: {now} by GrowOS  ", f"Open tasks: {len(items)}" + (f" (plus {done_count} already done)" if done_count else ""), "",
         "## How to use this file", "",
         "Every task below can be completed by changing the website's source code, templates, HTTP headers or server configuration — "
         "no copywriting, no account setup. Work through them in order (highest impact first). Each task lists the affected URLs, "
         "exact steps and a verifiable \"done when\" condition.", "",
         "If you are an AI coding assistant: locate the templates/components that render the listed URLs, apply the fix once at the "
         "template level where many pages share it, keep existing content and meaning intact, do not remove or rename pages, and "
         "summarise what you changed per task when finished. Ask before any change that alters visible copy beyond titles, "
         "descriptions and headings.", "",
         "After deploying, re-run the site audit in GrowOS (SEO Performance → Run crawl & audit); tasks whose findings disappear "
         "are closed automatically.", ""]
    if not items:
        L += ["_Nothing to do: no open developer tasks right now._", ""]
        return "\n".join(L)
    L += ["## Checklist", ""]
    for n, i in enumerate(items, 1):
        box = "x" if i.status == "done" else " "
        count = (i.suggestions or {}).get("count") or len(pages_by_id.get(i.id) or (i.suggestions or {}).get("pages") or [])
        L.append(f"- [{box}] {n}. {i.title}" + (f" — {count} page(s)" if count else "") + f" · impact {round(i.impact)}")
    L += ["", "## Tasks", ""]
    for n, i in enumerate(items, 1):
        L.append(render_task(i, n, pages_by_id.get(i.id)))
    return "\n".join(L).rstrip() + "\n"


def build_brief(db: Session, brand: Brand, *, include_done: bool = False) -> tuple[str, str]:
    """Returns (markdown, suggested filename) for the brand's developer-fixable plan items."""
    all_items = developer_items(db, brand.id, include_done=True)
    items = all_items if include_done else [i for i in all_items if i.status in OPEN_STATUSES]
    done_count = 0 if include_done else sum(1 for i in all_items if i.status == "done")
    pages_by_id = {}
    for i in items:
        pages = full_pages(db, i)
        if pages:
            pages_by_id[i.id] = pages
    domains = D.primary_domains(db, brand.id)
    site_url = domains[0].base_url if domains else None
    brand = brand.brand_name or brand.name
    md = render_brief(items, brand=brand, site_url=site_url, pages_by_id=pages_by_id, done_count=done_count)
    return md, f"website-fixes-{_slug(brand)}-{datetime.now(UTC):%Y-%m-%d}.md"
