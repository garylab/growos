"""The questions to ask AI assistants, taken from the questions people actually ask.

GEO measurement is only as good as its prompt list, and a hand-written list is a list of what the brand thinks it
is asked. Two better sources:

1. **People Also Ask.** One SERP read per target keyword returns the questions Google itself groups around that
   query — real demand, phrased the way people phrase it, which is exactly what gets typed into an assistant.
   They arrive verbatim: a question that has been lowercased and stripped of its question mark is no longer one.
2. **An AI writing buyer-style prompts.** The fallback for a brand with no keyword provider connected, and the
   only way to get the comparison-shaped prompts ("best X for Y", "X vs Z") that PAA rarely supplies.

Both are converted to `PromptDefinition` rows with an intent guessed from the wording, because intent decides how
an answer is read: a comparison prompt that omits the brand is a loss, an informational one is an opportunity.
"""
from __future__ import annotations

import re
import uuid
from typing import Any

from sqlalchemy.orm import Session

from app.intelligence import data as D
from app.models import Domain, Brand
from app.services.content_studio import parse_json, pick_generator
from app.services.keyword_seeds import site_context
from app.services.providers import build_adapter, record_usage, usage_tokens

AI_OPERATION = "prompt_suggest"
# Wording that gives the intent away. Checked in order, so the most specific pattern wins.
INTENT_PATTERNS: list[tuple[str, str]] = [
    (r"\b(vs|versus|compared? (to|with)|alternatives? to|better than)\b", "comparison"),
    (r"\b(best|top \d+|recommend|should i (use|buy|choose)|worth it|which .* (should|to) (use|choose|pick))\b", "commercial"),
    (r"\b(pricing|price|cost|how much|discount|free trial|cheapest|buy|sign up)\b", "transactional"),
    (r"\b(login|log in|sign in|contact|support|download|official site)\b", "navigational"),
]


# Most to least useful for measuring whether assistants recommend the brand.
INTENT_ORDER = ["comparison", "commercial", "transactional", "informational", "navigational"]


def guess_intent(text: str) -> str:
    low = text.lower()
    for pattern, intent in INTENT_PATTERNS:
        if re.search(pattern, low):
            return intent
    return "informational"


def _prompt_row(text: Any, source: str, topic: str | None = None) -> dict[str, Any] | None:
    """A prompt is a question someone would type: long enough to carry intent, short enough to be one."""
    clean = " ".join(str(text or "").split())
    if not (12 <= len(clean) <= 500) or len(clean.split()) < 3:
        return None
    return {"text": clean, "intent": guess_intent(clean), "topic": (topic or None), "source": source}


def paa_prompts(ctx_db: Session, brand: Brand, adapter: Any, seeds: list[str], budget: int,
                known: set[str]) -> tuple[list[dict[str, Any]], int, dict[str, str]]:
    """One SERP read per seed, returning its People Also Ask questions. Spends at most `budget` searches."""
    out: list[dict[str, Any]] = []
    spent, failures = 0, {}
    seen = set(known)
    for seed in seeds:
        if spent >= budget:
            break
        try:
            result = adapter.collect_serp_ideas({"seed": seed})
            spent += int(result.meta.get("searches") or 1)
            questions = adapter.normalize_questions(result)
        except Exception as exc:  # noqa: BLE001 — one dead seed must not lose the others
            failures[seed] = str(exc)[:200]
            continue
        for q in questions:
            row = _prompt_row(q["question"], "people_also_ask", topic=seed)
            if row is None or row["text"].lower().rstrip("?") in seen:
                continue
            seen.add(row["text"].lower().rstrip("?"))
            out.append(row)
    # People Also Ask skews informational ("what to wear to an interview"), and an answer to one of those names
    # nobody — so when the list has to be cut, the comparison and buying questions are the ones worth keeping.
    out.sort(key=lambda r: INTENT_ORDER.index(r["intent"]))
    return out, spent, failures


