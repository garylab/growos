"""Apply the selected account to API and worker sessions, including service-level ORM queries."""
from sqlalchemy import event, select
from sqlalchemy.orm import Session, with_loader_criteria

from app.models import Brand, CollectionJob, CrawlRun, Domain, Notification, ProviderConnection
from app.models.account import INITIAL_ACCOUNT


@event.listens_for(Session, "do_orm_execute")
def _limit_to_account(state):
    account = state.session.info.get("account_id")
    if account is None or not (state.is_select or state.is_update or state.is_delete):
        return
    brands = Brand.__table__
    owned = select(brands.c.id).where(brands.c.account_id == account).correlate(None)
    options = [
        with_loader_criteria(model, model.account_id == account, include_aliases=True)
        for model in (Brand, ProviderConnection)
    ]
    for model in (Domain, CrawlRun, CollectionJob, Notification):
        condition = model.brand_id.in_(owned)
        if model is Domain and state.session.info.get("job_brand_id"):
            condition = model.brand_id == state.session.info["job_brand_id"]
        elif model in (CollectionJob, Notification) and account == INITIAL_ACCOUNT:
            condition |= model.brand_id.is_(None)
        options.append(with_loader_criteria(model, condition, include_aliases=True))
    state.statement = state.statement.options(*options)


@event.listens_for(Session, "before_flush")
def _assign_account(session, flush_context, instances):
    account = session.info.get("account_id")
    if account:
        for row in session.new:
            if isinstance(row, (Brand, ProviderConnection)):
                row.account_id = account


def scope_to_brand(db, brand_id):
    account = db.scalar(select(Brand.account_id).where(Brand.id == brand_id)) if brand_id else INITIAL_ACCOUNT
    if account is None:
        raise ValueError("Brand unavailable")
    db.info["account_id"] = account
    db.info["job_brand_id"] = brand_id
