"""Share every grant and retain each website's reporting connection."""
import sqlalchemy as sa
from alembic import op

revision = "d7e8f9a0b1c2"
down_revision = "c6d7e8f9a0b1"
branch_labels = None
depends_on = None

LEGACY_CHECK = "brand_id IS NULL OR provider_key IN ('google_search_console', 'google_analytics_4', 'rss', 'custom_source')"


def upgrade():
    for prefix, provider in (("gsc", "google_search_console"), ("ga4", "google_analytics_4")):
        column = f"{prefix}_connection_id"
        op.add_column("domains", sa.Column(column, sa.Uuid(), sa.ForeignKey("provider_connections.id", ondelete="SET NULL")))
        op.execute(f"""
            UPDATE domains d SET {column} = (
                SELECT c.id FROM provider_connections c
                WHERE c.provider_key = '{provider}' AND c.is_enabled
                  AND (c.brand_id IS NULL OR c.brand_id = d.brand_id)
                ORDER BY (c.brand_id IS NULL), c.created_at, c.id LIMIT 1
            ) WHERE d.{prefix}_property IS NOT NULL
        """)
    op.execute("""INSERT INTO migrated_provider_scopes (connection_id, brand_id)
                  SELECT id, brand_id FROM provider_connections WHERE brand_id IS NOT NULL""")
    op.execute("UPDATE provider_connections SET brand_id = NULL WHERE brand_id IS NOT NULL")
    op.drop_constraint("ck_common_provider_account_scope", "provider_connections", type_="check")
    op.create_check_constraint("ck_provider_account_scope", "provider_connections", "brand_id IS NULL")


def downgrade():
    op.drop_constraint("ck_provider_account_scope", "provider_connections", type_="check")
    op.execute("""UPDATE provider_connections c SET brand_id = m.brand_id FROM migrated_provider_scopes m
                   WHERE c.id = m.connection_id AND c.provider_key IN ('google_search_console','google_analytics_4','rss','custom_source')""")
    op.execute("""DELETE FROM migrated_provider_scopes m USING provider_connections c
                  WHERE c.id = m.connection_id AND c.brand_id IS NOT NULL""")
    op.create_check_constraint("ck_common_provider_account_scope", "provider_connections", LEGACY_CHECK)
    for prefix in ("gsc", "ga4"):
        op.drop_column("domains", f"{prefix}_connection_id")
