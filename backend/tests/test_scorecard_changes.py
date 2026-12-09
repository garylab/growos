import os
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.core.db import get_engine, session_scope
from app.intelligence.scorecard import Component, Index, _record_snapshot, monetization
from app.intelligence.scorecard_changes import _blocker_events, _completions, _measured_components, scorecard_changes
from app.models import ActionRecord, Base, Brand, OutcomeMeasurement, PlanActivity, PlanItem, ScorecardSnapshot
from app.services.archived_outcomes import archive_plan_outcomes


def test_readiness_counts_distinct_checks_and_records_actual_blockers():
    sources = ["business:capture", "business:email_capture", "business:gaps", "signal:contact",
               "signal:whatsapp", "analytics:no_conversion_event", "signal:analytics"]
    items = [SimpleNamespace(id=uuid4(), source=s, title=s, status="in_progress", section="fix")
             for s in sources]

    def readiness():
        index = monetization(None, {"run": True, "plan": items}, {})
        return next(c for c in index.components if c.key == "conversion_readiness")

    assert readiness().score == 0
    items[3].status = "done"
    assert readiness().score == 0
    assert readiness().blocker_ids["contact"] == [str(items[4].id)]
    items[4].status = "done"
    assert readiness().score == 25
    items[2].status = "done"
    assert readiness().score == 50


def test_reversals_distinguish_done_work_and_actual_changes_to_the_formula():
    first = datetime(2026, 12, 1, 12, tzinfo=UTC)
    task = uuid4()

    def event(kind, offset, **details):
        return PlanActivity(id=uuid4(), event=kind, plan_item_id=task,
                            occurred_at=first + timedelta(hours=offset), details=details)

    earlier = event("completed", 0)
    later = event("completed", 1)
    undo = event("completion_undone", 2, undone_at=later.occurred_at.isoformat())
    assert _completions([earlier, later, undo]) == [earlier]
    assert _completions([earlier, event("reopened", 1)]) == []

    done = event("completed", 2)
    before = {"conversion_readiness": {"score": 75, "blocker_ids": {"contact": [str(task)]}}}
    after = {"conversion_readiness": {"score": 100, "blocker_ids": {}}}
    # Once a completed blocker has left the formula, a subsequent task deletion changes nothing.
    assert _blocker_events(before, after, [earlier, event("reopened", 1), done, event("deleted", 3)]) == {task: done}


def test_scoped_search_metrics_require_a_matching_query_cohort_in_both_snapshots():
    facts = {"branded_demand": {"brand_terms": ["example"]}, "nonbrand_search": {"brand_terms": ["example"]}}
    impressions = {"metric_key": "gsc_impressions", "details": {"target_keywords": ["EXAMPLE store"]}}
    assert _measured_components(impressions, set(facts), facts, facts) == {"branded_demand"}
    changed_name = {"branded_demand": {"brand_terms": ["other"]}}
    assert not _measured_components(impressions, set(facts), facts, changed_name)
    impressions["details"]["target_keywords"].append("buy online")
    assert not _measured_components(impressions, set(facts), facts, facts)
    clicks = {"metric_key": "gsc_clicks", "details": {"target_urls": ["/shop"]}}
    assert not _measured_components(clicks, set(facts), facts, facts)
    clicks["details"]["target_keywords"] = ["buy online"]
    assert not _measured_components(clicks, set(facts), facts, facts)  # legacy page totals ignored the keywords
    clicks["details"]["matched_keywords"] = []
    assert not _measured_components(clicks, set(facts), facts, facts)
    clicks["details"]["matched_keywords"] = ["buy online"]
    assert _measured_components(clicks, set(facts), facts, facts) == {"nonbrand_search"}


@pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires test PostgreSQL")
def test_historical_score_explanation_uses_capture_times_and_target_measurements():
    Base.metadata.create_all(get_engine())
    with session_scope() as db:
        brand, other = [Brand(name="History test", brand_name="History", slug=str(uuid4())) for _ in range(2)]
        db.add_all([brand, other])
        db.flush()
        owner = brand.id
        previous = datetime(2026, 12, 11, 12, tzinfo=UTC)
        current = previous + timedelta(days=2)
        anchor = previous - timedelta(days=12)
        two_hours = timedelta(hours=2)

        def save(when, ranking, quality):
            idx = Index("brand_competitiveness", "Test index", "", [
                Component("ranking_quality", "Ranking quality", 0.6, ranking, raw=ranking, source="Search Console"),
                Component("site_quality", "Site quality", 0.4, quality, source="Crawl"),
            ])
            result = idx.result()
            _record_snapshot(db, owner, when, result["score"], [idx], [result], None)

        save(previous, 50, None)
        save(current, 60, 90)
        save(current - two_hours, 53, None)  # a slower concurrent refresh cannot replace newer values
        save(current + timedelta(days=6), 70, 95)
        db.add(ScorecardSnapshot(brand_id=owner, day=previous.date() - timedelta(days=2),
                                 scores={"brand_competitiveness": 45}, coverage={"brand_competitiveness": 0.6}))

        earlier_task = PlanItem(id=uuid4(), brand_id=owner, key="manual:early", section="manual", category="general",
                                title="Published earlier", why="", source="manual")
        db.add(earlier_task)
        db.flush()
        tracked = ActionRecord(brand_id=owner, plan_item_id=earlier_task.id, plan_item_key=earlier_task.key,
                               status="done", title=earlier_task.title, completed_at=anchor)
        db.add(tracked)
        db.flush()

        def complete(item_id, title, at, *, bid=owner, kind="completed", category="content", details=None):
            e = PlanActivity(brand_id=bid, plan_item_id=item_id, plan_item_key=str(item_id), title=title,
                             category=category, source="manual", occurred_at=at, event=kind, details=details or {})
            db.add(e)

        complete(earlier_task.id, earlier_task.title, anchor, category="general")
        complete(uuid4(), "Implemented at previous snapshot", previous)
        complete(uuid4(), "Later on previous day", previous + two_hours)
        complete(uuid4(), "Before current snapshot", current - two_hours)
        complete(uuid4(), "After current snapshot", current + two_hours)
        complete(uuid4(), "Other brand", current - two_hours, bid=other.id)
        undone = uuid4()
        complete(undone, "Undone", current - two_hours)
        complete(undone, "Undone", current - timedelta(hours=1), kind="reopened")
        verified = uuid4()
        complete(verified, "Older observation", current - two_hours, kind="auto_resolved",
                 details={"verified": True, "observed_at": (previous - two_hours).isoformat()})

        baseline = {"start": (anchor.date() - timedelta(days=9)).isoformat(),
                    "end": (anchor.date() - timedelta(days=1)).isoformat()}
        comparison = {"start": (anchor.date() + timedelta(days=1)).isoformat(),
                      "end": (anchor.date() + timedelta(days=9)).isoformat()}
        for when, metric, details, value in [
            (current - two_hours, "gsc_position", {"target_urls": ["/landing"]}, 4),
            (current + two_hours, "gsc_position", {"target_urls": ["/landing"]}, 99),
            (current - two_hours, "gsc_clicks", {"target_urls": ["/landing"]}, 999),
            (current - two_hours, "gsc_position", {}, 500),
        ]:
            db.add(OutcomeMeasurement(action_id=tracked.id, brand_id=owner, metric_key=metric,
                                      source="google_search_console", measurement_type="first_party",
                                      measured_at=when, baseline_period=baseline, comparison_period=comparison,
                                      baseline_value=6, current_value=value, details=details))
        db.commit()

        report = scorecard_changes(db, owner, current.date())
        assert report["previous_day"] == previous.date().isoformat()
        idx = next(i for i in report["indices"] if i["key"] == "brand_competitiveness")
        assert (idx["previous_score"], idx["score"], idx["delta"]) == (50, 72, 22)
        contributions = {c["key"]: c for c in idx["components"]}
        assert contributions["ranking_quality"]["points"] == -14  # score rose but effective weight fell
        assert contributions["site_quality"]["points"] == 36
        assert contributions["site_quality"]["previous_score"] is None
        matched = {t["title"]: t for t in idx["tasks"]}
        assert set(matched) == {"Published earlier", "Later on previous day", "Before current snapshot"}
        assert matched["Before current snapshot"]["basis"] == "timing"
        assert matched["Before current snapshot"]["plan_item_id"] is None
        measured = matched["Published earlier"]
        assert measured["plan_item_id"] == str(earlier_task.id) and measured["basis"] == "measured"
        assert [(o["metric_key"], o["current_value"]) for o in measured["outcomes"]] == [("gsc_position", 4)]
        assert measured["outcomes"][0]["details"]["target_urls"] == ["/landing"]
        assert measured["component_keys"] == ["ranking_quality"]

        old = scorecard_changes(db, owner, previous.date())
        old_idx = next(i for i in old["indices"] if i["key"] == "brand_competitiveness")
        assert old_idx["delta"] == 5 and not old_idx["components_available"]
        assert old_idx["tasks"] == []
        assert scorecard_changes(db, owner, date(2026, 12, 12))["indices"] == []
        assert not scorecard_changes(db, other.id, None)["indices"]
        assert len(db.scalars(select(ScorecardSnapshot).where(ScorecardSnapshot.brand_id == owner)).all()) == 4

        archive_plan_outcomes(db, earlier_task)
        db.delete(tracked)
        db.delete(earlier_task)
        db.commit()
        historical = scorecard_changes(db, owner, current.date())
        idx = next(i for i in historical["indices"] if i["key"] == "brand_competitiveness")
        retained = next(t for t in idx["tasks"] if t["title"] == "Published earlier")
        assert retained == {**measured, "plan_item_id": None}
