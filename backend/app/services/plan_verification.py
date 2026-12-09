"""Verify concrete completion conditions against existing brand records. A missing signal stays pending."""
from __future__ import annotations

from collections import Counter
from datetime import UTC, datetime
from functools import cached_property
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.intelligence import data as D
from app.models import (AuditFinding, Brand, CollectionJob, Competitor, Domain, Keyword, PageSnapshot,
                        PlanItem, PromptDefinition, ProviderConnection, SearchObservation)
from app.services.plan_tracking import complete_actions_for_item, plan_targets
from app.services.plan_activity import record_activity

_SETUP = {"setup:website": "GrowOS setup", "setup:crawl": "Website audit", "setup:competitors": "GrowOS setup",
          "setup:keywords": "GrowOS setup", "setup:prompts": "GrowOS setup", "setup:ai_provider": "AI provider connection",
          "setup:search_console": "Search Console", "setup:analytics": "Website analytics"}
# Positive tests against each previously affected URL, including when metadata was unavailable in a later crawl.
_PAGE_CHECKS = {
    "crawl:missing_title": lambda p: bool((p.title or "").strip()),
    "crawl:title_too_long": lambda p: 0 < len((p.title or "").strip()) <= 60,
    "crawl:missing_meta_description": lambda p: bool((p.meta_description or "").strip()),
    "crawl:meta_description_too_long": lambda p: 0 < len((p.meta_description or "").strip()) <= 160,
    "crawl:missing_h1": lambda p: bool((p.h1 or "").strip()),
    "crawl:heading_structure": lambda p: p.headings_count is not None and p.headings_count > 0 and p.headings_errors == 0,
    "crawl:slow_response": lambda p: p.response_time_ms is not None and 0 < p.response_time_ms < 1500,
    "crawl:broken_link": lambda p: p.status_code == 200,
    "crawl:internal_redirect": lambda p: p.status_code == 200,
    "crawl:duplicate_title": lambda p: bool((p.title or "").strip()),
    "crawl:duplicate_description": lambda p: bool((p.meta_description or "").strip()),
}
# signal flags come only from successful HTTP and HTML checks.
_SIGNALS = {
    "signal:contact": lambda s: s.get("chat_link") or s.get("tel") or s.get("mailto"),
    "signal:whatsapp": lambda s: s.get("chat_link"),
    "signal:jsonld": lambda s: s.get("has_organization_schema"),
    "signal:og": lambda s: s.get("og_title") and s.get("og_image"),
    "signal:social": lambda s: s.get("social_links"),
    "signal:analytics": lambda s: s.get("analytics"),
    "business:logo": lambda s: s.get("has_logo"),
    "business:logo_schema": lambda s: s.get("logo_in_schema"),
    "business:favicon": lambda s: s.get("favicon"),
    "business:email_capture": lambda s: s.get("email_capture"),
    "crawl:site_brotli_support": lambda s: s.get("serves_brotli"),
    "crawl:site_webp_support": lambda s: s.get("serves_webp") or s.get("serves_avif"),
    "crawl:site_avif_support": lambda s: s.get("serves_avif"),
}


def _rule(item: PlanItem) -> str:
    return item.key if item.section in ("business", "setup") else item.source


def verification_source(item: PlanItem) -> str | None:
    if item.section not in ("fix", "business", "setup") or item.origin != "rule" or item.cadence != "once":
        return None
    rule = _rule(item)
    if rule in _SETUP:
        return _SETUP[rule]
    if rule in _PAGE_CHECKS and not (plan_targets(item)[0] or (item.suggestions or {}).get("verification_urls")):
        return None
    if rule in _PAGE_CHECKS and (item.suggestions or {}).get("verification_scope_incomplete"):
        return None
    if rule == "lighthouse":
        pages = (item.suggestions or {}).get("pages") or []
        return "Lighthouse" if pages and all(p.get("url") and p.get("strategy") for p in pages) else None
    if rule in _PAGE_CHECKS or rule in _SIGNALS or rule in (
        "business:email_domain", "business:email_missing", "robots:unreadable", "crawl:site_ssl_protocol_unsafe",
    ):
        return "Website audit"
    if rule == "robots:ai_crawlers" and not (item.suggestions or {}).get("blocked_paths"):
        return "Website audit"
    return None


