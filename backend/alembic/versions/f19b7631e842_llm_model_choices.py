"""Account LLM choices on provider connections, independent of endpoint configuration."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "f19b7631e842"
down_revision = "e182bf319da7"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("provider_connections", sa.Column("analysis_model_choice", sa.String(120)))
    op.add_column("provider_connections", sa.Column("visibility_models", JSONB()))


def downgrade():
    op.drop_column("provider_connections", "visibility_models")
    op.drop_column("provider_connections", "analysis_model_choice")
