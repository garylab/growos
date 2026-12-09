"""Recent public Instagram media through Meta's Hashtag Search API with Facebook Login."""
import re
import unicodedata
from datetime import UTC, datetime

import httpx

from app.adapters.base import Capabilities, CollectResult, ConfigField, CredentialField, HealthResult, ProviderAdapter, ProviderError


def hashtag(term):
    return re.sub(r"[^\w]", "", unicodedata.normalize("NFC", term)).lower()


def hashtag_entity(name, aliases):
    tags = [hashtag(term) for term in [name, *aliases]]
    return name, [*aliases, *["#" + tag for tag in tags if tag]]


class InstagramAdapter(ProviderAdapter):
    key = "instagram"
    category = "brand"
    vendor = display_name = "Instagram"
    vendor_url = "https://www.instagram.com"
    docs_url = "https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/hashtag-search"
    description = "Monitor recent public Instagram posts tagged with a brand or competitor hashtag."
    credential_fields = [CredentialField("user_id", "Instagram professional account ID", secret=False),
                         CredentialField("access_token", "Facebook user access token")]
    config_fields = [
        ConfigField("limit_per_hashtag", "Maximum posts per hashtag", "number", 25,
                    help="1–50 public posts from the last 24 hours. Meta allows 30 distinct hashtags per professional account in seven days."),
    ]

    def get_capabilities(self):
        return Capabilities(category="brand", features=["mentions", "engagement"])

    def _client(self):
        user = str(self.credentials.get("user_id") or "")
        token = self.credentials.get("access_token")
        if not re.fullmatch("[0-9]+", user) or not token:
            raise ProviderError("Set the Instagram professional account ID and Facebook user access token.")
        return httpx.Client(base_url="https://graph.facebook.com/v27.0/", timeout=30,
                            headers={"Authorization": f"Bearer {token}"})

    @staticmethod
    def _rows(client, path, **params):
        try:
            response = client.get(path, params=params)
            response.raise_for_status()
            rows = response.json()["data"]
            if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
                raise ValueError
            return rows
        except httpx.HTTPStatusError as exc:
            raise ProviderError(f"Instagram returned HTTP {exc.response.status_code}. Check token permissions, Public Content Access and hashtag limits.") from exc
        except (httpx.RequestError, ValueError, KeyError, TypeError) as exc:
            raise ProviderError("Could not read the Instagram Graph API response.") from exc

    def health_check(self):
        try:
            with self._client() as client:
                self._rows(client, f"{self.credentials['user_id']}/recently_searched_hashtags", limit=1)
            return HealthResult(True, "Instagram hashtag history is accessible.")
        except ProviderError as exc:
            return HealthResult(False, str(exc))

    def collect(self, request):
        tags = list(dict.fromkeys(filter(None, map(hashtag, request["queries"]))))
        if len(tags) > 30:
            raise ProviderError("This run has more than 30 distinct Instagram hashtags. Reduce the tracked names or aliases.")
        limit = max(1, min(50, int(self.config["limit_per_hashtag"])))
        posts = {}
        with self._client() as client:
            user = self.credentials["user_id"]
            for tag in tags:
                matches = self._rows(client, "ig_hashtag_search", user_id=user, q=tag)
                if not matches:
                    continue
                tag_id = str(matches[0].get("id", ""))
                if not re.fullmatch("[0-9]+", tag_id):
                    raise ProviderError("Instagram returned an invalid hashtag ID.")
                rows = self._rows(client, tag_id + "/recent_media", user_id=user, limit=limit,
                                  fields="id,caption,permalink,timestamp,like_count,comments_count")
                for row in rows[:limit]:
                    if row.get("id"):
                        posts[row["id"]] = row
        return CollectResult(raw=list(posts.values()), meta={"hashtags": tags, "searches": len(tags)})

    def normalize(self, result):
        posts = []
        for row in result.raw:
            stamp = row.get("timestamp")
            if isinstance(stamp, (int, float)) or (isinstance(stamp, str) and stamp.isdigit()):
                published = datetime.fromtimestamp(int(stamp), UTC)
            else:
                published = datetime.fromisoformat(stamp.replace("Z", "+00:00")) if stamp else None
            posts.append({"source_id": f"instagram:{row['id']}", "source_name": "Instagram", "source_url": row.get("permalink"),
                          "content": row.get("caption") or "", "published_at": published,
                          "engagement": {label: row[key] for key, label in (("like_count", "likes"), ("comments_count", "comments"))
                                         if row.get(key) is not None}})
        return posts
