"""Cache model lists for each account and provider credential."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "3a1e245f97c0"
down_revision = "a934cf7210be"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("llm_model_catalogs",
                    sa.Column("account_id", sa.Uuid(), primary_key=True),
                    sa.Column("fingerprint", sa.String(64), primary_key=True),
                    sa.Column("models", JSONB(), nullable=False))


def downgrade():
    op.drop_table("llm_model_catalogs")
