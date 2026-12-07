"""Provider SSE decoding for conversational tool calls and incremental answer text."""
import json

from app.adapters.ai.common import ChatTurn, ToolCall
from app.adapters.base import ProviderError


def sse_data(response):
    response.raise_for_status()
    lines = []
    for line in response.iter_lines():
        if line.startswith("data:"):
            lines.append(line[5:].lstrip(" "))
        elif not line and lines:
            yield "\n".join(lines)
            lines.clear()
    if lines:
        yield "\n".join(lines)


def stream_openai_chat(self, messages, tools=None):
    body = {"messages": messages, "model": self.config.get("analysis_model") or self.config["model"],
            "temperature": 0.2, "stream": True, "stream_options": {"include_usage": True}}
    if tools:
        body["tools"] = [{"type": "function", "function": tool} for tool in tools]
    fragments, calls, usage = [], {}, {}
    finished = False
    with self._client() as client, client.stream("POST", "/chat/completions", json=body) as response:
        for frame in sse_data(response):
            if frame == "[DONE]":
                break
            chunk = json.loads(frame)
            if chunk.get("error"):
                raise ProviderError("Analyst stream error")
            usage = chunk.get("usage") or usage
            for choice in chunk.get("choices") or []:
                delta = choice.get("delta") or {}
                finished |= bool(choice.get("finish_reason"))
                if text := delta.get("content"):
                    fragments.append(text)
                    yield text
                for part in delta.get("tool_calls") or []:
                    call = calls.setdefault(part["index"], {"id": "", "type": "function", "function": {"name": "", "arguments": ""}})
                    call["id"] += part.get("id") or ""
                    for key in ("name", "arguments"):
                        call["function"][key] += (part.get("function") or {}).get(key) or ""
    if not finished:
        raise ProviderError("Analyst stream interrupted")
    ordered = [calls[i] for i in sorted(calls)]
    tool_calls = [ToolCall(c["id"], c["function"]["name"], json.loads(c["function"]["arguments"] or "{}")) for c in ordered]
    text = "".join(fragments)
    raw = {"role": "assistant", "content": text or None}
    if ordered:
        raw["tool_calls"] = ordered
    yield ChatTurn(text, tool_calls, usage, raw)
