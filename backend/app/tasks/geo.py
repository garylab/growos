"""AI visibility sampling: run prompts against the selected AI models and configured search surfaces with repeated samples.

Each sample is stored as an AIAnswerObservation (never overwritten) with full provenance: provider, model,
model version reported by the API, locale, request configuration, grounding, citations and latency.
"""
from __future__ import annotations

import hashlib
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from sqlalchemy import func, select

from app.adapters.ai.common import AIAnswer
from app.adapters.base import ProviderError
from app.models import AIAnswerMention, AIAnswerObservation, Competitor, Domain, Brand, PromptDefinition
from app.services.providers import (ProviderNotConfigured, build_adapter, connection_features,
                                     list_connections_for, record_usage, usage_tokens)
from app.services.text_analysis import extract_mentions
from app.tasks.context import TaskContext
from app.services.usage import BudgetExceeded, check_budget
from app.tasks.registry import task

# A scraped consumer surface and a model API can answer for the same assistant, and they are not equally good
# evidence: nobody's customers call the Gemini API, they open Gemini. So when both are connected, the surface wins
# and the model API is not sampled — one observation per assistant, measured the way a customer meets it. The model
# API keeps its other job: the analyst and the content generator need tool calling, which no surface provides.
# Naming the provider in `provider_keys`, or passing `include_superseded`, samples both anyway.
SUPERSEDED_BY_SURFACE = {"google_gemini": "gemini"}


def prefer_surfaces(connections: list[Any], keep_all: bool = False) -> tuple[list[Any], list[str]]:
    """Drop model-API connections whose assistant is already being sampled through its real surface."""
    if keep_all:
        return connections, []
    surfaces = {str((c.config or {}).get("surface") or "") for c in connections if c.provider_key == "serpapi_ai"}
    superseded = {model for surface, model in SUPERSEDED_BY_SURFACE.items() if surface in surfaces}
    kept = [c for c in connections if c.provider_key not in superseded or getattr(c, "visibility_models", None)]
    return kept, sorted({c.provider_key for c in connections if c not in kept})


def can_sample(conn: Any) -> bool:
    """Whether a connection can answer a prompt for us.

    A declared capability rather than a hardcoded list, because the `ai` category now holds two different kinds of
    provider: model APIs (OpenAI, Gemini, …) and scraped consumer surfaces (Google AI Overview, AI Mode, Bing
    Copilot) via SerpApi. Both produce an answer and a citation list, which is all sampling needs. The analyst and
    the content generator keep their own allowlists — they need tool calling, which is a different contract.
    """
    return "answer_sampling" in connection_features(conn)


