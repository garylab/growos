from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.api.deps import Principal, get_principal
from app.core.db import get_db
from app.models import Notification

router = APIRouter(prefix="/notifications", tags=["notifications"])


def _out(n: Notification) -> dict:
    return {"id": str(n.id), "brand_id": str(n.brand_id) if n.brand_id else None, "kind": n.kind,
            "severity": n.severity, "title": n.title, "body": n.body, "link": n.link, "data": n.data,
            "created_at": n.created_at, "read_at": n.read_at}


@router.get("")
def list_notifications(unread_only: bool = False, limit: int = Query(50, ge=0, le=200), offset: int = Query(0, ge=0),
                       db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    if principal.user is None:
        return {"unread": 0, "total": 0, "items": []}
    owner = Notification.user_id == principal.id
    total, unread = db.execute(select(func.count(), func.count().filter(Notification.read_at.is_(None)))
                               .select_from(Notification).where(owner)).one()
    stmt = select(Notification).where(owner)
    if unread_only:
        stmt = stmt.where(Notification.read_at.is_(None))
    stmt = stmt.order_by(Notification.created_at.desc(), Notification.id.desc()).offset(offset).limit(limit)
    items = db.scalars(stmt).all() if limit else []
    return {"unread": unread, "total": unread if unread_only else total, "items": [_out(n) for n in items]}


@router.post("/{notification_id}/read")
def mark_read(notification_id: uuid.UUID, db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    n = db.get(Notification, notification_id)
    if n is None or n.user_id != principal.id:
        raise HTTPException(404, "Notification not found")
    n.read_at = n.read_at or datetime.now(UTC)
    db.commit()
    return _out(n)


@router.post("/read-all")
def mark_all_read(db: Session = Depends(get_db), principal: Principal = Depends(get_principal)):
    if principal.user is None:
        return {"updated": 0}
    res = db.execute(update(Notification).where(Notification.user_id == principal.id, Notification.read_at.is_(None))
                     .values(read_at=datetime.now(UTC)))
    db.commit()
    return {"updated": res.rowcount or 0}
