import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { generateJSON } from "../src/llm.js";
import { probe } from "../src/llm/admission.js";
import { BASALT_TARGET } from "../src/llm/extraction.js";

const mocks = vi.hoisted(() => ({
  generateTyped: vi.fn(),
  ollamaBase: vi.fn(),
  settings: vi.fn(),
}));

vi.mock("../src/store.js", () => ({ store: { settings: mocks.settings } }));
vi.mock("../src/ollama.js", () => ({ ollamaBase: mocks.ollamaBase }));
vi.mock("../src/llm/gateway.js", async (original) => ({
  ...(await original<typeof import("../src/llm/gateway.js")>()),
  generateTyped: mocks.generateTyped,
}));

beforeEach(() => {
  vi.stubEnv("GRAPEVINE_EXTRACT_RUNTIME", undefined);
  vi.stubEnv("GRAPEVINE_LLM_RUNTIME", "ollama");
  mocks.settings.mockResolvedValue({ extractProvider: "ollama", model: "old-chat-model" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it.each(["extraction", "rating", "enrichment", "verification"] as const)(
  "pins %s to local Glimmer, regardless of stale model overrides",
  async (task) => {
    const context = { candidate_count: 1 };
    await generateJSON({ task, user: "Jazz", system: "Find events", model: "other", context });
    expect(mocks.ollamaBase).not.toHaveBeenCalled();
    expect(mocks.generateTyped).toHaveBeenCalledWith({
      task,
      context,
      model: "glimmer1.5:30b",
      baseUrl: "http://127.0.0.1:11436",
      priority: "background",
      messages: [
        { role: "system", content: "Find events" },
        { role: "user", content: "Jazz" },
      ],
    });
  },
);

it("does not send a chat runtime probe to the Codex router", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const runtime of ["ollama", "vllm", "triton"] as const) {
    expect(await probe(BASALT_TARGET, runtime)).toMatchObject({ waiting: null, coldLoadMiB: null });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("stops after a router failure instead of falling back to another provider", async () => {
  mocks.generateTyped.mockRejectedValueOnce(new Error("busy"));
  await expect(
    generateJSON({
      task: "extraction",
      system: "Find events",
      user: "Jazz",
      priority: "interactive",
    }),
  ).rejects.toThrow("busy");
  expect(mocks.generateTyped).toHaveBeenCalledTimes(1);
  expect(mocks.generateTyped).toHaveBeenCalledWith(
    expect.objectContaining({ ...BASALT_TARGET, priority: "interactive" }),
  );
  expect(mocks.ollamaBase).not.toHaveBeenCalled();
});

it("uses the existing model and runtime only on explicit inherit", async () => {
  vi.stubEnv("GRAPEVINE_EXTRACT_RUNTIME", "inherit");
  mocks.ollamaBase.mockResolvedValue("http://127.0.0.1:11434");
  await generateJSON({ task: "rating", system: "Rate", user: "Jazz" });
  expect(mocks.generateTyped).toHaveBeenCalledWith(
    expect.objectContaining({ model: "old-chat-model", baseUrl: "http://127.0.0.1:11434" }),
  );
});

it("rejects unknown extraction runtimes and stale hosted provider rows before generating", async () => {
  const opts = { task: "extraction", system: "Find events", user: "Jazz" } as const;
  vi.stubEnv("GRAPEVINE_EXTRACT_RUNTIME", "codex");
  await expect(generateJSON(opts)).rejects.toThrow("GRAPEVINE_EXTRACT_RUNTIME");
  vi.stubEnv("GRAPEVINE_EXTRACT_RUNTIME", "basalt");
  mocks.settings.mockResolvedValue({ extractProvider: "codex" });
  await expect(generateJSON({ ...opts, model: "override" })).rejects.toMatchObject({
    code: "unsupported_provider",
  });
  expect(mocks.generateTyped).not.toHaveBeenCalled();
});
