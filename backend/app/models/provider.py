from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import CheckConstraint, DateTime, Float, ForeignKey, Index, Integer, String, Text, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.account import INITIAL_ACCOUNT
from app.models.base import Base, TimestampMixin, UUIDPrimaryKeyMixin


class ProviderConnection(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A configured external provider (API keys are encrypted at rest)."""
    __tablename__ = "provider_connections"
    account_id: Mapped[uuid.UUID] = mapped_column(index=True, default=INITIAL_ACCOUNT)
    # A connection is the provider plus what it was set up to do; two rows agreeing on both are one connection
    # added twice, which every collection task would then run (and pay for) twice. md5 because a custom endpoint's
    # config is larger than a btree entry allows.
    __table_args__ = (
        CheckConstraint("brand_id IS NULL", name="ck_provider_account_scope"),
        Index("uq_provider_connection_identity", "account_id", "provider_key", text("md5(config::text)"),
              unique=True, postgresql_where=text("brand_id IS NULL AND provider_key NOT IN ('google_analytics_4', 'google_search_console', 'bing_webmaster')")),
    )

    google_grant_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("provider_connections.id", ondelete="CASCADE"), unique=True)
    brand_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("brands.id", ondelete="CASCADE"), index=True)
    provider_key: Mapped[str] = mapped_column(String(60), nullable=False, index=True)   # e.g. openai, gemini, gsc
    category: Mapped[str] = mapped_column(String(40), nullable=False)                   # ai, search_performance, ...
    display_name: Mapped[str] = mapped_column(String(200), nullable=False)
    # NULL preserves the connection's original model and automatic sampling behavior.
    chat_model_choice: Mapped[str | None] = mapped_column(String(120))
    analysis_model_choice: Mapped[str | None] = mapped_column(String(120))
    visibility_models: Mapped[list[str] | None] = mapped_column(JSONB(none_as_null=True))
    property_options: Mapped[list[dict[str, str]] | None] = mapped_column(JSONB(none_as_null=True), deferred=True)
    credentials_encrypted: Mapped[str | None] = mapped_column(Text)
    config: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)  # non-secret settings
    status: Mapped[str] = mapped_column(String(30), default="unverified", nullable=False)  # unverified|healthy|error|disabled
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(Text)
    is_enabled: Mapped[bool] = mapped_column(default=True, nullable=False)


class ProviderUsage(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "provider_usage"

    brand_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("brands.id", ondelete="CASCADE"), index=True)
    connection_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("provider_connections.id", ondelete="SET NULL"))
    provider_key: Mapped[str] = mapped_column(String(60), nullable=False, index=True)
    operation: Mapped[str] = mapped_column(String(80), nullable=False)
    units: Mapped[float] = mapped_column(Float, default=0, nullable=False)
    unit_type: Mapped[str] = mapped_column(String(30), default="requests", nullable=False)  # requests|tokens|urls
    details: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, nullable=False)
    job_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("collection_jobs.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    tokens_in: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    tokens_out: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class VendorCredentials(Base):
    __tablename__ = "vendor_credentials"
    account_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    vendor: Mapped[str] = mapped_column(String(60), primary_key=True)
    encrypted: Mapped[str] = mapped_column(Text, nullable=False)


class CredentialCheck(Base):
    __tablename__ = "credential_checks"
    account_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    provider_group: Mapped[str] = mapped_column(String(60), primary_key=True)
    entry: Mapped[str] = mapped_column(String(60), primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String(64))
    ok: Mapped[bool]
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ModelCatalog(Base):
    __tablename__ = "llm_model_catalogs"
    account_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String(64), primary_key=True)
    models: Mapped[list[str]] = mapped_column(JSONB)
