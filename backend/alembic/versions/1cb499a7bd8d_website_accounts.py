"""Store multiple website grants and select a Bing account per site."""
import sqlalchemy as sa
from alembic import op

revision = "1cb499a7bd8d"
down_revision = "c925ce8e4b20"
branch_labels = None
depends_on = None

INDEX = "CREATE UNIQUE INDEX uq_provider_connection_identity ON provider_connections(account_id, provider_key, md5(config::text)) WHERE brand_id IS NULL"
WEBSITES = "('bing_webmaster', 'google_search_console', 'google_analytics_4')"


def upgrade():
    op.add_column("domains", sa.Column("bing_connection_id", sa.Uuid(), sa.ForeignKey("provider_connections.id", ondelete="SET NULL")))
    op.add_column("oauth_states", sa.Column("account_id", sa.Uuid()))
    op.execute("UPDATE oauth_states s SET account_id = c.account_id FROM provider_connections c WHERE s.connection_id = c.id")
    op.alter_column("oauth_states", "account_id", nullable=False)
    op.alter_column("oauth_states", "connection_id", nullable=True)
    op.drop_index("uq_provider_connection_identity", table_name="provider_connections")
    op.execute(INDEX + " AND provider_key NOT IN " + WEBSITES)


def downgrade():
    op.drop_index("uq_provider_connection_identity", table_name="provider_connections")
    # Preserve parallel connections when restoring the previous unique index.
    op.execute("UPDATE provider_connections SET config = config || jsonb_build_object('connection_id', id) "
               "WHERE provider_key IN " + WEBSITES + " AND id IN (SELECT id FROM (SELECT id, row_number() OVER "
               "(PARTITION BY account_id, provider_key, config ORDER BY created_at, id) AS n FROM provider_connections) s WHERE n > 1)")
    op.execute(INDEX)
    op.execute("DELETE FROM oauth_states WHERE connection_id IS NULL")
    op.alter_column("oauth_states", "connection_id", nullable=False)
    op.drop_column("oauth_states", "account_id")
    op.drop_column("domains", "bing_connection_id")
