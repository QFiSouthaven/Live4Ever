/**
 * lib.mjs — shared core of the Live4Ever tool belt (façade).
 * Used by belt.mjs (CLI), serve.mjs (dashboard), mcp/belt-mcp.mjs (MCP server),
 * and scripts/. Zero dependencies.
 *
 * Phase 1 of the security-first refactor split the implementation into lib/*
 * domain modules; this file re-exports them all so every consumer keeps
 * importing from "./lib.mjs" unchanged (both `import * as lib` and named
 * imports resolve through `export *`).
 *
 *   lib/paths.mjs    hub locations, L4E_* env seams, backend URLs
 *   lib/validate.mjs shared input guards (enums, bool coercion, text caps)
 *   lib/store.mjs    readJson/writeJson + the cross-process mkdir lock
 *   lib/tools.mjs    registry, process lifecycle, status/doctor, backups
 *   lib/net.mjs      httpRequest + loopback-pinned restCall
 *   lib/llm.mjs      llmChat (LM Studio ladder + Ollama fallback)
 *   lib/routing.mjs  scoreTools + routeWish
 *   lib/ideas.mjs    idea store + buildIdea/verifyBuilderBuild
 *   lib/wish.mjs     doWish (wish → route → act)
 *   lib/memory.mjs   remember/memoryTail + the output store
 *   lib/logic/graph.mjs       step-graph store (Logic layer, idea-mxnp3y36)
 *   lib/logic/progression.mjs runWishProgression — the law-of-progression loop
 */
export * from "./lib/paths.mjs";
export * from "./lib/validate.mjs";
export * from "./lib/store.mjs";
export * from "./lib/tools.mjs";
export * from "./lib/net.mjs";
export * from "./lib/llm.mjs";
export * from "./lib/backends.mjs";
export * from "./lib/routing.mjs";
export * from "./lib/ideas.mjs";
export * from "./lib/wish.mjs";
export * from "./lib/memory.mjs";
export * from "./lib/capsules.mjs";
export * from "./lib/templates.mjs";
export * from "./lib/logic/graph.mjs";
export * from "./lib/logic/progression.mjs";
