"""Collapse duplicate provider connections and stop new ones being created.

Nothing stopped "Add" from being clicked twice for the same capability, so a vendor such as SerpApi ended up with
two identical rows per job — both enumerated by the collection tasks, both billed. A connection is identified by
what it is for: the provider plus its settings. Rows that agree on both are the same connection and are merged
here, keeping the one with the most to lose (credentials, then a passing health check, then the oldest).
"""
from alembic import op

revision = "a1b2c3d4e5f7"
down_revision = "d7e8f9a0b1c2"
branch_labels = None
depends_on = None

# duplicate -> survivor, for one (provider_key, config) group
KEEPERS = """
    WITH ranked AS (
        SELECT id, provider_key, config,
               first_value(id) OVER (
                   PARTITION BY provider_key, md5(config::text)
                   ORDER BY (credentials_encrypted IS NOT NULL) DESC,
                            (status = 'healthy') DESC, is_enabled DESC, created_at, id
               ) AS keep_id
        FROM provider_connections
        WHERE brand_id IS NULL
    )
    SELECT id AS dup_id, keep_id FROM ranked WHERE id <> keep_id
"""

REPOINT = [
    ("provider_usage", "connection_id"),
    ("ai_answer_observations", "connection_id"),
    ("oauth_states", "connection_id"),
    ("domains", "gsc_connection_id"),
    ("domains", "ga4_connection_id"),
]


def upgrade():
    for table, column in REPOINT:
        op.execute(f"""
            WITH dups AS ({KEEPERS})
            UPDATE {table} t SET {column} = dups.keep_id FROM dups WHERE t.{column} = dups.dup_id
        """)
    op.execute(f"WITH dups AS ({KEEPERS}) DELETE FROM provider_connections c USING dups WHERE c.id = dups.dup_id")
    # md5 of the normalised JSON rather than the config itself: a btree entry is capped at ~2.7kB and a custom
    # endpoint's config is comfortably larger than that.
    op.execute("""CREATE UNIQUE INDEX uq_provider_connection_identity
                  ON provider_connections (provider_key, md5(config::text)) WHERE brand_id IS NULL""")


def downgrade():
    op.execute("DROP INDEX IF EXISTS uq_provider_connection_identity")
