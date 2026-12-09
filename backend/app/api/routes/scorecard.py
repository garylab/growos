from __future__ import annotations

from datetime import date
from typing import Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.deps import get_editable_brand, get_brand
from app.core.db import get_db
from app.intelligence.scorecard import DEFAULT_ECONOMICS, build_scorecard
from app.intelligence.scorecard_changes import scorecard_changes
from app.models import Brand

router = APIRouter(prefix="/brands/{brand_id}/scorecard", tags=["scorecard"])


class EconomicsIn(BaseModel):
    """Inputs the money model needs. Without an average order value no monetary figure is produced."""
    currency: str = "USD"
    average_order_value: float | None = Field(default=None, ge=0)
    assumed_conversion_rate: float | None = Field(default=None, ge=0, le=1)
    revenue_multiple_low: float | None = Field(default=None, ge=0, le=50)
    revenue_multiple_high: float | None = Field(default=None, ge=0, le=50)
    gross_margin: float | None = Field(default=None, ge=0, le=1)


@router.get("")
def scorecard(brand: Brand = Depends(get_brand), db: Session = Depends(get_db)) -> dict[str, Any]:
    return build_scorecard(db, brand)


@router.get("/changes")
def changes(day: date | None = None, brand: Brand = Depends(get_brand), db: Session = Depends(get_db)):
    return scorecard_changes(db, brand.id, day)


@router.put("/economics")
def set_economics(body: EconomicsIn, brand: Brand = Depends(get_editable_brand), db: Session = Depends(get_db)):
    econ = {**DEFAULT_ECONOMICS, **((brand.settings or {}).get("economics") or {}),
            **{k: v for k, v in body.model_dump().items() if v is not None}}
    brand.settings = {**(brand.settings or {}), "economics": econ}
    db.commit()
    return econ
