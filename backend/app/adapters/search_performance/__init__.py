"""Shared helpers for first-party search performance providers (Search Console, Bing Webmaster)."""
from __future__ import annotations

from typing import Any

# A search engine reports whatever was typed, and that is not always a phrase: boolean strings, pasted
# paragraphs and scraped junk all arrive as queries. Google has returned queries over 1200 characters.
QUERY_MAX_CHARS = 2000
PAGE_MAX_CHARS = 2000
# The unique constraints over (…, query, page, …) are btree indexes, and PostgreSQL refuses an index tuple
# larger than about 2704 bytes. Staying well under that keeps one freak row from failing an entire sync the
# way an over-long value used to fail the insert.
INDEX_BUDGET_BYTES = 2000


def _fit_bytes(text: str, budget: int) -> str:
    """Cut `text` to at most `budget` UTF-8 bytes, never leaving a partial character."""
    if budget <= 0:
        return ""
    encoded = text.encode()
    if len(encoded) <= budget:
        return text
    return encoded[:budget].decode(errors="ignore")


def clamp_search_row(row: dict[str, Any]) -> dict[str, Any]:
    """Keep a normalized row inside the column widths and the index budget.

    Truncating loses a little of an already unusable query; the alternative is a failed job and no data at
    all for that day. The query is trimmed first, since the page URL identifies the row for a human reader.
    """
    query = str(row.get("query") or "")[:QUERY_MAX_CHARS]
    page = str(row.get("page") or "")[:PAGE_MAX_CHARS]
    if len(query.encode()) + len(page.encode()) > INDEX_BUDGET_BYTES:
        # Neither field may be wiped out by the other: a row trimmed to an empty query would collide with
        # every other such row for the day. Whichever side is short keeps all of its bytes, and two long
        # ones split the budget.
        page = _fit_bytes(page, min(len(page.encode()),
                                    max(INDEX_BUDGET_BYTES // 2, INDEX_BUDGET_BYTES - len(query.encode()))))
        query = _fit_bytes(query, INDEX_BUDGET_BYTES - len(page.encode()))
    if query == row.get("query") and page == row.get("page"):
        return row
    return {**row, "query": query, "page": page}
