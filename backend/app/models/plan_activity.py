from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UUIDPrimaryKeyMixin


class PlanActivity(UUIDPrimaryKeyMixin, Base):
    """An event keeps its original task identity and description even after task deletion."""
    __tablename__ = "plan_activity"
    __table_args__ = (
        Index("ix_plan_activity_brand_time", "brand_id", "occurred_at", "id"),
        Index("ix_plan_activity_item_time", "brand_id", "plan_item_id", "occurred_at", "id"),
        Index("ix_plan_activity_brand_seq", "brand_id", "seq"),
    )

    brand_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("brands.id", ondelete="CASCADE"))
    plan_item_id: Mapped[uuid.UUID]
    plan_item_key: Mapped[str] = mapped_column(String(300))
    seq: Mapped[int | None] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(String(300))
    category: Mapped[str] = mapped_column(String(40))
    source: Mapped[str] = mapped_column(String(60))
    event: Mapped[str] = mapped_column(String(40))
    actor: Mapped[str | None] = mapped_column(Text)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    details: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
