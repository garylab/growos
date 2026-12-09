"""Append plan events in the same transaction as the change they describe."""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy.orm import Session

from app.models import PlanActivity, PlanItem
from app.services.plan_tracking import plan_targets


def record_activity(db: Session, item: PlanItem, event: str, actor: str | None, *,
                    at: datetime | None = None, details: dict[str, Any] | None = None) -> None:
    data = {"cadence": item.cadence, **(details or {})}
    if event in ("completed", "auto_resolved"):
        urls, keywords, prompts = plan_targets(item)
        data.update(target_urls=urls, target_keywords=keywords, target_prompt_ids=prompts)
    db.add(PlanActivity(
        brand_id=item.brand_id, plan_item_id=item.id, plan_item_key=item.key, seq=item.seq,
        title=item.title, category=item.category, source=item.source, event=event, actor=actor,
        occurred_at=at or datetime.now(UTC), details=data,
    ))


def record_status_change(db: Session, item: PlanItem, previous: str, actor: str, *,
                         note: str | None = None) -> None:
    if previous == item.status:
        return
    details = {"from": previous, "to": item.status}
    if note is not None:
        details["note"] = note
    if item.status == "done":
        event = "completed"
    elif previous == "done" or (previous == "skipped" and item.status == "todo"):
        event = "reopened"
    else:
        event = "status_changed"
    at = item.last_done_at if event == "completed" and item.cadence == "once" else None
    record_activity(db, item, event, actor, at=at, details=details)
