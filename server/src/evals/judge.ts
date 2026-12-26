import "./deepeval-env.js";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { GLIMMER_MODEL } from "../llm/extraction.js";
import { readFile } from "node:fs/promises";
import {
  model_manifestSchema,
  triton_manifestSchema,
  vllm_manifestSchema,
} from "../llm/generated.js";
import {
  glimmerReady,
  GLIMMER_SERVED_MODEL,
  llmBase,
  llmModel,
  llmRuntime,
  runtimeVersion,
  TRITON_MODEL,
  VLLM_MODEL,
} from "../llm/runtime.js";
import { localTraceEndpoint } from "../offline.js";

const pinsPath = new URL("../../../llm/evals/models.json", import.meta.url);
const vllmPinsPath = new URL("../../../llm/evals/models.vllm.json", import.meta.url);
const tritonPinsPath = new URL("../../../llm/evals/models.triton.json", import.meta.url);
export function judgeModelName(): string {
  const runtime = llmRuntime();
  if (runtime === "basalt") return GLIMMER_MODEL;
  if (runtime === "triton") return TRITON_MODEL;
  return runtime === "vllm" ? VLLM_MODEL : "qwen3.8:27b";
}
export interface Judge {
  model: { name: string; baseUrl: string };
  name: string;
  baseUrl: string;
}
/** vLLM holds the GPU, so its judge is the same served model, checked against its own record. */
async function vllmJudge(): Promise<Judge> {
  const pins = vllm_manifestSchema.parse(JSON.parse(await readFile(vllmPinsPath, "utf8")));
  const baseUrl = await llmBase();
  if (!localTraceEndpoint(baseUrl)) throw new Error("Judge requires a loopback endpoint");
  const response = await fetch(`${baseUrl}/v1/models`, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const served = (await response.json()) as { data?: { id: string; root?: string }[] };
  if (
    (await runtimeVersion(baseUrl, 5000)) !== pins.runtime_version ||
    !response.ok ||
    !served.data?.some((m) => m.id === pins.judge.name && m.root?.endsWith(pins.judge.repository))
  ) {
    throw new Error("Judge runtime or model differs from the reviewed manifest");
  }
  return { name: pins.judge.name, baseUrl, model: { name: pins.judge.name, baseUrl } };
}
/**
 * Triton holds the GPU the same way. It reports the server version and the served name,
 * not where the weights came from, so that is what is checked.
 */
async function tritonJudge(): Promise<Judge> {
  const pins = triton_manifestSchema.parse(JSON.parse(await readFile(tritonPinsPath, "utf8")));
  const baseUrl = await llmBase();
  if (!localTraceEndpoint(baseUrl)) throw new Error("Judge requires a loopback endpoint");
  const response = await fetch(`${baseUrl}/v1/models`, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const served = (await response.json()) as { data?: { id: string }[] };
  if (
    (await runtimeVersion(baseUrl, 5000)) !== pins.runtime_version ||
    !response.ok ||
    !served.data?.some((m) => m.id === pins.judge.name)
  ) {
    throw new Error("Judge runtime or model differs from the reviewed manifest");
  }
  return { name: pins.judge.name, baseUrl, model: { name: pins.judge.name, baseUrl } };
}
/** Reuse Python's file and executable checks. The service API alone cannot
 * attest the weight digest. Cache only successful verification in this process. */
let verifiedGlimmer = false;
async function basaltJudge(): Promise<Judge> {
  const baseUrl = await llmBase();
  const name = llmModel(GLIMMER_MODEL);
  if (!verifiedGlimmer) {
    const cwd = fileURLToPath(new URL("../../../llm/", import.meta.url));
    const python =
      process.env.GRAPEVINE_LLM_PYTHON ||
      cwd + (process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
    const { stdout } = await promisify(execFile)(python, ["-m", "grapevine_llm.pins"], {
      cwd,
      windowsHide: true,
      timeout: 180_000,
      env: { ...process.env, GRAPEVINE_LLM_BASE_URL: baseUrl, PYTHONUTF8: "1" },
    });
    const pins = JSON.parse(stdout);
    if (
      pins.runtime !== "basalt" ||
      pins.judge.name !== name ||
      pins.generation.name !== name ||
      pins.judge.served_name !== GLIMMER_SERVED_MODEL ||
      pins.generation.served_name !== GLIMMER_SERVED_MODEL ||
      !/^[0-9a-f]{64}$/.test(pins.judge.digest) ||
      pins.judge.digest !== pins.generation.digest
    )
      throw new Error("Basalt judge differs from the reviewed generator");
    verifiedGlimmer = true;
  }
  if (!(await glimmerReady(baseUrl, 5000))) throw new Error("Pinned Glimmer service unavailable");
  return { name, baseUrl, model: { name, baseUrl } };
}

export async function judge(): Promise<Judge> {
  if (llmRuntime() === "basalt") return basaltJudge();
  if (llmRuntime() === "triton") return tritonJudge();
  if (llmRuntime() === "vllm") return vllmJudge();
  const pins = model_manifestSchema.parse(JSON.parse(await readFile(pinsPath, "utf8")));
  const baseUrl = process.env.GRAPEVINE_LLM_BASE_URL || "http://127.0.0.1:11434";
  if (!localTraceEndpoint(baseUrl)) throw new Error("Judge requires a loopback endpoint");
  const version = await fetch(`${baseUrl}/api/version`, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const runtime = (await version.json()) as { version?: string };
  const response = await fetch(`${baseUrl}/api/tags`, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const installed = (await response.json()) as { models?: { name: string; digest: string }[] };
  if (
    !version.ok ||
    runtime.version !== pins.runtime_version ||
    !response.ok ||
    !installed.models?.some((m) => m.name === pins.judge.name && m.digest === pins.judge.digest)
  ) {
    throw new Error("Judge runtime or model digest differs from the reviewed manifest");
  }
  return { name: pins.judge.name, baseUrl, model: { name: pins.judge.name, baseUrl } };
}
export async function judgeUnavailable(): Promise<string | null> {
  try {
    await judge();
    return null;
  } catch {
    return "Pinned local judge is unavailable or has changed";
  }
}
export const METRIC_DEFAULTS = {
  showIndicator: false,
  verboseMode: false,
  includeReason: true,
} as const;
