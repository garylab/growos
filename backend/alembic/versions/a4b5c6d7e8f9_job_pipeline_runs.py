"""Group jobs enqueued by one action into a pipeline run.

Revision ID: a4b5c6d7e8f9
Revises: 83f21d97ac04
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "a4b5c6d7e8f9"
down_revision = "83f21d97ac04"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("collection_jobs", sa.Column("run_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column("collection_jobs", sa.Column("run_label", sa.String(length=120), nullable=True))
    op.create_index("ix_collection_jobs_run_id", "collection_jobs", ["run_id"])
    # Backfill history so existing jobs still read as pipelines: jobs for the same brand, same trigger and
    # within the same minute came from one action.
    op.execute("""
        UPDATE collection_jobs j
        SET run_id = g.run_id, run_label = 'Imported run'
        FROM (
            SELECT date_trunc('minute', created_at) AS bucket, brand_id, triggered_by,
                   (array_agg(id ORDER BY created_at, id))[1] AS run_id
            FROM collection_jobs
            WHERE brand_id IS NOT NULL
            GROUP BY 1, 2, 3
            HAVING count(*) > 1
        ) g
        WHERE j.brand_id = g.brand_id AND j.triggered_by = g.triggered_by
          AND date_trunc('minute', j.created_at) = g.bucket
    """)


def downgrade() -> None:
    op.drop_index("ix_collection_jobs_run_id", table_name="collection_jobs")
    op.drop_column("collection_jobs", "run_label")
    op.drop_column("collection_jobs", "run_id")