def _previous_urls(db: Session, item: PlanItem) -> tuple[set[str], bool]:
    s = item.suggestions or {}
    urls = set(s.get("verification_urls") or plan_targets(item)[0])
    expected = s.get("verification_count") or s.get("count") or 0
    if len(urls) < expected:
        # Older records kept 60 examples. Their finding IDs locate the entire affected cohort.
        ids = []
        for evidence in item.evidence or []:
            if evidence.get("table") == "audit_findings":
                for value in evidence.get("record_ids", []):
                    try:
                        ids.append(UUID(str(value)))
                    except ValueError:
                        continue
        code = item.source.removeprefix("crawl:")
        prior = db.scalar(select(AuditFinding.crawl_run_id).where(
            AuditFinding.id.in_(ids), AuditFinding.brand_id == item.brand_id, AuditFinding.code == code).limit(1))
        if prior:
            if code in ("duplicate_title", "duplicate_description"):
                findings = db.scalars(select(AuditFinding).where(AuditFinding.crawl_run_id == prior, AuditFinding.code == code)).all()
                recovered, group_count = duplicate_pages(db, prior, code, findings)
                urls.update(recovered)
                expected = max(expected, group_count)
            else:
                urls.update(db.scalars(select(AuditFinding.url).where(
                    AuditFinding.crawl_run_id == prior, AuditFinding.code == code, AuditFinding.url.is_not(None))).all())
    return urls, len(urls) >= expected and not s.get("verification_scope_incomplete")


def duplicate_pages(db: Session, run_id: UUID, code: str, findings: list[AuditFinding]) -> tuple[list[str], int]:
    field = PageSnapshot.title if code == "duplicate_title" else PageSnapshot.meta_description
    grouped = "title" if code == "duplicate_title" else "description"
    values = [f.details[grouped] for f in findings if (f.details or {}).get(grouped)]
    urls = list(db.scalars(select(PageSnapshot.url).where(PageSnapshot.crawl_run_id == run_id,
                           PageSnapshot.status_code == 200, PageSnapshot.content_type == "html", field.in_(values))).all())
    return urls, max(len(findings), sum((f.details or {}).get("count") or 0 for f in findings))


def keep_verification_urls(db: Session, item: PlanItem, suggestions: dict) -> dict:
    """Keep earlier affected URLs when a partial follow-up crawl reports only a subset of an open issue."""
    if _rule(item) not in _PAGE_CHECKS:
        return suggestions
    previous, complete = _previous_urls(db, item)
    current = suggestions.get("verification_urls") or []
    scope = {**suggestions, "verification_urls": sorted(previous.union(current))}
    if not complete:
        scope["verification_scope_incomplete"] = True
    return scope


