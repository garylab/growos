"""Over-long search queries must not fail a whole sync."""
from app.adapters.search_performance import INDEX_BUDGET_BYTES, QUERY_MAX_CHARS, clamp_search_row


def test_an_ordinary_row_is_returned_untouched():
    row = {"query": "small team seo", "page": "https://example.com/a", "clicks": 2}
    assert clamp_search_row(row) is row


def test_a_very_long_query_is_cut_to_the_column_width():
    row = {"query": "x" * 5000, "page": "https://example.com/a"}
    out = clamp_search_row(row)
    assert len(out["query"]) <= QUERY_MAX_CHARS
    assert out["page"] == row["page"]  # the page identifies the row, so it survives


def test_the_query_and_page_together_stay_inside_the_index_budget():
    out = clamp_search_row({"query": "q" * 1800, "page": "https://example.com/" + "p" * 1800})
    assert len(out["query"].encode()) + len(out["page"].encode()) <= INDEX_BUDGET_BYTES
    # Two long fields split the budget instead of one erasing the other.
    assert len(out["query"]) >= INDEX_BUDGET_BYTES // 2 - 1
    assert len(out["page"]) >= INDEX_BUDGET_BYTES // 2 - 1


def test_an_enormous_page_never_erases_the_query():
    out = clamp_search_row({"query": "q" * 5000, "page": "https://example.com/" + "p" * 3000})
    assert len(out["query"].encode()) + len(out["page"].encode()) <= INDEX_BUDGET_BYTES
    assert len(out["query"]) >= INDEX_BUDGET_BYTES // 2 - 1, "an empty query would collide with every other trimmed row"


def test_a_page_alone_can_exhaust_the_budget_and_is_trimmed_too():
    out = clamp_search_row({"query": "", "page": "https://example.com/" + "p" * 4000})
    assert len(out["page"].encode()) <= INDEX_BUDGET_BYTES


def test_multibyte_queries_are_measured_in_bytes_and_cut_on_a_character():
    out = clamp_search_row({"query": "多" * 1500, "page": "https://example.com/" + "p" * 500})
    assert len(out["query"].encode()) + len(out["page"].encode()) <= INDEX_BUDGET_BYTES
    assert "�" not in out["query"] and out["query"].endswith("多")


def test_other_fields_are_carried_through_unchanged():
    out = clamp_search_row({"query": "x" * 5000, "page": "p", "clicks": 7, "impressions": 9, "position": 1.5})
    assert out["clicks"] == 7 and out["impressions"] == 9 and out["position"] == 1.5
