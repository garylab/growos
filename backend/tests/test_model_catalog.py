from types import SimpleNamespace

import httpx
import pytest

from app.services import model_catalog


@pytest.mark.parametrize("key", ["claude", "gemini", "openai_compatible"])
def test_model_discovery_uses_provider_auth_and_pagination(monkeypatch, key):
    requests = []

    def respond(request):
        requests.append(request)
        assert request.url.path.endswith("/models")
        if key == "claude":
            assert request.headers["x-api-key"] == "test-key"
            assert "authorization" not in request.headers
            if len(requests) == 1:
                data = {"data": [{"id": "first"}], "has_more": True, "last_id": "cursor"}
            else:
                assert request.url.params["after_id"] == "cursor"
                data = {"data": [{"id": "second"}]}
        elif key == "gemini":
            assert request.headers["x-goog-api-key"] == "test-key"
            if len(requests) == 1:
                data = {"models": [{"name": "models/unused", "supportedGenerationMethods": ["embedContent"]},
                                   {"name": "models/first", "supportedGenerationMethods": ["generateContent"]}],
                        "nextPageToken": "cursor"}
            else:
                assert request.url.params["pageToken"] == "cursor"
                data = {"models": [{"name": "models/second", "supportedGenerationMethods": ["generateContent"]}]}
        else:
            assert request.headers["authorization"] == "Bearer test-key"
            data = {"data": [{"id": "second"}, {"id": "first"}, {"id": "first"}]}
        return httpx.Response(200, json=data)

    original_client = httpx.Client
    def client(**kwargs):
        return original_client(transport=httpx.MockTransport(respond), **kwargs)
    monkeypatch.setattr(httpx, "Client", client)
    adapter = SimpleNamespace(key=key, credentials={"api_key": "test-key"},
                              _client=lambda: client(base_url="https://provider.test/v1", headers={"Authorization": "Bearer test-key"}))
    assert model_catalog.list_models(adapter) == ["first", "second"]
