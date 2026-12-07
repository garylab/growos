import uuid
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert

from app.models import ChatConversation, ChatExchange


def owned(brand_id, user_id):
    return select(ChatConversation).where(ChatConversation.brand_id == brand_id, ChatConversation.user_id == user_id)


def conversation(db, brand_id, user_id, conversation_id, *, lock=False):
    query = owned(brand_id, user_id).where(ChatConversation.id == conversation_id)
    row = db.scalar(query.with_for_update() if lock else query)
    if row is None:
        raise HTTPException(404, "Chat not found")
    return row


def summary(row):
    return {"id": row.id, "title": row.title, "updated_at": row.updated_at}


def new_chat(db, brand_id, user_id):
    row = ChatConversation(brand_id=brand_id, user_id=user_id)
    db.add(row)
    db.flush()
    return row


def begin_exchange(db, brand_id, user_id, body):
    if body.conversation_id:
        row = conversation(db, brand_id, user_id, body.conversation_id, lock=True)
    elif body.request_id:
        # A retry can arrive before the browser receives the first stream event with the chat id.
        chat_id = uuid.uuid5(uuid.NAMESPACE_URL, f"growos/chat/{brand_id}/{user_id}/{body.request_id}")
        db.execute(insert(ChatConversation).values(id=chat_id, brand_id=brand_id, user_id=user_id)
                   .on_conflict_do_nothing(index_elements=[ChatConversation.id]))
        row = conversation(db, brand_id, user_id, chat_id, lock=True)
    else:
        row = new_chat(db, brand_id, user_id)
    query = select(ChatExchange).where(ChatExchange.conversation_id == row.id)
    turn = db.scalar(query.where(ChatExchange.request_id == body.request_id)) if body.request_id else None
    if turn and turn.question != body.question:
        raise HTTPException(409, "This request already belongs to a different question.")
    if turn and turn.status == "complete":
        return row, turn, []
    now = datetime.now(UTC)
    latest = db.scalar(query.order_by(ChatExchange.created_at.desc(), ChatExchange.id.desc()).limit(1))
    if latest and latest.status == "pending":
        if latest.started_at > now - timedelta(minutes=20):
            raise HTTPException(409, "A reply is already in progress in this chat.")
        latest.status = "failed"
    if turn and turn is not latest:
        raise HTTPException(409, "This chat has newer messages. Reopen it from History.")
    if turn:
        turn.status, turn.started_at, turn.attempt = "pending", now, turn.attempt + 1
    else:
        turn = ChatExchange(conversation_id=row.id, request_id=body.request_id or uuid.uuid4(), question=body.question,
                            started_at=now, created_at=now)
        db.add(turn)
    if latest is None:
        row.title = " ".join(body.question.split())[:100]
    row.updated_at = now
    prior = db.scalars(query.where(ChatExchange.status == "complete")
                       .order_by(ChatExchange.created_at.desc(), ChatExchange.id.desc()).limit(5)).all()
    history = [message for old in reversed(prior) for message in (
        {"role": "user", "content": old.question}, {"role": "assistant", "content": old.answer[:8000]})]
    db.commit()
    return row, turn, history


def finish_exchange(db, turn_id, attempt, result=None):
    values = {"status": "failed"} if result is None else {
        "status": "complete", "answer": result["answer"], "sources": result["sources"]}
    stored = db.execute(update(ChatExchange).where(ChatExchange.id == turn_id, ChatExchange.attempt == attempt,
                        ChatExchange.status == "pending").values(**values)).rowcount
    db.commit()
    return bool(stored)