class _Evidence:
    def __init__(self, db: Session, brand_id: UUID, now: datetime):
        self.db, self.brand_id, self.now = db, brand_id, now

    @cached_property
    def domain(self) -> Domain | None:
        return next(iter(D.primary_domains(self.db, self.brand_id)), None)

    @cached_property
    def crawl(self):
        run = D.latest_crawl_run(self.db, self.domain.id) if self.domain else None
        if not run or not run.html_pages:
            return None
        if run.job_id:
            job = self.db.get(CollectionJob, run.job_id)
            if not job or job.status != "succeeded":
                return None
        return run

    @cached_property
    def pages(self):
        return {p.url: p for p in self.db.scalars(select(PageSnapshot).where(
            PageSnapshot.crawl_run_id == self.crawl.id, PageSnapshot.status_code == 200)).all()}

    @cached_property
    def finding_codes(self):
        return set(self.db.scalars(select(AuditFinding.code).where(AuditFinding.crawl_run_id == self.crawl.id).distinct()).all())

    def setup(self, rule: str):
        domain = self.domain
        if rule == "setup:website" and domain:
            return "The brand has an active primary website.", self.now, domain.id
        if rule == "setup:crawl" and self.crawl:
            return f"The website audit collected {self.crawl.html_pages} HTML pages.", self.crawl.finished_at, self.crawl.id
        if rule == "setup:search_console" and domain and domain.gsc_property:
            last = self.db.scalar(select(func.max(SearchObservation.collected_at)).where(
                SearchObservation.domain_id == domain.id, SearchObservation.property_uri == domain.gsc_property))
            if last:
                return "Search performance data was collected for the selected Search Console property.", last, domain.id
        if rule == "setup:analytics" and domain and domain.ga4_property:
            # The successful collection job identifies the actual property used, even after property rebinding.
            job = self.db.scalar(select(CollectionJob).where(
                CollectionJob.brand_id == self.brand_id, CollectionJob.task_type == "sync_analytics",
                CollectionJob.status == "succeeded", CollectionJob.params["domain_id"].astext == str(domain.id),
                CollectionJob.result["property"].astext == domain.ga4_property,
            ).order_by(CollectionJob.finished_at.desc()).limit(1))
            if job and job.finished_at and (job.result or {}).get("rows", 0) > 0:
                return "Analytics collected landing-page data from the website’s selected GA4 property.", job.finished_at, job.id
        if rule == "setup:ai_provider":
            account_id = self.db.scalar(select(Brand.account_id).where(Brand.id == self.brand_id))
            conn = self.db.scalar(select(ProviderConnection).where(
                ProviderConnection.account_id == account_id, ProviderConnection.category == "ai",
                or_(ProviderConnection.brand_id == self.brand_id, ProviderConnection.brand_id.is_(None)),
                ProviderConnection.is_enabled.is_(True), ProviderConnection.status == "healthy",
            ).order_by(ProviderConnection.last_checked_at.desc().nullslast()).limit(1))
            if conn:
                return "The account has an enabled AI provider with a successful connection check.", conn.last_checked_at or self.now, conn.id
        counts = {"setup:competitors": (Competitor, 3, "competitors"), "setup:keywords": (Keyword, 10, "target keywords"),
                  "setup:prompts": (PromptDefinition, 10, "active customer prompts")}
        if rule in counts:
            model, required, label = counts[rule]
            stmt = select(func.count()).select_from(model).where(model.brand_id == self.brand_id)
            if model is Keyword:
                stmt = stmt.where(Keyword.is_target.is_(True))
            if model is PromptDefinition:
                stmt = stmt.where(PromptDefinition.is_active.is_(True))
            count = self.db.scalar(stmt)
            if count >= required:
                return f"The brand has {count} {label}.", self.now, None
        return None

    def check(self, item: PlanItem):
        rule, s = _rule(item), item.suggestions or {}
        if rule in _SETUP:
            observation = self.setup(rule)
            if observation and rule in ("setup:search_console", "setup:analytics", "setup:ai_provider") and observation[1] <= item.last_seen_at:
                return None
            return observation
        if rule == "lighthouse":
            if not self.domain or not item.key.startswith(f"fix:{self.domain.id}:"):
                return None
            targets = {(p["url"], p["strategy"]) for p in s["pages"]}
            observations = {(p.url, p.strategy): p for p in D.latest_performance(self.db, self.domain.id)
                            if p.measurement_type == "lab" and p.observed_at > item.last_seen_at}
            for key in targets:
                sample = observations.get(key)
                if sample is None or (sample.scores or {}).get("performance") is None or sample.scores["performance"] < 50:
                    return None
            last = max((observations[key] for key in targets), key=lambda sample: sample.observed_at)
            return f"Fresh Lighthouse performance scores reached 50 or higher on all {len(targets)} affected page and device combinations.", last.observed_at, last.id
        run = self.crawl
        if not run or run.finished_at <= item.last_seen_at:
            return None
        if item.section == "fix" and not item.key.startswith(f"fix:{run.domain_id}:"):
            return None
        if rule in _PAGE_CHECKS:
            urls, complete = _previous_urls(self.db, item)
            if not urls or not complete or rule[6:] in self.finding_codes:
                return None
            if all((p := self.pages.get(url)) and _PAGE_CHECKS[rule](p) for url in urls):
                if rule in ("crawl:duplicate_title", "crawl:duplicate_description"):
                    field = "title" if rule == "crawl:duplicate_title" else "meta_description"
                    values = Counter(getattr(p, field) for p in self.pages.values() if p.content_type == "html")
                    if any(values[getattr(self.pages[url], field)] != 1 for url in urls):
                        return None
                return f"The new audit rechecked all {len(urls)} affected URLs and confirmed the fix on each.", run.finished_at, run.id
        elif rule in _SIGNALS:
            page_url = s.get("page")
            page = self.pages.get(page_url) if page_url else next((p for p in self.pages.values() if p.path == "/"), None)
            if page and (page.signals or {}).get("checked") and _SIGNALS[rule](page.signals):
                return f"The new audit detected the requested change on {page.url}.", run.finished_at, run.id
        elif rule in ("business:email_domain", "business:email_missing"):
            field = "own_domain_emails" if rule == "business:email_domain" else "emails"
            for p in self.pages.values():
                if (p.signals or {}).get("checked") and p.signals.get(field):
                    return f"The new audit found a published contact email on {p.url}.", run.finished_at, run.id
        elif rule.startswith("robots:"):
            check = (run.stats or {}).get("ai_crawlers") or {}
            if check.get("checked") and check.get("status_code") == 200:
                if rule == "robots:unreadable":
                    return "The new audit successfully read the website’s robots.txt file.", run.finished_at, run.id
                previous = {row["token"] for row in s.get("blocked", []) if row.get("token")}
                allowed = {row["token"] for row in check.get("crawlers", []) if row.get("allowed")}
                if previous and previous <= allowed and not check.get("blocked_answers") and not check.get("blocked_search") and not check.get("partially_blocked"):
                    return "The new robots.txt check permits the previously blocked answer and search crawlers.", run.finished_at, run.id
        elif rule == "crawl:site_ssl_protocol_unsafe":
            for row in run.summary or []:
                if str(row.get("aplCode", "")).lower().replace("-", "_") == "ssl_protocol_unsafe" and row.get("status") == "OK":
                    return "The website audit’s TLS protocol check passed.", run.finished_at, run.id
        return None


