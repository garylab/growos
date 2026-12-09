"""Store the optional brand chat model independently of the analyst."""
from alembic import op
import sqlalchemy as sa

revision = "a934cf7210be"
down_revision = "f19b7631e842"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("provider_connections", sa.Column("chat_model_choice", sa.String(120)))


def downgrade():
    op.drop_column("provider_connections", "chat_model_choice")
