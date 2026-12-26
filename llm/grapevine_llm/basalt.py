"""Local Responses transport for Codex-routed and dedicated Basalt Glimmer."""
from __future__ import annotations

import json
import time

import httpx

from .streaming import GenerationLog

ROUTER = "http://127.0.0.1:11436"
DIRECT = "http://127.0.0.1:18098"
ROUTED_ENGINE = "http://127.0.0.1:8098"
GLIMMER = "glimmer1.5:30b"
SERVED_MODEL = "muse-glimmer-1.5-30b"
EVENT_TASKS = frozenset({"extraction", "rating", "enrichment", "verification"})


def validate_target(base: str, model: str) -> None:
    if base not in (ROUTER, DIRECT) or model != GLIMMER:
        raise ValueError("Basalt requires the local Glimmer model and endpoint")


def selected(task: str, base: str, model: str) -> bool:
    """Reserve this target pair for extraction. A partial match must not fall
    through to a different runtime or dispatch an arbitrary Codex model."""
    if base not in (ROUTER, DIRECT) and model != GLIMMER:
        return False
    if task not in EVENT_TASKS or base != ROUTER or model != GLIMMER:
        raise ValueError("invalid Basalt event target")
    return True


def _answer(response: dict) -> str:
    # Ignore reasoning, but never accept tools, refusals, partial output, or
    # multiple candidate messages. The contract gate checks the JSON itself.
    if (response.get("status") != "completed" or response.get("error")
            or response.get("incomplete_details") or response.get("model") != SERVED_MODEL):
        raise httpx.ProtocolError("unexpected Basalt response")
    output = [item for item in response["output"] if item["type"] != "reasoning"]
    if (len(output) != 1 or output[0]["type"] != "message"
            or output[0].get("role") != "assistant" or output[0].get("status") != "completed"):
        raise httpx.ProtocolError("expected a single completed assistant message")
    parts = output[0]["content"]
    if len(parts) != 1 or parts[0]["type"] != "output_text" or not isinstance(parts[0]["text"], str):
        raise httpx.ProtocolError("expected structured output text")
    return parts[0]["text"]


def complete(client: httpx.Client, payload: dict, remaining: float, max_bytes: int,
             generation: GenerationLog, base: str = ROUTER) -> str:
    # Only the pinned local alias is sent, never a user-supplied model,
    # authorization header, web search request, or tool definition.
    validate_target(base, payload["model"])
    options = payload["options"]
    direct = base == DIRECT
    # With Glimmer's token grammar the model can close the array immediately,
    # even for a page with explicit listings. Let it reason before emitting
    # JSON. The first system message contains the full request_schema, and
    # client.py still rejects invalid JSON and applies every semantic check.
    messages = payload["messages"]
    instructions = "\n".join(m["content"] for m in messages if m["role"] == "system")
    schema = payload["format"]
    # Ragas passes the schema separately. The gate already includes it in
    # its trusted system prompt, along with instructions for the task.
    encoded = json.dumps(schema)
    if encoded not in instructions:
        instructions += "\nRequired JSON schema:\n" + encoded
    instructions += "\nReturn ONLY the JSON document. Do not use Markdown or code fences."
    if schema.get("title") == "Extraction":
        instructions += (
            " Preserve distinct start and end times. "
            "Use null for recurrence unless the text explicitly gives a repeating schedule. "
            "A weekday or an event name on its own never implies repetition. "
            "Reserve promoted=true for clearly sponsored placements."
        )
    inputs = [m for m in messages if m["role"] != "system"]
    if schema.get("title") == "AgentTurn":
        # The conversational persona and tool descriptions can otherwise
        # elicit prose or a native tool call. Only the graph can run tools.
        inputs.append({"role": "user", "content": (
            "Serialize the next turn as exactly one JSON object with fields "
            "kind, answer, citations, tool_calls. Put all prose inside answer. "
            "If a tool is needed, use kind tools, answer an empty string, citations "
            "an empty array and put the requested name and args in tool_calls. "
            "If answering, cite the supplied evidence IDs and set tool_calls to []. "
            "The first character must be { and the last must be }."
        )})
    body = {
        "model": SERVED_MODEL if direct else GLIMMER, "store": False, "stream": False,
        "instructions": instructions,
        "input": inputs,
        "reasoning": {"effort": "high"},
        "temperature": options["temperature"], "seed": options["seed"],
        # Responses counts reasoning tokens in the same limit as the answer.
        "max_output_tokens": options["num_predict"] + 8192,
    }
    deadline = time.perf_counter() + remaining
    data = bytearray()
    generation.mark_sent()
    endpoint = f"{DIRECT}/v1/responses" if direct else f"{ROUTER}/api/codex/v1/responses"
    with client.stream("POST", endpoint, json=body,
                       headers={"Accept": "application/json"}, timeout=remaining) as response:
        response.raise_for_status()
        for chunk in response.iter_bytes():
            if time.perf_counter() >= deadline:
                raise TimeoutError("generation deadline")
            if len(data) + len(chunk) > max_bytes:
                raise httpx.ProtocolError("Basalt response exceeded byte limit")
            data.extend(chunk)
    try:
        reply = json.loads(data)
        text = _answer(reply)
        usage = reply.get("usage") or {}
        generation.final = {
            "prompt_eval_count": usage.get("input_tokens"),
            "prompt_eval_cached_count": (usage.get("input_tokens_details") or {}).get("cached_tokens"),
            "eval_count": usage.get("output_tokens"),
        }
        return text
    except (KeyError, ValueError, AttributeError, TypeError, IndexError):
        raise httpx.ProtocolError("invalid Basalt response") from None
