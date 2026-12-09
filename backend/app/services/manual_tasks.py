"""User-authored Growth Plan tasks and per-brand task numbers."""
from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Brand, PlanActivity, PlanItem
from app.services.plan_activity import record_activity


def lock_plan_writes(db: Session, brand_id: uuid.UUID) -> None:
    """Serialize task creation with plan rebuilds and other task writers."""
    # PostgreSQL FOR NO KEY UPDATE lets concurrent task completions insert their
    # brand foreign keys while two number allocators still serialize.
    db.execute(select(Brand.id).where(Brand.id == brand_id).with_for_update(key_share=True))


def next_plan_seq(db: Session, brand_id: uuid.UUID) -> int:
    """Allocate under the brand lock held by the writer."""
    live = select(func.max(PlanItem.seq)).where(PlanItem.brand_id == brand_id).scalar_subquery()
    historical = select(func.max(PlanActivity.seq)).where(PlanActivity.brand_id == brand_id).scalar_subquery()
    return (db.scalar(select(func.greatest(live, historical))) or 0) + 1


def add_manual_task(
    db: Session, brand_id: uuid.UUID, *, title: str, description: str | None = None, category: str = "general",
    target_urls: list[str] | None = None, target_keywords: list[str] | None = None,
    status: str = "todo", note: str | None = None, actor: str | None = None,
    assignee_id: uuid.UUID | None = None, last_done_at: datetime | None = None,
    legacy_action_id: uuid.UUID | None = None,
) -> PlanItem:
    lock_plan_writes(db, brand_id)
    now = datetime.now(UTC)
    item_id = uuid.uuid4()
    item = PlanItem(
        id=item_id, key=f"legacy-action:{legacy_action_id}" if legacy_action_id else f"manual:{item_id}",
        brand_id=brand_id, seq=next_plan_seq(db, brand_id),
        section="manual", category=category, cadence="once", source="manual", origin="user",
        title=title, why=description or "", target_urls=target_urls or [], target_keywords=target_keywords or [],
        status=status, note=note, assignee_id=assignee_id, last_done_at=last_done_at,
        history=[{"at": now.isoformat(), "event": "created", "actor": actor or "user"}],
    )
    db.add(item)
    record_activity(db, item, "created", actor, at=now)
    db.flush()
    return item
