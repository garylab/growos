"""Account credential lists. Custom destinations get a separate list per endpoint."""
import hashlib
from itertools import count
from collections import defaultdict

from app.core.secrets import decrypt_credentials
from app.models.account import INITIAL_ACCOUNT
from app.models.provider import VendorCredentials

_turns = defaultdict(count)


def credential_group(cls, config=None):
    if not cls.credential_fields or cls.key in ("bing_webmaster", "google_search_console", "google_analytics_4"):
        return None
    if cls.key == "gemini":
        return "Gemini"
    fields = {f.key: f.default for f in cls.config_fields}
    for key in ("base_url", "request_url", "pds"):
        if key in fields:
            default = str(fields[key] or "").rstrip("/")
            value = str((config or {}).get(key, default) or "").rstrip("/")
            if value != default:
                digest = hashlib.sha256(value.encode()).hexdigest()[:24]
                return f"{cls.key}-{digest}"
    return cls.vendor if cls.vendor and "/" not in cls.vendor else cls.key


def pool_entries(db, account, group):
    row = db.get(VendorCredentials, (account or INITIAL_ACCOUNT, "pool:" + group)) if db is not None and group else None
    return decrypt_credentials(row.encrypted) if row else {}


def choose_credentials(db, account, cls, config, stored, *, rotate=True):
    group = credential_group(cls, config)
    entries = pool_entries(db, account, group)
    if not entries:
        return stored
    choices = [{k: v for k, v in entry.items() if k != "_endpoint"} for entry in entries.values()]
    if stored and stored not in choices:
        choices.insert(0, stored)
    index = next(_turns[account, group]) % len(choices) if rotate and len(choices) > 1 else 0
    return choices[index]
