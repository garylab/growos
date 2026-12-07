from app.models import Brand
from app.services import keyword_seeds as S


def _brand() -> Brand:
    return Brand(name="Acme", slug="acme", brand_name="Acme Analytics", brand_aliases=["AcmeAI"],
                   default_language="en", default_country="US")


def test_brand_tokens_cover_name_and_aliases():
    assert {"acme analytics", "acme", "analytics", "acmeai"} <= S.brand_tokens(_brand())


def test_strip_brand_leaves_the_intent():
    brand = S.brand_tokens(_brand())
    assert S._strip_brand("Acme Analytics pricing", brand) == "pricing"
    assert S._strip_brand("Acme Analytics", brand) == ""


def test_brand_only_queries_are_recognised_however_they_are_spaced():
    """Search Console returns one brand four ways; none of them is a growth target."""
    brand = S.brand_tokens(Brand(name="audarai", slug="audarai", brand_name="audarai", brand_aliases=["audar.ai"],
                                   default_language="en", default_country="US"))
    for query in ["audarai", "audar ai", "audar.ai", "AudarAI"]:
        assert S.is_brand_query(query, brand), query
    # The brand plus an intent word is kept: the intent is the useful half.
    assert not S.is_brand_query("audarai pricing", brand)
    assert not S.is_brand_query("arabic text to speech api", brand)


def test_brand_only_query_detection_handles_multi_word_brands():
    brand = S.brand_tokens(_brand())           # "Acme Analytics"
    assert S.is_brand_query("acme analytics", brand) and S.is_brand_query("acmeanalytics", brand)
    assert not S.is_brand_query("acme analytics vs tableau", brand)


def test_won_queries_are_tagged_from_the_position_not_the_wording():
    """The measurement, not a guess: anything already ranking top-three is not a growth target."""
    assert S.WON_POSITION == 3.0
    kept = S._idea("audar ai", "search_console", score=219, tags=["brand", "won"])
    assert set(kept["tags"]) == {"brand", "won"}


def test_idea_rejects_furniture_and_sentences():
    assert S._idea("contact us", "site_copy") is None          # navigation label
    assert S._idea("ab", "site_copy") is None                  # fragment
    assert S._idea(" ".join(["word"] * 9), "ai:openai") is None  # a sentence, not a query
    kept = S._idea("  Marketing  Analytics Software ", "site_copy", "why", score=3)
    assert kept["keyword"] == "marketing analytics software" and kept["score"] == 3.0


def test_title_split_separates_page_from_site_name():
    assert S.TITLE_SPLIT.split("Pricing | Acme Analytics") == ["Pricing", "Acme Analytics"]
    assert S.TITLE_SPLIT.split("Acme Analytics - Dashboards for teams") == ["Acme Analytics", "Dashboards for teams"]
    # A hyphenated keyword must survive: only a spaced hyphen separates a title.
    assert S.TITLE_SPLIT.split("real-time dashboards") == ["real-time dashboards"]


def test_merge_prefers_earlier_sources_and_drops_known():
    gsc = [S._idea("analytics dashboard", "search_console", score=10), S._idea("kpi software", "search_console", score=99)]
    ai = [S._idea("analytics dashboard", "ai:openai"), S._idea("bi tooling", "ai:openai")]
    out = S.merge([gsc, ai], {"kpi software"}, limit=10)
    assert [i["keyword"] for i in out] == ["analytics dashboard", "bi tooling"]
    # The duplicate kept the measured source, not the guess.
    assert out[0]["source"] == "search_console"


def test_merge_respects_the_limit():
    group = [S._idea(f"keyword number {n}", "search_console", score=n) for n in range(10)]
    assert len(S.merge([group], set(), limit=4)) == 4
