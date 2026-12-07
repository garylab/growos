"""Make common provider credentials available to every brand."""
from alembic import op

revision = "c6d7e8f9a0b1"
down_revision = "b5c6d7e8f9a0"
branch_labels = None
depends_on = None

# A legacy Google grant can be tied to a particular site's verified properties.
# Feed and custom endpoint definitions can likewise contain brand-specific data.
SCOPE_CHECK = "brand_id IS NULL OR provider_key IN ('google_search_console', 'google_analytics_4', 'rss', 'custom_source')"


def upgrade() -> None:
    # Keep only the original assignment for rollback. Secrets stay encrypted in place.
    op.execute("""
        CREATE TABLE migrated_provider_scopes (
            connection_id uuid PRIMARY KEY REFERENCES provider_connections(id) ON DELETE CASCADE,
            brand_id uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE
        )
    """)
    op.execute(f"""
        INSERT INTO migrated_provider_scopes (connection_id, brand_id)
        SELECT id, brand_id FROM provider_connections WHERE NOT ({SCOPE_CHECK})
    """)
    op.execute("""
        UPDATE provider_connections SET brand_id = NULL
        WHERE id IN (SELECT connection_id FROM migrated_provider_scopes)
    """)
    op.create_check_constraint("ck_common_provider_account_scope", "provider_connections", SCOPE_CHECK)


def downgrade() -> None:
    op.drop_constraint("ck_common_provider_account_scope", "provider_connections", type_="check")
    op.execute("""
        UPDATE provider_connections c SET brand_id = old.brand_id
        FROM migrated_provider_scopes old WHERE c.id = old.connection_id
    """)
    op.drop_table("migrated_provider_scopes")
