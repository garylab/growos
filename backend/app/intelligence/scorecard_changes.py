"""Compare saved score calculations with plan activity and target measurements known at the time."""
from __future__ import annotations

from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.intelligence.scorecard import INDEX_LABELS, RELATED_CATEGORIES
from app.models import ActionRecord, OutcomeMeasurement, PlanActivity, PlanItem, PlanOutcomeArchive, ScorecardSnapshot

METRIC_COMPONENTS = {
    "gsc_ctr": {"demand_captured"}, "gsc_position": {"ranking_quality", "demand_captured"},
    "gsc_clicks": {"momentum"}, "ga_sessions": {"momentum"},
    "ga_conversion_rate": {"conversion_rate"}, "ai_brand_mention_rate": {"ai_share_of_voice"},
    "gsc_impressions": set(),  # query-scoped connections are resolved by _measured_components
}
IMPLEMENTED = {"completed", "auto_resolved"}
LIFECYCLE = IMPLEMENTED | {"reopened", "completion_undone", "status_changed", "created", "deleted"}
OPEN_STATUSES = {"todo", "in_progress"}


def _components(snapshot: ScorecardSnapshot | None, key: str) -> dict[str, dict]:
    rows = ((snapshot.components or {}).get(key) or []) if snapshot else []
    return {row["key"]: row for row in rows}


def _component_changes(before: dict, after: dict, scored: bool) -> list[dict]:
    rows = []
    for key in before.keys() | after.keys():
        old, new = before.get(key, {}), after.get(key, {})
        prev, now = old.get("score"), new.get("score")
        old_weight, new_weight = old.get("weight", 0), new.get("weight", 0)
        if prev == now and old_weight == new_weight:
            continue
        # These are terms of the index's weighted average. Newly available data can
        # change the weight of every other term even if their raw readings are unchanged.
        points = (now or 0) * new_weight - (prev or 0) * old_weight
        rows.append({
            "key": key, "label": (new or old)["label"], "previous_score": prev, "score": now,
            "previous_raw": old.get("raw"), "raw": new.get("raw"), "unit": (new or old).get("unit", ""),
            "previous_weight": old_weight, "weight": new_weight, "points": round(points, 2) if scored else None,
            "source": (new or old)["source"],
        })
    return sorted(rows, key=lambda r: (-abs(r["points"] or 0), r["key"]))


def _parsed_at(value: str | None) -> datetime | None:
    try:
        at = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return at.astimezone(UTC) if at.tzinfo else at.replace(tzinfo=UTC)


def _implementation_at(event: PlanActivity) -> datetime:
    if event.event == "auto_resolved":
        return _parsed_at(event.details.get("observed_at")) or event.occurred_at
    return event.occurred_at


def _completions(events: list[PlanActivity]) -> list[PlanActivity]:
    """Keep effective completions as of this snapshot, including each recurring occurrence."""
    active: dict[UUID, list[PlanActivity]] = defaultdict(list)
    for event in events:
        entries = active[event.plan_item_id]
        if event.event == "completed":
            entries.append(event)
        elif event.event == "auto_resolved" and event.details.get("verified") and not entries:
            entries.append(event)
        elif event.event == "completion_undone":
            undone_at = _parsed_at(event.details.get("undone_at"))
            if undone_at:
                entries[:] = [e for e in entries if _implementation_at(e) != undone_at]
            elif entries:
                entries.pop()
        elif event.event == "reopened" or (event.event == "status_changed" and event.details.get("from") == "done"):
            entries.clear()
    return [event for entries in active.values() for event in entries]


def _blocker_events(before: dict, after: dict, events: list[PlanActivity]) -> dict[UUID, PlanActivity]:
    """Find the recorded transition for a check that actually entered or left the formula."""
    old, new = before.get("conversion_readiness", {}), after.get("conversion_readiness", {})
    if old.get("score") == new.get("score") or old.get("blocker_ids") is None or new.get("blocker_ids") is None:
        return {}
    old_groups, new_groups = old["blocker_ids"], new["blocker_ids"]
    removed = {i for group in old_groups.keys() - new_groups.keys() for i in old_groups[group]}
    added = {i for group in new_groups.keys() - old_groups.keys() for i in new_groups[group]}
    open_items = set(removed)
    matches = {}
    for event in events:
        item_id = str(event.plan_item_id)
        if item_id not in removed and item_id not in added:
            continue
        if event.event == "auto_resolved" and not event.details.get("verified"):
            continue
        status = event.details.get("to") or event.details.get("status")
        is_open = status in OPEN_STATUSES if status else event.event in {"created", "completion_undone", "reopened"}
        if is_open != (item_id in open_items):
            matches[event.plan_item_id] = event
            if is_open:
                open_items.add(item_id)
            else:
                open_items.discard(item_id)
    return {item_id: event for item_id, event in matches.items() if (str(item_id) in open_items) == (str(item_id) in added)}


