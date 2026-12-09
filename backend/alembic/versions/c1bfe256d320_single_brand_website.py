"""Allow at most one primary website per brand."""
from alembic import op
import sqlalchemy as sa

revision = "c1bfe256d320"
down_revision = "b3a4d29e6701"
branch_labels = None
depends_on = None


def upgrade():
    op.create_index("uq_domains_primary_brand", "domains", ["brand_id"], unique=True,
                    postgresql_where=sa.text("role = 'primary'"))


def downgrade():
    op.drop_index("uq_domains_primary_brand", table_name="domains")
