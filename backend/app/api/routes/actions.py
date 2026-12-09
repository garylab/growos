from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, date, datetime

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import desc, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.api.deps import Principal, get_editable_domain, get_editable_brand, get_brand, get_domain, get_principal
from app.core.db import get_db
from app.models import ActionRecord, AnalyticsEvent, Domain, OutcomeMeasurement, PlanItem, Brand
from app.models.growth import ACTION_STATUSES, PLAN_TO_ACTION_STATUS
from app.schemas.growth import ActionIn, ActionOut, ActionUpdate, OutcomeOut
from app.services.manual_tasks import add_manual_task
from app.services.archived_outcomes import archive_plan_outcomes
from app.services.outcomes import measure_action
from app.services.plan_activity import record_activity, record_status_change
from app.services.plan_tracking import refresh_action_targets

# Growth Plan uses these records to store the implementation date and the metrics measured for each task.
_ACTION_TO_PLAN_STATUS = {action: plan for plan, action in PLAN_TO_ACTION_STATUS.items()}
router = APIRouter(prefix="/brands/{brand_id}", tags=["actions"])


def _plan_items_for(db: Session, brand_id, actions: list[ActionRecord]) -> dict:
    """Resolve each action's current plan item, by id and — if the id was orphaned by a plan regeneration — by the
    stored plan_item_key. Returns {action_id: PlanItem}. This keeps a tracked result pointing at the live plan item
    even after the playbook rebuilds the plan, and lets the result read its target pages/keywords from one source."""
    ids = {a.plan_item_id for a in actions if a.plan_item_id}
    keys = {a.plan_item_key for a in actions if a.plan_item_key}
    if not ids and not keys:
        return {}
    conds = []
    if ids:
        conds.append(PlanItem.id.in_(ids))
    if keys:
        conds.append(PlanItem.key.in_(keys))
    items = db.scalars(select(PlanItem).where(PlanItem.brand_id == brand_id, or_(*conds))).all()
    by_id = {i.id: i for i in items}
    by_key = {i.key: i for i in items}
    out = {}
    for a in actions:
        pi = (by_id.get(a.plan_item_id) if a.plan_item_id else None) or (by_key.get(a.plan_item_key) if a.plan_item_key else None)
        if pi is not None:
            out[a.id] = pi
    return out


@router.get("/actions", response_model=list[ActionOut])
def list_actions(brand: Brand = Depends(get_brand), status: str | None = None, db: Session = Depends(get_db)):
    stmt = select(ActionRecord).where(ActionRecord.brand_id == brand.id).order_by(desc(ActionRecord.created_at))
    if status:
        stmt = stmt.where(ActionRecord.status == status)
    actions = list(db.scalars(stmt).all())
    plan = _plan_items_for(db, brand.id, actions)
    out = []
    for a in actions:
        view = ActionOut.model_validate(a)
        pi = plan.get(a.id)
        if pi is not None:
            view.plan_item_id = pi.id
            refresh_action_targets(view, pi)
        out.append(view)
    return out


@router.get("/actions/linked")
def linked_plan_items(brand: Brand = Depends(get_brand), db: Session = Depends(get_db)):
    """Which checklist items already have a tracked result, so the plan can show it. Resolves by plan_item_id, and
    by plan_item_key when a regeneration orphaned the id, so the 'measuring' badge survives a plan rebuild."""
    actions = list(db.scalars(select(ActionRecord).where(
        ActionRecord.brand_id == brand.id,
        or_(ActionRecord.plan_item_id.isnot(None), ActionRecord.plan_item_key.isnot(None)))).all())
    plan = _plan_items_for(db, brand.id, actions)
    out = {}
    for a in actions:
        pi = plan.get(a.id)
        if pi is not None:
            view = ActionOut.model_validate(a)
            refresh_action_targets(view, pi)
            out[str(pi.id)] = {"action_id": str(a.id), "status": a.status, "target_urls": view.target_urls,
                               "target_keywords": view.target_keywords, "target_prompt_ids": view.target_prompt_ids,
                               "started_at": a.started_at, "completed_at": a.completed_at, "owner": a.owner, "notes": a.notes,
                               "created_at": a.created_at}
    return out


