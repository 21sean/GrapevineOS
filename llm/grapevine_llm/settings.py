from ipaddress import ip_address
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from . import basalt


VLLM_BASE_URL = "http://127.0.0.1:8000"
VLLM_MODEL = "qwen3.8-27b-int4"
# Triton's OpenAI-compatible frontend, serving the checkpoint vLLM serves.
TRITON_BASE_URL = "http://127.0.0.1:9000"
TRITON_MODEL = VLLM_MODEL
# Runtimes that serve one pinned model at a fixed address.
PINNED = {"vllm": (VLLM_BASE_URL, VLLM_MODEL), "triton": (TRITON_BASE_URL, TRITON_MODEL),
          "basalt": (basalt.ROUTER, basalt.GLIMMER)}


def local_endpoint(value: str) -> str:
    url = urlsplit(value)
    if url.scheme != "http" or url.username or url.password or url.query or url.fragment:
        raise ValueError("local inference requires an explicit http loopback endpoint")
    host = url.hostname or ""
    if host != "localhost" and not ip_address(host).is_loopback:
        raise ValueError("only loopback inference endpoints are permitted")
    if url.path not in ("", "/"):
        raise ValueError("inference endpoint cannot include a path")
    return value.rstrip("/")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="GRAPEVINE_LLM_", extra="forbid")
    runtime: Literal["ollama", "vllm", "triton", "basalt"] = "ollama"
    base_url: str = "http://127.0.0.1:11434"
    model: str = "qwen3.8:27b"
    max_attempts: int = Field(default=3, ge=1, le=5)
    timeout_seconds: float = Field(default=120, gt=0, le=300)
    max_bytes: int = Field(default=1_000_000, ge=1024, le=4_000_000)
    num_ctx: int = Field(default=16384, ge=2048, le=100_000)
    # How long the runtime keeps the model loaded after a call. A reload costs about
    # ten seconds, against the runtime's default of five minutes between turns.
    keep_alive: str = "30m"
    # The runner checkpoints every batch and restores the nearest one when a prompt
    # changes near its end, so a new question re-evaluates up to this many tokens times
    # two. Measured on a 9,300 token prompt: first token 453 ms at the default, 228 ms at
    # 256, against a full miss going from 2.9 s to 3.4 s. All callers must send the same
    # value, because a change reloads the model.
    num_batch: int = Field(default=256, ge=32, le=4096)
    seed: int = 42

    @model_validator(mode="after")
    def offline(self):
        if self.runtime in PINNED:
            # Ollama's defaults mean nothing to a pinned runtime; an explicit value still wins.
            base_url, model = PINNED[self.runtime]
            if "base_url" not in self.model_fields_set:
                self.base_url = base_url
            if "model" not in self.model_fields_set:
                self.model = model
        local_endpoint(self.base_url)
        if self.runtime == "basalt":
            basalt.validate_target(self.base_url, self.model)
        if "cloud" in self.model.lower() or "/" in self.model:
            raise ValueError("cloud models are disabled")
        return self
