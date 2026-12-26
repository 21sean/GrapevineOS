"""Refuse mutable model tags unless they resolve to the reviewed local digest."""
import hashlib
import json
import os
import subprocess
from pathlib import Path
from typing import Annotated, Literal

import httpx
from pydantic import Field

from . import basalt
from .contracts import Contract
from .settings import Settings, local_endpoint

# How the weights are stored, in the words the publisher uses. Recorded with every
# benchmark result: the runtimes serve one base model in different formats, and a
# number means little without knowing which.
Quantization = Annotated[str, Field(min_length=1, max_length=120)]


class ModelPin(Contract):
    name: Annotated[str, Field(min_length=1, max_length=150)]
    digest: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    quantization: Quantization


class ModelManifest(Contract):
    runtime: Literal["ollama"] = "ollama"
    runtime_version: str
    generation: ModelPin
    judge: ModelPin
    temperature: Literal[0] = 0
    seed: Literal[42] = 42


class BasaltPin(ModelPin):
    name: Literal["glimmer1.5:30b"]
    served_name: Literal["muse-glimmer-1.5-30b"]


class BasaltManifest(Contract):
    runtime: Literal["basalt"]
    runtime_version: Annotated[str, Field(min_length=1, max_length=80)]
    engine_sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    generation: BasaltPin
    judge: BasaltPin
    temperature: Literal[0]
    seed: Literal[42]


