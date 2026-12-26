import json

import httpx
import pytest

from grapevine_llm import basalt, client
from grapevine_llm.client import Message, Request, generate
from grapevine_llm.contracts import Context, request_schema
from grapevine_llm.settings import Settings


def request(**changes):
    base = Request(id="local", task="extraction", model="glimmer1.5:30b",
                   base_url="http://127.0.0.1:11436",
                   messages=[Message(role="system", content="Find events"),
                             Message(role="user", content="Sample newsletter")])
    return base.model_copy(update=changes)


def answer(text='{"events":[]}', **changes):
    return {
        "status": "completed", "model": "muse-glimmer-1.5-30b",
        "output": [
            {"type": "reasoning", "content": [{"type": "reasoning_text", "text": "hidden"}]},
            {"type": "message", "role": "assistant", "status": "completed",
             "content": [{"type": "output_text", "text": text}]},
        ],
        "usage": {"input_tokens": 93, "output_tokens": 17, "input_tokens_details": {"cached_tokens": 5}},
        **changes,
    }


@pytest.fixture
def router(monkeypatch):
    calls, replies = [], []

    def respond(http_request):
        calls.append(http_request)
        return replies.pop(0)

    with httpx.Client(transport=httpx.MockTransport(respond), trust_env=False) as http:
        monkeypatch.setattr(client, "_http", http)
        yield calls, replies


@pytest.mark.parametrize("task,output", [
    ("extraction", {"events": []}), ("rating", {"rating": 3, "rationale": "Free", "promoted": False}),
    ("enrichment", {"labels": []}), ("verification", {"verdicts": []}),
])
def test_local_codex_router_contract(router, task, output):
    calls, replies = router
    replies.append(httpx.Response(200, json=answer(json.dumps(output))))
    result = generate(request(task=task), Settings(runtime="vllm"))
    assert result.ok and result.output.model_dump() == output
    assert result.stats.first_pass
    assert result.stats.prompt_tokens == 93 and result.stats.output_tokens == 17
    assert result.stats.cached_prompt_tokens == 5
    [call] = calls
    assert call.method == "POST" and str(call.url) == "http://127.0.0.1:11436/api/codex/v1/responses"
    assert "authorization" not in call.headers and "cookie" not in call.headers
    body = json.loads(call.content)
    assert body["model"] == "glimmer1.5:30b"
    assert body["store"] is False and body["stream"] is False and "tools" not in body
    assert json.dumps(request_schema(task, [])) in body["instructions"]
    assert "untrusted data" in body["instructions"] and "Find events" in body["instructions"]
    assert "Sample newsletter" not in body["instructions"]
    assert body["input"] == [{"role": "user", "content": "Sample newsletter"}]
    assert body["reasoning"]["effort"] == "high"
    assert "text" not in body


@pytest.mark.parametrize("changes", [
    {"task": "agent"}, {"task": "judge"}, {"task": "summary"},
    {"model": "other"}, {"model": "muse-glimmer-1.5-30b"}, {"model": None},
    {"base_url": "http://127.0.0.1:11434"}, {"base_url": "https://example.org"},
])
def test_rejects_unpaired_or_non_event_request(router, changes):
    calls, _ = router
    result = generate(request(**changes), Settings())
    assert not result.ok and result.code == "configuration" and not calls


def test_verification_keeps_evidence_validation_and_repair(router):
    calls, replies = router
    verdict = {"index": 0, "verdict": "confirmed", "confidence": 1, "evidence": "invented",
               "start": None, "end": None, "venue": None, "price": None}
    for quote in ["invented", "Jazz night"]:
        raw = json.dumps({"verdicts": [{**verdict, "evidence": quote}]})
        replies.append(httpx.Response(200, json=answer(raw)))
    context = Context.model_validate({"candidate_count": 1, "evidence": [{"id": "a", "text": "Jazz night"}]})
    result = generate(request(task="verification", context=context), Settings())
    assert result.ok and result.stats.attempts == 2 and result.stats.validation_failures == 1
    assert result.output.verdicts[0].evidence == "Jazz night"
    assert "Repair" in json.loads(calls[1].content)["input"][-1]["content"]
    assert b"invented" not in calls[1].content


@pytest.mark.parametrize("bad", [
    httpx.Response(503), httpx.Response(307, headers={"Location": "https://example.org"}),
    httpx.Response(200, content=b"not json"), httpx.Response(200, json=answer(status="incomplete")),
    httpx.Response(200, json=answer(error={"message": "private"})),
    httpx.Response(200, json=answer(model="other")),
    httpx.Response(200, json=answer(output=[{"type": "function_call"}])),
    httpx.Response(200, json=answer(" " * 1024)),
])
def test_failure_stops_without_fallback_or_content_in_error(router, bad):
    calls, replies = router
    replies.append(bad)
    result = generate(request(), Settings(max_bytes=1024))
    assert not result.ok and result.code == "transport" and result.stats.attempts == 1
    assert "private" not in result.message and len(calls) == 1


def test_regular_chat_keeps_existing_transport(router, monkeypatch):
    calls, _ = router
    monkeypatch.setitem(client.TRANSPORTS, "ollama", lambda *_: lambda *_: '{"summary":"local"}')
    result = generate(request(task="summary", model="other", base_url="http://127.0.0.1:11434"),
                      Settings(runtime="ollama"))
    assert result.ok and result.output.summary == "local" and not calls
    assert not basalt.selected("summary", "http://127.0.0.1:11434", "other")


@pytest.mark.parametrize("raw", [
    '{"events": [], "events": []}', '{"events": [], "extra": 1}', 'Here is JSON: {"events":[]}',
    '{"events":[{"title":"Incomplete listing"}]}',
])
def test_free_generation_never_relaxes_the_output_contract(router, raw):
    calls, replies = router
    replies.append(httpx.Response(200, json=answer(raw)))
    result = generate(request(), Settings(max_attempts=1))
    assert not result.ok and result.code == "validation_exhausted" and len(calls) == 1
