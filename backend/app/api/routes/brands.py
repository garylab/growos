from __future__ import annotations

import re
import uuid
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Response, UploadFile
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_admin_brand, get_editable_domain, Principal, get_domain, get_editable_brand, get_principal, get_brand, visible_brands
from app.core.db import get_db
from app.core.safe_http import UnsafeURLError, validate_url
from app.models import Competitor, Domain, Keyword, Brand, BrandMember
from app.queue import get_queue
from app.services.competitors import attach_website
from app.services.onboarding import seed_default_schedules
from app.services.brand_logos import InvalidLogo, MAX_LOGO_BYTES, fetch_favicon, normalize_logo
from app.schemas.brand import (CompetitorIn, CompetitorOut, CompetitorUpdate, DomainIn, DomainOut, DomainUpdate, KeywordIn, KeywordOut, KeywordUpdate,
                                 BrandIn, BrandListItem, BrandOut, BrandUpdate)
from app.services.providers import ANALYST_KEY, OVERRIDES_KEY

router = APIRouter(prefix="/brands", tags=["brands"])


def slugify(v: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", v.lower()).strip("-")[:100] or "brand"


@router.get("", response_model=list[BrandListItem])
def list_brands(db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    """Admins see every brand; members see only the ones they belong to."""
    brands = visible_brands(db, principal)
    if not brands:
        return []
    websites = dict(db.execute(select(Domain.brand_id, Domain.base_url).where(
        Domain.role == "primary", Domain.brand_id.in_([brand.id for brand in brands])
    )).all())
    return [BrandListItem.model_validate(brand).model_copy(update={"website_url": websites.get(brand.id)})
            for brand in brands]


@router.post("", response_model=BrandOut, status_code=201)
def create_brand(body: BrandIn, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    if not principal.is_admin:
        raise HTTPException(403, "An account administrator can add brands")
    if {ANALYST_KEY, OVERRIDES_KEY}.intersection(body.settings):
        raise HTTPException(400, "Manage provider settings under Configurations.")
    slug = slugify(body.name)
    if db.scalar(select(Brand).where(Brand.slug == slug)):
        slug = f"{slug}-{uuid.uuid4().hex[:6]}"
    p = Brand(slug=slug, **body.model_dump())
    db.add(p)
    db.flush()
    if principal.user is not None:  # the creator owns the brand
        db.add(BrandMember(brand_id=p.id, user_id=principal.user.id, role="owner"))
    seed_default_schedules(db, p.id)  # the brand starts collecting on its own
    db.commit()
    db.refresh(p)
    return p


@router.get("/{brand_id}", response_model=BrandOut)
def get_one(brand: Brand = Depends(get_brand)):
    return brand


@router.get("/{brand_id}/logo")
def get_logo(brand: Brand = Depends(get_brand)):
    if not brand.logo_version or not brand.logo_data:
        raise HTTPException(404, "This brand has no logo")
    return Response(content=brand.logo_data, media_type="image/png",
                    headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@router.put("/{brand_id}/logo", response_model=BrandOut)
def upload_logo(file: UploadFile, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    try:
        content = file.file.read(MAX_LOGO_BYTES + 1)
    finally:
        file.file.close()
    if len(content) > MAX_LOGO_BYTES:
        raise HTTPException(413, "Choose an image no larger than 2 MB.")
    try:
        image = normalize_logo(content)
    except InvalidLogo as exc:
        raise HTTPException(400, str(exc)) from exc
    brand.logo_data = image
    brand.logo_version = uuid.uuid4().hex
    db.commit()
    db.refresh(brand)
    return brand


@router.delete("/{brand_id}/logo", response_model=BrandOut)
def remove_logo(brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    brand.logo_data = None
    brand.logo_version = None
    db.commit()
    db.refresh(brand)
    return brand


@router.patch("/{brand_id}", response_model=BrandOut)
def update_brand(body: BrandUpdate, brand: Brand = Depends(get_admin_brand), db: Session = Depends(get_db)):
    if body.settings is not None:
        for key in (ANALYST_KEY, OVERRIDES_KEY):
            existing = (brand.settings or {}).get(key)
            if key in body.settings and body.settings[key] != existing:
                raise HTTPException(400, "Manage provider settings under Configurations.")
            if existing is not None:
                body.settings[key] = existing
    if body.website_url is not None:
        domain = db.scalar(select(Domain).where(Domain.brand_id == brand.id, Domain.role == "primary").with_for_update())
        if domain is None:
            _add_domain(DomainIn(url=body.website_url), brand, db)
        else:
            domain.hostname, domain.base_url = _website_address(body.website_url)
            _flush_domain(db)
    for k, v in body.model_dump(exclude_unset=True, exclude={"website_url"}).items():
        setattr(brand, k, v)
    db.commit()
    db.refresh(brand)
    return brand


@router.delete("/{brand_id}", status_code=204)
def delete_brand(brand: Brand = Depends(get_admin_brand), db: Session = Depends(get_db)):
    db.delete(brand)
    db.commit()


# ------------------------------------------------------------------ domains
@router.get("/{brand_id}/domains", response_model=list[DomainOut])
def list_domains(brand: Brand = Depends(get_brand), db: Session = Depends(get_db)):
    return db.scalars(select(Domain).where(Domain.brand_id == brand.id).order_by(Domain.created_at)).all()


@router.post("/{brand_id}/domains", response_model=DomainOut, status_code=201)
def add_domain(body: DomainIn, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    d = _add_domain(body, brand, db)
    db.commit()
    db.refresh(d)
    return d


def _website_address(url: str) -> tuple[str, str]:
    url = url.strip()
    if not url.startswith(("http://", "https://")):
        url = "https://" + url
    try:
        url = validate_url(url)
    except UnsafeURLError as exc:
        raise HTTPException(400, str(exc)) from exc
    parts = urlsplit(url)
    hostname = parts.hostname or ""
    base_url = f"{parts.scheme}://{parts.netloc}{parts.path if parts.path and parts.path != '/' else ''}".rstrip("/") + "/"
    if len(base_url) > 500 or len(hostname) > 255:
        raise HTTPException(400, "Website URL is too long")
    return hostname, base_url


def _flush_domain(db: Session) -> None:
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        constraint = exc.orig.diag.constraint_name
        if constraint == "uq_domains_primary_brand":
            raise HTTPException(409, "This brand already has a website") from exc
        if constraint == "uq_domain_brand_hostname":
            raise HTTPException(409, "Domain already exists for this brand") from exc
        raise


def _add_domain(body: DomainIn, brand: Brand, db: Session) -> Domain:
    hostname, base_url = _website_address(body.url)
    if db.scalar(select(Domain).where(Domain.brand_id == brand.id, Domain.hostname == hostname)):
        raise HTTPException(409, "Domain already exists for this brand")
    for wu in body.watch_urls:
        try:
            validate_url(wu)
        except UnsafeURLError as exc:
            raise HTTPException(400, f"watch url: {exc}") from exc
    if body.competitor_id and not db.scalar(select(Competitor.id).where(
            Competitor.id == body.competitor_id, Competitor.brand_id == brand.id)):
        raise HTTPException(404, "Competitor not found")
    d = Domain(brand_id=brand.id, hostname=hostname, base_url=base_url, role=body.role, competitor_id=body.competitor_id,
               watch_urls=body.watch_urls)
    if body.use_favicon and d.role == "primary" and not brand.logo_version:
        icon = fetch_favicon(base_url)
        if icon:
            db.execute(update(Brand).where(Brand.id == brand.id, Brand.logo_version.is_(None))
                       .values(logo_data=icon, logo_version=uuid.uuid4().hex))
    db.add(d)
    _flush_domain(db)
    if d.role == "primary":
        # First value without any external setup: crawl the site now, and schedule its recurring jobs.
        # One run_id for the three setup jobs so the Jobs page shows them as a single pipeline.
        setup_run = uuid.uuid4()
        setup = {"brand_id": brand.id, "triggered_by": "system", "run_id": setup_run, "run_label": f"Website setup: {hostname}"[:120]}
        get_queue().enqueue(db, task_type="crawl_domain", params={"domain_id": str(d.id)},
                            idempotency_key=f"crawl_domain:{brand.id}:{d.id}", **setup)
        # A brand with no keywords blocks discovery, pricing, rank tracking and half the growth plan, and the
        # website is enough to propose the first list — so it is proposed here rather than waited for. The
        # idempotency key keeps a re-added domain from paying for a second AI read.
        get_queue().enqueue(db, task_type="suggest_keywords", params={},
                            idempotency_key=f"suggest_keywords:{brand.id}:{d.id}", **setup)
        get_queue().enqueue(db, task_type="suggest_competitors", params={},
                            idempotency_key=f"suggest_competitors:{brand.id}:{d.id}", **setup)
        seed_default_schedules(db, brand.id)
    return d


@router.patch("/{brand_id}/domains/{domain_id}", response_model=DomainOut)
def update_domain(body: DomainUpdate, domain: Domain = Depends(get_editable_domain), db: Session = Depends(get_db)):
    data = body.model_dump(exclude_unset=True)
    if body.competitor_id and not db.scalar(select(Competitor.id).where(
            Competitor.id == body.competitor_id, Competitor.brand_id == domain.brand_id)):
        raise HTTPException(404, "Competitor not found")
    for wu in data.get("watch_urls") or []:
        try:
            validate_url(wu)
        except UnsafeURLError as exc:
            raise HTTPException(400, f"watch url: {exc}") from exc
    for k, v in data.items():
        setattr(domain, k, v)
    db.commit()
    db.refresh(domain)
    return domain


@router.delete("/{brand_id}/domains/{domain_id}", status_code=204)
def delete_domain(domain: Domain = Depends(get_editable_domain), db: Session = Depends(get_db)):
    db.delete(domain)
    db.commit()


# ------------------------------------------------------------------ competitors
@router.get("/{brand_id}/competitors", response_model=list[CompetitorOut])
def list_competitors(brand: Brand = Depends(get_brand), db: Session = Depends(get_db)):
    return db.scalars(select(Competitor).where(Competitor.brand_id == brand.id).order_by(Competitor.name)).all()


def _attach_website(db: Session, brand: Brand, competitor: Competitor, website: str) -> None:
    """Register the competitor's site as a competitor domain, unless the brand already tracks that host."""
    try:
        attach_website(db, brand.id, competitor, website)
    except UnsafeURLError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/{brand_id}/competitors", response_model=CompetitorOut, status_code=201)
def add_competitor(body: CompetitorIn, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    c = Competitor(brand_id=brand.id, name=body.name, aliases=body.aliases, notes=body.notes)
    db.add(c)
    db.flush()
    if body.website:
        _attach_website(db, brand, c, body.website)
    db.commit()
    db.refresh(c)
    return c


@router.patch("/{brand_id}/competitors/{competitor_id}", response_model=CompetitorOut)
def update_competitor(competitor_id: uuid.UUID, body: CompetitorUpdate, brand: Brand = Depends(get_editable_brand),
                      db: Session = Depends(get_db)):
    c = db.get(Competitor, competitor_id)
    if c is None or c.brand_id != brand.id:
        raise HTTPException(404, "Competitor not found")
    data = body.model_dump(exclude_unset=True)
    website = data.pop("website", None)
    for field, value in data.items():
        if value is not None:
            setattr(c, field, value)
    if "notes" in data:
        c.notes = data["notes"]      # notes may legitimately be cleared
    if website:
        _attach_website(db, brand, c, website)
    db.commit()
    db.refresh(c)
    return c


@router.delete("/{brand_id}/competitors/{competitor_id}", status_code=204)
def delete_competitor(competitor_id: uuid.UUID, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    c = db.get(Competitor, competitor_id)
    if c is None or c.brand_id != brand.id:
        raise HTTPException(404, "Competitor not found")
    db.delete(c)
    db.commit()


# ------------------------------------------------------------------ keywords
@router.get("/{brand_id}/keywords", response_model=list[KeywordOut])
def list_keywords(brand: Brand = Depends(get_brand), db: Session = Depends(get_db)):
    return db.scalars(select(Keyword).where(Keyword.brand_id == brand.id).order_by(Keyword.importance.desc(), Keyword.text)).all()


@router.post("/{brand_id}/keywords", response_model=list[KeywordOut], status_code=201)
def add_keywords(body: list[KeywordIn], brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    created = []
    for kw in body:
        exists = db.scalar(select(Keyword).where(Keyword.brand_id == brand.id, Keyword.text == kw.text.strip(),
                                                 Keyword.country == kw.country, Keyword.language == kw.language))
        if exists:
            continue
        k = Keyword(brand_id=brand.id, text=kw.text.strip(), language=kw.language, country=kw.country,
                    importance=kw.importance, tags=kw.tags, source="manual")
        db.add(k)
        created.append(k)
    db.commit()
    for k in created:
        db.refresh(k)
    return created


@router.patch("/{brand_id}/keywords/{keyword_id}", response_model=KeywordOut)
def update_keyword(keyword_id: uuid.UUID, body: KeywordUpdate, brand: Brand = Depends(get_editable_brand),
                   db: Session = Depends(get_db)):
    k = db.get(Keyword, keyword_id)
    if k is None or k.brand_id != brand.id:
        raise HTTPException(404, "Keyword not found")
    for field, value in body.model_dump(exclude_unset=True).items():
        if value is not None:
            setattr(k, field, value)
    db.commit()
    db.refresh(k)
    return k


@router.delete("/{brand_id}/keywords/{keyword_id}", status_code=204)
def delete_keyword(keyword_id: uuid.UUID, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    k = db.get(Keyword, keyword_id)
    if k is None or k.brand_id != brand.id:
        raise HTTPException(404, "Keyword not found")
    db.delete(k)
    db.commit()
