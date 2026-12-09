"""Read model identifiers without running inference."""
import httpx

from app.adapters.ai.gemini import BASE


def list_models(adapter):
    key = adapter.key
    if key == "perplexity" and adapter.config["base_url"].rstrip("/") == "https://api.perplexity.ai":
        # The public Sonar request schema enumerates its supported models. The Agent catalog serves a different API.
        response = httpx.get("https://docs.perplexity.ai/openapi.json", timeout=15, follow_redirects=True)
        response.raise_for_status()
        names = response.json()["components"]["schemas"]["ApiChatCompletionsRequest"]["properties"]["model"]["enum"]
    else:
        gemini = key == "gemini"
        if gemini:
            client = httpx.Client(base_url=BASE, headers={"x-goog-api-key": adapter.credentials["api_key"]})
        else:
            client = adapter._client()
        names = []
        with client:
            params = {}
            if gemini:
                params["pageSize"] = 1000
            elif key == "claude":
                client.headers.pop("Authorization", None)
                client.headers.update({"x-api-key": adapter.credentials["api_key"], "anthropic-version": "2023-06-01"})
                params["limit"] = 1000
            cursors = set()
            while True:
                response = client.get("/models", params=params, timeout=15)
                response.raise_for_status()
                page = response.json()
                if gemini:
                    names.extend(row["name"].removeprefix("models/") for row in page["models"]
                                 if "generateContent" in row.get("supportedGenerationMethods", []))
                    cursor = page.get("nextPageToken")
                    param = "pageToken"
                else:
                    names.extend(row["id"] for row in page["data"])
                    cursor = page.get("last_id") if key == "claude" and page.get("has_more") else None
                    param = "after_id"
                if not cursor:
                    break
                if cursor in cursors or len(cursors) >= 100:
                    raise ValueError("Invalid model catalog pagination")
                cursors.add(cursor)
                params[param] = cursor
    if not isinstance(names, list):
        raise ValueError("Invalid model catalog")
    return sorted({name for name in names if isinstance(name, str) and 0 < len(name) <= 120})
