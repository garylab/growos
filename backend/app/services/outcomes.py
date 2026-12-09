"""Compare a tracked change against matching periods of first-party or observed data."""
from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from urllib.parse import urlsplit

from sqlalchemy import Integer, func, select
from sqlalchemy.orm import Session

from app.intelligence import data as D
from app.models import ActionRecord, AIAnswerObservation, Domain, OutcomeMeasurement, SearchObservation


def _periods(anchor: date, window_days: int, today: date) -> tuple[date, date, date, date] | None:
    # Exclude the implementation day and give daily sources three days to settle.
    cmp_end = today - timedelta(days=3)
    days = min(window_days, (cmp_end - anchor).days)
    if days < 7:
        return None
    return (anchor - timedelta(days=days), anchor - timedelta(days=1),
            cmp_end - timedelta(days=days - 1), cmp_end)


def measure_action(db: Session, action: ActionRecord, window_days: int = 28, *,
                   trigger: str = "user", job_id: uuid.UUID | None = None) -> list[OutcomeMeasurement]:
    """Calculate each relevant metric only when both sides of a comparison have observations."""
    if action.status not in ("in_progress", "done"):
        return []
    anchor = (action.completed_at or action.started_at or action.created_at).date()
    periods = _periods(anchor, window_days, datetime.now(UTC).date())
    if periods is None:
        return []
    bs, be, cs, ce = periods
    # Older standalone entries could intentionally measure the whole brand. New plan tasks require actual targets.
    legacy = (not action.plan_item_id and not action.plan_item_key) or (action.plan_item_key or "").startswith("legacy-action:")
    brand_wide = legacy and not (action.target_urls or action.target_keywords or action.target_prompt_ids)
    out: list[OutcomeMeasurement] = []

    def add_metrics(source: str, mtype: str, before: dict, after: dict, scope: dict) -> None:
        for key, baseline in before.items():
            current = after.get(key)
            if baseline is None or current is None:
                continue
            delta = current - baseline
            out.append(OutcomeMeasurement(
                action_id=action.id, brand_id=action.brand_id, metric_key=key, source=source, measurement_type=mtype,
                baseline_period={"start": bs.isoformat(), "end": be.isoformat()},
                comparison_period={"start": cs.isoformat(), "end": ce.isoformat()},
                baseline_value=baseline, current_value=current, delta=delta,
                delta_pct=round(100 * delta / baseline, 2) if baseline else None,
                details={**scope, "trigger": trigger, "job_id": str(job_id) if job_id else None}))

    if action.target_urls or action.target_keywords or brand_wide:
        domains = D.primary_domains(db, action.brand_id)
        urls = [u for domain in domains for u in _page_variants(action.target_urls, domain) if u.startswith(("https://", "http://"))]
        # An unresolvable URL must never become an unrestricted site query.
        if not action.target_urls or urls:
            add_metrics("google_search_console", "first_party",
                        _gsc_metrics(db, domains, urls, action.target_keywords, bs, be),
                        _gsc_metrics(db, domains, urls, action.target_keywords, cs, ce),
                        {"target_urls": action.target_urls, "target_keywords": action.target_keywords,
                         "matched_keywords": action.target_keywords})
        if action.target_urls or brand_wide:
            add_metrics("analytics", "first_party",
                        _analytics_metrics(db, domains, action.target_urls, bs, be),
                        _analytics_metrics(db, domains, action.target_urls, cs, ce),
                        {"target_urls": action.target_urls})
    if action.target_prompt_ids or brand_wide:
        add_metrics("ai_visibility", "observed",
                    {"ai_brand_mention_rate": _ai_rate(db, action, bs, be)},
                    {"ai_brand_mention_rate": _ai_rate(db, action, cs, ce)},
                    {"target_prompt_ids": action.target_prompt_ids})
    # The daily job and a manual refresh can read the same data. Callers hold the action lock, so
    # reuse its latest identical comparison instead of duplicating that day's history on a retry.
    if out:
        prior = db.scalars(select(OutcomeMeasurement).where(
            OutcomeMeasurement.action_id == action.id, OutcomeMeasurement.baseline_period == out[0].baseline_period,
            OutcomeMeasurement.comparison_period == out[0].comparison_period,
        ).order_by(OutcomeMeasurement.measured_at.desc(), OutcomeMeasurement.id.desc())).all()
        latest = {}
        for measurement in prior:
            latest.setdefault(measurement.metric_key, measurement)
        for index, measurement in enumerate(out):
            existing = latest.get(measurement.metric_key)
            # Preserve how the snapshot was first produced across retries from different job runs.
            scope = {k: v for k, v in measurement.details.items() if k not in ("trigger", "job_id")}
            if (existing and existing.baseline_value == measurement.baseline_value and
                    existing.current_value == measurement.current_value and
                    all(existing.details.get(k) == v for k, v in scope.items())):
                out[index] = existing
            else:
                db.add(measurement)
    db.commit()
    return out


