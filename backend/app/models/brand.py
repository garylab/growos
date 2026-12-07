from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, LargeBinary, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.account import INITIAL_ACCOUNT
from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin


class Brand(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "brands"
    account_id: Mapped[uuid.UUID] = mapped_column(index=True, default=INITIAL_ACCOUNT)

    __table_args__ = (UniqueConstraint("account_id", "slug", name="uq_brand_account_slug"),)

    name: Mapped[str] = mapped_column(String(200), nullable=False)
    slug: Mapped[str] = mapped_column(String(120), nullable=False)
    brand_name: Mapped[str] = mapped_column(String(200), nullable=False)
    # Keep the small normalized logo in the database; defer its bytes on ordinary brand reads.
    logo_data: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)
    logo_version: Mapped[str | None] = mapped_column(String(32))
    brand_aliases: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    default_language: Mapped[str] = mapped_column(String(10), default="en", nullable=False)
    default_country: Mapped[str] = mapped_column(String(5), default="US", nullable=False)
    settings: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)
    # Submission-target matching: category tags classified from the dataset vocabulary and a cached embedding
    # of the brand profile. `profile_hash` lets us re-embed only when the brand/description/keywords change.
    category_tags: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    profile_embedding: Mapped[list[float] | None] = mapped_column(ARRAY(Float))
    profile_hash: Mapped[str | None] = mapped_column(String(64))
    profile_embedded_at: Mapped['datetime | None'] = mapped_column(DateTime(timezone=True))

    domains: Mapped[list["Domain"]] = relationship(back_populates="brand", cascade="all, delete-orphan")
    competitors: Mapped[list["Competitor"]] = relationship(back_populates="brand", cascade="all, delete-orphan")


class Domain(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A website tracked within a brand. role=primary is the customer's site; competitor sites belong to a Competitor."""
    __tablename__ = "domains"
    __table_args__ = (UniqueConstraint("brand_id", "hostname", name="uq_domain_brand_hostname"),)

    brand_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("brands.id", ondelete="CASCADE"), index=True)
    hostname: Mapped[str] = mapped_column(String(255), nullable=False)
    base_url: Mapped[str] = mapped_column(String(500), nullable=False)
    role: Mapped[str] = mapped_column(String(20), default="primary", nullable=False)  # primary | competitor
    competitor_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("competitors.id", ondelete="CASCADE"))
    gsc_connection_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("provider_connections.id", ondelete="SET NULL"))
    ga4_connection_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("provider_connections.id", ondelete="SET NULL"))
    gsc_property: Mapped[str | None] = mapped_column(String(500))  # e.g. sc-domain:example.com
    ga4_property: Mapped[str | None] = mapped_column(String(100))  # GA4 property id, e.g. 123456789
    # The site exactly as it is verified in Bing Webmaster Tools, e.g. https://example.com/ — Bing matches on the
    # string, so it can be stored. Left unset it is the website itself; see `bing_site()`.
    bing_site_url: Mapped[str | None] = mapped_column(String(500))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    watch_urls: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)  # pages for change detection

    brand: Mapped[Brand] = relationship(back_populates="domains")
    competitor: Mapped["Competitor | None"] = relationship(back_populates="domains")

    def bing_site(self) -> str:
        """Which site to ask Bing about. Bing verifies whole origins and hands them back in the form base_url
        already stores (https://example.com/), so the website is the right default and the stored value is only
        needed where it differs — a site verified on http, on www, or under a path."""
        return self.bing_site_url or self.base_url


class Competitor(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "competitors"

    brand_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("brands.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    aliases: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text)
    # "manual", or how it was found: suggested:ai_citations / suggested:ai:<provider>. Shown in the UI, because a
    # competitor nobody typed deserves to be read with more suspicion than one the user added.
    source: Mapped[str] = mapped_column(String(50), default="manual", nullable=False)

    brand: Mapped[Brand] = relationship(back_populates="competitors")
    # passive_deletes lets Postgres run the ON DELETE CASCADE on domains.competitor_id. Without it SQLAlchemy
    # nulls the FK first, leaving the competitor's sites behind as orphans with role="competitor".
    domains: Mapped[list[Domain]] = relationship(back_populates="competitor", passive_deletes=True)


class Keyword(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Target keywords/topics the business cares about (user-defined, or imported from GSC)."""
    __tablename__ = "keywords"
    __table_args__ = (UniqueConstraint("brand_id", "text", "country", "language", name="uq_keyword"),)

    brand_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("brands.id", ondelete="CASCADE"), index=True)
    text: Mapped[str] = mapped_column(String(300), nullable=False)
    language: Mapped[str] = mapped_column(String(10), default="en", nullable=False)
    country: Mapped[str] = mapped_column(String(5), default="US", nullable=False)
    is_target: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    importance: Mapped[int] = mapped_column(default=3, nullable=False)  # 1..5
    tags: Mapped[list[str]] = mapped_column(ARRAY(String), default=list, nullable=False)
    source: Mapped[str] = mapped_column(String(50), default="manual", nullable=False)
