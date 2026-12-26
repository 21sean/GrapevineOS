/** Event ingestion has its own local runtime, independent of the chat model.
 * The Codex router starts Glimmer on demand and serializes GPU work. Keep its
 * destination and model fixed: other model IDs can select a hosted backend. */
export const BASALT_BASE_URL = "http://127.0.0.1:11436";
export const GLIMMER_MODEL = "glimmer1.5:30b";
export const BASALT_TARGET = { baseUrl: BASALT_BASE_URL, model: GLIMMER_MODEL } as const;

export function isBasaltTarget(target: { baseUrl: string; model: string }): boolean {
  return target.baseUrl === BASALT_BASE_URL && target.model === GLIMMER_MODEL;
}

export function extractRuntime(): "basalt" | "inherit" {
  // A dedicated Glimmer deployment already pins the engine and loopback
  // address. Avoid waking a second model through the shared Codex router.
  const value =
    process.env.GRAPEVINE_EXTRACT_RUNTIME ??
    (process.env.GRAPEVINE_LLM_RUNTIME === "basalt" ? "inherit" : "basalt");
  if (value === "basalt" || value === "inherit") return value;
  throw new Error("GRAPEVINE_EXTRACT_RUNTIME must be basalt or inherit");
}
