import httpx

from app.adapters.registry import ADAPTERS


def test_reddit_token_and_public_post_search(monkeypatch):
    requests = []
    def respond(request):
        requests.append(request)
        if request.url.host == "www.reddit.com":
            assert request.headers["authorization"].startswith("Basic ")
            assert request.content == b"grant_type=client_credentials"
            return httpx.Response(200, json={"access_token": "sample"})
        assert request.url.host == "oauth.reddit.com" and request.url.path == "/search"
        assert request.headers["authorization"] == "Bearer sample" and request.url.params["limit"] == "100"
        return httpx.Response(200, json={"data": {"children": [{"kind": "t3", "data": {
            "id": "abc", "permalink": "/r/demo/comments/abc/", "selftext": "news", "title": "Acme",
            "created_utc": 1700000000, "score": 3, "num_comments": 1}}]}})
    original = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kw: original(transport=httpx.MockTransport(respond), **kw))
    adapter = ADAPTERS["reddit"]({"client_id": "demo", "client_secret": "secret"}, {"limit_per_query": 200})
    result = adapter.collect({"queries": ["Acme", "Competitor", "Acme"]})
    post, = adapter.normalize(result)
    assert post["source_id"] == "reddit:abc" and post["engagement"]["comments"] == 1
    assert len(requests) == 3 and result.meta["searches"] == 2
    assert not ADAPTERS["reddit"]().health_check().ok