class VllmModelPin(Contract):
    name: Annotated[str, Field(min_length=1, max_length=150)]
    repository: Annotated[str, Field(pattern=r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", max_length=150)]
    revision: Annotated[str, Field(pattern=r"^[a-f0-9]{40}$")]
    sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    quantization: Quantization


class VllmManifest(Contract):
    runtime: Literal["vllm"] = "vllm"
    runtime_version: str
    generation: VllmModelPin
    judge: VllmModelPin
    temperature: Literal[0] = 0
    seed: Literal[42] = 42


class TritonManifest(Contract):
    """NVIDIA Triton Inference Server with its vLLM backend, serving vLLM's checkpoint."""

    runtime: Literal["triton"] = "triton"
    # The Triton server version, as its KServe endpoint reports it.
    runtime_version: str
    # The image by tag and by digest: the tag says what it is, the digest pins it.
    container: Annotated[str, Field(pattern=r"^[a-z0-9./-]+:[A-Za-z0-9._-]+@sha256:[a-f0-9]{64}$", max_length=250)]
    backend: Literal["vllm"] = "vllm"
    # The vLLM distribution inside that image.
    backend_version: Annotated[str, Field(min_length=1, max_length=80)]
    # Fingerprint of docker/triton: the engine arguments and the start script.
    repository_sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    generation: VllmModelPin
    judge: VllmModelPin
    temperature: Literal[0] = 0
    seed: Literal[42] = 42


ROOT = Path(__file__).resolve().parents[2]
PATH = Path(__file__).resolve().parents[1] / "evals/models.json"
VLLM_PATH = PATH.with_name("models.vllm.json")
TRITON_PATH = PATH.with_name("models.triton.json")
BASALT_PATH = PATH.with_name("models.basalt.json")
TRITON_REPOSITORY = ROOT / "docker/triton"
TRITON_KSERVE_URL = "http://127.0.0.1:9001"


def manifest_path(runtime: str) -> Path:
    return {"ollama": PATH, "vllm": VLLM_PATH, "triton": TRITON_PATH, "basalt": BASALT_PATH}[runtime]


def manifest() -> ModelManifest:
    return ModelManifest.model_validate_json(PATH.read_text(encoding="utf-8"))


def vllm_manifest() -> VllmManifest:
    return VllmManifest.model_validate_json(VLLM_PATH.read_text(encoding="utf-8"))


def triton_manifest() -> TritonManifest:
    return TritonManifest.model_validate_json(TRITON_PATH.read_text(encoding="utf-8"))


def basalt_manifest() -> BasaltManifest:
    return BasaltManifest.model_validate_json(BASALT_PATH.read_bytes())


def active_manifest(runtime: str) -> ModelManifest | VllmManifest | TritonManifest | BasaltManifest:
    return {"ollama": manifest, "vllm": vllm_manifest, "triton": triton_manifest,
            "basalt": basalt_manifest}[runtime]()


def _pinned_file(variable: str, expected: str) -> Path:
    value = os.environ.get(variable)
    if not value or not Path(value).is_file():
        raise ValueError(f"Set {variable} to the local Basalt file used by the runner")
    path = Path(value).resolve(strict=True)
    with path.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != expected:
            raise ValueError(f"{variable} digest differs from the Basalt manifest")
    return path


def verify_basalt(base_url: str, num_ctx: int) -> BasaltManifest:
    """Basalt reports the preset and context, but no version or weights digest.
    Check the runner's reviewed local files separately from the live service."""
    pins = basalt_manifest()
    basalt.validate_target(base_url, pins.generation.name)
    if pins.generation != pins.judge:
        raise ValueError("Basalt generation and judge must use the same pinned model")
    backend = basalt.ROUTED_ENGINE if base_url == basalt.ROUTER else basalt.DIRECT
    with httpx.Client(trust_env=False, follow_redirects=False, timeout=5) as client:
        if base_url == basalt.ROUTER:
            router = client.get(f"{base_url}/health").raise_for_status().json()
            if router.get("service") != "basalt-codex-search":
                raise ValueError("expected the local Basalt Codex router")
        status = client.get(f"{backend}/v1/status").raise_for_status().json()
        catalog = client.get(f"{backend}/v1/models").raise_for_status().json()
    name = pins.generation.served_name
    if (status.get("service") != "basalt" or status.get("model") != name
            or status.get("startup", {}).get("state") != "ready"):
        raise ValueError("Basalt does not report the pinned local Glimmer model")
    entries = [entry for entry in catalog.get("data", []) if entry.get("id") == name]
    if (len(entries) != 1 or entries[0].get("owned_by") != "basalt"
            or entries[0].get("basalt", {}).get("kv") != "int8"
            or int(entries[0].get("context_length") or 0) < num_ctx):
        raise ValueError("Basalt served model, KV format or context differs from the manifest")
    engine = _pinned_file("GRAPEVINE_BASALT_ENGINE", pins.engine_sha256)
    version = subprocess.check_output([str(engine), "--version"], text=True, timeout=10).strip()
    if version.removeprefix("v") != pins.runtime_version:
        raise ValueError("Basalt runtime version differs from model manifest")
    _pinned_file("GRAPEVINE_BASALT_PACK", pins.generation.digest)
    return pins


def triton_repository_sha256() -> str:
    """One digest over every file Triton is started from, by relative path and content."""
    digest = hashlib.sha256()
    for path in sorted(p for p in TRITON_REPOSITORY.rglob("*") if p.is_file()):
        digest.update(path.relative_to(TRITON_REPOSITORY).as_posix().encode())
        digest.update(b"\0")
        digest.update(path.read_text(encoding="utf-8").encode())
        digest.update(b"\0")
    return digest.hexdigest()


def triton_engine_args(pin: VllmModelPin) -> dict:
    path = TRITON_REPOSITORY / "model_repository" / pin.name / "1" / "model.json"
    return json.loads(path.read_text(encoding="utf-8"))


def verify_triton(base_url: str, num_ctx: int) -> TritonManifest:
    """
    Triton reports its version, the served name and the backend. It reports neither a
    weight digest nor the engine's arguments, so the source path and context length are
    read from the reviewed model repository, which the manifest fingerprints. That
    proves what was reviewed, not what a differently started server is running.
    """
    pins = triton_manifest()
    if triton_repository_sha256() != pins.repository_sha256:
        raise ValueError("Triton model repository differs from model manifest")
    kserve = local_endpoint(os.environ.get("GRAPEVINE_TRITON_KSERVE_URL") or TRITON_KSERVE_URL)
    with httpx.Client(trust_env=False, follow_redirects=False, timeout=5) as client:
        server = client.get(f"{kserve}/v2")
        server.raise_for_status()
        if json.loads(server.content).get("version") != pins.runtime_version:
            raise ValueError("Triton runtime version differs from model manifest")
        response = client.get(f"{local_endpoint(base_url)}/v1/models")
        response.raise_for_status()
        served = {m["id"] for m in json.loads(response.content)["data"]}
        for pin in (pins.generation, pins.judge):
            engine = triton_engine_args(pin)
            if pin.name not in served or not str(engine.get("model", "")).endswith(pin.repository):
                raise ValueError(f"missing or changed local model: {pin.name}")
            if int(engine.get("max_model_len") or 0) < num_ctx:
                raise ValueError(f"Triton max model length is below the requested context: {pin.name}")
            config = client.get(f"{kserve}/v2/models/{pin.name}/config")
            config.raise_for_status()
            if json.loads(config.content).get("backend") != pins.backend:
                raise ValueError(f"Triton serves {pin.name} with another backend")
    return pins


def verify_vllm(base_url: str, num_ctx: int) -> VllmManifest:
    """vLLM reports no weight digest, so this checks version, name, source path, and context."""
    pins = vllm_manifest()
    with httpx.Client(base_url=local_endpoint(base_url), trust_env=False, follow_redirects=False, timeout=5) as client:
        version = client.get("/version")
        version.raise_for_status()
        if json.loads(version.content).get("version") != pins.runtime_version:
            raise ValueError("vLLM runtime version differs from model manifest")
        response = client.get("/v1/models")
        response.raise_for_status()
        served = {m["id"]: m for m in json.loads(response.content)["data"]}
    for pin in (pins.generation, pins.judge):
        model = served.get(pin.name)
        if model is None or not str(model.get("root", "")).endswith(pin.repository):
            raise ValueError(f"missing or changed local model: {pin.name}")
        if int(model.get("max_model_len") or 0) < num_ctx:
            raise ValueError(f"vLLM max model length is below the requested context: {pin.name}")
    return pins


def verify(base_url: str) -> ModelManifest:
    pins = manifest()
    with httpx.Client(base_url=local_endpoint(base_url), trust_env=False, follow_redirects=False, timeout=5) as client:
        version = client.get("/api/version")
        version.raise_for_status()
        if json.loads(version.content).get("version") != pins.runtime_version:
            raise ValueError("Ollama runtime version differs from model manifest")
        response = client.get("/api/tags")
        response.raise_for_status()
        installed = {m["name"]: m["digest"] for m in json.loads(response.content)["models"]}
    for pin in (pins.generation, pins.judge):
        if installed.get(pin.name) != pin.digest:
            raise ValueError(f"missing or changed local model: {pin.name}")
    return pins


def verify_runtime(runtime: str, base_url: str, num_ctx: int) -> ModelManifest | VllmManifest | TritonManifest | BasaltManifest:
    """Check the running runtime against its reviewed record, whichever runtime it is."""
    if runtime == "vllm":
        return verify_vllm(base_url, num_ctx)
    if runtime == "triton":
        return verify_triton(base_url, num_ctx)
    if runtime == "basalt":
        return verify_basalt(base_url, num_ctx)
    if runtime == "ollama":
        return verify(base_url)
    raise ValueError("Unknown local runtime")


if __name__ == "__main__":
    settings = Settings()
    verified = verify_runtime(settings.runtime, settings.base_url, settings.num_ctx)
    if settings.model != verified.generation.name or settings.seed != verified.seed:
        raise ValueError("Local settings differ from the reviewed manifest")
    print(verified.model_dump_json())
