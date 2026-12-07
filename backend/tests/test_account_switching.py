"""A single session can switch accounts without inheriting its personal administrator privileges."""
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.api.router import api_router
from app.core.db import get_engine, session_scope
from app.core.security import hash_token
from app.models import AccountMembership, Base, Brand, BrandMember, ProviderConnection, User, UserSession

pytestmark = pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires test PostgreSQL")


def test_account_selection_memberships_and_connections():
    Base.metadata.create_all(get_engine())
    with session_scope() as db:
        owner, guest = [User(email=f"{uuid4()}@example.com", password_hash="original") for _ in range(2)]
        db.add_all([owner, guest])
        db.flush()
        slug = str(uuid4())
        shared, personal, hidden = [
            Brand(account_id=a, name=n, brand_name=n, slug=s) for a, n, s in [
                (owner.personal_account_id, "Shared", slug), (guest.personal_account_id, "Personal", slug),
                (owner.personal_account_id, "Private", str(uuid4()))]]
        db.add_all([shared, personal, hidden])
        connection = ProviderConnection(account_id=owner.personal_account_id, provider_key="openai",
                                        display_name="Owner key", category="ai", config={})
        db.add(connection)
        owner_token, guest_token = str(uuid4()), str(uuid4())
        for user, token in [(owner, owner_token), (guest, guest_token)]:
            db.add(UserSession(token_hash=hash_token(token), user_id=user.id, expires_at=datetime.now(UTC)+timedelta(days=1)))

    app = FastAPI()
    app.include_router(api_router)
    client = TestClient(app, base_url="http://testserver/api")
    owner_headers = {"X-Auth-Token": owner_token}
    client.headers["X-Auth-Token"] = guest_token
    shared_headers = {"X-Account-ID": str(owner.personal_account_id)}

    assert len(client.get("/auth/accounts").json()) == 1
    assert client.get("/brands", headers=shared_headers).status_code == 403
    result = client.post("/users", headers=owner_headers, json={"email": guest.email, "role": "viewer",
                                                        "brand_ids": [str(shared.id)]})
    assert result.status_code == 201, result.text
    assert client.patch("/account", headers=shared_headers, json={"display_name": "Denied"}).status_code == 403
    options = client.get("/auth/accounts").json()
    assert [(a["is_own"], a["role"]) for a in options] == [(True, "admin"), (False, "member")]
    assert [b["id"] for b in client.get("/brands").json()] == [str(personal.id)]
    assert [b["id"] for b in client.get("/brands", headers=shared_headers).json()] == [str(shared.id)]
    assert client.get(f"/brands/{shared.id}").status_code == 404
    assert client.get("/integrations/connections", headers=shared_headers).status_code == 403
    assert client.get("/integrations/connections").json() == []
    assert client.delete(f"/integrations/connections/{connection.id}").status_code == 404

    assert client.patch(f"/users/{guest.id}", headers=owner_headers, json={"role": "admin"}).status_code == 200
    renamed = {"display_name": "Shared account"}
    assert client.patch("/account", headers=shared_headers, json=renamed).json() == renamed
    assert client.get("/account", headers=owner_headers).json() == renamed
    assert client.get("/account").json() == {"display_name": guest.email}
    assert client.get("/auth/accounts").json()[1]["name"] == "Shared account"
    assert client.get("/auth/me", headers=owner_headers).json()["name"] == owner.name
    assert len(client.get("/brands", headers=shared_headers).json()) == 2
    assert client.get("/integrations/connections", headers=shared_headers).json()[0]["id"] == str(connection.id)
    assert client.get(f"/brands/{personal.id}", headers=shared_headers).status_code == 404
    assert client.delete(f"/users/{guest.id}", headers=owner_headers).status_code == 204
    assert client.get("/brands", headers=shared_headers).status_code == 403
    assert len(client.get("/auth/accounts").json()) == 1
    assert client.get(f"/brands/{personal.id}").status_code == 200
    with session_scope() as db:
        assert db.get(User, guest.id).password_hash == "original"

    other = User(email=f"{uuid4()}@example.com", password_hash="original")
    with session_scope() as db:
        db.add(other)
        db.flush()
        db.add(AccountMembership(account_id=other.personal_account_id, user_id=guest.id, role="admin"))
    assert client.delete(f"/auth/accounts/{guest.personal_account_id}/membership").status_code == 400
    for role in ("viewer", "admin"):
        assert client.post("/users", headers=owner_headers, json={
            "email": guest.email, "role": role, "brand_ids": [str(shared.id)]
        }).status_code == 201
        # Leave a specific account from the switcher, including while a different account is open.
        active_headers = shared_headers if role == "admin" else {"X-Account-ID": str(other.personal_account_id)}
        assert client.delete(f"/auth/accounts/{owner.personal_account_id}/membership", headers=active_headers).status_code == 204
        assert client.get("/brands", headers=shared_headers).status_code == 403
        assert {a["id"] for a in client.get("/auth/accounts").json()} == {
            str(guest.personal_account_id), str(other.personal_account_id)}
        with session_scope() as db:
            assert db.scalar(select(BrandMember).where(BrandMember.user_id == guest.id, BrandMember.brand_id == shared.id)) is None
