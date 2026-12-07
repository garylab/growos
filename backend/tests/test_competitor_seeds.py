from app.models import Brand
from app.services import competitors as C


def _brand() -> Brand:
    return Brand(name="MockReal", slug="mockreal", brand_name="MockReal", brand_aliases=["mockreal.com"],
                   default_language="en", default_country="US")


def test_platforms_and_their_subdomains_are_not_competitors():
    assert C.is_platform("youtube.com") and C.is_platform("www.reddit.com") and C.is_platform("support.g2.com")
    assert C.is_platform("fortbendlibraries.gov")          # public bodies are cited, never rivals
    assert not C.is_platform("huru.ai") and not C.is_platform("finalroundai.com")


def test_registrable_drops_www():
    assert C.registrable("WWW.Example.com ") == "example.com"


def test_name_from_recovers_the_company_spelling_from_a_title():
    # The brand sits at the back of one title and the front of the other; both must yield the company, not the page.
    assert C._name_from("mockif.com", ["AI Mock Interview: Free Practice, Scored Feedback | MockIF"]) == "MockIF"
    assert C._name_from("finalroundai.com", ["FinalRoundAI | AI Interview Copilot"]) == "FinalRoundAI"
    # Spacing and punctuation differences still match: only letters and digits are compared.
    assert C._name_from("standout.com", ["Resume templates | Stand-Out"]) == "Stand-Out"
    # A company whose name includes its TLD keeps it.
    assert C._name_from("interviewing.io", ["Mock interviews for engineers | interviewing.io"]) == "interviewing.io"
    # A title that never names the domain falls back to the domain itself.
    assert C._name_from("huru.ai", ["Ten ways to prepare for your next job interview today"]) == "Huru"
    assert C._name_from("trymerra.ai", []) == "Trymerra"


def test_merge_dedupes_on_name_and_domain_and_keeps_the_best_source():
    cited = [{"name": "Huru", "domain": "huru.ai", "source": "ai_citations", "score": 9, "why": "cited"}]
    ai = [{"name": "huru", "domain": "huru.ai", "source": "ai:openai", "score": 0, "why": "guessed"},
          {"name": "Pramp", "domain": "pramp.com", "source": "ai:openai", "score": 0, "why": "guessed"}]
    out = C.merge([cited, ai], set(), set(), limit=10)
    assert [r["name"] for r in out] == ["Huru", "Pramp"]
    assert out[0]["source"] == "ai_citations"


def test_merge_skips_what_is_already_tracked():
    rows = [{"name": "Pramp", "domain": "pramp.com", "source": "ai_citations", "score": 5, "why": ""},
            {"name": "Huru", "domain": "huru.ai", "source": "ai_citations", "score": 4, "why": ""}]
    assert [r["name"] for r in C.merge([rows], {"pramp"}, set(), limit=10)] == ["Huru"]
    assert [r["name"] for r in C.merge([rows], set(), {"huru.ai"}, limit=10)] == ["Pramp"]
