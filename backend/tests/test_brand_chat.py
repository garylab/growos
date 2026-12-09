import json
from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.adapters.ai.common import ChatTurn, ToolCall
from app.api.deps import get_brand, get_principal
from app.api.routes import chat
from app.core.db import get_db
from app.intelligence import brand_chat
from app.schemas.chat import ChatPageContext


def test_month_comparison_is_scoped_and_counts_only_dates_with_records():
    brand = SimpleNamespace(id=UUID(int=1))
    other = UUID(int=2)
    engine = create_engine("sqlite://")
    with engine.begin() as c:
        c.exec_driver_sql("CREATE TABLE domains (id TEXT, brand_id TEXT, role TEXT, is_active BOOLEAN, hostname TEXT)")
        c.exec_driver_sql("CREATE TABLE analytics_events (brand_id TEXT, domain_id TEXT, date DATE, source TEXT, medium TEXT, landing_page TEXT, sessions INTEGER)")
        for n, brand_id in enumerate((brand.id, other)):
            c.exec_driver_sql("INSERT INTO domains VALUES (?, ?, 'primary', TRUE, 'example.com')", (str(n), brand_id.hex))
            for day, sessions in (("2025-12-31", 30), ("2026-01-01", 12), ("2026-01-31", 3), ("2026-02-01", 99)):
                c.exec_driver_sql("INSERT INTO analytics_events VALUES (?, ?, ?, 'google', 'organic', '/', ?)",
                                  (brand_id.hex, str(n), day, sessions))
    with Session(engine) as db:
        result = brand_chat.monthly_traffic(db, brand, "2026-01")
        assert result["previous"]["start"] == date(2025, 12, 1)
        assert result["previous"]["sessions"] == 30
        assert result["current"] == {"start": date(2026, 1, 1), "end": date(2026, 1, 31), "calendar_days": 31,
                                     "days_with_records": 2, "sessions": 15}
        assert result["source_changes"][0]["change"] == result["landing_page_changes"][0]["change"] == -15
        missing = brand_chat.monthly_traffic(db, brand, "2026-04")
        assert missing["current"]["sessions"] is None
        assert missing["current"]["days_with_records"] == 0


def test_chat_uses_read_reports_and_tracks_each_model_turn(monkeypatch):
    db = MagicMock()
    brand = SimpleNamespace(id=uuid4(), brand_name="A")
    adapter = MagicMock()
    adapter.chat.side_effect = [
        ChatTurn(None, [ToolCall("1", "add_plan_item", {}), ToolCall("2", "get_plan", {})],
                 {"prompt_tokens": 10}, {"role": "assistant"}),
        ChatTurn("Start with item 7.", [], {}, {"role": "assistant"}),
    ]
    conn = SimpleNamespace(id=uuid4(), provider_key="openai")
    monkeypatch.setattr(brand_chat, "chat_connection_and_adapter", lambda *_: (conn, adapter))
    monkeypatch.setattr(brand_chat, "check_budget", MagicMock())
    monkeypatch.setattr(brand_chat.ChatReports, "tool_get_plan", lambda self: {"open_items": [{"number": 7}]})
    write = MagicMock()
    monkeypatch.setattr(brand_chat.ChatReports, "tool_add_plan_item", write)
    result = brand_chat.answer_question(db, brand, "What first?", [{"role": "user", "content": "Earlier"}])
    write.assert_not_called()
    assert result == {"answer": "Start with item 7.", "sources": [{"label": "Growth Plan", "path": "/plan"}]}
    assert db.add.call_count == 2
    assert "add_plan_item" not in [s["name"] for s in adapter.chat.call_args.kwargs["tools"]]
    assert "Earlier" in [m.get("content") for m in adapter.chat.call_args.args[0]]
    assert "open_items" in adapter.tool_result_message.call_args.args[1]