@router.post("/actions", response_model=ActionOut, status_code=201)
def create_action(body: ActionIn, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db),
                  principal: Principal = Depends(get_principal)):
    if body.status not in ACTION_STATUSES:
        raise HTTPException(400, f"status must be one of {ACTION_STATUSES}")
    a = ActionRecord(id=uuid.uuid4(), brand_id=brand.id, **body.model_dump())
    now = datetime.now(UTC)
    if body.status == "in_progress":
        a.started_at = now
    elif body.status == "done" and body.plan_item_id is not None:
        a.completed_at = now
    if body.plan_item_id is not None:
        pi = db.scalar(select(PlanItem).where(PlanItem.brand_id == brand.id, PlanItem.id == body.plan_item_id).with_for_update())
        if pi is None:
            raise HTTPException(404, "Plan item not found")
        existing = db.scalar(select(ActionRecord).where(ActionRecord.plan_item_id == pi.id))
        if existing is not None:
            return existing
    else:
        pi = add_manual_task(db, brand.id, title=a.title, description=a.description, target_urls=a.target_urls,
                             target_keywords=a.target_keywords, status=_ACTION_TO_PLAN_STATUS[a.status], note=a.notes,
                             actor=principal.label, legacy_action_id=a.id)
        if a.target_prompt_ids:
            pi.suggestions = {"target_prompt_ids": a.target_prompt_ids}
        if a.status == "done":
            a.completed_at = pi.last_done_at = datetime.now(UTC)
    a.plan_item_id, a.plan_item_key = pi.id, pi.key
    db.add(a)
    record_activity(db, pi, "tracking_started", principal.label,
                    details={"action_id": str(a.id), "note": a.notes, "status": a.status})
    if body.plan_item_id is None and a.status == "done":
        record_status_change(db, pi, "todo", principal.label, note=a.notes)
    db.commit()
    db.refresh(a)
    return a


def _action_for_update(db: Session, brand_id: uuid.UUID, action_id: uuid.UUID) -> tuple[ActionRecord, PlanItem | None]:
    # Plan completion and deletion lock the task first. Take locks in the same order for older API clients.
    target = select(ActionRecord).where(ActionRecord.id == action_id, ActionRecord.brand_id == brand_id)
    link = db.execute(target.with_only_columns(ActionRecord.plan_item_id, ActionRecord.plan_item_key)).one_or_none()
    item = None
    if link:
        identity = PlanItem.id == link.plan_item_id if link.plan_item_id else PlanItem.key == link.plan_item_key
        item = db.scalar(select(PlanItem).where(PlanItem.brand_id == brand_id, identity).with_for_update())
    action = db.scalar(target.with_for_update())
    if action is None:
        raise HTTPException(404, "Action not found")
    return action, item


@router.patch("/actions/{action_id}", response_model=ActionOut)
def update_action(action_id: uuid.UUID, body: ActionUpdate, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db),
                  principal: Principal = Depends(get_principal)):
    a, pi = _action_for_update(db, brand.id, action_id)
    data = body.model_dump(exclude_unset=True)
    changes = {key: {"from": getattr(a, key), "to": value} for key, value in data.items() if getattr(a, key) != value}
    if "status" in data:
        if data["status"] not in ACTION_STATUSES:
            raise HTTPException(400, f"status must be one of {ACTION_STATUSES}")
        if data["status"] == "in_progress" and not a.started_at:
            a.started_at = datetime.now(UTC)
        if data["status"] == "done" and not a.completed_at:
            a.completed_at = datetime.now(UTC)
    for k, v in data.items():
        setattr(a, k, v)
    # A manual action from an older client is the same piece of work shown in Growth Plan.
    if pi is not None and pi.section == "manual":
        previous_status = pi.status
        if "status" in data:
            pi.status = _ACTION_TO_PLAN_STATUS[a.status]
            if a.status != "done":
                a.completed_at = None
            pi.last_done_at = a.completed_at
        if "title" in data:
            pi.title = a.title
        if "description" in data:
            pi.why = a.description or ""
        if "target_urls" in data:
            pi.target_urls = a.target_urls
        if "target_keywords" in data:
            pi.target_keywords = a.target_keywords
        if "target_prompt_ids" in data:
            pi.suggestions = {**pi.suggestions, "target_prompt_ids": a.target_prompt_ids}
        if "notes" in data:
            pi.note = a.notes
        record_status_change(db, pi, previous_status, principal.label, note=data.get("notes"))
        # The status transition is already in the task's timeline.
        changes.pop("status", None)
    if pi is not None and changes:
        record_activity(db, pi, "tracking_updated", principal.label, details={"action_id": str(a.id), "changes": changes})
    db.commit()
    db.refresh(a)
    return a


