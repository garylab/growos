import os
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.core.db import get_engine, session_scope
from app.intelligence import playbook
from app.models import (ActionRecord, AIAnswerObservation, AnalyticsEvent, Base, Brand, Competitor, CrawlRun, Domain,
                        OutcomeMeasurement, PageSnapshot, PerformanceObservation, PlanActivity, PlanItem, PromptDefinition, SearchObservation)
from app.services.outcomes import _page_variants, _periods, measure_action
from app.services.plan_tracking import auto_measurable, complete_actions_for_item, plan_targets, refresh_action_targets, sync_reopened_action_status
from app.tasks.outcomes import measure_outcomes


def item(**values):
    defaults = dict(section="fix", status="done", cadence="once", key="fix:test", source="test",
                    category="website", title="Improve the landing page", why="Its snippet needs an update")
    return PlanItem(**(defaults | values))


def test_targets_from_findings_and_explicit_manual_scope():
    prompt = str(uuid4())
    finding = item(suggestions={"queries": [{"query": "buy", "page": "https://site.test/a"}],
                                "pages": [{"url": "https://site.test/a"}],
                                "prompts": [{"prompt_id": prompt}, {"prompt": "suggested text"}]})
    assert plan_targets(finding) == (["https://site.test/a"], ["buy"], [prompt])
    assert auto_measurable(finding)
    assert not auto_measurable(item(section="setup", target_urls=["https://site.test/a"]))
    assert not auto_measurable(item(cadence="weekly", target_keywords=["buy"]))
    assert not auto_measurable(item(suggestions={"pages_to_write": [{"url_suggestion": "/idea"}]}))
    assert auto_measurable(item(section="manual", target_keywords=["buy"]))


def test_change_windows_are_balanced_and_skip_the_change_day_and_reporting_lag():
    anchor = date(2026, 1, 1)
    assert _periods(anchor, 28, anchor + timedelta(days=9)) is None
    assert _periods(anchor, 28, anchor + timedelta(days=10)) == (
        date(2025, 12, 25), date(2025, 12, 31), date(2026, 1, 2), date(2026, 1, 8))
    bs, be, cs, ce = _periods(anchor, 28, anchor + timedelta(days=50))
    assert (ce - cs).days == (be - bs).days == 27
    assert be == anchor - timedelta(days=1)
    assert ce == anchor + timedelta(days=47)


def test_landing_path_variants_never_borrow_a_foreign_hosts_path():
    domain = Domain(hostname="site.test", base_url="https://site.test")
    assert _page_variants(["https://site.test/a", "/b"], domain) == [
        "/a", "/b", "https://site.test/a", "https://site.test/b"]
    assert _page_variants(["https://other.test/a"], domain) == ["https://other.test/a"]
    assert _page_variants(["[invalid", "//other.test/a"], domain) == []


def test_unscoped_plan_task_never_measures_brand_wide():
    db = MagicMock()
    action = ActionRecord(plan_item_key="manual:test", status="done", completed_at=datetime.now(UTC) - timedelta(days=45))
    assert measure_action(db, action) == []
    db.execute.assert_not_called()
    db.scalars.assert_not_called()


@pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires test PostgreSQL")
def test_job_enrolls_once_and_measures_the_completed_cohort_through_reopen(monkeypatch):
    Base.metadata.create_all(get_engine())
    now = datetime.now(UTC)
    completed = now - timedelta(days=12)
    old_url, next_url = "https://site.test/landing", "https://site.test/new"
    with session_scope() as db:
        brand = Brand(name="Test", brand_name="Test", slug=str(uuid4()))
        db.add(brand)
        db.flush()
        domain = Domain(brand_id=brand.id, hostname="site.test", base_url="https://site.test")
        target = item(brand_id=brand.id, target_urls=[old_url], target_keywords=["Buy"], last_done_at=completed)
        unavailable = item(brand_id=brand.id, key="fix:unknown-date", target_urls=[old_url])
        setup = item(brand_id=brand.id, key="setup:test", section="setup", last_done_at=completed)
        db.add_all([domain, target, unavailable, setup])
        db.flush()
        for days, clicks, sessions in ((-1, 2, 5), (1, 4, 10)):
            day = completed.date() + timedelta(days=days)
            for query, url, count in (("buy", old_url, clicks), ("not this", old_url, 99), ("buy", next_url, 88)):
                db.add(SearchObservation(brand_id=brand.id, domain_id=domain.id, property_uri="site.test",
                                         date=day, page=url, query=query, clicks=count, impressions=100, position=3))
            db.add(AnalyticsEvent(brand_id=brand.id, domain_id=domain.id, provider_key="csv_import", date=day,
                                  landing_page="/landing", sessions=sessions))
        db.commit()
        ctx = SimpleNamespace(db=db, brand_id=brand.id)
        assert measure_outcomes(ctx)["actions_enrolled"] == 1
        action = db.scalars(select(ActionRecord).where(ActionRecord.brand_id == brand.id)).one()
        assert action.plan_item_id == target.id and action.completed_at == completed
        measurements = db.scalars(select(OutcomeMeasurement).where(OutcomeMeasurement.action_id == action.id)).all()
        by_key = {o.metric_key: o for o in measurements}
        assert by_key["gsc_clicks"].delta == 2 and by_key["ga_sessions"].delta == 5
        assert not any(key.startswith("ai_") for key in by_key)

        target.target_urls = [next_url]
        refresh_action_targets(action, target)
        assert action.target_urls == [old_url]
        assert measure_outcomes(ctx)["actions_enrolled"] == 0
        assert len(db.scalars(select(OutcomeMeasurement).where(OutcomeMeasurement.action_id == action.id)).all()) == len(measurements)
        target.status, target.last_done_at = "todo", None
        sync_reopened_action_status(db, target)
        db.commit()
        assert action.status == "planned" and action.completed_at is None
        assert measure_outcomes(ctx)["actions_checked"] == 0
        target.status, target.last_done_at = "done", now
        complete_actions_for_item(db, target)
        db.commit()
        assert action.completed_at == now and action.target_urls == [next_url]
        assert measure_outcomes(ctx)["actions_checked"] == 1
        assert measure_outcomes(ctx)["actions_measured"] == 0

        # An omitted recommendation with no positive evidence stays open.
        auto = item(brand_id=brand.id, status="todo", key="fix:crawl", suggestions={"pages": [{"url": old_url}]})
        db.add(auto)
        db.commit()
        monkeypatch.setattr(playbook, "build_drafts", lambda *_: [])
        playbook.sync_plan(db, brand)
        assert db.scalar(select(ActionRecord).where(ActionRecord.plan_item_id == auto.id)) is None
        assert auto.status == "todo" and auto.resolved_at is None


@pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires test PostgreSQL")
def test_daily_verification_requires_positive_target_coverage_and_preserves_manual_anchor():
    Base.metadata.create_all(get_engine())
    now = datetime.now(UTC)
    seen = now - timedelta(days=9)
    observed = now - timedelta(days=1)
    with session_scope() as db:
        brand = Brand(name="Verification", brand_name="Verification", slug=str(uuid4()))
        db.add(brand)
        db.flush()
        domain = Domain(brand_id=brand.id, hostname="site.test", base_url="https://site.test")
        db.add(domain)
        db.flush()
        urls = ["https://site.test/a", "https://site.test/b"]
        def problem(code, **kw):
            return item(brand_id=brand.id, key=f"fix:{domain.id}:{code}", source="crawl:" + code,
                        last_seen_at=seen, **kw)
        scope = {"pages": [{"url": urls[0]}], "verification_urls": urls, "count": 2}
        titles = problem("missing_title", status="todo", suggestions=scope)
        manual_date = now - timedelta(days=5)
        headings = problem("missing_h1", status="done", last_done_at=manual_date, resolved_at=seen,
                           history=[{"at": seen.isoformat(), "event": "auto_resolved"}], suggestions=scope)
        old_false = problem("missing_meta_description", status="done", resolved_at=seen, suggestions=scope)
        speed = item(brand_id=brand.id, key=f"fix:{domain.id}:lighthouse", source="lighthouse", status="todo",
                     last_seen_at=seen, suggestions={"pages": [{"url": urls[0], "strategy": "mobile"}]})
        competitors = item(brand_id=brand.id, key="setup:competitors", section="setup", status="todo")
        outside = item(brand_id=brand.id, key="business:listings", section="business", status="todo", target_urls=urls)
        run = CrawlRun(brand_id=brand.id, domain_id=domain.id, provider_key="siteone", html_pages=2, finished_at=observed)
        db.add_all([titles, headings, old_false, outside, run, competitors, speed])
        db.flush()
        def snapshot(url):
            return PageSnapshot(brand_id=brand.id, domain_id=domain.id, crawl_run_id=run.id, url=url, path=url[-2:],
                                status_code=200, content_type="html", title="Clear title", h1="Heading")
        def performance(strategy):
            return PerformanceObservation(brand_id=brand.id, domain_id=domain.id, provider_key="pagespeed", url=urls[0],
                                          strategy=strategy, measurement_type="lab", scores={"performance": 70}, observed_at=observed)
        other_domain = Domain(brand_id=brand.id, hostname="other.test", base_url="https://other.test", role="competitor")
        db.add(other_domain)
        db.flush()
        from app.intelligence.data import latest_performance
        foreign = performance("desktop")
        foreign.domain_id = other_domain.id
        db.add(foreign)
        db.add_all([snapshot(urls[0]), performance("desktop"), Competitor(brand_id=brand.id, name="One"),
                    Competitor(brand_id=brand.id, name="Two")])
        db.commit()
        assert {p.domain_id for p in latest_performance(db, domain.id)} == {domain.id}
        ctx = SimpleNamespace(db=db, brand_id=brand.id)
        assert measure_outcomes(ctx)["tasks_verified"] == 0
        assert not titles.resolved_at and not competitors.resolved_at and old_false.resolved_at == seen
        db.add_all([snapshot(urls[1]), performance("mobile"), Competitor(brand_id=brand.id, name="Three")])
        db.commit()
        assert measure_outcomes(ctx)["tasks_verified"] == 4
        from app.api.routes.plan import get_plan
        exported_task = next(task for task in get_plan(brand=brand, db=db)["fix"] if task["id"] == str(titles.id))
        assert exported_task["suggestions"]["verification_urls"] == urls
        assert titles.history[-1]["source"] == "Website audit" and titles.history[-1]["record_id"] == str(run.id)
        assert db.scalar(select(ActionRecord.completed_at).where(ActionRecord.plan_item_id == titles.id)) == observed
        assert db.scalar(select(ActionRecord.completed_at).where(ActionRecord.plan_item_id == headings.id)) == manual_date
        assert old_false.resolved_at == seen and db.scalar(select(ActionRecord).where(ActionRecord.plan_item_id == old_false.id)) is None
        assert speed.history[-1]["source"] == "Lighthouse" and outside.status == "todo"
        assert measure_outcomes(ctx)["tasks_verified"] == 0
        verified = db.scalars(select(PlanActivity).where(PlanActivity.plan_item_id == titles.id,
                                                        PlanActivity.event == "auto_resolved")).one()
        assert verified.actor == "system" and verified.details["observed_at"] == observed.isoformat()
        assert verified.details["record_id"] == str(run.id) and verified.details["target_urls"] == urls


@pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires test PostgreSQL")
def test_prompt_only_change_measures_its_own_prompts_and_needs_both_periods():
    Base.metadata.create_all(get_engine())
    completed = datetime.now(UTC) - timedelta(days=18)
    with session_scope() as db:
        brand = Brand(name="AI test", brand_name="AI test", slug=str(uuid4()))
        db.add(brand)
        db.flush()
        selected, other = [PromptDefinition(brand_id=brand.id, text=t) for t in ("A", "B")]
        db.add_all([selected, other])
        db.flush()
        for prompt, days, mentioned in ((selected, -2, False), (other, 2, False), (other, -2, True)):
            db.add(AIAnswerObservation(brand_id=brand.id, prompt_id=prompt.id, provider_key="test", model="test", language="en", country="US",
                                       run_id=uuid4(), observed_at=completed + timedelta(days=days), brand_mentioned=mentioned))
        target = item(brand_id=brand.id, last_done_at=completed, suggestions={"prompts": [{"prompt_id": str(selected.id)}]})
        db.add(target)
        db.flush()
        complete_actions_for_item(db, target)
        db.commit()
        action = db.scalars(select(ActionRecord).where(ActionRecord.plan_item_id == target.id)).one()
        assert measure_action(db, action) == []
        db.add(AIAnswerObservation(brand_id=brand.id, prompt_id=selected.id, provider_key="test", model="test", language="en", country="US",
                                   run_id=uuid4(), observed_at=completed + timedelta(days=2), brand_mentioned=True))
        db.commit()
        results = measure_action(db, action)
        assert [(o.metric_key, o.baseline_value, o.current_value, o.delta_pct) for o in results] == [
            ("ai_brand_mention_rate", 0.0, 1.0, None)]
