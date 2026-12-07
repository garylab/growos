"""Pipeline roll-up for the Jobs page. Needs PostgreSQL aggregates, so it runs only with RUN_DB_TESTS=1."""
import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest

pytestmark = pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="set RUN_DB_TESTS=1 with a test database")


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.models import Base
    engine = create_engine(os.environ["DATABASE_URL"])
    Base.metadata.create_all(engine)
    s = sessionmaker(bind=engine)()
    yield s
    s.rollback()
    s.close()


@pytest.fixture
def brand(db):
    from app.models import Brand
    slug = f"runs-{uuid.uuid4().hex[:8]}"
    b = Brand(name=slug, slug=slug, brand_name=slug)
    db.add(b)
    db.commit()
    yield b
    db.delete(b)
    db.commit()


BASE = datetime.now(UTC) - timedelta(hours=1)


def _job(db, brand, task_type, status, *, run_id=None, label=None, minutes=0, progress=0, triggered_by="user"):
    from app.models import CollectionJob
    start = BASE
    job = CollectionJob(brand_id=brand.id, task_type=task_type, params={}, status=status, progress=progress,
                        run_id=run_id, run_label=label, triggered_by=triggered_by,
                        started_at=start, created_at=start,
                        finished_at=start + timedelta(minutes=minutes) if status in ("succeeded", "failed", "cancelled") else None)
    db.add(job)
    db.commit()
    return job


def test_jobs_enqueued_together_roll_up_into_one_pipeline(db, brand):
    from app.api.routes.jobs import job_run_jobs, list_job_runs
    run = uuid.uuid4()
    _job(db, brand, "crawl_domain", "succeeded", run_id=run, label="Manual run", minutes=2, progress=100)
    _job(db, brand, "sync_rankings", "failed", run_id=run, label="Manual run", minutes=4, progress=50)
    _job(db, brand, "build_growth_plan", "succeeded", run_id=run, label="Manual run", minutes=6, progress=100)
    solo = _job(db, brand, "generate_content", "succeeded", label="Write content", minutes=1, progress=100)

    runs = list_job_runs(brand=brand, limit=50, db=db)
    by_id = {r.run_id: r for r in runs}
    assert set(by_id) == {run, solo.id}

    pipeline = by_id[run]
    assert pipeline.label == "Manual run"
    assert pipeline.total == 3
    assert pipeline.counts == {"queued": 0, "running": 0, "succeeded": 2, "failed": 1, "cancelled": 0}
    assert pipeline.status == "failed"  # one failed job fails the pipeline
    assert pipeline.progress == 83  # average of 100, 50, 100
    assert pipeline.duration_seconds == 6 * 60  # first start to last finish
    assert pipeline.task_types == ["crawl_domain", "sync_rankings", "build_growth_plan"]

    # A job with no run_id is still a pipeline, keyed by its own id.
    assert by_id[solo.id].total == 1 and by_id[solo.id].label == "Write content"

    jobs = job_run_jobs(run_id=run, brand=brand, db=db)
    assert {j.task_type for j in jobs} == {"crawl_domain", "sync_rankings", "build_growth_plan"}
    assert [j.task_type for j in job_run_jobs(run_id=solo.id, brand=brand, db=db)] == ["generate_content"]


def test_an_active_job_keeps_the_pipeline_running_and_undated(db, brand):
    from app.api.routes.jobs import list_job_runs
    run = uuid.uuid4()
    _job(db, brand, "crawl_domain", "succeeded", run_id=run, label="Scheduled run", minutes=2, progress=100,
         triggered_by="schedule")
    _job(db, brand, "sync_analytics", "running", run_id=run, label="Scheduled run", progress=20, triggered_by="schedule")
    _job(db, brand, "sync_backlinks", "queued", run_id=run, label="Scheduled run", triggered_by="schedule")

    pipeline = next(r for r in list_job_runs(brand=brand, limit=50, db=db) if r.run_id == run)
    assert pipeline.status == "running"
    assert pipeline.triggered_by == "schedule"
    assert pipeline.finished_at is None and pipeline.duration_seconds is None
    assert pipeline.progress == 40  # average of 100, 20, 0


def test_a_missing_run_is_not_found(db, brand):
    from fastapi import HTTPException
    from app.api.routes.jobs import job_run_jobs
    with pytest.raises(HTTPException) as exc:
        job_run_jobs(run_id=uuid.uuid4(), brand=brand, db=db)
    assert exc.value.status_code == 404


def test_a_manual_run_shares_one_run_id(db, brand):
    from app.models import CollectionJob
    from app.services.job_catalog import enqueue_selected
    enqueue_selected(db, brand, ["build_growth_plan", "snapshot_scorecard"])
    jobs = db.query(CollectionJob).filter(CollectionJob.brand_id == brand.id).all()
    run_ids = {j.run_id for j in jobs}
    assert len(jobs) == 2 and len(run_ids) == 1 and None not in run_ids
    assert {j.run_label for j in jobs} == {"Manual run"}
