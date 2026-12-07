"""analytics page views: screenPageViews per landing page

Revision ID: d6e7f8a9b0c1
Revises: c4d5e6f7a8b9
Create Date: 2026-11-12 10:00:00
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "d6e7f8a9b0c1"
down_revision = "c4d5e6f7a8b9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Rows collected before this migration keep 0; they fill in on the next GA4 sync.
    op.add_column("analytics_events", sa.Column("page_views", sa.Integer(), server_default="0", nullable=False))


def downgrade() -> None:
    op.drop_column("analytics_events", "page_views")
