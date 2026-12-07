from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.orm import Session

from app.api.deps import Principal, get_admin_brand, get_editable_brand, get_principal, get_brand
from app.core.db import get_db
from app.models import CollectionJob, JobLog, Brand, Schedule
from app.models.jobs import JOB_STATUSES
from app.queue import get_queue
from app.schemas.common import EnqueueIn, JobLogOut, JobOut, JobRunOut, ScheduleIn, ScheduleOut
from app.tasks.registry import all_tasks, load_all

router = APIRouter(tags=["jobs"])
load_all()


@router.get("/tasks")
def list_task_types():
    return all_tasks()


@router.get("/brands/{brand_id}/jobs", response_model=list[JobOut])
def list_jobs(brand: Brand = Depends(get_admin_brand), status: str | None = None, task_type: str | None = None,
              limit: int = Query(50, le=500), db: Session = Depends(get_db)):
    stmt = select(CollectionJob).where(CollectionJob.brand_id == brand.id).order_by(CollectionJob.created_at.desc()).limit(limit)
    if status:
        stmt = stmt.where(CollectionJob.status == status)
    if task_type:
        stmt = stmt.where(CollectionJob.task_type == task_type)
    return db.scalars(stmt).all()


@router.post("/brands/{brand_id}/jobs", response_model=JobOut, status_code=202)
def enqueue_job(body: EnqueueIn, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    if body.task_type not in all_tasks():
        raise HTTPException(400, f"Unknown task type {body.task_type}")
    key_parts = [body.task_type, str(brand.id)] + [f"{k}={v}" for k, v in sorted(body.params.items()) if k in ("domain_id",)]
    job = get_queue().enqueue(db, task_type=body.task_type, params=body.params, brand_id=brand.id,
                              idempotency_key=":".join(key_parts), priority=body.priority)
    db.commit()
    db.refresh(job)
    return job


@router.get("/brands/{brand_id}/jobs/catalog")
def jobs_catalog(brand: Brand = Depends(get_brand), db: Session = Depends(get_db)):
    """Available jobs in the sidebar Run dialog, with their cost and configuration requirements."""
    from app.services.job_catalog import build_catalog
    return build_catalog(db, brand)


@router.post("/brands/{brand_id}/jobs/run-selected", status_code=202)
def run_selected(body: dict, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    from app.services.job_catalog import enqueue_selected
    enqueued = enqueue_selected(db, brand, list(body.get("task_types") or []))
    return {"enqueued": enqueued, "count": len(enqueued)}


# ------------------------------------------------------------------ pipeline runs
RUN_LABELS = {"schedule": "Scheduled run", "system": "Automatic run", "user": "Manual run"}


def _run_key():
    return func.coalesce(CollectionJob.run_id, CollectionJob.id)


def _rollup(counts: dict[str, int]) -> str:
    """A pipeline reads like CI: still moving while anything is active, otherwise the worst outcome."""
    for status in ("running", "queued", "failed", "cancelled"):
        if counts.get(status):
            return status
    return "succeeded" if counts.get("succeeded") else "queued"


@router.get("/brands/{brand_id}/job-runs", response_model=list[JobRunOut])
def list_job_runs(brand: Brand = Depends(get_admin_brand), limit: int = Query(30, le=200),
                  db: Session = Depends(get_db)):
    """Pipeline summaries, newest first: one row per action that enqueued jobs."""
    key = _run_key().label("run_key")

    def count_of(status: str):
        return func.count().filter(CollectionJob.status == status).label(status)

    rows = db.execute(
        select(key,
               func.min(CollectionJob.created_at).label("created_at"),
               func.min(CollectionJob.started_at).label("started_at"),
               func.max(CollectionJob.finished_at).label("finished_at"),
               func.count().label("total"),
               *[count_of(s) for s in JOB_STATUSES],
               func.avg(CollectionJob.progress).label("progress"),
               func.min(CollectionJob.run_label).label("label"),
               func.min(CollectionJob.triggered_by).label("triggered_by"),
               func.array_agg(aggregate_order_by(CollectionJob.task_type, CollectionJob.created_at)).label("tasks"))
        .where(CollectionJob.brand_id == brand.id)
        .group_by(key).order_by(func.min(CollectionJob.created_at).desc()).limit(limit)).all()

    runs = []
    for r in rows:
        counts = {s: getattr(r, s) or 0 for s in JOB_STATUSES}
        status = _rollup(counts)
        # Only a finished pipeline has a duration; a running one is still accumulating.
        done = status in ("succeeded", "failed", "cancelled") and r.finished_at is not None
        start = r.started_at or r.created_at
        tasks = list(dict.fromkeys(r.tasks or []))
        runs.append(JobRunOut(
            run_id=r.run_key, label=r.label or RUN_LABELS.get(r.triggered_by, "Run"), status=status,
            triggered_by=r.triggered_by, total=r.total, counts=counts,
            progress=int(round(float(r.progress or 0))), task_types=tasks,
            created_at=r.created_at, started_at=r.started_at, finished_at=r.finished_at if done else None,
            duration_seconds=(r.finished_at - start).total_seconds() if done else None,
        ))
    return runs


@router.get("/brands/{brand_id}/job-runs/{run_id}", response_model=list[JobOut])
def job_run_jobs(run_id: uuid.UUID, brand: Brand = Depends(get_admin_brand), db: Session = Depends(get_db)):
    """Every job in one pipeline, for the stage diagram."""
    jobs = db.scalars(select(CollectionJob).where(CollectionJob.brand_id == brand.id, _run_key() == run_id)
                      .order_by(CollectionJob.created_at, CollectionJob.task_type)).all()
    if not jobs:
        raise HTTPException(404, "Run not found")
    return jobs


@router.get("/brands/{brand_id}/jobs/activity")
def worker_activity(brand: Brand = Depends(get_brand), db: Session = Depends(get_db)):
    active = db.scalar(select(func.count()).select_from(CollectionJob).where(
        CollectionJob.brand_id == brand.id, CollectionJob.status.in_(["running", "queued"])))
    return {"active": active or 0}


@router.get("/jobs/{job_id}", response_model=JobOut)
def get_job(job_id: uuid.UUID, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    job = db.get(CollectionJob, job_id)
    if job is None:
        raise HTTPException(404, "Job not found")
    if job.brand_id is not None:
        get_admin_brand(job.brand_id, db, principal)
    elif not principal.is_admin:
        raise HTTPException(403, "Administrator access required")
    return job


@router.get("/jobs/{job_id}/logs", response_model=list[JobLogOut])
def job_logs(job_id: uuid.UUID, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    get_job(job_id, db, principal)
    return db.scalars(select(JobLog).where(JobLog.job_id == job_id).order_by(JobLog.id)).all()


@router.post("/jobs/{job_id}/cancel", response_model=JobOut)
def cancel_job(job_id: uuid.UUID, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    get_job(job_id, db, principal)
    if not get_queue().cancel(db, job_id):
        raise HTTPException(409, "Job is not active")
    return db.get(CollectionJob, job_id)


@router.post("/jobs/{job_id}/retry", response_model=JobOut)
def retry_job(job_id: uuid.UUID, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    get_job(job_id, db, principal)
    if not get_queue().retry(db, job_id):
        raise HTTPException(409, "Only failed or cancelled jobs can be retried")
    return db.get(CollectionJob, job_id)


# ------------------------------------------------------------------ schedules
@router.get("/brands/{brand_id}/schedules", response_model=list[ScheduleOut])
def list_schedules(brand: Brand = Depends(get_admin_brand), db: Session = Depends(get_db)):
    return db.scalars(select(Schedule).where(Schedule.brand_id == brand.id).order_by(Schedule.created_at)).all()


@router.post("/brands/{brand_id}/schedules", response_model=ScheduleOut, status_code=201)
def create_schedule(body: ScheduleIn, brand: Brand = Depends(get_admin_brand), db: Session = Depends(get_db)):
    if body.task_type not in all_tasks():
        raise HTTPException(400, f"Unknown task type {body.task_type}")
    s = Schedule(brand_id=brand.id, task_type=body.task_type, params=body.params, interval_minutes=body.interval_minutes,
                 label=body.label, is_enabled=body.is_enabled, next_run_at=datetime.now(UTC))
    db.add(s)
    db.commit()
    db.refresh(s)
    return s


@router.patch("/brands/{brand_id}/schedules/{schedule_id}", response_model=ScheduleOut)
def update_schedule(schedule_id: uuid.UUID, body: ScheduleIn, brand: Brand = Depends(get_admin_brand), db: Session = Depends(get_db)):
    s = db.get(Schedule, schedule_id)
    if s is None or s.brand_id != brand.id:
        raise HTTPException(404, "Schedule not found")
    cadence_changed = s.interval_minutes != body.interval_minutes
    was_enabled = s.is_enabled
    s.task_type, s.params, s.interval_minutes, s.label, s.is_enabled = body.task_type, body.params, body.interval_minutes, body.label, body.is_enabled
    if body.is_enabled and (not was_enabled or cadence_changed):
        s.next_run_at = datetime.now(UTC) + timedelta(minutes=body.interval_minutes)
    db.commit()
    db.refresh(s)
    return s


@router.delete("/brands/{brand_id}/schedules/{schedule_id}", status_code=204)
def delete_schedule(schedule_id: uuid.UUID, brand: Brand = Depends(get_admin_brand), db: Session = Depends(get_db)):
    s = db.get(Schedule, schedule_id)
    if s is None or s.brand_id != brand.id:
        raise HTTPException(404, "Schedule not found")
    db.delete(s)
    db.commit()
