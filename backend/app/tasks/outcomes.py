"""Enroll completed plan work and refresh measurements as new source data becomes available."""
from __future__ import annotations

from typing import Any

from sqlalchemy import or_, select

from app.models import ActionRecord, PlanItem
from app.services.outcomes import measure_action
from app.services.plan_tracking import auto_measurable, complete_actions_for_item, refresh_action_targets
from app.services.plan_verification import verify_plan_completions
from app.tasks.context import TaskContext
from app.tasks.registry import task


@task("measure_outcomes", "Verify plan tasks and measure their results against the latest data")
def measure_outcomes(ctx: TaskContext) -> dict[str, Any]:
    db = ctx.db
    pending = db.scalars(select(PlanItem).where(
        PlanItem.brand_id == ctx.brand_id, PlanItem.cadence == "once", PlanItem.origin == "rule",
        PlanItem.section.in_(("setup", "fix", "business")), PlanItem.status.in_(("todo", "in_progress", "done")),
        or_(PlanItem.resolved_at.is_(None),
            ~PlanItem.history.contains([{"event": "auto_resolved", "verified": True}])),
    ).order_by(PlanItem.id).with_for_update(skip_locked=True)).all()
    verified = verify_plan_completions(db, ctx.brand_id, pending)
    db.commit()
    linked = select(ActionRecord.id).where(
        ActionRecord.brand_id == PlanItem.brand_id,
        or_(ActionRecord.plan_item_id == PlanItem.id, ActionRecord.plan_item_key == PlanItem.key),
    ).exists()
    # Older plans allowed a user to finish work without opting in to tracking. Reuse the actual completion date.
    candidates = db.scalars(select(PlanItem).where(
        PlanItem.brand_id == ctx.brand_id, PlanItem.status == "done", PlanItem.cadence == "once",
        PlanItem.section.notin_(("setup", "routine")), ~linked,
        or_(PlanItem.last_done_at.is_not(None), PlanItem.resolved_at.is_not(None)),
    ).order_by(PlanItem.id).with_for_update(skip_locked=True)).all()
    enrolled = sum(complete_actions_for_item(db, item) for item in candidates if auto_measurable(item))
    db.commit()

    active = ("done", "in_progress")
    action_ids = db.scalars(select(ActionRecord.id).where(ActionRecord.brand_id == ctx.brand_id,
                                                         ActionRecord.status.in_(active))).all()
    measured = 0
    for action_id in action_ids:
        # Read the action again under lock. An undo or a concurrent daily job may have changed its status.
        a = db.scalar(select(ActionRecord).where(ActionRecord.id == action_id, ActionRecord.status.in_(active))
                      .with_for_update(skip_locked=True))
        if a is None:
            continue
        if (a.plan_item_id or a.plan_item_key) and not (a.status == "done" and
                                                        (a.target_urls or a.target_keywords or a.target_prompt_ids)):
            pi = db.scalar(select(PlanItem).where(
                PlanItem.brand_id == a.brand_id, or_(PlanItem.id == a.plan_item_id, PlanItem.key == a.plan_item_key)))
            if pi is not None:
                refresh_action_targets(a, pi)
        job = getattr(ctx, "job", None)
        if measure_action(db, a, trigger=getattr(job, "triggered_by", None) or "system", job_id=getattr(job, "id", None)):
            measured += 1
        db.commit()  # Also release locks when the comparison is still pending.
    return {"tasks_verified": verified, "actions_enrolled": enrolled, "actions_checked": len(action_ids), "actions_measured": measured}
