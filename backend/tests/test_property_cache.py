from types import SimpleNamespace
from unittest.mock import MagicMock
import uuid

from app.api.routes import integrations


def test_page_load_reads_saved_options_without_google(monkeypatch):
    discover = MagicMock(side_effect=AssertionError("Unexpected live discovery"))
    monkeypatch.setattr(integrations, "_property_options", discover)
    db = MagicMock()
    db.execute.return_value.all.return_value = []
    saved = {"value": "sc-domain:example.com", "label": "example.com", "detail": "domain property"}
    conn = SimpleNamespace(id=uuid.uuid4(), display_name="Search Console", property_options=[saved])
    db.scalars.return_value.all.side_effect = [[conn], []]
    result = integrations.property_bindings(db)["providers"]["google_search_console"]
    assert result["options"] == [{**saved, "connection_id": str(conn.id), "connection_name": "Search Console"}]
    assert not result["needs_refresh"]
    discover.assert_not_called()


def test_reload_only_replaces_successful_results(monkeypatch):
    db = MagicMock()
    conns = [SimpleNamespace(id=uuid.uuid4(), display_name=name, updated_at=None) for name in ("A", "B")]
    db.scalars.return_value.all.return_value = conns
    monkeypatch.setattr(integrations, "_property_options", MagicMock(side_effect=[
        {"options": [], "error": None}, {"options": [], "error": "permission denied"},
    ]))
    assert integrations.refresh_property_options(db) == {"errors": ["B: permission denied"]}
    db.execute.assert_called_once()
    db.commit.assert_called_once()