@router.delete("/actions/{action_id}", status_code=204)
def delete_action(action_id: uuid.UUID, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db),
                  principal: Principal = Depends(get_principal)):
    a, pi = _action_for_update(db, brand.id, action_id)
    if pi is not None:
        archive_plan_outcomes(db, pi, action_id=a.id)
        record_activity(db, pi, "tracking_removed", principal.label, details={"action_id": str(a.id)})
        if pi.key == f"legacy-action:{a.id}":
            record_activity(db, pi, "deleted", principal.label, details={"status": pi.status, "note": pi.note})
            db.delete(pi)
    db.delete(a)
    db.commit()


@router.post("/actions/{action_id}/measure", response_model=list[OutcomeOut])
def measure(action_id: uuid.UUID, window_days: int = Query(28, ge=7, le=90), brand: Brand = Depends(get_editable_brand),
            db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    a, pi = _action_for_update(db, brand.id, action_id)
    if pi is not None:
        refresh_action_targets(a, pi)
        record_activity(db, pi, "measurement_requested", principal.label,
                        details={"action_id": str(a.id), "window_days": window_days})
    outcomes = measure_action(db, a, window_days)
    db.commit()  # Keep the request even when there is no comparable data yet.
    return outcomes


@router.get("/actions/{action_id}/outcomes", response_model=list[OutcomeOut])
def outcomes(action_id: uuid.UUID, brand: Brand = Depends(get_brand), db: Session = Depends(get_db)):
    return db.scalars(select(OutcomeMeasurement).where(OutcomeMeasurement.action_id == action_id).order_by(desc(OutcomeMeasurement.measured_at))).all()


@router.post("/domains/{domain_id}/analytics/import")
async def import_analytics(domain: Domain = Depends(get_editable_domain), file: UploadFile = File(...), db: Session = Depends(get_db)):
    """Import daily landing-page analytics as CSV with columns: date, landing_page, sessions, conversions[, users, revenue, source, medium]."""
    raw = (await file.read()).decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(raw))
    required = {"date", "landing_page", "sessions"}
    if not reader.fieldnames or not required.issubset({f.strip().lower() for f in reader.fieldnames}):
        raise HTTPException(400, f"CSV must contain columns {sorted(required)}")
    rows = []
    for r in reader:
        r = {k.strip().lower(): (v or "").strip() for k, v in r.items() if k}
        try:
            rows.append({"brand_id": domain.brand_id, "domain_id": domain.id, "provider_key": "csv_import",
                         "date": date.fromisoformat(r["date"][:10]), "landing_page": r["landing_page"][:2000],
                         "source": r.get("source", "")[:120], "medium": r.get("medium", "")[:120],
                         "sessions": int(float(r.get("sessions") or 0)), "users": int(float(r.get("users") or 0)),
                         "conversions": int(float(r.get("conversions") or 0)), "revenue": float(r.get("revenue") or 0),
                         "engaged_sessions": int(float(r.get("engaged_sessions") or 0)),
                         "engagement_time_sec": float(r.get("engagement_time_sec") or 0)})
        except (ValueError, KeyError) as exc:
            raise HTTPException(400, f"Bad row {r}: {exc}") from exc
    if not rows:
        raise HTTPException(400, "No rows found")
    for i in range(0, len(rows), 500):
        stmt = insert(AnalyticsEvent).values(rows[i:i + 500])
        stmt = stmt.on_conflict_do_update(constraint="uq_analytics_event", set_={"sessions": stmt.excluded.sessions, "users": stmt.excluded.users,
                                                                                "conversions": stmt.excluded.conversions, "revenue": stmt.excluded.revenue,
                                                                                "engaged_sessions": stmt.excluded.engaged_sessions,
                                                                                "engagement_time_sec": stmt.excluded.engagement_time_sec,
                                                                                "collected_at": stmt.excluded.collected_at})
        db.execute(stmt)
    db.commit()
    return {"imported": len(rows)}


