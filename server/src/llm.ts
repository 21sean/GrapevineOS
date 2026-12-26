import { store } from "./store.js";
import { BASALT_TARGET, extractRuntime } from "./llm/extraction.js";
import { generateTyped, LlmGateError, type Priority } from "./llm/gateway.js";
import { llmBase, llmModel } from "./llm/runtime.js";
import type { Output, ValidationContext } from "./llm/generated.js";

type EventTask = "extraction" | "rating" | "enrichment" | "verification";

export async function generateJSON<T extends EventTask>(opts: {
  task: T;
  system: string;
  user: string;
  model?: string;
  context?: ValidationContext;
  /** Set to "interactive" when a person is waiting on this call, as with a paste preview. */
  priority?: Priority;
}): Promise<Output<T>> {
  const settings = await store.settings();
  // The persisted "ollama" slot denotes local execution. Old hosted CLI
  // selections stay disabled even when a caller supplies a model override.
  if (settings.extractProvider !== "ollama") {
    throw new LlmGateError("unsupported_provider", "Structured inference requires a local runtime");
  }
  const target =
    extractRuntime() === "basalt"
      ? BASALT_TARGET
      : { model: llmModel(opts.model || settings.model), baseUrl: await llmBase() };
  return generateTyped({
    task: opts.task,
    context: opts.context,
    ...target,
    // Extraction, rating and discovery can wait for a person: see llm/scheduler.ts.
    priority: opts.priority ?? "background",
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ],
  });
}
