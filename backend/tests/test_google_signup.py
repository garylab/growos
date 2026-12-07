"""Exercise Google onboarding with real PostgreSQL uniqueness and simulated Google responses."""
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.api.router import api_router
from app.api.routes import auth
from app.core.db import get_engine, session_scope
from app.models import Base, GoogleLoginState, User
from app.models.account import INITIAL_ACCOUNT

pytestmark = pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires PostgreSQL")


def test_google_signup_and_return(monkeypatch):
    Base.metadata.create_all(get_engine())
    app = FastAPI()
    app.include_router(api_router)
    client = TestClient(app, follow_redirects=False)
    profile = {"email": f"{uuid4()}@example.com", "email_verified": True, "sub": str(uuid4()), "name": "Taylor"}
    monkeypatch.setattr(auth, "exchange_code", lambda *args: {"access_token": "test"})
    monkeypatch.setattr(auth, "fetch_userinfo", lambda token: profile)

    def new_state():
        state = str(uuid4())
        with session_scope() as db:
            db.add(GoogleLoginState(state=state, expires_at=datetime.now(UTC) + timedelta(minutes=1)))
        return state

    def callback(state):
        return client.get("/api/auth/google/callback", params={"code": "test", "state": state}).headers["location"]

    states = [new_state(), new_state()]
    with ThreadPoolExecutor(max_workers=2) as pool:
        redirects = list(pool.map(callback, states))
    assert callback(states[0]) == "/#gauth_error=expired"
    for location in redirects:
        assert location.startswith("/#gauth=")
        headers = {"X-Auth-Token": location.split("=")[1]}
        account, = client.get("/api/auth/accounts", headers=headers).json()
        assert account["id"] != str(INITIAL_ACCOUNT) and account["is_own"] and account["role"] == "admin"
        assert client.get("/api/brands", headers=headers).json() == []
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(User).where(User.email == profile["email"])) == 1

    profile["sub"] = str(uuid4())
    assert callback(new_state()) == "/#gauth_error=mismatch"
    profile["email"] = f"{uuid4()}@example.com"
    profile["email_verified"] = False
    assert callback(new_state()) == "/#gauth_error=unverified"
    with session_scope() as db:
        assert db.scalar(select(User.id).where(User.email == profile["email"])) is None
        invited = User(email=profile["email"], password_hash="existing")
        db.add(invited)
        db.flush()
        original_id = invited.id
    profile["email_verified"] = True
    linked = callback(new_state())
    assert linked.startswith("/#gauth=")
    with session_scope() as db:
        existing = db.get(User, original_id)
        assert existing.google_sub == profile["sub"] and existing.password_hash == "existing"
        existing.is_active = False
    assert callback(new_state()) == "/#gauth_error=disabled"
