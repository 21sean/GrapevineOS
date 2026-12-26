import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { judge } from "../src/evals/judge.js";
import { GLIMMER_BASE_URL } from "../src/llm/runtime.js";

const verify = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: verify }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("requires the Python pin checks and the served Glimmer checkpoint before judging", async () => {
  vi.stubEnv("GRAPEVINE_LLM_RUNTIME", "basalt");
  vi.stubEnv("GRAPEVINE_LLM_BASE_URL", GLIMMER_BASE_URL);
  vi.stubEnv("GRAPEVINE_LLM_MODEL", undefined);
  const pins = JSON.parse(
    await readFile(new URL("../../llm/evals/models.basalt.json", import.meta.url), "utf8"),
  );
  let model = pins.generation.served_name;
  const fetch = vi.fn(async (url: string) =>
    Response.json(
      url.endsWith("/v1/models")
        ? { data: [{ id: model, owned_by: "basalt", basalt: { kv: "int8" } }] }
        : { service: "basalt", model, startup: { state: "ready" }, dialects: ["/v1/responses"] },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  verify.mockImplementationOnce((_exe, _args, _options, callback) =>
    callback(new Error("pack mismatch")),
  );
  await expect(judge()).rejects.toThrow("pack mismatch");
  expect(fetch).not.toHaveBeenCalled();
  verify.mockImplementation((_exe, _args, _options, callback) =>
    callback(null, { stdout: JSON.stringify(pins) }),
  );
  await expect(judge()).resolves.toMatchObject({
    model: { name: "glimmer1.5:30b", baseUrl: GLIMMER_BASE_URL },
  });
  expect(verify).toHaveBeenCalledWith(
    expect.any(String),
    ["-m", "grapevine_llm.pins"],
    expect.objectContaining({ windowsHide: true }),
    expect.any(Function),
  );
  model = "wrong-checkpoint";
  await expect(judge()).rejects.toThrow("Pinned Glimmer service unavailable");
});