def verify_plan_completions(db: Session, brand_id: UUID, items, now: datetime | None = None) -> int:
    """Call with the candidate plan rows locked. Only positive observations can resolve work."""
    now = now or datetime.now(UTC)
    evidence = _Evidence(db, brand_id, now)
    resolved = 0
    for item in items:
        if item.status not in ("todo", "in_progress", "done"):
            continue
        if item.resolved_at is not None and any(e.get("event") == "auto_resolved" and e.get("verified")
                                                for e in item.history or []):
            continue
        source = verification_source(item)
        observation = evidence.check(item) if source else None
        if observation is None:
            continue
        summary, observed_at, record_id = observation
        previous_status = item.status
        item.status, item.resolved_at = "done", now
        event = {"at": now.isoformat(), "event": "auto_resolved", "verified": True, "source": source, "evidence": summary,
                 "observed_at": observed_at.isoformat()}
        if record_id:
            event["record_id"] = str(record_id)
        item.history = [*(item.history or []), event][-50:]
        record_activity(db, item, "auto_resolved", "system", at=now, details={
            "from": previous_status, "to": "done", "verified": True, "source": source, "evidence": summary,
            "observed_at": observed_at.isoformat(), "record_id": str(record_id) if record_id else None,
        })
        complete_actions_for_item(db, item, now)
        resolved += 1
    return resolved
