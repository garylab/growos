"""Preserve a deleted tracking record's evidence for historical score comparisons."""
from uuid import UUID

from sqlalchemy import literal, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import ActionRecord, OutcomeMeasurement, PlanItem, PlanOutcomeArchive


def archive_plan_outcomes(db: Session, item: PlanItem, *, action_id: UUID | None = None) -> None:
    """Called under the task lock, in the transaction that deletes its tracking."""
    action_ids = select(ActionRecord.id).where(ActionRecord.brand_id == item.brand_id)
    if action_id is None:
        action_ids = action_ids.where(ActionRecord.plan_item_id == item.id)
    else:
        action_ids = action_ids.where(ActionRecord.id == action_id)
    # The measurement worker locks the action while writing. Wait for its commit
    # before taking the snapshot of outcomes that the deletion will remove.
    locked = db.scalars(action_ids.order_by(ActionRecord.id).with_for_update()).all()
    if not locked:
        return
    fields = ("id", "brand_id", "metric_key", "source", "measured_at", "baseline_period",
              "comparison_period", "baseline_value", "current_value", "details")
    rows = select(literal(item.id), *(getattr(OutcomeMeasurement, name) for name in fields)).where(
        OutcomeMeasurement.brand_id == item.brand_id, OutcomeMeasurement.action_id.in_(locked))
    db.execute(insert(PlanOutcomeArchive).from_select(("plan_item_id", *fields), rows))
