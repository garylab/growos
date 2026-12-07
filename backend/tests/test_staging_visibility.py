"""Staging visibility uses the latest property-wide page-data day."""
from datetime import date
from uuid import uuid4

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.intelligence.data import gsc_hosts
from app.models import SearchObservation


@pytest.fixture
def db():
    engine = create_engine("sqlite://")
    SearchObservation.__table__.create(engine)
    with Session(engine) as session:
        yield session
    engine.dispose()


def add(db, domain, day, host, impressions=1, **dims):
    db.add(SearchObservation(brand_id=uuid4(), domain_id=domain, date=day,
                             property_uri="sc-domain:example.com", page=f"https://{host}/",
                             impressions=impressions, **dims))
    db.flush()


def test_old_staging_hits_do_not_keep_task_open(db):
    domain = uuid4()
    add(db, domain, date(2026, 11, 9), "dev.example.com")
    add(db, domain, date(2026, 11, 10), "example.com")
    assert [h["host"] for h in gsc_hosts(db, domain, latest_only=True)] == ["example.com"]


def test_latest_day_counts_only_page_totals_and_positive_impressions(db):
    domain = uuid4()
    add(db, domain, date(2026, 11, 10), "dev.example.com", 5)
    add(db, domain, date(2026, 11, 10), "dev.example.com", 4, query="example")
    add(db, domain, date(2026, 11, 10), "dev-admin.example.com", 0)
    # A newer query breakdown or another property must not move the page-data day.
    add(db, domain, date(2026, 11, 11), "example.com", query="example")
    add(db, uuid4(), date(2026, 11, 12), "other.com")
    hosts = gsc_hosts(db, domain, latest_only=True)
    assert len(hosts) == 1
    assert hosts[0]["host"] == "dev.example.com"
    assert hosts[0]["date"] == "2026-11-10"
    assert hosts[0]["impressions"] == 5


def test_no_page_data(db):
    assert gsc_hosts(db, uuid4(), latest_only=True) == []
