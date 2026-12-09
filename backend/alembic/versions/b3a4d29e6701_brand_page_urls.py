"""Update saved brand notification links for the brand URL prefix."""
from alembic import op

revision = "b3a4d29e6701"
down_revision = "4f6d2ac893b1"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        UPDATE notifications n SET link = '/brand' || n.link
        FROM brands b WHERE b.id = n.brand_id AND starts_with(n.link, '/' || b.slug || '/')
    """)


def downgrade():
    op.execute("""
        UPDATE notifications n SET link = substr(n.link, 7)
        FROM brands b WHERE b.id = n.brand_id AND starts_with(n.link, '/brand/' || b.slug || '/')
    """)
