"""Shared target selection and lifecycle for plan-linked outcome measurements."""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models import ActionRecord, PlanItem
from app.models.growth import plan_status_to_action
from app.schemas.growth import ActionOut


def _strings(values: list[Any]) -> list[str]:
    return list(dict.fromkeys(v.strip() for v in values if isinstance(v, str) and v.strip()))


def plan_targets(item: PlanItem) -> tuple[list[str], list[str], list[str]]:
    """Older playbook items store affected pages/queries inside their structured findings."""
    suggestions = item.suggestions or {}
    urls = list(item.target_urls or [])
    keywords = list(item.target_keywords or [])
    prompts = list(suggestions.get("target_prompt_ids") or [])
    if item.section in ("fix", "business"):
        pages = [row for row in suggestions.get("pages", []) if isinstance(row, dict)]
        queries = [row for row in suggestions.get("queries", []) if isinstance(row, dict)]
        if not urls:
            urls = [suggestions.get("page")]
            urls.extend(row.get("url") or row.get("page") or row.get("landing_page") for row in pages)
            if (item.source or "").startswith("crawl:"):
                urls.extend(suggestions.get("verification_urls") or [])
            for row in queries:
                urls.append(row.get("page"))
                if isinstance(row.get("pages"), list):
                    urls.extend(row["pages"])
        if not keywords:
            keywords = [row.get("query") for row in queries]
        prompts.extend(row.get("prompt_id") for row in suggestions.get("prompts", []) if isinstance(row, dict))
    prompt_ids = []
    for prompt in _strings(prompts):
        try:
            prompt_ids.append(str(UUID(prompt)))
        except ValueError:
            continue
    return _strings(urls), _strings(keywords), prompt_ids


def auto_measurable(item: PlanItem) -> bool:
    return item.cadence == "once" and item.section not in ("routine", "setup") and any(plan_targets(item))


def refresh_action_targets(action: ActionRecord | ActionOut, item: PlanItem) -> None:
    # Keep the completed cohort stable even when another crawl changes the plan's affected pages.
    if action.status == "done" and (action.target_urls or action.target_keywords or action.target_prompt_ids):
        return
    urls, keywords, prompts = plan_targets(item)
    action.target_urls, action.target_keywords = urls, keywords
    if prompts:
        action.target_prompt_ids = prompts


def linked_actions_for_item(db: Session, item: PlanItem) -> list[ActionRecord]:
    """Call with the plan row locked when creating or changing a linked record."""
    return list(db.scalars(select(ActionRecord).where(
        ActionRecord.brand_id == item.brand_id,
        or_(ActionRecord.plan_item_id == item.id, ActionRecord.plan_item_key == item.key),
    ).order_by(ActionRecord.created_at, ActionRecord.id).with_for_update()).all())


def implementation_date(item: PlanItem) -> datetime | None:
    if item.last_done_at:
        return item.last_done_at
    if item.resolved_at:
        for event in reversed(item.history or []):
            if event.get("event") == "auto_resolved" and event.get("verified") and event.get("observed_at"):
                return datetime.fromisoformat(event["observed_at"])
    return None


def complete_actions_for_item(db: Session, item: PlanItem, now: datetime | None = None) -> int:
    """Enroll a completed, measurable item once and freeze its targets and implementation date."""
    completed_at = implementation_date(item) or now
    if completed_at is None:
        return 0
    actions = linked_actions_for_item(db, item)
    if not actions and auto_measurable(item):
        urls, keywords, prompts = plan_targets(item)
        db.add(ActionRecord(brand_id=item.brand_id, plan_item_id=item.id, plan_item_key=item.key,
                            title=item.title, description=item.why, status="done", completed_at=completed_at,
                            target_urls=urls, target_keywords=keywords, target_prompt_ids=prompts))
        return 1
    closed = 0
    for action in actions:
        action.plan_item_id = item.id
        if action.status != "done":
            refresh_action_targets(action, item)
            action.status = "done"
            action.completed_at = completed_at
            closed += 1
        elif action.completed_at is None or (item.resolved_at and not item.last_done_at):
            action.completed_at = completed_at
    return closed


def sync_reopened_action_status(db: Session, item: PlanItem) -> None:
    """Synchronize existing tracking when a plan item is reopened, started, or skipped."""
    status = plan_status_to_action(item.status)
    for action in linked_actions_for_item(db, item):
        action.plan_item_id = item.id
        action.completed_at = None
        if status == "in_progress":
            if action.status != "in_progress" or not action.started_at:
                action.started_at = datetime.now(UTC)
        else:
            action.started_at = None
        action.status = status
