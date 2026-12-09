"""Exercise the drawer's account settings and worker together, with no outbound calls."""
import os
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.adapters.ai.common import AIAnswer
from app.api.routes.llm_settings import ModelChoice, ModelChoices, llm_settings, save_llm_settings
from app.core import account_scope
from app.core.db import get_engine
from app.intelligence.analyst import pick_analyst_connection
from app.intelligence.brand_chat import chat_connection_and_adapter
from app.models import AIAnswerObservation, Brand, PromptDefinition, ProviderConnection
from app.services.providers import build_adapter
from app.tasks import geo


@pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires migrated PostgreSQL")
def test_model_choices_round_trip_and_execute_only_selected_models(monkeypatch):
    with get_engine().connect() as sql:
        transaction = sql.begin()
        try:
            with Session(sql, join_transaction_mode="create_savepoint", expire_on_commit=False) as db:
                account = db.info["account_id"] = uuid.uuid4()
                brand = Brand(account_id=account, name="Test", brand_name="Test", slug=uuid.uuid4().hex)
                conn = ProviderConnection(account_id=account, category="ai", provider_key="openai",
                                          display_name="OpenAI", config={"model": "legacy", "use_for_analysis": True})
                chat_conn = ProviderConnection(account_id=account, category="ai", provider_key="gemini",
                                               display_name="Gemini", config={}, visibility_models=[])
                db.add_all([brand, conn, chat_conn])
                db.flush()
                db.add(PromptDefinition(brand_id=brand.id, text="Example", samples_per_run=1))
                db.commit()
                original = llm_settings(db)
                assert original["analyst"]["source"] == str(conn.id)
                assert original["visibility"] == [{"source": str(conn.id), "model": "legacy"}]
                assert original["chat"] is None
                assert chat_connection_and_adapter(db, brand)[0].id == conn.id
                choices = ModelChoices(
                    chat=ModelChoice(source=str(chat_conn.id), model="chat-only"),
                    analyst=ModelChoice(source=str(conn.id), model="analysis"),
                    visibility=[ModelChoice(source=str(conn.id), model=m) for m in ("first", "second")])
                save_llm_settings(choices, db)
                db.expire_all()
                saved = llm_settings(db)
                assert saved["chat"] == choices.chat.model_dump()
                selected, chat_adapter = chat_connection_and_adapter(db, brand)
                assert selected.id == chat_conn.id and chat_adapter.config["analysis_model"] == "chat-only"
                assert saved["analyst"] == choices.analyst.model_dump()
                assert saved["visibility"] == [c.model_dump() for c in choices.visibility]
                assert build_adapter(pick_analyst_connection(db, brand.id)).config["analysis_model"] == "analysis"
                adapter = MagicMock()
                adapter.collect.side_effect = lambda req: SimpleNamespace(raw=req)
                adapter.normalize.side_effect = lambda res: AIAnswer("Answer", res.raw["model"], None, False, "none", [], {}, 1)
                monkeypatch.setattr(geo, "build_adapter", lambda c: adapter)
                ctx = MagicMock(db=db, brand_id=brand.id, params={"concurrency": 1})
                ctx.job.id = ctx.save_artifact.return_value.id = None
                assert geo.run_ai_visibility(ctx)["samples_saved"] == 2
                assert set(db.scalars(select(AIAnswerObservation.model).where(
                    AIAnswerObservation.brand_id == brand.id))) == {"first", "second"}
                save_llm_settings(ModelChoices(analyst=choices.analyst, visibility=[]), db)
                with pytest.raises(geo.ProviderNotConfigured):
                    geo.run_ai_visibility(ctx)
                assert llm_settings(db)["chat"] == choices.chat.model_dump()  # Older clients omit this field.
                save_llm_settings(ModelChoices(analyst=choices.analyst, chat=None, visibility=[]), db)
                selected, chat_adapter = chat_connection_and_adapter(db, brand)
                assert selected.id == conn.id and chat_adapter.config["analysis_model"] == "analysis"
                db.info["account_id"] = uuid.uuid4()
                assert llm_settings(db)["analyst"] is None
                with pytest.raises(HTTPException) as exc:
                    save_llm_settings(choices, db)
                assert exc.value.status_code == 409
        finally:
            transaction.rollback()


@pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires migrated PostgreSQL")
def test_model_catalog_cache_refresh_and_provider_grouping(monkeypatch):
    from app.api.routes import llm_settings as routes
    from app.api.routes.integrations import credential_lists
    with get_engine().connect() as sql:
        transaction = sql.begin()
        try:
            with Session(sql, join_transaction_mode="create_savepoint") as db:
                account = db.info["account_id"] = uuid.uuid4()
                conn = ProviderConnection(account_id=account, category="ai", provider_key="openai",
                                          display_name="OpenAI", config={})
                db.add(conn)
                db.commit()
                source = str(conn.id)
                fetch = MagicMock(side_effect=[[], ["first"], ["second"], ValueError("invalid catalog")])
                monkeypatch.setattr(routes, "list_models", fetch)
                assert routes.model_catalog(source, False, db) == []
                assert routes.model_catalog(source, False, db) == ["first"]
                db.expire_all()
                assert routes.model_catalog(source, False, db) == ["first"]
                assert routes.model_catalog(source, True, db) == ["second"]
                with pytest.raises(HTTPException, match="Could not load models"):
                    routes.model_catalog(source, True, db)
                assert routes.model_catalog(source, False, db) == ["second"]
                assert fetch.call_count == 4
                groups = {row["id"]: row for row in credential_lists(db)}
                assert set(groups["Ahrefs"]["provider_keys"]) == {"ahrefs_backlinks", "ahrefs_keywords"}
                assert groups["OpenAI"]["connection_ids"] == [source]
                assert "gemini" not in groups["Google"]["provider_keys"]
                db.info["account_id"] = uuid.uuid4()
                with pytest.raises(HTTPException, match="unavailable"):
                    routes.model_catalog(source, False, db)
        finally:
            transaction.rollback()


@pytest.mark.skipif(os.environ.get("RUN_DB_TESTS") != "1", reason="requires migrated PostgreSQL")
def test_drawer_save_rolls_back_all_changes_on_failure():
    from app.api.routes.integrations import ConfigurationChange, save_configurations

    with get_engine().connect() as sql:
        transaction = sql.begin()
        try:
            with Session(sql, join_transaction_mode="create_savepoint") as db:
                db.info["account_id"] = uuid.uuid4()
                changes = [ConfigurationChange(provider_key="rss", config={"feeds": "https://example.org/feed"}),
                           ConfigurationChange(provider_key="hackernews", config={"limit": 5})]
                with pytest.raises(HTTPException):
                    save_configurations([changes[0], ConfigurationChange(provider_key="unknown", config={})], db)
                assert not db.scalars(select(ProviderConnection)).all()
                save_configurations(changes, db)
                assert {row.provider_key for row in db.scalars(select(ProviderConnection))} == {"rss", "hackernews"}
        finally:
            transaction.rollback()