def test_chat_rejects_non_members_before_contacting_analyst(monkeypatch):
    app = FastAPI()
    app.include_router(chat.router)
    db = MagicMock()
    db.scalar.return_value = None
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_principal] = lambda: SimpleNamespace(is_admin=False, id=uuid4())
    answer = MagicMock()
    monkeypatch.setattr(chat, "answer_question", answer)
    with TestClient(app) as client:
        response = client.post(f"/brands/{uuid4()}/chat", json={"question": "Show traffic"})
    assert response.status_code == 403
    answer.assert_not_called()


@pytest.mark.parametrize(("question", "tool_name", "stream", "with_markdown"), [
    ("Explain the active row.", "get_current_page", True, True),
    ("Where am I?", "get_current_page", False, False),
    ("What should I work on first?", "get_plan", False, True),
])
def test_chat_route_uses_current_page_only_when_consulted(monkeypatch, question, tool_name, stream, with_markdown):
    db = MagicMock()
    brand = SimpleNamespace(id=uuid4(), slug="demo", brand_name="Demo", account_id=uuid4())
    db.get.return_value = brand
    convo = SimpleNamespace(id=uuid4())
    turn = SimpleNamespace(id=uuid4(), status="pending", attempt=1)
    context = {"url": "/brand/demo/seo/keywords?tab=targets#rows", "title": "Keywords",
               "section": "Target keywords", "scroll_percent": 64}
    markdown = "| Keyword | Rank |\n| --- | --- |\n| Red shoes | 4 |"
    if with_markdown:
        context["markdown"] = markdown

    adapter = MagicMock()
    def lookup(messages, *, tools):
        assert "get_current_page" in [tool["name"] for tool in tools]
        assert context["url"] in messages[-1]["content"] and question in messages[-1]["content"]
        assert "Red shoes" not in str(messages)
        return ChatTurn(None, [ToolCall("1", tool_name, {})], {}, {"role": "assistant"})

    def reply(messages, *, tools):
        data = json.loads(messages[-1]["content"])
        if tool_name == "get_current_page":
            assert data == context
        else:
            assert data == {"open_items": []} and "Red shoes" not in str(messages)
        return ChatTurn("Answer", [], {}, {"role": "assistant"})

    calls = iter([lookup, reply])
    adapter.chat.side_effect = lambda messages, **kwargs: next(calls)(messages, **kwargs)
    adapter.stream_chat.side_effect = lambda messages, **kwargs: iter(["Answer", reply(messages, **kwargs)])
    adapter.tool_result_message.side_effect = lambda call, data: {"role": "tool", "content": data}
    monkeypatch.setattr(brand_chat, "chat_connection_and_adapter",
                        lambda *_: (SimpleNamespace(id=uuid4(), provider_key="openai"), adapter))
    monkeypatch.setattr(brand_chat, "check_budget", MagicMock())
    monkeypatch.setattr(brand_chat.ChatReports, "tool_get_plan", lambda self: {"open_items": []})
    monkeypatch.setattr(chat.store, "begin_exchange", lambda *_: (convo, turn, []))
    finish = MagicMock(return_value=True)
    monkeypatch.setattr(chat.store, "finish_exchange", finish)
    session = MagicMock()
    session.return_value.__enter__.return_value = db
    monkeypatch.setattr(chat, "get_sessionmaker", lambda: session)
    app = FastAPI()
    app.include_router(chat.router)
    app.dependency_overrides[get_brand] = lambda: brand
    app.dependency_overrides[get_principal] = lambda: SimpleNamespace(id=uuid4())
    app.dependency_overrides[get_db] = lambda: db
    with TestClient(app) as client:
        response = client.post(f"/brands/{brand.id}/chat", json={"question": question, "page_context": context},
                               headers={"Accept": "text/event-stream" if stream else "application/json"})
    response.raise_for_status()
    if stream:
        events = [json.loads(line[6:]) for line in response.text.splitlines() if line]
        assert [e["type"] for e in events] == ["start", "report", "text", "done"]
        result = events[-1]
    else:
        result = response.json()
    source = {"label": "Current page", "path": "/seo/keywords?tab=targets#rows"} if tool_name == "get_current_page" else {
        "label": "Growth Plan", "path": "/plan"}
    assert result["answer"] == "Answer" and result["sources"] == [source]
    assert "markdown" not in finish.call_args.args[-1]


