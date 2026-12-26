import { readdir, readFile } from "node:fs/promises";
import { z } from "zod";
import { model_profileSchema } from "../llm/generated.js";
import type { LlmRuntime } from "../llm/runtime.js";
import { GLIMMER_MODEL } from "../llm/extraction.js";

// The versioned profile schema names only the legacy runtimes. Reuse every
// other constraint and require the single dedicated alias for this profile.
const basaltProfile = model_profileSchema.extend({
  served: z
    .array(z.object({ runtime: z.literal("basalt"), model: z.literal(GLIMMER_MODEL) }).strict())
    .length(1),
});

const dir = new URL("../../../llm/evals/profiles/", import.meta.url);

export type ModelProfile = z.infer<typeof model_profileSchema>;
export type ProfileGates = NonNullable<ModelProfile["gates"]>;

/**
 * The thresholds a judged run has to clear, from the reviewed profile of the model
 * family that generated and judged it. Thresholds can be carried forward, but a
 * model with no reviewed profile has none, and the run stops.
 *
 * The Python gate reads the same files (llm/grapevine_llm/profiles.py) and checks
 * the rules a schema cannot: one profile per model, and agreement with the manifest.
 */
export async function reviewedGates(runtime: LlmRuntime, model: string): Promise<ProfileGates> {
  const files = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  for (const name of files) {
    const schema = name === "glimmer1.5.json" ? basaltProfile : model_profileSchema;
    const profile = schema.parse(JSON.parse(await readFile(new URL(name, dir), "utf8")));
    if (!profile.served.some((s) => s.runtime === runtime && s.model === model)) continue;
    if (profile.status === "reviewed" && profile.gates) return profile.gates;
    break;
  }
  throw new Error(`No reviewed profile for ${model} on ${runtime}`);
}
