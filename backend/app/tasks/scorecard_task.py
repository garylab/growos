from __future__ import annotations

from typing import Any

from app.intelligence.scorecard import build_scorecard
from app.models import Brand
from app.tasks.context import TaskContext
from app.tasks.registry import task


@task("snapshot_scorecard", "Record today's brand scorecard so the trend lines keep filling")
def snapshot_scorecard(ctx: TaskContext) -> dict[str, Any]:
    brand = ctx.db.get(Brand, ctx.brand_id)
    if brand is None:
        raise ValueError("Brand not found")
    card = build_scorecard(ctx.db, brand)  # build_scorecard records the daily snapshot as a side effect
    return {"overall": card["overall"]["score"], "indices": {i["key"]: i["score"] for i in card["indices"]}}