def _outcomes(db: Session, brand_id: UUID, start: datetime, end: datetime) -> dict[tuple[UUID, date], dict]:
    # Measurements normally arrive three days behind the scorecard. Match observations
    # available between the two captures and exclude old reruns and unscoped legacy totals.
    def readings(model, item_id):
        return select(item_id.label("item_id"), model.id, model.metric_key, model.baseline_value, model.current_value,
                      model.details, model.baseline_period, model.comparison_period, model.source, model.measured_at
                      ).where(model.brand_id == brand_id, model.measured_at > start, model.measured_at <= end,
                              model.metric_key.in_(METRIC_COMPONENTS))

    live = (readings(OutcomeMeasurement, ActionRecord.plan_item_id)
            .join(ActionRecord, ActionRecord.id == OutcomeMeasurement.action_id)
            .where(ActionRecord.brand_id == brand_id, ActionRecord.plan_item_id.is_not(None)))
    archived = readings(PlanOutcomeArchive, PlanOutcomeArchive.plan_item_id)
    combined = live.union_all(archived).subquery()
    stmt = select(combined).order_by(combined.c.measured_at.desc(), combined.c.id.desc())
    result: dict[tuple[UUID, date], dict] = defaultdict(dict)
    for m in db.execute(stmt):
        if m.baseline_value is None or m.current_value is None or not any(
            m.details.get(k) for k in ("target_urls", "target_keywords", "target_prompt_ids")
        ):
            continue
        try:
            base_start, base_end = (date.fromisoformat(m.baseline_period[k]) for k in ("start", "end"))
            cmp_start, cmp_end = (date.fromisoformat(m.comparison_period[k]) for k in ("start", "end"))
        except (KeyError, TypeError, ValueError):
            continue
        anchor = base_end + timedelta(days=1)
        if base_end < base_start or cmp_start <= anchor or base_end - base_start != cmp_end - cmp_start:
            continue
        if not start.date() - timedelta(days=3) <= cmp_end <= end.date():
            continue
        result[m.item_id, anchor].setdefault(m.metric_key, {
            "metric_key": m.metric_key, "baseline_value": m.baseline_value, "current_value": m.current_value,
            "baseline_period": m.baseline_period, "comparison_period": m.comparison_period, "source": m.source,
            "details": {k: m.details[k] for k in ("target_urls", "target_keywords", "matched_keywords",
                                                  "target_prompt_ids") if k in m.details},
        })
    return result


def _measured_components(measurement: dict, signals: set[str], before: dict, after: dict) -> set[str]:
    metric = measurement["metric_key"]
    matches = METRIC_COMPONENTS[metric] & signals
    scope = measurement["details"]
    keywords = scope.get("matched_keywords")
    if "matched_keywords" not in scope and not scope.get("target_urls"):
        keywords = scope.get("target_keywords")
    if not keywords or metric not in ("gsc_impressions", "gsc_clicks"):
        return matches
    # Page-wide click/impression totals cannot establish movement within a branded or
    # non-branded query cohort. Use the terms that actually defined each saved score.
    branded = metric == "gsc_impressions"
    scoped = {"branded_demand", "branded_trend"} if branded else {"nonbrand_search"}
    for key in scoped & signals:
        terms = [before[key].get("brand_terms"), after[key].get("brand_terms")]
        if all(terms) and all(any(t in query.lower() for t in cohort) == branded
                              for cohort in terms for query in keywords):
            matches.add(key)
    return matches