def _ai_messages(brand: Brand, domains: list[Domain], ctx: dict[str, Any], want: int,
                 known: list[str], competitors: list[str]) -> list[dict[str, str]]:
    system = ("You write the questions a potential customer types into ChatGPT, Gemini or Perplexity when they are "
              "choosing a product in a category. Never mention a brand unless the question is genuinely about it.")
    user = (
        f"Brand: {brand.brand_name}\n"
        f"What the business does: {brand.description or '(not provided)'}\n"
        f"Website: {domains[0].base_url if domains else '(unknown)'}\n"
        f"Market: {brand.default_country} | Language: {brand.default_language}\n"
        + (f"Competitors: {', '.join(competitors)}\n" if competitors else "")
        + ("\nPages on the site (path: title — description):\n" + "\n".join(ctx["titles"]) + "\n" if ctx["titles"] else "")
        + (f"\nHomepage text:\n{ctx['homepage_text']}\n" if ctx["homepage_text"] else "")
        + (f"\nAlready tracked, do NOT repeat: {' | '.join(known[:40])}\n" if known else "")
        + f"\nWrite {want} questions whose answers would decide whether this business gets the customer. Rules:\n"
          "- Write them as a person speaks to an assistant, in the audience's language.\n"
          "- Mostly category-level: 'best …', '… for …', 'X vs Y', 'how do I …'. Not the brand's own name.\n"
          "- Each must be answerable by recommending products, so the answer can be checked for who it names.\n"
          "- intent is one of: informational, commercial, comparison, transactional, navigational.\n"
          'Return ONLY valid JSON: {"prompts": [{"prompt": "...", "intent": "...", "topic": "2-4 word theme"}]}')
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def ai_prompts(db: Session, brand: Brand, domains: list[Domain], want: int, known: list[str],
               job_id: uuid.UUID | None = None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Ask the configured AI provider for buyer-style prompts. Raises ProviderNotConfigured / ProviderError."""
    conn = pick_generator(db, brand.id)
    adapter = build_adapter(conn)
    ctx = site_context(db, domains)
    if not ctx["titles"] and not ctx["homepage_text"]:
        return [], {"provider": conn.provider_key, "skipped": "could not read the website"}
    competitors = [c.name for c in D.competitors(db, brand.id)][:8]
    turn = adapter.chat(_ai_messages(brand, domains, ctx, want, known, competitors))  # type: ignore[attr-defined]
    payload = parse_json(turn.text or "")
    tin, tout = usage_tokens(turn.usage)
    model = adapter.config.get("analysis_model") or adapter.config.get("model")
    record_usage(db, brand_id=brand.id, provider_key=conn.provider_key, operation=AI_OPERATION,
                 connection_id=conn.id, job_id=job_id, units=tin + tout, unit_type="tokens",
                 tokens_in=tin, tokens_out=tout, details={"model": model})
    out: list[dict[str, Any]] = []
    for item in (payload.get("prompts") or []):
        if isinstance(item, str):
            item = {"prompt": item}
        if not isinstance(item, dict):
            continue
        row = _prompt_row(item.get("prompt"), f"ai:{conn.provider_key}", topic=item.get("topic"))
        if row is None:
            continue
        # Explicit wording wins over the model's own label: asked for an intent alongside a prompt it just wrote,
        # a model will happily file "What are the best online whiteboard tools?" as informational. The label is
        # used only where the wording carries no signal either way.
        stated = str(item.get("intent") or "").strip().lower()
        if row["intent"] == "informational" and stated in INTENT_ORDER:
            row["intent"] = stated
        out.append(row)
    return out, {"provider": conn.provider_key, "model": model, "tokens": tin + tout,
                 "read": "page titles" if ctx["titles"] else f"homepage ({ctx['fetched']})",
                 "unparsed": bool(payload.get("_unparsed"))}


def merge(groups: list[list[dict[str, Any]]], known: set[str], limit: int) -> list[dict[str, Any]]:
    """One row per question, earlier sources winning. Matched case- and question-mark-insensitively."""
    seen = {k.lower().rstrip("?") for k in known}
    out: list[dict[str, Any]] = []
    for group in groups:
        for row in group:
            key = row["text"].lower().rstrip("?")
            if key in seen:
                continue
            seen.add(key)
            out.append(row)
            if len(out) >= limit:
                return out
    return out
