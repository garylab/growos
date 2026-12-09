"""Growth Plan is the entry point for both manual tasks and their measured results."""
import os
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

from app.api.deps import Principal, get_principal
from app.api.routes import plan
from app.core.db import get_engine, session_scope
from app.intelligence.playbook import sync_plan
from app.models import ActionRecord, Base, Brand, BrandMember, OutcomeMeasurement, PlanItem, PlanOutcomeArchive, Schedule, User


def test_manual_task_input():
    fields = plan.ManualTaskIn(title="  Rewrite pricing page  ", target_keywords=["pricing", " pricing "])
    assert fields.title == "Rewrite pricing page"
    assert fields.target_keywords == ["pricing"]
    assert fields.target_urls == []
    assert fields.category == "general"
    with pytest.raises(ValidationError):
        plan.ManualTaskIn(title="Fix checkout", category="unknown")
    with pytest.raises(ValidationError):
        plan.ManualTaskIn(title="  ")
    with pytest.raises(ValidationError):
        plan.ManualTaskIn(title="Rewrite page", target_urls=["not-a-page"])


@pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires test PostgreSQL")
def test_create_rebuild_complete_and_delete_manual_task(monkeypatch):
    Base.metadata.create_all(get_engine())
    with session_scope() as db:
        brand, other = (Brand(name="Test", slug=str(uuid4()), brand_name="Test") for _ in range(2))
        viewer = User(email=f"{uuid4()}@example.test", password_hash="test")
        db.add_all([brand, other, viewer])
        db.flush()
        db.add(BrandMember(brand_id=brand.id, user_id=viewer.id, role="viewer"))

    principal = Principal(is_system=True)
    app = FastAPI()
    app.include_router(plan.router)
    app.dependency_overrides[get_principal] = lambda: principal
    base = f"/brands/{brand.id}/plan"
    monkeypatch.setattr("app.intelligence.playbook.build_drafts", lambda db, brand: [])
    with TestClient(app) as client:
        created = client.post(base + "/items", json={"title": "Rewrite pricing page", "category": "conversion",
                                                     "target_urls": ["https://example.test/pricing"]})
        assert created.status_code == 201
        item = created.json()
        assert item["section"] == "manual" and item["status"] == "todo" and item["auto_measurable"]
        assert [index["key"] for index in item["affects"]] == ["monetization"]
        assert item["result_mode"] == "auto" and item["verification_source"] is None
        path = f"{base}/items/{item['id']}"
        with session_scope() as db:
            sync_plan(db, db.get(Brand, brand.id))
        assert client.get(base).json()["manual"][0]["id"] == item["id"]
        done = client.post(path + "/status", json={"status": "done", "note": "Published"}).json()
        assert done["note"] == "Published"
        assert client.put(path + "/manual-result", json={"note": "Recorded manually"}).status_code == 409
        assert client.post(path + "/complete", json={}).json()["last_done_at"] == done["last_done_at"]
        assert client.post(path + "/uncomplete").json()["status"] == "todo"
        with session_scope() as db:
            tracking = db.scalars(select(ActionRecord).where(ActionRecord.plan_item_id == UUID(item["id"]))).one()
            assert tracking.status == "planned" and tracking.completed_at is None
        assert client.post(path + "/complete", json={}).json()["status"] == "done"
        with session_scope() as db:
            action = db.scalars(select(ActionRecord).where(ActionRecord.plan_item_id == UUID(item["id"]))).one()
            assert action.id == tracking.id and action.status == "done" and action.target_urls == item["target_urls"]
            outcome = OutcomeMeasurement(action_id=action.id, brand_id=brand.id, metric_key="gsc_clicks",
                                         source="google_search_console", measurement_type="first_party")
            db.add(outcome)
        assert client.delete(path.replace(str(brand.id), str(other.id))).status_code == 404
        principal = Principal(user=viewer)
        assert client.get(base).status_code == 200
        assert client.post(base + "/items", json={"title": "Read only"}).status_code == 403
        assert client.delete(path).status_code == 403
        principal = Principal(is_system=True)
        assert client.delete(path).status_code == 204
        with session_scope() as db:
            assert db.get(PlanItem, UUID(item["id"])) is None
            assert db.get(ActionRecord, action.id) is None
            assert db.get(OutcomeMeasurement, outcome.id) is None
            archived = db.get(PlanOutcomeArchive, outcome.id)
            assert archived.plan_item_id == UUID(item["id"]) and archived.metric_key == outcome.metric_key


@pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires test PostgreSQL")
def test_manual_result_and_scheduled_verification_contract():
    Base.metadata.create_all(get_engine())
    with session_scope() as db:
        brand = Brand(name="Test", slug=str(uuid4()), brand_name="Test")
        viewer = User(email=f"{uuid4()}@example.test", password_hash="test")
        db.add_all([brand, viewer])
        db.flush()
        db.add(BrandMember(brand_id=brand.id, user_id=viewer.id, role="viewer"))
        setup = PlanItem(brand_id=brand.id, key="setup:website", section="setup", category="setup",
                         title="Add your website", why="Set up tracking", source="playbook")
        db.add(setup)

    principal = Principal(is_system=True)
    app = FastAPI()
    app.include_router(plan.router)
    app.dependency_overrides[get_principal] = lambda: principal
    base = f"/brands/{brand.id}/plan"
    with TestClient(app) as client:
        data = client.get(base).json()
        assert data["setup"][0]["verification_source"]
        assert data["setup"][0]["result_mode"] == "auto" and not data["setup"][0]["auto_measurable"]
        assert data["result_schedules"]["measurement"]["status"] == "missing"
        with session_scope() as db:
            db.add_all([
                Schedule(brand_id=brand.id, task_type="measure_outcomes", interval_minutes=240, is_enabled=False),
                Schedule(brand_id=brand.id, task_type="build_growth_plan", interval_minutes=10080, is_enabled=True),
            ])
        schedules = client.get(base).json()["result_schedules"]
        assert schedules["measurement"] == {
            "status": "disabled", "task_type": "measure_outcomes", "interval_minutes": 240, "next_run_at": None,
        }
        assert schedules["verification"]["status"] == "enabled" and schedules["verification"]["next_run_at"]
        assert schedules["verification"]["task_type"] == "build_growth_plan"

        task = client.post(base + "/items", json={"title": "Call the partner"}).json()
        path = f"{base}/items/{task['id']}"
        assert task["result_mode"] == "manual" and task["verification_source"] is None
        assert client.put(path + "/manual-result", json={"note": "Reached the team"}).status_code == 409
        completed = client.post(path + "/status", json={"status": "done"}).json()
        assert client.put(path + "/manual-result", json={"note": "  "}).status_code == 422
        principal = Principal(user=viewer)
        assert client.put(path + "/manual-result", json={"note": "Reached the team"}).status_code == 403
        principal = Principal(is_system=True)
        updated = client.put(path + "/manual-result", json={"note": "Reached the team"}).json()
        assert updated["status"] == "done" and updated["last_done_at"] == completed["last_done_at"]
        assert updated["history"] == completed["history"] and updated["note"] == "Reached the team"
        assert client.get(base).json()["manual"][0]["note"] == "Reached the team"
        with session_scope() as db:
            assert db.scalar(select(ActionRecord).where(ActionRecord.plan_item_id == UUID(task["id"]))) is None
            # A historic measurement scope can outlive the target list on the live task.
            db.add(ActionRecord(brand_id=brand.id, plan_item_id=UUID(task["id"]), plan_item_key=task["key"],
                                title="Existing tracked result", status="done", target_keywords=["partner visits"]))
        assert client.get(base).json()["manual"][0]["result_mode"] == "auto"
        assert client.put(path + "/manual-result", json={"note": "Replaced"}).status_code == 409

        # Older builds marked a rule as resolved solely because it disappeared. Its
        # disappearance date must not become the start date for a new comparison.
        with session_scope() as db:
            detected = datetime.now(UTC) - timedelta(days=12)
            historic = PlanItem(brand_id=brand.id, key="fix:old-resolution", section="fix", category="content",
                                title="Existing task", why="", source="gsc:low_ctr", status="done", resolved_at=detected,
                                history=[{"event": "auto_resolved", "at": detected.isoformat()}],
                                target_keywords=["partner"])
            db.add(historic)
        assert client.post(f"{base}/items/{historic.id}/track", json={}).status_code == 409