@pytest.mark.parametrize("url", ["/brand/demo-2/overview", "/brand/demo/%2e%2e/admin"])
def test_page_context_requires_the_active_brand_workspace(url):
    page = ChatPageContext(url=url, title="Page", scroll_percent=15, markdown="Stale snapshot")
    reports = brand_chat.ChatReports(MagicMock(), SimpleNamespace(slug="demo"), page)
    assert reports.page_context is None and reports.read("get_current_page", {}) is None


def test_record_search_scopes_and_escapes_keywords():
    brand = SimpleNamespace(id=uuid4())
    engine = create_engine("sqlite://")
    with engine.begin() as c:
        c.exec_driver_sql("CREATE TABLE keywords (brand_id TEXT, text TEXT, country TEXT, language TEXT, importance INTEGER, is_target BOOLEAN)")
        for bid, term in ((brand.id, "10% growth"), (brand.id, "100 growth"), (uuid4(), "20% growth")):
            c.exec_driver_sql("INSERT INTO keywords VALUES (?, ?, 'US', 'en', 3, TRUE)", (bid.hex, term))
    with Session(engine) as db:
        search = brand_chat.ChatReports(db, brand)
        assert [row["text"] for row in search.tool_search_brand_records("keywords", "%")["matches"]] == ["10% growth"]


def test_stream_delivers_report_then_incremental_answer_before_completion(monkeypatch):
    from app.adapters.ai.openai import OpenAIAdapter
    import httpx

    db = MagicMock()
    brand = SimpleNamespace(id=uuid4(), brand_name="Demo")
    conn = SimpleNamespace(id=uuid4(), provider_key="openai")
    adapter = OpenAIAdapter(credentials={"api_key": "test"})
    completed = []
    class Chunks(httpx.SyncByteStream):
        def __iter__(self):
            yield b'data: {"choices":[{"delta":{"content":"First "}}]}\n\n'
            yield b'data: {"choices":[{"delta":{"content":"step."},"finish_reason":"stop"}]}\n\n'
            yield b'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n'
            completed.append(True)
            yield b'data: [DONE]\n\n'

    def respond(req):
        import json
        assert json.loads(req.content)["stream"]
        return httpx.Response(200, stream=Chunks())

    monkeypatch.setattr(adapter, "_client", lambda: httpx.Client(base_url="http://test", transport=httpx.MockTransport(respond)))
    monkeypatch.setattr(adapter, "chat", lambda *a, **kw: ChatTurn(None, [ToolCall("1", "get_plan", {})], {}, {"role": "assistant"}))
    monkeypatch.setattr(brand_chat, "chat_connection_and_adapter", lambda *_: (conn, adapter))
    monkeypatch.setattr(brand_chat, "check_budget", lambda *args: None)
    monkeypatch.setattr(brand_chat.ChatReports, "tool_get_plan", lambda self: {"open_items": []})
    events = brand_chat.question_events(db, brand, "What first?", [])
    assert next(events) == {"type": "report", "label": "Growth Plan"}
    assert next(events) == {"type": "text", "text": "First "}
    assert not completed
    assert next(events) == {"type": "text", "text": "step."}
    assert next(events) == {"type": "done", "answer": "First step.", "sources": [{"label": "Growth Plan", "path": "/plan"}]}
    assert completed and db.add.call_args.args[0].tokens_out == 2


