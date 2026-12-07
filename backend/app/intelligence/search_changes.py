"""Period comparisons from disjoint GSC dimension sets; never infer causality."""
from collections import defaultdict
from datetime import date, timedelta
from urllib.parse import urlparse

from sqlalchemy import case, func, select

from app.models import Brand, SearchObservation as S


def windows(days=28, today=None):
    end = (today or date.today()) - timedelta(days=3)
    start = end - timedelta(days=days - 1)
    return start, end, start - timedelta(days=days), start - timedelta(days=1)


def metrics(values):
    clicks, impressions, weighted = values
    return {"clicks": int(clicks), "impressions": int(impressions),
            "ctr": clicks / impressions if impressions else 0,
            "position": weighted / impressions if impressions else None}


def compare_groups(groups):
    result = []
    for key, periods in groups.items():
        previous, current = map(metrics, periods)
        result.append({"key": key, "previous": previous, "current": current,
                       "click_change": current["clicks"] - previous["clicks"],
                       "impression_change": current["impressions"] - previous["impressions"],
                       "status": "newly observed" if not previous["impressions"] else
                                 "no longer observed" if not current["impressions"] else "existing"})
    return sorted(result, key=lambda r: (-abs(r["click_change"]), -abs(r["impression_change"]), r["key"]))


def search_changes(db, domain, days=28):
    start, end, previous_start, previous_end = windows(days)
    period = case((S.date >= start, 1), else_=0)
    base = [S.domain_id == domain.id, S.provider_key == "google_search_console",
            S.date >= previous_start, S.date <= end]
    brand = db.get(Brand, domain.brand_id)
    aliases = [s.casefold().strip() for s in [brand.brand_name, *(brand.brand_aliases or [])] if s.strip()]
    dimensions = {}
    page_counts = [0, 0]
    for dimension in ("pages", "queries", "countries", "devices"):
        field = {"pages": S.page, "queries": S.query, "countries": S.country, "devices": S.device}[dimension]
        filters = ([S.query == "", S.page != "", S.country == "", S.device == ""] if dimension == "pages"
                   else [S.query != "", S.page == "", S.country != "", S.device != ""])
        rows = db.execute(select(field, period, func.sum(S.clicks), func.sum(S.impressions),
                                 func.sum(S.position * S.impressions)).where(*base, *filters).group_by(field, period)).all()
        groups = defaultdict(lambda: [[0, 0, 0], [0, 0, 0]])
        extra = defaultdict(lambda: [[0, 0, 0], [0, 0, 0]])
        hosts = defaultdict(lambda: [[0, 0, 0], [0, 0, 0]])
        for key, p, clicks, impressions, weighted in rows:
            values = [clicks or 0, impressions or 0, weighted or 0]
            groups[key][p] = values
            if dimension == "pages":
                page_counts[p] += int(bool(impressions))
                parsed = urlparse(key)
                group = '/' + parsed.path.strip('/').split('/')[0] if parsed.path.strip('/') else '/'
                for target, label in [(extra, group), (hosts, parsed.hostname or 'Unknown')]:
                    target[label][p] = [a + b for a, b in zip(target[label][p], values)]
            elif dimension == "queries":
                group = "Branded" if any(alias in key.casefold() for alias in aliases) else "Non-branded"
                extra[group][p] = [a + b for a, b in zip(extra[group][p], values)]
        dimensions[dimension] = compare_groups(groups)
        if dimension == "pages":
            dimensions["sections"] = compare_groups(extra)
            dimensions["hosts"] = compare_groups(hosts)
        elif dimension == "queries":
            dimensions["brand"] = compare_groups(extra)
    coverage = db.execute(select(period, func.count(func.distinct(S.date))).where(
        *base, S.query == "", S.page != "", S.country == "", S.device == "").group_by(period)).all()
    observed = dict(coverage)
    return {"start": start, "end": end, "previous_start": previous_start, "previous_end": previous_end,
            "expected_days": days, "observed_days": {"previous": observed.get(0, 0), "current": observed.get(1, 0)},
            "visible_pages": {"previous": page_counts[0], "current": page_counts[1]}, "dimensions": dimensions}