@task("run_ai_visibility", "Run GEO AI visibility prompts against configured AI providers (repeated samples)")
def run_ai_visibility(ctx: TaskContext) -> dict[str, Any]:
    brand = ctx.db.get(Brand, ctx.brand_id)
    if brand is None:
        raise ValueError("Brand not found")
    prompt_ids = [uuid.UUID(p) for p in ctx.params.get("prompt_ids", [])]
    stmt = select(PromptDefinition).where(PromptDefinition.brand_id == brand.id, PromptDefinition.is_active.is_(True))
    if prompt_ids:
        stmt = stmt.where(PromptDefinition.id.in_(prompt_ids))
    prompts = ctx.db.scalars(stmt).all()
    if not prompts:
        raise ValueError("No active prompts to run. Add prompts under GEO AI Visibility.")
    check_budget(ctx.db, brand)

    wanted = set(ctx.params.get("provider_keys") or [])
    connections = [c for c in list_connections_for(ctx.db, brand.id, "ai")
                   if can_sample(c) and c.visibility_models != [] and (not wanted or c.provider_key in wanted)]
    if not connections:
        raise ProviderNotConfigured("Select a visibility model under Configurations → LLM settings or configure an AI search surface.")
    connections, superseded = prefer_surfaces(connections, keep_all=bool(wanted) or bool(ctx.params.get("include_superseded")))
    if superseded:
        ctx.log(f"Not sampling {', '.join(superseded)}: the same assistant is being measured through its SerpApi "
                f"surface, which is what a customer actually sees. Pass include_superseded to sample both.")

    competitors = ctx.db.scalars(select(Competitor).where(Competitor.brand_id == brand.id)).all()
    comp_lookup = {c.name: c.id for c in competitors}
    own_domains = {d.hostname.lower().removeprefix("www.") for d in
                   ctx.db.scalars(select(Domain).where(Domain.brand_id == brand.id, Domain.role == "primary")).all()}
    run_id = uuid.uuid4()
    samples_override = ctx.params.get("samples")

    work: list[tuple[PromptDefinition, Any, str | None, int]] = []
    adapters = {c.id: build_adapter(c) for c in connections}
    for p in prompts:
        n = int(samples_override or p.samples_per_run or 1)
        for c in connections:
            for model in c.visibility_models if c.visibility_models is not None else [None]:
                for i in range(n):
                    work.append((p, c, model, i))
    ctx.log(f"Sampling {len(prompts)} prompt(s) across {len(connections)} connection(s): {len(work)} calls")

    def call(item: tuple[PromptDefinition, Any, str | None, int]) -> tuple[Any, AIAnswer | None, Any, str | None]:
        p, c, model, i = item
        adapter = adapters[c.id]
        try:
            res = adapter.collect({"prompt": p.text, "language": p.language, "country": p.country, "samples": 1, **({"model": model} if model else {})})
            return item, adapter.normalize(res), res, None
        except (ProviderError, Exception) as exc:  # noqa: BLE001
            return item, None, None, str(exc)[:1000]

    done = 0
    errors = 0
    saved = 0
    with ThreadPoolExecutor(max_workers=int(ctx.params.get("concurrency", 4))) as pool:
        for (p, c, model, i), answer, res, err in pool.map(call, work):
            done += 1
            ctx.progress(int(95 * done / len(work)), f"{c.provider_key}: {p.text[:60]} (sample {i + 1})")
            obs = AIAnswerObservation(brand_id=brand.id, prompt_id=p.id, job_id=ctx.job.id, run_id=run_id,
                                      sample_index=i, provider_key=c.provider_key, connection_id=c.id,
                                      model=answer.model if answer else (model or c.config.get("model") or "unknown"),
                                      model_version=answer.model_version if answer else None,
                                      language=p.language, country=p.country)
            if err or answer is None:
                errors += 1
                obs.error = err
                obs.request_config = {}
                ctx.db.add(obs)
                ctx.db.commit()
                continue
            artifact = ctx.save_artifact(c.provider_key, "ai_answer", answer.raw, meta={"prompt_id": str(p.id), "sample": i})
            obs.artifact_id = artifact.id
            obs.request_config = answer.request_config
            obs.grounded = answer.grounded
            obs.grounding_type = answer.grounding_type
            obs.answer_text = answer.text
            obs.citations = [{"url": ci.url, "domain": ci.domain, "title": ci.title} for ci in answer.citations]
            obs.own_domain_cited = any(ci.domain in own_domains for ci in answer.citations)
            obs.usage = answer.usage
            obs.latency_ms = answer.latency_ms
            obs.answer_hash = hashlib.sha256(answer.text.encode()).hexdigest()
            mentions = extract_mentions(answer.text, (brand.brand_name, brand.brand_aliases or []),
                                        [(co.name, co.aliases or []) for co in competitors])
            brand_hit = next((m for m in mentions if m.entity_type == "brand"), None)
            obs.brand_mentioned = brand_hit is not None
            obs.brand_position = brand_hit.position if brand_hit else None
            obs.sentiment = brand_hit.sentiment if brand_hit else None
            ctx.db.add(obs)
            ctx.db.flush()
            for m in mentions:
                ctx.db.add(AIAnswerMention(observation_id=obs.id, brand_id=brand.id, entity_type=m.entity_type,
                                           entity_name=m.entity_name, competitor_id=comp_lookup.get(m.entity_name),
                                           position=m.position, list_rank=m.list_rank, mention_count=m.mention_count,
                                           sentiment=m.sentiment, context_snippet=m.context_snippet))
            tin, tout = usage_tokens(answer.usage)
            # Model APIs bill tokens; a scraped surface bills whole searches and reports no tokens at all. Recording
            # tokens for the latter would log every AI Overview run as costing nothing.
            searches = int(answer.usage.get("searches") or 0) if not (tin or tout) else 0
            record_usage(ctx.db, brand_id=brand.id, provider_key=c.provider_key, operation="ai_visibility_sample",
                         connection_id=c.id, job_id=ctx.job.id,
                         units=searches if searches else tin + tout,
                         unit_type="requests" if searches else "tokens",
                         tokens_in=tin, tokens_out=tout, details={"model": answer.model})
            saved += 1
            ctx.db.commit()
    # An AI surface that shows no answer for a prompt is a measurement, not a failure: "Google ran no AI Overview
    # here" is exactly what a GEO report needs to say. It is counted separately so it cannot be read as an error.
    empty = ctx.db.scalar(select(func.count()).select_from(AIAnswerObservation)
                          .where(AIAnswerObservation.run_id == run_id, AIAnswerObservation.error.is_(None),
                                 func.coalesce(AIAnswerObservation.answer_text, "") == "")) or 0
    return {"run_id": str(run_id), "prompts": len(prompts), "providers": [c.provider_key for c in connections],
            "superseded_by_surface": superseded or None,
            "samples_saved": saved, "no_answer_shown": int(empty), "errors": errors}