@router.get("/domains/{domain_id}/analytics")
def analytics_summary(domain: Domain = Depends(get_domain), days: int = Query(28, ge=7, le=365), db: Session = Depends(get_db)):
    """First-party analytics per landing page (GA4 sync or CSV import) with totals and previous-period comparison."""
    from datetime import timedelta
    from sqlalchemy import func
    from app.intelligence import data as D
    start = date.today() - timedelta(days=days)
    prev_start = start - timedelta(days=days)
    base = select(func.sum(AnalyticsEvent.sessions), func.sum(AnalyticsEvent.users), func.sum(AnalyticsEvent.conversions),
                  func.sum(AnalyticsEvent.revenue), func.sum(AnalyticsEvent.engaged_sessions),
                  func.sum(AnalyticsEvent.engagement_time_sec)).where(AnalyticsEvent.domain_id == domain.id)
    cur = db.execute(base.where(AnalyticsEvent.date >= start)).one()
    prev = db.execute(base.where(AnalyticsEvent.date >= prev_start, AnalyticsEvent.date < start)).one()
    tot = lambda r: {"sessions": int(r[0] or 0), "users": int(r[1] or 0), "conversions": int(r[2] or 0), "revenue": float(r[3] or 0),  # noqa: E731
                     "conversion_rate": (int(r[2] or 0) / int(r[0])) if r[0] else 0.0,
                     "engaged_sessions": int(r[4] or 0),
                     # GA4's "average engagement time per session": total engaged seconds / sessions.
                     "avg_engagement_seconds": (float(r[5] or 0) / int(r[0])) if r[0] else 0.0,
                     "engagement_rate": (int(r[4] or 0) / int(r[0])) if r[0] else 0.0}
    last = db.execute(select(func.max(AnalyticsEvent.collected_at), func.min(AnalyticsEvent.date), func.max(AnalyticsEvent.date),
                             func.array_agg(func.distinct(AnalyticsEvent.provider_key))).where(AnalyticsEvent.domain_id == domain.id)).one()
    if not last[0]:
        return {"available": False, "ga4_property": domain.ga4_property, "reason": "No analytics data yet — connect Google Analytics 4 and sync, or import a CSV."}
    daily = db.execute(select(AnalyticsEvent.date, func.sum(AnalyticsEvent.sessions), func.sum(AnalyticsEvent.conversions))
                       .where(AnalyticsEvent.domain_id == domain.id, AnalyticsEvent.date >= start).group_by(AnalyticsEvent.date).order_by(AnalyticsEvent.date)).all()
    sources = db.execute(select(AnalyticsEvent.source, AnalyticsEvent.medium, func.sum(AnalyticsEvent.sessions), func.sum(AnalyticsEvent.conversions))
                         .where(AnalyticsEvent.domain_id == domain.id, AnalyticsEvent.date >= start).group_by(AnalyticsEvent.source, AnalyticsEvent.medium)
                         .order_by(desc(func.sum(AnalyticsEvent.sessions))).limit(25)).all()
    return {"available": True, "ga4_property": domain.ga4_property, "last_sync": last[0], "data_range": {"start": last[1], "end": last[2]},
            "providers": list(last[3] or []), "totals": tot(cur), "previous": tot(prev),
            "daily": [{"date": d.isoformat(), "sessions": int(s or 0), "conversions": int(c or 0)} for d, s, c in daily],
            "landing_pages": [{k: v for k, v in r.items() if k != "ids"} for r in D.analytics_landing_pages(db, domain.id, days)],
            "sources": [{"source": s or "(direct)", "medium": m or "(none)", "sessions": int(ss or 0), "conversions": int(c or 0)} for s, m, ss, c in sources],
            "definitions": {"sessions": "GA4 sessions by landing page (first-party)", "conversions": "GA4 key events (or legacy conversions)",
                            "conversion_rate": "conversions / sessions", "revenue": "GA4 totalRevenue",
                            "avg_engagement_seconds": "GA4 userEngagementDuration / sessions — average engagement time per session",
                            "engagement_rate": "GA4 engagedSessions / sessions"}}
