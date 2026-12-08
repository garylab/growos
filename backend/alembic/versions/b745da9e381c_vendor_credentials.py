"""Store encrypted vendor credentials per account."""
import sqlalchemy as sa
from alembic import op
from collections import defaultdict

from app.core.secrets import decrypt_credentials, encrypt_credentials

revision = "b745da9e381c"
down_revision = "d7a4ec968bc1"
branch_labels = None
depends_on = None


def upgrade():
    table = op.create_table("vendor_credentials",
                    sa.Column("account_id", sa.Uuid(), primary_key=True),
                    sa.Column("vendor", sa.String(60), primary_key=True),
                    sa.Column("encrypted", sa.Text(), nullable=False))

    # Keep existing connections intact. Promote a key only when the account's saved values agree.
    slots = {}
    for vendor, providers, fields in [
        ("SerpApi", ("serpapi_serp", "serpapi_ai", "serpapi_extract", "serpapi_bing", "serpapi_youtube", "serpapi_tiktok"), {"api_key": "api_key"}),
        ("Apify", ("apify_semrush_backlinks", "apify_linkedin_posts"), {"apify_token": "apify_token"}),
        ("Ahrefs", ("ahrefs_backlinks", "ahrefs_keywords"), {"api_token": "api_token"}),
        ("Semrush", ("semrush_backlinks", "semrush_keywords"), {"api_key": "api_key"}),
        ("DataForSEO", ("dataforseo_backlinks", "dataforseo_labs"), {"login": "login", "password": "password"}),
        ("Google", ("crux", "pagespeed_insights"), {"api_key": "api_key"}),
        ("Google", ("gemini",), {"api_key": "gemini_api_key"}),
    ]:
        slots.update({key: (vendor, fields) for key in providers})
    db = op.get_bind()
    grouped = defaultdict(lambda: defaultdict(set))
    for account, key, blob in db.execute(sa.text(
        "SELECT account_id, provider_key, credentials_encrypted FROM provider_connections WHERE credentials_encrypted IS NOT NULL"
    )):
        if key in slots:
            vendor, fields = slots[key]
            values = decrypt_credentials(blob)
            for field, slot in fields.items():
                if values.get(field):
                    grouped[account, vendor][slot].add(values[field])
    for (account, vendor), fields in grouped.items():
        if all(len(values) == 1 for values in fields.values()):
            stored = {slot: next(iter(values)) for slot, values in fields.items()}
            db.execute(table.insert().values(account_id=account, vendor=vendor, encrypted=encrypt_credentials(stored)))


def downgrade():
    op.drop_table("vendor_credentials")
