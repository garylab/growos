"""The role boundary applies to direct API calls as well as navigation."""
from datetime import UTC, datetime
from unittest.mock import MagicMock
import uuid

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
import pytest

from app.api.deps import Principal, get_principal
from app.api.routes import actions, geo, jobs, plan, brands
from app.core.db import get_db
from app.models import CollectionJob, Domain, Brand, User


@pytest.fixture
def brand_api(monkeypatch):
    brand = Brand(id=uuid.uuid4(), name="Acme", slug="acme", brand_name="Acme", brand_aliases=[],
                      settings={}, default_language="en", default_country="US",
                      created_at=datetime.now(UTC), updated_at=datetime.now(UTC))
    domain = Domain(id=uuid.uuid4(), brand_id=brand.id)
    job = CollectionJob(id=uuid.uuid4(), brand_id=brand.id)
    db = MagicMock()
    actor = {"role": "viewer"}
    db.get.side_effect = lambda model, key: next((obj for obj in (brand, domain, job)
                                                 if type(obj) is model and obj.id == key), None)
    db.scalar.side_effect = lambda stmt: 27 if "count(*)" in str(stmt) else (
        actor["role"] if actor["role"] in ("owner", "editor", "viewer") else None)
    enqueue = MagicMock(return_value=["build_growth_plan"])
    monkeypatch.setattr("app.services.job_catalog.enqueue_selected", enqueue)

    def principal(request: Request):
        actor["role"] = request.headers.get("x-role", "viewer")
        return Principal(is_system=actor["role"] == "system", user=User(
            id=uuid.uuid4(), role="admin" if actor["role"] == "admin" else "member"))

    app = FastAPI()
    for module in (brands, jobs, geo, plan, actions):
        app.include_router(module.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_principal] = principal
    with TestClient(app) as client:
        yield client, brand, domain, job, db, enqueue


@pytest.mark.parametrize("method,path,body", [
    ("POST", "/jobs", {"task_type": "build_growth_plan"}),
    ("POST", "/jobs/run-selected", {"task_types": ["build_growth_plan"]}),
    ("POST", "/geo/prompts", [{"text": "Which interview tool is best?"}]),
    ("POST", "/geo/run", {}),
    ("POST", "/competitors", {"name": "Rival"}),
    ("POST", "/keywords", [{"text": "interview practice"}]),
    ("POST", "/domains", {"base_url": "https://example.com", "role": "primary"}),
    ("POST", "/actions", {"title": "New action"}),
    ("POST", "/plan/generate", None),
    ("PATCH", "/domains/{domain}", {"watch_urls": []}),
    ("DELETE", "/domains/{domain}", None),
])
def test_viewer_cannot_run_or_modify_brand_data(brand_api, method, path, body):
    client, brand, domain, _, db, enqueue = brand_api
    response = client.request(method, f"/brands/{brand.id}" + path.format(domain=domain.id), json=body)
    assert response.status_code == 403, response.text
    db.commit.assert_not_called()
    enqueue.assert_not_called()


@pytest.mark.parametrize("role", ["editor", "owner", "admin", "system"])
def test_editors_and_admins_can_run_selected_jobs(brand_api, role):
    client, brand, _, _, db, enqueue = brand_api
    response = client.post(f"/brands/{brand.id}/jobs/run-selected", headers={"x-role": role},
                           json={"task_types": ["build_growth_plan"]})
    assert response.status_code == 202
    enqueue.assert_called_once_with(db, brand, ["build_growth_plan"])


@pytest.mark.parametrize("role", ["viewer", "editor"])
def test_job_management_and_settings_require_brand_admin(brand_api, role):
    client, brand, _, job, db, _ = brand_api
    headers = {"x-role": role}
    for method, path, body in [
        ("GET", f"/brands/{brand.id}/jobs", None),
        ("GET", f"/brands/{brand.id}/schedules", None),
        ("GET", f"/jobs/{job.id}/logs", None),
        ("POST", f"/jobs/{job.id}/retry", None),
        ("POST", f"/jobs/{job.id}/cancel", None),
        ("PATCH", f"/brands/{brand.id}", {"name": "Changed"}),
        ("DELETE", f"/brands/{brand.id}", None),
    ]:
        response = client.request(method, path, json=body, headers=headers)
        assert response.status_code == 403, response.text
    db.commit.assert_not_called()


@pytest.mark.parametrize("role", ["owner", "admin", "system"])
def test_brand_admin_can_manage_jobs_and_settings(brand_api, role):
    client, brand, _, _, db, _ = brand_api
    db.scalars.return_value.all.return_value = []
    headers = {"x-role": role}
    assert client.get(f"/brands/{brand.id}/jobs", headers=headers).status_code == 200
    assert client.get(f"/brands/{brand.id}/schedules", headers=headers).status_code == 200
    response = client.patch(f"/brands/{brand.id}", headers=headers, json={"name": "Changed"})
    assert response.status_code == 200, response.text
    assert brand.name == "Changed"


def test_worker_activity_counts_all_active_jobs_for_this_brand(brand_api):
    client, brand, _, _, db, _ = brand_api
    response = client.get(f"/brands/{brand.id}/jobs/activity", headers={"x-role": "editor"})
    assert response.status_code == 200 and response.json() == {"active": 27}
    query = db.scalar.call_args.args[0]
    params = query.compile().params
    assert brand.id in params.values()
    assert ["running", "queued"] in params.values()
    assert "LIMIT" not in str(query)


def test_nonmembers_cannot_run_or_read_activity(brand_api):
    client, brand, _, _, _, enqueue = brand_api
    # An absent membership must never inherit permissions from another brand.
    for path in ("/jobs/activity", "/jobs"):
        assert client.get(f"/brands/{brand.id}{path}", headers={"x-role": "outsider"}).status_code == 403
    assert client.post(f"/brands/{brand.id}/jobs/run-selected", headers={"x-role": "outsider"},
                       json={"task_types": ["build_growth_plan"]}).status_code == 403
    enqueue.assert_not_called()
