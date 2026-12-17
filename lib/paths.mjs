/**
 * lib/paths.mjs — hub locations, env seams, backend URLs.
 * Split out of lib.mjs (security-first refactor, Phase 1). Zero dependencies.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

// this file lives in <HUB>/lib — HUB is the PARENT dir, not this module's dir
// (a verbatim copy of the old lib.mjs line would point every path into lib/)
export const HUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// L4E_TOOLS_DIR / L4E_STORE_DIR redirect the registry + stores — hermetic
// tests run in child processes with these pointed at temp dirs so they never
// touch the real store/ or tools/. Read at import time; set before import.
export const TOOLS_DIR = process.env.L4E_TOOLS_DIR ? path.resolve(process.env.L4E_TOOLS_DIR) : path.join(HUB, "tools");
export const STORE = process.env.L4E_STORE_DIR ? path.resolve(process.env.L4E_STORE_DIR) : path.join(HUB, "store");
export const RUNTIME_FILE = path.join(STORE, "runtime.json");
export const IDEAS_FILE = path.join(STORE, "ideas.json");
// the capsule registry (one descriptor per registered tool) and the premade
// chains built on top of it — both read by lib/, both generated/validated
// outside it (scripts/gen-site-registry.mjs, lib/templates.mjs)
export const CAPSULES_FILE = path.join(STORE, "capsules.json");
export const TEMPLATES_FILE = path.join(STORE, "templates.json");
export const MEMORY_FILE = path.join(STORE, "memory.jsonl");
export const OUTPUTS_DIR = path.join(STORE, "outputs");
export const LOGS_DIR = path.join(STORE, "logs");
export const LOGIC_FILE = path.join(STORE, "logic.json");
export const ORCH_DIR = path.join(STORE, "orchestrate");
// an ambient L4E_*_DIR (operator profile, inherited env) silently redirects
// every read/write — say so once, loudly, outside the test runner where it's expected
if ((process.env.L4E_TOOLS_DIR || process.env.L4E_STORE_DIR || process.env.L4E_P0_MEMORY) && !process.env.NODE_TEST_CONTEXT)
  console.error(`warn: L4E_*_DIR seam active — tools=${TOOLS_DIR} store=${STORE} (hub defaults NOT used)`);
// L4E_LMSTUDIO_BASE / L4E_OLLAMA_BASE redirect the LLM backends (test seam —
// lets tests point routeWish/llmChat at fakes instead of the real LM Studio)
export const LMSTUDIO_BASE = process.env.L4E_LMSTUDIO_BASE || "http://127.0.0.1:1234";
export const OLLAMA_BASE = process.env.L4E_OLLAMA_BASE || "http://127.0.0.1:11434";

// L4E_P0_MEMORY redirects the P0 mirror too — hermetic tests point it at a
// temp file so the mirror path is testable without E: (and never touches it)
export const P0_MEMORY = process.env.L4E_P0_MEMORY ? path.resolve(process.env.L4E_P0_MEMORY) : "E:\\P0\\memory.json"; // Root Memory Hub (may be absent)

// honor the LLM seams so seam'd tests/serve instances never probe the real
// backends (defaults are byte-identical to the old hardcoded urls)
export const BACKENDS = [
  { id: "lmstudio", label: "LM Studio", url: `${LMSTUDIO_BASE}/v1/models` },
  { id: "ollama", label: "Ollama", url: `${OLLAMA_BASE}/api/tags` },
];
