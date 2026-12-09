"""Re-encrypt connection and vendor credentials in the post-quantum format."""
import json

import sqlalchemy as sa
from alembic import op

from app.core.secrets import _fernet, decrypt_credentials, encrypt_credentials

revision = "c925ce8e4b20"
down_revision = "3a1e245f97c0"
branch_labels = None
depends_on = None


def _convert(encode):
    db = op.get_bind()
    for name, field, keys in [
        ("provider_connections", "credentials_encrypted", ("id",)),
        ("vendor_credentials", "encrypted", ("account_id", "vendor")),
    ]:
        table = sa.table(name, *(sa.column(key) for key in keys), sa.column(field))
        column = table.c[field]
        # Keep concurrent writes out until both tables and the revision commit.
        db.execute(sa.text(f"LOCK TABLE {name} IN SHARE ROW EXCLUSIVE MODE"))
        for row in db.execute(sa.select(table).where(column.is_not(None))).mappings():
            values = decrypt_credentials(row[field])
            blob = encode(values)
            if decrypt_credentials(blob) != values:
                raise ValueError("Credential migration failed round-trip verification")
            db.execute(table.update().where(*(table.c[key] == row[key] for key in keys)).values({field: blob}))


def upgrade():
    _convert(encrypt_credentials)


def downgrade():
    _convert(lambda values: _fernet().encrypt(json.dumps(values).encode()).decode())
