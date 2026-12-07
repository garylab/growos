"""competitor source: how a competitor was found

Revision ID: e8f9a0b1c2d3
Revises: d6e7f8a9b0c1
Create Date: 2026-11-12 12:00:00
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "e8f9a0b1c2d3"
down_revision = "d6e7f8a9b0c1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Everything that exists today was typed in by hand, which is exactly what "manual" means.
    op.add_column("competitors", sa.Column("source", sa.String(length=50), server_default="manual", nullable=False))


def downgrade() -> None:
    op.drop_column("competitors", "source")