def _related_tasks(index_key: str, before: dict, after: dict, changes: list[dict], events: list[PlanActivity],
                   start: datetime, outcomes: dict, existing: set[UUID]) -> list[dict]:
    # Association needs a change in an observed signal. Availability/weight changes
    # alone can move the index, but say nothing about the effect of an implementation.
    signals = {c["key"] for c in changes if c["previous_score"] is not None and c["score"] is not None
               and c["previous_score"] != c["score"]}
    if not signals:
        return []
    in_period = [e for e in events if e.occurred_at > start]
    formula = _blocker_events(before, after, in_period)
    completed = _completions(events)
    # Existing measurements anchor to a day. Several implementations of one routine
    # on that date cannot be distinguished from the stored comparison.
    anchors = defaultdict(int)
    for e in completed:
        anchors[e.plan_item_id, _implementation_at(e).date()] += 1
    candidates = {e.id: e for e in completed}
    candidates.update({e.id: e for e in formula.values()})
    matches = []
    for e in candidates.values():
        implemented = _implementation_at(e)
        anchor = (e.plan_item_id, implemented.date())
        target_metrics = outcomes.get(anchor, {}) if anchors[anchor] == 1 and e.event in IMPLEMENTED else {}
        relevant = []
        related = set()
        for m in target_metrics.values():
            components = _measured_components(m, signals, before, after)
            if components:
                relevant.append(m)
                related.update(components)
        if e == formula.get(e.plan_item_id):
            basis = "formula"
            related.add("conversion_readiness")
        elif relevant:
            basis = "measured"
        elif implemented > start and e.plan_item_id not in formula:
            basis = "timing"
            related = {k for k in signals if k != "conversion_readiness" and e.category in RELATED_CATEGORIES[index_key].get(k, ())}
        else:
            continue
        if related:
            matches.append({"id": str(e.id), "activity_item_id": str(e.plan_item_id),
                            "plan_item_id": str(e.plan_item_id) if e.plan_item_id in existing else None,
                            "title": e.title, "event": e.event, "at": e.occurred_at.isoformat() if basis == "formula" else implemented.isoformat(),
                            "basis": basis, "component_keys": sorted(related), "outcomes": relevant})
    return sorted(matches, key=lambda row: row["at"], reverse=True)


def scorecard_changes(db: Session, brand_id: UUID, day: date | None) -> dict[str, Any]:
    query = select(ScorecardSnapshot).where(ScorecardSnapshot.brand_id == brand_id)
    if day is not None:
        query = query.where(ScorecardSnapshot.day <= day)
    snapshots = db.scalars(query.order_by(ScorecardSnapshot.day.desc()).limit(2)).all()
    if not snapshots or (day and snapshots[0].day != day):
        return {"day": None, "previous_day": None, "indices": []}
    current = snapshots[0]
    previous = snapshots[1] if len(snapshots) > 1 else None
    indices = []
    for key, label in INDEX_LABELS.items():
        before, after = _components(previous, key), _components(current, key)
        old = (previous.scores or {}).get(key) if previous else None
        new = (current.scores or {}).get(key)
        scored = old is not None and new is not None
        indices.append({
            "key": key, "label": label, "previous_score": old, "score": new,
            "delta": round(new - old, 1) if scored else None,
            "previous_coverage": (previous.coverage or {}).get(key) if previous else None,
            "coverage": (current.coverage or {}).get(key), "components_available": bool(before and after),
            "components": _component_changes(before, after, scored) if before and after else [], "tasks": [],
        })

    if previous and previous.captured_at and current.captured_at and any(i["components"] for i in indices):
        start, end = previous.captured_at, current.captured_at
        outcomes = _outcomes(db, brand_id, start, end)
        # Include older completions only for tasks with a newly recorded comparison.
        # Earlier events for these tasks let us match the right implementation and undo cycle.
        in_window = PlanActivity.occurred_at > start
        if outcomes:
            oldest = min(anchor for _, anchor in outcomes)
            in_window = or_(in_window, (PlanActivity.plan_item_id.in_({item_id for item_id, _ in outcomes})
                                        & (PlanActivity.occurred_at >= datetime.combine(oldest, datetime.min.time(), UTC))))
        events = list(db.scalars(select(PlanActivity).where(
            PlanActivity.brand_id == brand_id, PlanActivity.event.in_(LIFECYCLE),
            in_window, PlanActivity.occurred_at <= end,
        ).order_by(PlanActivity.occurred_at, PlanActivity.id)).all())
        existing = set(db.scalars(select(PlanItem.id).where(
            PlanItem.brand_id == brand_id, PlanItem.id.in_({e.plan_item_id for e in events}))).all()) if events else set()
        for index in indices:
            key = index["key"]
            index["tasks"] = _related_tasks(key, _components(previous, key), _components(current, key), index["components"],
                                             events, start, outcomes, existing)
    return {"day": current.day.isoformat(), "previous_day": previous.day.isoformat() if previous else None,
            "indices": indices}
