"""Older /actions clients and the Growth Plan UI operate on the same manual task."""
import os
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.deps import Principal, get_principal
from app.api.routes import actions, plan
from app.core.db import get_engine, session_scope
from app.models import Base, Brand

pytestmark = pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires test PostgreSQL")


def test_legacy_actions_remain_accessible_in_growth_plan():
    Base.metadata.create_all(get_engine())
    with session_scope() as db:
        brand, other_brand = (Brand(name="test", slug=str(uuid4()), brand_name="test") for _ in range(2))
        db.add_all([brand, other_brand])
    app = FastAPI()
    app.include_router(plan.router)
    app.include_router(actions.router)
    app.dependency_overrides[get_principal] = lambda: Principal(is_system=True)
    with TestClient(app) as client:
        base = f"/brands/{brand.id}"
        created = client.post(base + "/actions", json={"title": "Rewrite title", "target_urls": ["https://example.test/"]})
        created.raise_for_status()
        action = created.json()
        task_id = action["plan_item_id"]
        assert client.get(base + "/plan").json()["manual"][0]["id"] == task_id
        action_url = base + "/actions/" + action["id"]
        client.patch(action_url, json={"status": "done", "notes": "Published"}).raise_for_status()
        task = client.get(base + "/plan").json()["manual"][0]
        assert task["status"] == "done" and task["note"] == "Published"
        link = client.get(base + "/actions/linked").json()[task_id]
        assert link["target_urls"] == ["https://example.test/"] and link["completed_at"]
        body = {"title": "Track again", "plan_item_id": task_id}
        assert client.post(base + "/actions", json=body).json()["id"] == action["id"]
        assert client.post(f"/brands/{other_brand.id}/actions", json=body).status_code == 404
        client.delete(action_url).raise_for_status()
        assert client.get(base + "/plan").json()["manual"] == []
