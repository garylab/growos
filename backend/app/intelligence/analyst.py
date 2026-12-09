"""Central AI analysis service: one model, tool calling, no multi-agent framework.

The analyst can only see normalized data through tools, and anything it finds is written into the user's Growth Plan
with evidence that references real records.
"""
from __future__ import annotations

import uuid
from collections.abc import Callable
from typing import Any

from sqlalchemy.orm import Session

from app.adapters.ai.common import ChatTurn
from app.intelligence.tools import TOOL_SPECS, ToolRunner
from app.models import Brand, ProviderConnection
from app.services.providers import ProviderNotConfigured, build_adapter, is_preferred_analyst, list_connections_for, record_usage, usage_tokens

ANALYST_PROVIDERS = ("openai", "claude", "gemini", "openai_compatible", "openrouter", "ollama")

SYSTEM_PROMPT = """You are the growth analyst inside GrowOS, a customer-acquisition intelligence platform.
Your job: find concrete, evidence-backed things the brand "{brand}" ({description}) should do, and add them to the
user's Growth Plan.

How your output reaches the user — read this twice:
The prose you write is NOT shown to anyone. The ONLY thing the user ever sees is the items you create by calling
add_plan_item. A finding you describe in text but do not add to the plan is lost. So: for every finding worth acting
on, call add_plan_item. Describing findings in a final message instead of calling the tool means you did nothing.

Rules you must follow:
1. Call get_plan first, then get_growth_strategy and the other get_* tools you need. Never assume data that the tools did not return.
2. If an integration has no data (e.g. "not connected"), say so; do not invent metrics.
3. Only add an item when you can cite specific record ids returned by the get_* tools.
4. Do not repeat anything already on the checklist. The rule engine covers the obvious findings, so look for the
   cross-module insight it would miss (e.g. a query with real Search Console demand where AI answers recommend a competitor).
5. Impact 0-100, confidence 0-1, effort 1-5. Put the numbers from the evidence into "why".
6. Add between one and five items. Quality over quantity — but at least one, unless the data genuinely shows nothing.
Think at two levels: the next strategic growth initiative and the individual fixes that enable it. Do not limit
analysis to audit defects. Assess a blog/topic hub, an expert-reviewed Q&A library, and sitemap/internal-link
coverage. Choose the most useful next investment for this brand; do not recommend publishing volume for its own sake.
Use get_growth_strategy to inspect existing page samples, search demand, target topics and brand context.
For a high-level initiative, pass section="strategy", phased steps, success_criteria and measurement (baseline,
metrics and review timeframe). Ground example topics in returned records, and check existing pages before recommending
new ones. Treat sparse data as a proposed pilot with validation steps; declared brand context is not proof of demand,
a missing blog, a missing sitemap or likely uplift. Brand or keyword evidence alone must use confidence <= 0.5.
Use initiative="content_hub", "qa_library" or "discovery" to personalize the matching open baseline item in place.
This deliberate enrichment is allowed by the no-duplicates rule. Respect done/skipped initiatives and do not create
another item for the same intent. Other strategic programs may omit initiative if the plan does not already cover them.
For Q&A: useful direct answers, original examples, accurate sources, reviewer/date and accessible text matter. Neither
FAQ schema, an "AI-friendly" format nor a sitemap guarantees ranking, indexing or AI citations. Do not promise them.
Connect strategic programs to existing weekly publishing and measurement routines instead of adding duplicate chores.
Only after the add_plan_item calls have returned, reply with one short paragraph naming what you added."""


def pick_analyst_connection(db: Session, brand_id: uuid.UUID) -> ProviderConnection:
    """Use the selected account analyst, falling back to the first enabled analyst."""
    conns = [c for c in list_connections_for(db, None, "ai") if c.provider_key in ANALYST_PROVIDERS]
    if not conns:
        raise ProviderNotConfigured("No AI provider suitable for analysis is configured (OpenAI, Claude, Gemini, OpenRouter or OpenAI-compatible).")
    preferred = [c for c in conns if is_preferred_analyst(c)]
    return (preferred or conns)[0]


def run_analysis(db: Session, brand: Brand, *, focus: str | None = None, max_turns: int = 12,
                 job_id: uuid.UUID | None = None, on_progress: Callable[[int, str], None] | None = None) -> dict[str, Any]:
    conn = pick_analyst_connection(db, brand.id)
    adapter = build_adapter(conn)
    runner = ToolRunner(db, brand)
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": SYSTEM_PROMPT.format(brand=brand.brand_name, description=brand.description or "no description")},
        {"role": "user", "content": focus or "Analyze all available data and add the most valuable actions you can support with evidence to the plan."},
    ]
    transcript: list[dict[str, Any]] = []
    total_in = total_out = 0
    final_text = None
    for turn in range(max_turns):
        if on_progress:
            on_progress(int(90 * turn / max_turns), f"Analyst turn {turn + 1}")
        result: ChatTurn = adapter.chat(messages, tools=TOOL_SPECS)  # type: ignore[attr-defined]
        tin, tout = usage_tokens(result.usage)
        total_in, total_out = total_in + tin, total_out + tout
        messages.append(result.raw_message if conn.provider_key in {"gemini", "openai"} else {"role": "assistant", "content": result.text,
                                                                                   **({"tool_calls": result.raw_message.get("tool_calls")} if result.raw_message.get("tool_calls") else {})})
        if not result.tool_calls:
            final_text = result.text
            transcript.append({"turn": turn, "assistant": result.text})
            break
        for call in result.tool_calls:
            output = runner.run(call.name, call.arguments)
            transcript.append({"turn": turn, "tool": call.name, "arguments": call.arguments, "result_preview": output[:500]})
            messages.append(adapter.tool_result_message(call, output))  # type: ignore[attr-defined]
    record_usage(db, brand_id=brand.id, provider_key=conn.provider_key, operation="ai_analysis", connection_id=conn.id,
                 job_id=job_id, units=total_in + total_out, unit_type="tokens", tokens_in=total_in, tokens_out=total_out,
                 details={"model": adapter.config.get("analysis_model") or adapter.config.get("model")})
    db.commit()
    return {"provider": conn.provider_key, "model": adapter.config.get("analysis_model") or adapter.config.get("model"),
            "summary": final_text, "plan_items_created": runner.created, "turns": len(transcript),
            "tokens": {"in": total_in, "out": total_out}, "transcript": transcript}
