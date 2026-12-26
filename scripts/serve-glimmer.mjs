// Dedicated, on-demand Glimmer service for Grapevine. It has its own port,
// context and idle timeout, independent of any shared Codex configuration.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(await readFile(join(root, "llm/evals/models.basalt.json"), "utf8"));
const engine = process.env.GRAPEVINE_BASALT_ENGINE;
const pack = process.env.GRAPEVINE_BASALT_PACK;

async function verify(file, digest, variable) {
  if (!file || !isAbsolute(file)) throw new Error(variable + " must be an absolute path");
  const hash = createHash("sha256");
  for await (const data of createReadStream(file)) hash.update(data);
  if (hash.digest("hex") !== digest)
    throw new Error(variable + " differs from the Glimmer manifest");
}

await verify(engine, manifest.engine_sha256, "GRAPEVINE_BASALT_ENGINE");
await verify(pack, manifest.generation.digest, "GRAPEVINE_BASALT_PACK");
const windows = process.platform === "win32";
const runtime = dirname(dirname(engine));
const python =
  process.env.GRAPEVINE_BASALT_PYTHON ||
  join(runtime, ".venv", windows ? "Scripts/python.exe" : "bin/python");
const folder = join(root, "server/.cache/basalt");
await mkdir(folder, { recursive: true });
const config = join(folder, "glimmer.json");
await writeFile(
  config,
  JSON.stringify(
    {
      version: 2,
      models: [
        {
          model: pack,
          alias: manifest.generation.served_name,
          gpu: "0",
          vision: "dynamic",
          "max-running": 1,
          "idle-unload": 45,
        },
      ],
      engine: {
        "max-context": 131072,
        kv: "int8",
        spec: 16,
        "vram-reserve-mib": 1024,
        "ram-reserve-mib": 2048,
        "checkpoint-pool-mib": 1024,
      },
      server: { host: "127.0.0.1", port: 18098, lazy: true },
    },
    null,
    2,
  ) + "\n",
);

// Do not forward API keys, accounts or server secrets from server/.env.
const env = {};
for (const key of [
  "SystemRoot",
  "WINDIR",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramFiles",
  "TEMP",
  "TMP",
  "HOME",
  "LD_LIBRARY_PATH",
  "CUDA_PATH",
  "PATH",
]) {
  if (process.env[key]) env[key] = process.env[key];
}
env.PATH = [process.env.GRAPEVINE_BASALT_LIBS, env.PATH].filter(Boolean).join(delimiter);
const action = process.argv.includes("--check") ? "doctor" : "serve";
const processHandle = spawn(engine, [action, "--config", config, "--python", python], {
  cwd: runtime,
  stdio: "inherit",
  windowsHide: true,
  env,
});
processHandle.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
