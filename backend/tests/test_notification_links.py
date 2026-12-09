import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.services.notify import notify_brand


@pytest.mark.parametrize("link,expected", [
    ("/", "/brand/mockreal/overview"),
    ("/brand/mockreal/plan", "/brand/mockreal/plan"),
    ("/settings", "/brand/mockreal/settings"),
    ("/mockreal/overview", "/brand/mockreal/overview"),
])
def test_brand_notification_links_include_brand(monkeypatch, link, expected):
    db = MagicMock()
    db.get.return_value = SimpleNamespace(slug="mockreal")
    db.scalars.return_value.all.return_value = [uuid.uuid4()]
    notify = MagicMock()
    monkeypatch.setattr("app.services.notify.notify", notify)
    notify_brand(db, uuid.uuid4(), title="Summary", kind="digest", link=link)
    assert notify.call_args.kwargs["link"] == expected
