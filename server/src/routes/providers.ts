/**
 * The local runtimes for chat and extraction, and where MCP clients
 * connect. Both feed Admin, Providers, so both are admin-only.
 */
import { Router } from "express";
import { requireAdmin } from "../auth.js";
import { BASALT_BASE_URL, GLIMMER_MODEL, extractRuntime } from "../llm/extraction.js";
import { llmBase, llmModel, llmRuntime, runtimeLabel, runtimeVersion } from "../llm/runtime.js";
import { MCP_ENDPOINT, mcpAuthMode } from "../mcp.js";
import { store } from "../store.js";
import type { LocalRuntimeStatus, McpInfo } from "../types.js";
import { apiOrigin } from "../urls.js";

export const providers = Router();

// /health is a router probe. It never loads a model, and an answering router
// alone cannot establish that the GPU has enough memory to run Glimmer.
async function extractionStatus(): Promise<LocalRuntimeStatus["extraction"]> {
  if (extractRuntime() !== "basalt") return undefined;
  const status: NonNullable<LocalRuntimeStatus["extraction"]> = {
    id: "basalt",
    model: GLIMMER_MODEL,
    routerAvailable: false,
    lastStatus: null,
  };
  try {
    const response = await fetch(`${BASALT_BASE_URL}/health`, {
      signal: AbortSignal.timeout(2000),
      redirect: "error",
    });
    if (!response.ok) return status;
    const info = (await response.json()) as { service?: string; lastGlimmerStatus?: number };
    if (info.service !== "basalt-codex-search") return status;
    status.routerAvailable = true;
    if (typeof info.lastGlimmerStatus === "number" && Number.isInteger(info.lastGlimmerStatus)) {
      status.lastStatus = info.lastGlimmerStatus;
    }
  } catch {
    // Chat remains available if the extraction router is offline.
  }
  return status;
}

providers.get("/api/runtime", requireAdmin, async (_req, res) => {
  const url = await llmBase();
  const [version, extraction, settings] = await Promise.all([
    runtimeVersion(url),
    extractionStatus(),
    store.settings(),
  ]);
  const status: LocalRuntimeStatus = {
    id: llmRuntime(),
    name: runtimeLabel(),
    url,
    version,
    model: llmModel(settings.model),
    extraction,
  };
  res.json(status);
});

providers.get("/api/mcp/info", requireAdmin, (_req, res) => {
  // /mcp is served by this express app directly (not proxied through the web
  // origin), so an MCP client connects to the API origin.
  const url = `${apiOrigin()}${MCP_ENDPOINT}`;
  const info: McpInfo = {
    url,
    transport: "http",
    // "oauth": clients sign in via the Supabase-backed consent flow (or send
    // AGENT_API_KEY as a header for headless scripts). "open": MCP_OPEN=1.
    auth: mcpAuthMode(),
    connectorUrl: url,
  };
  res.json(info);
});
