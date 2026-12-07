"""Keep legacy brand analyst choices on the brand before credentials are shared.

Revision ID: 83f21d97ac04
Revises: 71c9d84e2f06
"""
from alembic import op

revision = "83f21d97ac04"
down_revision = "71c9d84e2f06"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        UPDATE brands b
        SET settings = jsonb_build_object('analyst_connection_id', chosen.id::text) || COALESCE(b.settings, '{}'::jsonb)
        FROM (
            SELECT DISTINCT ON (brand_id) brand_id, id
            FROM provider_connections
            WHERE brand_id IS NOT NULL AND is_enabled
              AND provider_key IN ('openai', 'gemini', 'ollama', 'openai_compatible')
              AND config->>'use_for_analysis' = 'true'
            ORDER BY brand_id, created_at, id
        ) chosen
        WHERE b.id = chosen.brand_id
    """)
    op.execute("""
        UPDATE provider_connections SET config = config - 'use_for_analysis'
        WHERE brand_id IS NOT NULL AND config ? 'use_for_analysis'
    """)


def downgrade() -> None:
    # Restore preferences only on connections that still belong to their original brand.
    op.execute("""
        UPDATE provider_connections c
        SET config = COALESCE(c.config, '{}'::jsonb) || '{"use_for_analysis": true}'::jsonb
        FROM brands b
        WHERE c.brand_id = b.id AND b.settings->>'analyst_connection_id' = c.id::text
    """)
