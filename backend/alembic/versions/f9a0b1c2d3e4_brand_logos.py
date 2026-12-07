"""Store uploaded brand logos.

Revision ID: f9a0b1c2d3e4
Revises: e8f9a0b1c2d3
"""
from alembic import op
import sqlalchemy as sa

revision = "f9a0b1c2d3e4"
down_revision = "e8f9a0b1c2d3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("projects", sa.Column("logo_data", sa.LargeBinary(), nullable=True))
    op.add_column("projects", sa.Column("logo_version", sa.String(32), nullable=True))


def downgrade() -> None:
    op.drop_column("projects", "logo_version")
    op.drop_column("projects", "logo_data")
