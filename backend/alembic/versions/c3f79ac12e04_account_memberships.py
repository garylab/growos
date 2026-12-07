"""Give each login a personal account and preserve the existing installation together."""
from alembic import op

revision = "c3f79ac12e04"
down_revision = "b2c3d4e5f607"
branch_labels = None
depends_on = None

INITIAL = "'00000000-0000-0000-0000-000000000001'::uuid"


def upgrade():
    op.execute("ALTER TABLE users ADD personal_account_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE")
    op.execute(f"""UPDATE users SET personal_account_id = {INITIAL} WHERE id = (
        SELECT id FROM users ORDER BY (role = 'admin') DESC, is_active DESC, created_at, id LIMIT 1)""")
    op.execute("""CREATE TABLE account_memberships (
        account_id uuid REFERENCES users(personal_account_id), user_id uuid REFERENCES users(id) ON DELETE CASCADE,
        role varchar(20) NOT NULL, is_active boolean NOT NULL DEFAULT true, PRIMARY KEY(account_id, user_id))""")
    op.execute(f"""INSERT INTO account_memberships SELECT {INITIAL}, id, role, is_active
        FROM users WHERE personal_account_id != {INITIAL}""")
    for table in ("brands", "provider_connections"):
        op.execute(f"ALTER TABLE {table} ADD account_id uuid NOT NULL DEFAULT {INITIAL}")
        op.create_index(f"ix_{table}_account_id", table, ["account_id"])
    op.execute("ALTER TABLE brands DROP CONSTRAINT brands_slug_key, ADD CONSTRAINT uq_brand_account_slug UNIQUE(account_id,slug)")
    op.execute("DROP INDEX uq_provider_connection_identity")
    op.execute("CREATE UNIQUE INDEX uq_provider_connection_identity ON provider_connections(account_id,provider_key,md5(config::text)) WHERE brand_id IS NULL")


def downgrade():
    # A single-account schema cannot safely represent resources or grants from multiple accounts.
    op.execute(f"""DO $$ BEGIN IF EXISTS (SELECT 1 FROM brands WHERE account_id <> {INITIAL}
        UNION ALL SELECT 1 FROM provider_connections WHERE account_id <> {INITIAL}
        UNION ALL SELECT 1 FROM account_memberships WHERE account_id <> {INITIAL})
        THEN RAISE EXCEPTION 'Multiple accounts are in use'; END IF; END $$""")
    op.execute("DROP INDEX uq_provider_connection_identity")
    op.execute("CREATE UNIQUE INDEX uq_provider_connection_identity ON provider_connections(provider_key,md5(config::text)) WHERE brand_id IS NULL")
    op.execute("ALTER TABLE brands DROP CONSTRAINT uq_brand_account_slug, ADD CONSTRAINT brands_slug_key UNIQUE(slug)")
    for table in ("brands", "provider_connections"):
        op.drop_column(table, "account_id")
    op.drop_table("account_memberships")
    op.drop_column("users", "personal_account_id")
