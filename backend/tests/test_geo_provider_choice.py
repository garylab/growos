from types import SimpleNamespace

from app.tasks.geo import SUPERSEDED_BY_SURFACE, prefer_surfaces


def conn(provider_key: str, **config):
    return SimpleNamespace(provider_key=provider_key, config=config or {})


def test_the_gemini_surface_supersedes_the_gemini_model_api():
    """Both answer for Gemini; only the surface is what a customer sees, so the API is not sampled twice over."""
    conns = [conn("openai", model="gpt-4.1-mini"), conn("gemini", model="gemini-3.8-flash"),
             conn("serpapi_ai", surface="google_gemini")]
    kept, superseded = prefer_surfaces(conns)
    assert [c.provider_key for c in kept] == ["openai", "serpapi_ai"]
    assert superseded == ["gemini"]


def test_the_model_api_is_sampled_when_its_surface_is_not_connected():
    conns = [conn("gemini", model="gemini-3.8-flash"), conn("serpapi_ai", surface="google_ai_overview")]
    kept, superseded = prefer_surfaces(conns)
    assert [c.provider_key for c in kept] == ["gemini", "serpapi_ai"] and superseded == []


def test_an_explicit_request_overrides_the_preference():
    conns = [conn("gemini"), conn("serpapi_ai", surface="google_gemini")]
    kept, superseded = prefer_surfaces(conns, keep_all=True)
    assert len(kept) == 2 and superseded == []


def test_every_superseding_surface_is_a_real_surface():
    from app.adapters.ai.serpapi_surfaces import SURFACES
    assert set(SUPERSEDED_BY_SURFACE) <= set(SURFACES)
