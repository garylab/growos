import json
import logging
from uuid import UUID
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.adapters.base import ProviderError
from app.api.deps import Principal, get_brand, get_principal
from app.core.db import get_db, get_sessionmaker
from app.intelligence.brand_chat import answer_question, question_events
from app.models import Brand, ChatConversation, ChatExchange
from app.services import chat_history as store
from app.services.providers import ProviderNotConfigured
from app.services.usage import BudgetExceeded

router = APIRouter(prefix="/brands/{brand_id}/chat", tags=["brand chat"])


class HistoryTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=8000)


class ChatQuestion(BaseModel):
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    conversation_id: UUID | None = None
    request_id: UUID | None = None
    history: list[HistoryTurn] = Field(default_factory=list, max_length=10)


@router.get("/conversations")
def list_chats(brand: Brand = Depends(get_brand), principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    has_question = select(ChatExchange.id).where(ChatExchange.conversation_id == ChatConversation.id).exists()
    rows = db.scalars(store.owned(brand.id, principal.id).where(has_question)
                      .order_by(ChatConversation.updated_at.desc(), ChatConversation.id))
    return [store.summary(row) for row in rows]


@router.post("/conversations", status_code=201)
def create_chat(brand: Brand = Depends(get_brand), principal: Principal = Depends(get_principal), db: Session = Depends(get_db)):
    row = store.new_chat(db, brand.id, principal.id)
    db.commit()
    return store.summary(row)


@router.get("/conversations/{conversation_id}")
def read_chat(conversation_id: UUID, brand: Brand = Depends(get_brand), principal: Principal = Depends(get_principal),
              db: Session = Depends(get_db)):
    row = store.conversation(db, brand.id, principal.id, conversation_id)
    turns = db.scalars(select(ChatExchange).where(ChatExchange.conversation_id == row.id)
                       .order_by(ChatExchange.created_at, ChatExchange.id))
    return {**store.summary(row), "exchanges": [{"question": t.question, "answer": t.answer, "sources": t.sources,
            "status": t.status, "request_id": t.request_id} for t in turns]}


@router.delete("/conversations/{conversation_id}", status_code=204)
def delete_chat(conversation_id: UUID, brand: Brand = Depends(get_brand), principal: Principal = Depends(get_principal),
                db: Session = Depends(get_db)):
    row = store.conversation(db, brand.id, principal.id, conversation_id, lock=True)
    db.delete(row)
    db.commit()


def _stream(brand_id, question, history, turn_id, attempt, conversation_id):
    def frame(event):
        return "data: " + json.dumps(event, ensure_ascii=False) + "\n\n"

    complete = False
    error = None
    try:
        yield frame({"type": "start", "conversation_id": str(conversation_id)})
        with get_sessionmaker()() as db:
            brand = db.get(Brand, brand_id)
            if brand is None:
                raise ValueError("Brand unavailable")
            db.info["account_id"] = brand.account_id
            for event in question_events(db, brand, question, history):
                if event["type"] == "done":
                    complete = store.finish_exchange(db, turn_id, attempt, event)
                    if not complete:
                        raise ValueError("Chat removed or superseded")
                    event = {**event, "conversation_id": str(conversation_id)}
                yield frame(event)
    except ProviderNotConfigured:
        error = NO_PROVIDER
    except BudgetExceeded as exc:
        error = str(exc)
    except Exception as exc:
        logging.getLogger(__name__).warning("Brand chat stream failed (%s)", type(exc).__name__)
        error = ANALYST_ERROR
    finally:
        if not complete:
            with get_sessionmaker()() as db:
                store.finish_exchange(db, turn_id, attempt)
    if error:
        yield frame({"type": "error", "message": error})


NO_PROVIDER = "Choose a chat provider and model under Configurations → LLM settings to use brand chat."
ANALYST_ERROR = "The chat model could not complete this answer. Try again or check the chat provider in LLM settings."


@router.post("")
def chat(body: ChatQuestion, request: Request, brand: Brand = Depends(get_brand), principal: Principal = Depends(get_principal),
         db: Session = Depends(get_db)):
    conversation, turn, history = store.begin_exchange(db, brand.id, principal.id, body)
    if turn.status == "complete":
        return {"answer": turn.answer, "sources": turn.sources, "conversation_id": conversation.id}
    turn_id, attempt = turn.id, turn.attempt
    if not body.conversation_id and body.history:
        history = [m.model_dump() for m in body.history]
    if "text/event-stream" in request.headers.get("accept", ""):
        return StreamingResponse(_stream(brand.id, body.question, history, turn_id, attempt, conversation.id),
                                 media_type="text/event-stream",
                                 headers={"Cache-Control": "no-store, no-transform", "Content-Encoding": "identity"})
    complete = False
    try:
        result = answer_question(db, brand, body.question, history)
        complete = store.finish_exchange(db, turn_id, attempt, result)
        if not complete:
            raise HTTPException(409, "Chat removed or superseded.")
        return {**result, "conversation_id": conversation.id}
    except ProviderNotConfigured as exc:
        raise HTTPException(409, NO_PROVIDER) from exc
    except BudgetExceeded as exc:
        raise HTTPException(429, str(exc)) from exc
    except (ProviderError, httpx.HTTPError) as exc:
        raise HTTPException(502, ANALYST_ERROR) from exc
    finally:
        if not complete:
            db.rollback()
            store.finish_exchange(db, turn_id, attempt)
