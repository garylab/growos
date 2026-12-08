"""Remember the last test result for each saved credential."""
import sqlalchemy as sa
from alembic import op

revision = "e182bf319da7"
down_revision = "a819d62c0ef4"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "credential_checks",
        sa.Column("account_id", sa.Uuid(), primary_key=True),
        sa.Column("provider_group", sa.String(60), primary_key=True),
        sa.Column("entry", sa.String(60), primary_key=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("ok", sa.Boolean(), nullable=False),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("credential_checks")
