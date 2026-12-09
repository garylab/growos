import httpx
import pytest

from app.adapters.base import ProviderError
from app.adapters.brand.instagram import hashtag_entity
from app.adapters.registry import ADAPTERS
from app.services.text_analysis import extract_mentions


def test_instagram_auth_search_and_normalization(monkeypatch):
    paths = []
    def respond(req):
        assert req.url.host == "graph.facebook.com"
        assert req.headers["authorization"] == "Bearer secret" and "secret" not in str(req.url)
        path = req.url.path.split("/v27.0/")[1]
        paths.append(path)
        if path == "12/recently_searched_hashtags":
            rows = []
        elif path == "ig_hashtag_search":
            assert req.url.params["user_id"] == "12"
            rows = [] if req.url.params["q"] == "unknown" else [{"id": "99"}]
        else:
            assert path == "99/recent_media" and req.url.params["limit"] == "50"
            rows = [{"id": "34", "caption": "#AcmeInc", "timestamp": "2026-12-09T10:00:00+0000",
                     "permalink": "https://www.instagram.com/p/example/", "comments_count": 3}]
        return httpx.Response(200, json={"data": rows})
    client = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kw: client(transport=httpx.MockTransport(respond), **kw))
    adapter = ADAPTERS["instagram"]({"user_id": "12", "access_token": "secret"}, {"limit_per_hashtag": 100})
    assert adapter.health_check().ok and paths == ["12/recently_searched_hashtags"]
    result = adapter.collect({"queries": ["Acme Inc", "#acmeinc", "Unknown", "Acme"]})
    post, = adapter.normalize(result)
    assert post["source_id"] == "instagram:34" and post["published_at"].hour == 10
    assert post["engagement"] == {"comments": 3}
    assert extract_mentions(post["content"], hashtag_entity("Acme Inc", []), [])[0].entity_name == "Acme Inc"
    assert result.meta["searches"] == 3 and paths.count("99/recent_media") == 2


def test_instagram_rejects_missing_credentials_and_oversized_search():
    adapter = ADAPTERS["instagram"]()
    assert not adapter.health_check().ok
    with pytest.raises(ProviderError, match="30 distinct"):
        adapter.collect({"queries": [f"brand{i}" for i in range(31)]})
