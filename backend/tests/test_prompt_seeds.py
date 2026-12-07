from app.adapters.base import CollectResult
from app.adapters.search_data.serpapi import SerpApiSearchDataAdapter
from app.services import prompt_seeds as S


def test_intent_is_guessed_from_the_wording():
    assert S.guess_intent("Huru vs MockReal for interview practice") == "comparison"
    assert S.guess_intent("What is the best mock interview platform?") == "commercial"
    assert S.guess_intent("How much does a mock interview cost?") == "transactional"
    assert S.guess_intent("Where do I log in to my account?") == "navigational"
    assert S.guess_intent("Is there an AI that can do mock interviews?") == "informational"


def test_prompt_row_keeps_the_question_intact():
    row = S._prompt_row("  Is there an AI   that can do mock interviews? ", "people_also_ask", topic="mock interview")
    assert row["text"] == "Is there an AI that can do mock interviews?"   # capitalisation and '?' survive
    assert row["topic"] == "mock interview" and row["source"] == "people_also_ask"


def test_prompt_row_rejects_fragments():
    assert S._prompt_row("why?", "people_also_ask") is None       # too short to carry intent
    assert S._prompt_row("best tools", "people_also_ask") is None  # two words is a keyword, not a prompt


def test_intent_order_covers_every_intent_guess_can_return():
    guesses = {S.guess_intent(t) for t in ["a vs b here", "best tool for teams", "how much does it cost now",
                                           "where do I log in today", "what is a peer interview"]}
    assert guesses <= set(S.INTENT_ORDER)


def test_ai_intent_label_never_overrides_explicit_wording():
    """A model asked to label its own prompt files "what are the best X" as informational; the word "best" does not."""
    row = S._prompt_row("What are the best online whiteboard tools for remote teams?", "ai:openai")
    assert row["intent"] == "commercial"


def test_merge_dedupes_ignoring_case_and_question_mark():
    paa = [S._prompt_row("Is there an AI that can do mock interviews?", "people_also_ask")]
    ai = [S._prompt_row("is there an ai that can do mock interviews", "ai:openai"),
          S._prompt_row("What is the best interview prep tool?", "ai:openai")]
    out = S.merge([paa, ai], set(), limit=10)
    assert [r["source"] for r in out] == ["people_also_ask", "ai:openai"]
    assert len(out) == 2


def test_merge_skips_prompts_already_tracked():
    rows = [S._prompt_row("What is the best mock interview platform?", "people_also_ask")]
    assert S.merge([rows], {"what is the best mock interview platform"}, limit=5) == []


def test_serpapi_normalizes_people_also_ask_verbatim():
    raw = {"related_questions": [
        {"question": "Is there an AI that can do mock interviews?", "link": "https://example.com/a"},
        {"question": "Is there an AI that can do mock interviews?"},   # Google repeats blocks; one prompt only
        {"question": "What are 7 interview questions?"},
        {"not_a_question": True},
    ]}
    out = SerpApiSearchDataAdapter().normalize_questions(CollectResult(raw=raw, meta={"source": "serp"}))
    assert [q["question"] for q in out] == ["Is there an AI that can do mock interviews?",
                                            "What are 7 interview questions?"]
    assert out[0]["answer_url"] == "https://example.com/a" and out[0]["source"] == "people_also_ask"


def test_serpapi_reads_ideas_off_the_full_google_engine():
    """google_light returns no related_questions or related_searches, so discovery must not use it."""
    import inspect
    src = inspect.getsource(SerpApiSearchDataAdapter.collect_serp_ideas)
    assert '"engine": "google"' in src and "google_light" not in src.split('"""')[2]


def test_serpapi_declares_the_questions_feature():
    assert "serp_questions" in SerpApiSearchDataAdapter().get_capabilities().features
