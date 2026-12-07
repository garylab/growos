"""Widen the search query columns: engines report queries far longer than a phrase.

Revision ID: b5c6d7e8f9a0
Revises: a4b5c6d7e8f9
"""
import sqlalchemy as sa
from alembic import op

revision = "b5c6d7e8f9a0"
down_revision = "a4b5c6d7e8f9"
branch_labels = None
depends_on = None

TABLES = ("search_observations", "bing_search_observations")


def upgrade() -> None:
    for table in TABLES:
        op.alter_column(table, "query", type_=sa.String(length=2000), existing_nullable=False)


def downgrade() -> None:
    # Rows written since the upgrade can be too long for the old width, so trim before narrowing.
    for table in TABLES:
        op.execute(f"UPDATE {table} SET query = left(query, 500) WHERE length(query) > 500")
        op.alter_column(table, "query", type_=sa.String(length=500), existing_nullable=False)
