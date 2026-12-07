"""The developer brief bundles code-fixable plan items into one Markdown file an AI assistant can act on."""
import uuid
from datetime import UTC, datetime

from app.intelligence.developer_brief import DEVELOPER_SOURCES, is_developer_item, render_brief, render_task
from app.models import PlanItem

DOMAIN = uuid.uuid4()


def item(source, *, section="fix", status="todo", seq=1, title="Add page titles to 3 page(s)", **kw):
    code = source.split(":", 1)[-1]
    defaults = dict(id=uuid.uuid4(), key=f"fix:{DOMAIN}:{code}", section=section, cadence="once", category="website",
                    title=title, why="The title is the headline in Google results.", steps=["Write a unique title", "Deploy and re-run the audit"],
                    suggestions={}, evidence=[], impact=85, effort=2, priority=60, status=status, seq=seq, source=source,
                    target_urls=[], note=None)
    defaults.update(kw)
    return PlanItem(**defaults)


def test_membership_follows_the_rule_that_produced_the_item():
    assert is_developer_item(item("crawl:missing_title"))
    assert is_developer_item(item("signal:og"))
    assert is_developer_item(item("robots:ai_crawlers"))
    assert is_developer_item(item("business:favicon", section="business"))
    # content, analytics configuration and GrowOS settings are not code changes
    assert not is_developer_item(item("gsc:low_ctr"))
    assert not is_developer_item(item("analytics:no_conversion_event"))
    assert not is_developer_item(item("crawl:limit"))
    assert "crawl:limit" not in DEVELOPER_SOURCES
    # routines never qualify, whatever the source
    assert not is_developer_item(item("crawl:missing_title", cadence="weekly"))


def test_task_lists_every_affected_page_and_a_done_condition():
    i = item("crawl:missing_title", suggestions={"count": 2, "pages": [{"url": "https://x.com/a", "detail": "Missing <title>"},
                                                                       {"url": "https://x.com/b|c", "detail": "Missing <title>", "length": 0}]})
    md = render_task(i, 1)
    assert md.startswith("### 1. Add page titles to 3 page(s)")
    assert "GrowOS task #1" in md
    assert "1. Write a unique title" in md
    assert "| https://x.com/a | Missing <title> |" in md
    assert "https://x.com/b\\|c" in md                          # pipes cannot break the table
    assert "no `missing_title` findings" in md


def test_full_page_list_overrides_the_capped_one_and_long_lists_are_summarised():
    i = item("crawl:broken_link", suggestions={"pages": [{"url": "https://x.com/only-one"}]})
    full = [{"url": f"https://x.com/p{n}", "detail": "404"} for n in range(350)]
    md = render_task(i, 3, full)
    assert "https://x.com/only-one" not in md
    assert "Affected pages (350)" in md
    assert "50 more page(s)" in md


def test_structured_hints_are_rendered_for_non_crawl_items():
    i = item("robots:ai_crawlers", title="robots.txt blocks 2 crawler(s)",
             suggestions={"robots_url": "https://x.com/robots.txt", "blocked": [{"token": "GPTBot", "purpose": "answers"}]})
    md = render_task(i, 2)
    assert "robots url: https://x.com/robots.txt" in md
    assert '"token": "GPTBot"' in md
    assert "robots.txt is served as text/plain" in md


def test_brief_has_preamble_checklist_and_one_section_per_task():
    a = item("crawl:missing_title", seq=4, suggestions={"count": 3})
    b = item("signal:og", seq=9, title="Add link-preview tags (og:image)", status="in_progress", suggestions={"page": "https://x.com/", "missing": ["og:image"]})
    md = render_brief([a, b], brand="Acme", site_url="https://x.com", done_count=2, generated_at=datetime(2026, 11, 13, tzinfo=UTC))
    assert md.startswith("# Website fixes for Acme — developer brief")
    assert "Generated: 2026-11-13" in md and "Open tasks: 2 (plus 2 already done)" in md
    assert "AI coding assistant" in md
    assert "- [ ] 1. Add page titles to 3 page(s) — 3 page(s) · impact 85" in md
    assert "- [ ] 2. Add link-preview tags (og:image)" in md
    assert md.count("\n### ") == 2
    assert "**Page:** https://x.com/" in md
    assert "- missing: og:image" in md


def test_empty_brief_says_so():
    md = render_brief([], brand="Acme", site_url=None)
    assert "Nothing to do" in md and "## Checklist" not in md


def test_finding_column_is_dropped_when_no_row_has_one():
    i = item("gsc:crawl_gap", title="17 page(s) rank in Google but our crawler could not reach them",
             suggestions={"pages": [{"page": "https://x.com/ar", "impressions": 29}, {"page": "https://x.com/ar/news", "impressions": 12}]})
    md = render_task(i, 1)
    assert "| URL | impressions |" in md and "Finding" not in md
    assert "| https://x.com/ar | 29 |" in md
