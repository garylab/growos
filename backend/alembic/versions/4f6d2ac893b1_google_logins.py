"""Link the two Google website services by their provider-issued login identity."""
import json

from alembic import op
import sqlalchemy as sa

from app.core.secrets import decrypt_credentials

revision = "4f6d2ac893b1"
down_revision = "1cb499a7bd8d"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("provider_connections", sa.Column("google_grant_id", sa.Uuid(),
                  sa.ForeignKey("provider_connections.id", ondelete="CASCADE"), unique=True))
    db = op.get_bind()
    rows = db.execute(sa.text("SELECT id, account_id, provider_key, config, credentials_encrypted FROM provider_connections "
                              "WHERE provider_key IN ('google_search_console', 'google_analytics_4') ORDER BY created_at, id"))
    groups = {}
    for row in rows.mappings():
        creds = decrypt_credentials(row["credentials_encrypted"])
        oauth = row["config"].get("auth_mode") == "oauth"
        key = creds.get("service_account_json") or {}
        if isinstance(key, str):
            try:
                key = json.loads(key)
            except ValueError:
                key = {}
        subject = creds.get("google_subject") if oauth else (key.get("client_id") or key.get("client_email")) if isinstance(key, dict) else None
        if subject:
            groups.setdefault((row["account_id"], oauth, subject), {}).setdefault(row["provider_key"], []).append(row["id"])
    for group in groups.values():
        parents = group.get("google_search_console", [])
        children = group.get("google_analytics_4", [])
        if len(parents) == len(children) == 1:
            db.execute(sa.text("UPDATE provider_connections SET google_grant_id=:parent WHERE id=:child"),
                       {"parent": parents[0], "child": children[0]})


def downgrade():
    op.execute("UPDATE provider_connections child SET credentials_encrypted=parent.credentials_encrypted "
               "FROM provider_connections parent WHERE child.google_grant_id=parent.id AND child.credentials_encrypted IS NULL")
    op.drop_column("provider_connections", "google_grant_id")
