"""Store the account display name independently of the owner's profile."""
import sqlalchemy as sa
from alembic import op

revision = "d7a4ec968bc1"
down_revision = "c3f79ac12e04"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("account_display_name", sa.String(200)))
    op.execute("UPDATE users SET account_display_name = name WHERE name IS NOT NULL")


def downgrade():
    op.drop_column("users", "account_display_name")
