"""Keep dated Growth Plan activity and component evidence for score changes."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "b381d9ae5427"
down_revision = "ab71b0f236e4"
branch_labels = None
depends_on = None


# The old application retained some timestamped entries in JSON arrays, and direct
# status changes stored a last_done_at without a completion entry. Copy only work
# with a recorded date; updated_at can also describe an unrelated edit or rebuild.
_LEGACY_EVENTS = """
    WITH entries AS (
        SELECT p.id, h AS data, h->>'event' AS event
        FROM plan_items p, LATERAL jsonb_array_elements(
            CASE jsonb_typeof(p.history) WHEN 'array' THEN p.history ELSE '[]'::jsonb END
        ) h
        WHERE h->>'event' IS NOT NULL
        UNION ALL
        SELECT p.id, c, 'completed'
        FROM plan_items p, LATERAL jsonb_array_elements(
            CASE jsonb_typeof(p.completions) WHEN 'array' THEN p.completions ELSE '[]'::jsonb END
        ) c
    ), dated AS MATERIALIZED (
        SELECT id, data, event, CASE WHEN data->>'at' ~ '^\\d{4}-\\d{2}-\\d{2}T'
              AND pg_input_is_valid(data->>'at', 'timestamptz')
            THEN (data->>'at')::timestamptz END AS at
        FROM entries
    ), recorded AS (
        SELECT * FROM dated WHERE at IS NOT NULL
        UNION ALL
        SELECT p.id, '{}'::jsonb, 'completed', p.last_done_at FROM plan_items p
        WHERE p.last_done_at IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM dated d WHERE d.id=p.id AND d.event='completed' AND d.at=p.last_done_at
        )
        UNION ALL
        SELECT p.id, '{}'::jsonb, 'created', p.created_at FROM plan_items p
        WHERE NOT EXISTS (SELECT 1 FROM dated d WHERE d.id=p.id AND d.event='created' AND d.at IS NOT NULL)
    )
"""


def upgrade():
    # Past snapshots store no per-component evidence or final capture timestamp.
    op.add_column("scorecard_snapshots", sa.Column("components", postgresql.JSONB(), nullable=True))
    op.add_column("scorecard_snapshots", sa.Column("captured_at", sa.DateTime(timezone=True), nullable=True))
    op.create_table(
        "plan_outcome_archive",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("brand_id", sa.Uuid(), sa.ForeignKey("brands.id", ondelete="CASCADE"), nullable=False),
        sa.Column("plan_item_id", sa.Uuid(), nullable=False),
        sa.Column("metric_key", sa.String(80), nullable=False),
        sa.Column("source", sa.String(60), nullable=False),
        sa.Column("measured_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("baseline_period", postgresql.JSONB(), nullable=False),
        sa.Column("comparison_period", postgresql.JSONB(), nullable=False),
        sa.Column("baseline_value", sa.Float()),
        sa.Column("current_value", sa.Float()),
        sa.Column("details", postgresql.JSONB(), nullable=False),
    )
    op.create_index("ix_plan_outcome_archive_brand_time", "plan_outcome_archive", ["brand_id", "measured_at"])
    op.create_table(
        "plan_activity",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("brand_id", sa.Uuid(), sa.ForeignKey("brands.id", ondelete="CASCADE"), nullable=False),
        # The task identity and label survive deletion of a manual task.
        sa.Column("plan_item_id", sa.Uuid(), nullable=False),
        sa.Column("plan_item_key", sa.String(300), nullable=False),
        sa.Column("seq", sa.Integer()),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("category", sa.String(40), nullable=False),
        sa.Column("source", sa.String(60), nullable=False),
        sa.Column("event", sa.String(40), nullable=False),
        sa.Column("actor", sa.Text()),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("details", postgresql.JSONB(), nullable=False),
    )
    op.create_index("ix_plan_activity_brand_time", "plan_activity", ["brand_id", "occurred_at", "id"])
    op.create_index("ix_plan_activity_item_time", "plan_activity", ["brand_id", "plan_item_id", "occurred_at", "id"])
    op.create_index("ix_plan_activity_brand_seq", "plan_activity", ["brand_id", "seq"])
    op.execute(_LEGACY_EVENTS + """
        INSERT INTO plan_activity
            (id, brand_id, plan_item_id, plan_item_key, seq, title, category, source, event, actor, occurred_at, details)
        SELECT gen_random_uuid(), p.brand_id, p.id, p.key, p.seq, p.title, p.category, p.source,
            CASE WHEN r.event='auto_resolved' AND r.data->>'verified' IS DISTINCT FROM 'true'
                THEN 'legacy_resolution' ELSE r.event END,
            nullif(r.data->>'actor',''), r.at,
            (r.data - 'at' - 'actor' - 'event') || jsonb_build_object('legacy', true, 'cadence', p.cadence)
        FROM recorded r JOIN plan_items p ON p.id=r.id
        WHERE r.event IN ('auto_resolved', 'completed', 'created', 'rescored', 'tracking_started')
    """)


def downgrade():
    op.drop_table("plan_outcome_archive")
    op.drop_table("plan_activity")
    op.drop_column("scorecard_snapshots", "captured_at")
    op.drop_column("scorecard_snapshots", "components")