def test_gemini_stream_exposes_answer_text_and_preserves_tool_signature(monkeypatch):
    import json
    import httpx
    from app.adapters.ai.gemini import GeminiAdapter

    adapter = GeminiAdapter(credentials={"api_key": "test"})
    frames = [
        {"candidates": [{"content": {"parts": [{"thought": True, "text": "internal"}]}}]},
        {"candidates": [{"content": {"parts": [{"text": "Next step"}]}}]},
        {"candidates": [{"finishReason": "STOP", "content": {"parts": [
            {"functionCall": {"name": "get_plan", "args": {}}, "thoughtSignature": "opaque"}
        ]}}], "usageMetadata": {"candidatesTokenCount": 3}},
    ]
    body = "".join("data: " + json.dumps(frame) + "\n\n" for frame in frames)
    def stream(*args, **kwargs):
        client = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, text=body)))
        return client.stream(*args, **kwargs)
    monkeypatch.setattr(httpx, "stream", stream)
    text, turn = adapter.stream_chat([{"role": "user", "content": "Next?"}])
    assert text == turn.text == "Next step"
    assert turn.tool_calls[0].name == "get_plan"
    assert turn.raw_message["content"]["parts"][-1]["thoughtSignature"] == "opaque"
    assert turn.usage["candidatesTokenCount"] == 3


def test_stream_route_sends_terminal_error_for_a_failed_lookup(monkeypatch):
    from app.api.deps import get_brand
    from app.services.usage import BudgetExceeded
    import json

    app = FastAPI()
    app.include_router(chat.router)
    app.dependency_overrides[get_brand] = lambda: SimpleNamespace(id=uuid4())
    convo = SimpleNamespace(id=uuid4())
    app.dependency_overrides[get_principal] = lambda: SimpleNamespace(id=uuid4())
    monkeypatch.setattr(chat.store, "begin_exchange", lambda *a: (convo, SimpleNamespace(id=uuid4(), attempt=1, status="pending"), []))
    monkeypatch.setattr(chat.store, "finish_exchange", lambda *a: True)
    monkeypatch.setattr(chat, "get_sessionmaker", lambda: MagicMock())
    def events(*args):
        yield {"type": "report", "label": "Growth Plan"}
        raise BudgetExceeded("Budget reached")
    monkeypatch.setattr(chat, "question_events", events)
    app.dependency_overrides[get_db] = lambda: MagicMock()
    with TestClient(app) as client:
        response = client.post(f"/brands/{uuid4()}/chat", headers={"Accept": "text/event-stream"}, json={"question": "What first?"})
    assert response.headers["content-type"].startswith("text/event-stream")
    assert [json.loads(line[6:]) for line in response.text.splitlines() if line] == [
        {"type": "start", "conversation_id": str(convo.id)}, {"type": "report", "label": "Growth Plan"}, {"type": "error", "message": "Budget reached"}]


def test_openai_responses_chat_preserves_reasoning_and_streams_tool_followup(monkeypatch):
    import json
    import httpx
    from app.adapters.ai.openai import OpenAIAdapter

    adapter = OpenAIAdapter(config={"analysis_model": "gpt-6.2-astra"}, credentials={"api_key": "test"})
    output = [{"type": "reasoning", "encrypted_content": "opaque", "summary": []},
              {"type": "function_call", "call_id": "call1", "name": "get_plan", "arguments": "{}"}]
    def respond(request):
        body = json.loads(request.content)
        assert request.url.path == "/responses" and body["store"] is False
        assert "temperature" not in body and body["include"] == ["reasoning.encrypted_content"]
        if not body.get("stream"):
            assert body["tools"][0]["type"] == "function"
            return httpx.Response(200, json={"status": "completed", "output": output})
        assert body["input"][1:] == [*output, {"type": "function_call_output", "call_id": "call1", "output": "{}"}]
        completed = {"status": "completed", "output": [{"type": "message", "content": [{"type": "output_text", "text": "OK"}]}]}
        events = [{"type": "response.output_text.delta", "delta": "OK"}, {"type": "response.completed", "response": completed}]
        return httpx.Response(200, text="".join("data: " + json.dumps(event) + "\n\n" for event in events))
    monkeypatch.setattr(adapter, "_client", lambda: httpx.Client(base_url="https://test", transport=httpx.MockTransport(respond)))
    messages = [{"role": "user", "content": "Check plan"}]
    turn = adapter.chat(messages, tools=brand_chat.CHAT_TOOLS)
    messages.extend([turn.raw_message, adapter.tool_result_message(turn.tool_calls[0], "{}")])
    text, done = adapter.stream_chat(messages)
    assert text == done.text == "OK"