def _page_variants(targets: list[str], domain: Domain) -> list[str]:
    """Search Console and synced GA4 use absolute URLs. CSV imports can contain landing paths."""
    urls: set[str] = set()
    for target in targets or []:
        try:
            parts = urlsplit(target)
            host = parts.hostname
        except ValueError:
            continue
        if parts.scheme and parts.scheme not in ("http", "https"):
            continue
        if host:
            if not parts.scheme:
                continue
            urls.add(parts._replace(fragment="").geturl())
            if host.removeprefix("www.") != domain.hostname.lower().removeprefix("www."):
                continue  # An absolute URL can match exactly, but its path belongs to the other host.
        elif not target.startswith("/") or target.startswith("//"):
            continue
        path = (parts.path or "/") + ("?" + parts.query if parts.query else "")
        urls.add(path)
        urls.add(domain.base_url.rstrip("/") + path)
    return sorted(urls)


def _gsc_metrics(db: Session, domains: list[Domain], urls: list[str], keywords: list[str],
                 start: date, end: date) -> dict[str, float]:
    if not domains:
        return {}
    filters = [SearchObservation.domain_id.in_([d.id for d in domains]), SearchObservation.date >= start,
               SearchObservation.date <= end, SearchObservation.country == "", SearchObservation.device == "",
               SearchObservation.page.in_(urls) if urls else SearchObservation.page != "",
               func.lower(SearchObservation.query).in_([k.lower() for k in keywords]) if keywords else SearchObservation.query == ""]
    r = db.execute(select(func.sum(SearchObservation.clicks), func.sum(SearchObservation.impressions),
                          func.sum(SearchObservation.position * SearchObservation.impressions)).where(*filters)).one()
    if not r[1]:
        return {}
    clicks, imps = int(r[0] or 0), int(r[1])
    return {"gsc_clicks": clicks, "gsc_impressions": imps, "gsc_ctr": clicks / imps, "gsc_position": float(r[2] or 0) / imps}


def _analytics_metrics(db: Session, domains: list[Domain], urls: list[str], start: date, end: date) -> dict[str, float | None]:
    sessions = conversions = 0
    revenue = 0.0
    found = False
    for domain in domains:
        targets = _page_variants(urls, domain)
        if urls and not targets:
            continue
        totals = D.analytics_totals(db, domain.id, start, end, targets or None)
        found |= totals["has_data"]
        sessions += totals["sessions"]
        conversions += totals["conversions"]
        revenue += totals["revenue"]
    if not found:
        return {}
    return {"ga_sessions": sessions, "ga_conversions": conversions, "ga_revenue": revenue,
            "ga_conversion_rate": conversions / sessions if sessions else None}


def _ai_rate(db: Session, action: ActionRecord, start: date, end: date) -> float | None:
    filters = [AIAnswerObservation.brand_id == action.brand_id, AIAnswerObservation.error.is_(None),
               AIAnswerObservation.observed_at >= datetime.combine(start, datetime.min.time(), tzinfo=UTC),
               AIAnswerObservation.observed_at <= datetime.combine(end, datetime.max.time(), tzinfo=UTC)]
    if action.target_prompt_ids:
        prompt_ids = []
        for value in action.target_prompt_ids:
            try:
                prompt_ids.append(uuid.UUID(value))
            except (ValueError, TypeError, AttributeError):
                continue
        filters.append(AIAnswerObservation.prompt_id.in_(prompt_ids))
    r = db.execute(select(func.count(), func.sum(func.cast(AIAnswerObservation.brand_mentioned, Integer))).where(*filters)).one()
    n = int(r[0] or 0)
    return (int(r[1] or 0) / n) if n else None
