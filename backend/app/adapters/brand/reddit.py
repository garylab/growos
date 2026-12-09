"""Public submission search for approved Reddit Data API apps."""
from datetime import UTC, datetime

import httpx

from app.adapters.base import Capabilities, CollectResult, ConfigField, CredentialField, HealthResult, ProviderAdapter, ProviderError


class RedditAdapter(ProviderAdapter):
    key = "reddit"
    category = "brand"
    vendor = display_name = "Reddit"
    vendor_url = "https://www.reddit.com"
    docs_url = "https://www.reddit.com/dev/api/#GET_search"
    description = "Search public posts for brand and competitor mentions using an approved Reddit Data API application."
    credential_fields = [CredentialField("client_id", "Client ID", secret=False),
                         CredentialField("client_secret", "Client secret")]
    config_fields = [ConfigField("limit_per_query", "Maximum posts per query", "number", 25,
                                 help="Search up to 100 recent posts per query.")]

    def get_capabilities(self):
        return Capabilities(category="brand", features=["mentions", "discussions", "engagement"])

    def _search(self, queries, limit):
        client_id = self.credentials.get("client_id")
        secret = self.credentials.get("client_secret")
        if not client_id or not secret:
            raise ProviderError("Reddit requires a client ID and client secret.")
        posts = {}
        try:
            with httpx.Client(headers={"User-Agent": f"server:growos:{client_id}:1.0 (brand monitoring)"}, timeout=30) as client:
                response = client.post("https://www.reddit.com/api/v1/access_token", auth=(client_id, secret),
                                       data={"grant_type": "client_credentials"})
                response.raise_for_status()
                token = response.json().get("access_token")
                if not token:
                    raise ProviderError("Reddit did not issue an access token. Check the app credentials and approval.")
                for query in queries:
                    response = client.get("https://oauth.reddit.com/search", headers={"Authorization": f"Bearer {token}"},
                                          params={"q": query, "type": "link", "sort": "new", "limit": limit, "raw_json": 1})
                    response.raise_for_status()
                    for child in response.json()["data"]["children"]:
                        if child.get("kind") == "t3":
                            post = child["data"]
                            if post.get("id") and post.get("title") not in (None, "[deleted]", "[removed]"):
                                posts.setdefault(post["id"], {key: post.get(key) for key in
                                                 ("id", "title", "selftext", "permalink", "created_utc", "score", "num_comments")})
        except httpx.HTTPStatusError as exc:
            raise ProviderError(f"Reddit search returned HTTP {exc.response.status_code}. Check app access and rate limits.") from exc
        except (httpx.RequestError, ValueError, KeyError, TypeError) as exc:
            raise ProviderError("Could not read the Reddit API response.") from exc
        return list(posts.values())

    def health_check(self):
        try:
            self._search(["reddit"], 1)
            return HealthResult(True, "Reddit post search is available.")
        except ProviderError as exc:
            return HealthResult(False, str(exc))

    def collect(self, request):
        queries = list(dict.fromkeys(q for q in request["queries"] if q))
        limit = max(1, min(100, int(self.config["limit_per_query"])))
        posts = self._search(queries, limit) if queries else []
        return CollectResult(raw=posts, meta={"queries": queries, "searches": len(queries)})

    def normalize(self, result):
        return [{"source_id": f"reddit:{p['id']}", "source_url": f"https://www.reddit.com{p['permalink']}",
                 "source_name": "Reddit", "title": p["title"], "content": p["selftext"] or "",
                 "published_at": datetime.fromtimestamp(p["created_utc"], UTC) if p["created_utc"] else None,
                 "engagement": {"score": p["score"], "comments": p["num_comments"]}} for p in result.raw]
