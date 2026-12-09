"""Chat persistence, replay and ownership exercised against PostgreSQL."""
import json
import os
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.api.deps import Principal, get_principal
from app.api.routes import chat
from app.core.db import get_engine, session_scope
from app.models import Base, Brand, ChatExchange, User

pytestmark = pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires test PostgreSQL")


def test_save_resume_retry_delete_and_isolate(monkeypatch):
    Base.metadata.create_all(get_engine())
    with session_scope() as db:
        users = [User(email=f"{uuid4()}@example.test", password_hash="test", role="admin") for _ in range(2)]
        brands = [Brand(name="test", slug=str(uuid4()), brand_name="test") for _ in range(2)]
        db.add_all(users + brands)
        db.flush()
        owner, other = users
        brand, other_brand = brands
    user = owner
    app = FastAPI()
    app.include_router(chat.router)
    app.dependency_overrides[get_principal] = lambda: Principal(user=user)
    calls = []
    def events(db, brand, question, history, page_context):
        calls.append(history)
        yield {"type": "done", "answer": "Saved answer", "sources": [{"label": "Plan", "path": "/plan"}]}
    monkeypatch.setattr(chat, "question_events", events)
    with TestClient(app) as client:
        base = f"/brands/{brand.id}/chat"
        client.post(base + "/conversations").raise_for_status()  # Legacy empty draft
        assert client.get(base + "/conversations").json() == []
        assert client.post(base, json={"question": "   "}).status_code == 422
        body = {"question": "What first?", "request_id": str(uuid4())}
        response = client.post(base, json=body, headers={"Accept": "text/event-stream"})
        done = json.loads(response.text.splitlines()[-2][6:])
        assert done["type"] == "done"
        cid = done["conversation_id"]
        url = base + "/conversations/" + cid
        assert client.post(base, json=body).json()["answer"] == "Saved answer"
        body["conversation_id"] = cid
        assert len(calls) == 1
        assert client.get(base + "/conversations").json()[0]["title"] == body["question"]
        turns = client.get(url).json()["exchanges"]
        assert len(turns) == 1 and turns[0]["sources"][0]["path"] == "/plan"
        followup = dict(body, question="Why?", request_id=str(uuid4()), history=[{"role": "user", "content": "Fabricated"}])
        client.post(base, json=followup, headers={"Accept": "text/event-stream"})
        assert calls[-1] == [{"role": "user", "content": body["question"]}, {"role": "assistant", "content": "Saved answer"}]
        user = other
        assert client.get(base + "/conversations").json() == []
        assert all(r.status_code == 404 for r in (client.get(url), client.delete(url), client.post(base, json=body)))
        user = owner
        assert client.get(url.replace(str(brand.id), str(other_brand.id))).status_code == 404
        assert client.delete(url).status_code == 204
        assert client.get(url).status_code == 404
        from uuid import UUID
        with session_scope() as db:
            assert db.scalar(select(func.count()).select_from(ChatExchange).where(ChatExchange.conversation_id == UUID(cid))) == 0
