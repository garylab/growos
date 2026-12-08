"""Cache discovered Google properties on their connection."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "a819d62c0ef4"
down_revision = "b745da9e381c"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("provider_connections", sa.Column("property_options", JSONB()))


def downgrade():
    op.drop_column("provider_connections", "property_options")
