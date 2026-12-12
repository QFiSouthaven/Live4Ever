# Belt hardening — 2026-12-11

Two rounds: a `/code-review` pass (10 findings) then a 4-subagent audit loop
(lib/belt, serve, mcp/scripts, docs/manifests/test-gaps — 32 findings). Every
finding verified against code before fixing. `node --test test/belt.test.mjs`
18/18 after each batch; riskier fixes smoke-tested live.

## Round 1 — code review

- lib.mjs `buildIdea`: stale-store clobber fixed (saveIdea() re-loads store at
  every write — mid-build idea adds no longer erased); failed compile-verify
  now returns ok:false (CLI exit 1, MCP ok:false, dashboard logs FAILED);
  generating marker written BEFORE cold-start wait; failBuild retires it.
- serve.mjs: "building" dead-end now shows retry-build button; /api/idea-build
  409s while a live marker is fresh; Doctor panel no longer flags running
  tools' ports as broken.
- scripts/p0-synthesize.mjs: exits on agent failure; refuses stale
  synthesis-result.json (mtime vs run start); derives CANON/API from the
  memory-hub manifest instead of hardcoding.
- belt.mjs: `idea export` mkdirs dest; `idea import` clean error on bad JSON.
- mcp: belt_llm description updated (model ladder + Ollama fallback).
- test: doWish test uses a fixture catalog (routeWish/doWish gained `tools`
  option) so manifest rewording can't break belt test.

## Round 2 — 4-agent audit loop

Security / protocol:
- lib.mjs `saveOutput`: path-traversal guard (MCP output_save could write ANY
  file via ../../ names) + mkdirs subdirs. Verified blocked.
- mcp: bare `null` stdin line no longer kills the server (-32600 reply);
  tools/call as a notification no longer executes-and-responds.
- lib.mjs `buildIdea`: progress console.log moved to onLog callback — raw text
  no longer pollutes the MCP JSON-RPC stdout channel (belt CLI passes a logger).

Durability / correctness:
- lib.mjs `writeJson`: tmp+rename atomic write (crash can't truncate stores);
  `readJson` warns loudly on corrupt-but-present store instead of silent
  fallback.
- lib.mjs `startTool`: refuses double-spawn while a tracked pid is alive
  (cold-start race orphaned the first process).
- lib.mjs `addIdea`: collision-safe ids (same-ms adds got duplicate ids).
- lib.mjs `httpRequest`: invalid HTTP method returns {status:0} (never-throws
  contract kept — swapped METHOD/path no longer dumps a stack).
- lib.mjs `doctorAll`: resolves manifest paths HUB-relative like startTool.
- lib.mjs `buildIdea` linkedActions path: writes live "executing" marker so
  dashboard + 409 guard cover linked-action builds too.
- belt.mjs: `commands` dispatch uses hasOwnProperty (belt __proto__ shows
  usage); `idea add` rejects flag-as-title; `idea link` requires tool arg;
  `idea import` rejects entries without string ids (they bricked idea list);
  `call --save` sanitizes Windows-invalid filename chars.
- serve.mjs: remember button disabled during POST (held-Enter duplicated
  entries); null JSON body → treated as {} (was 500); idea-status enum
  validation; already-built pre-check → 400; build.response (all generated
  source) stripped from /api/state payload; esc() on t.port; client/server
  agree on stale-marker aging for garbage startedAt.
- scripts/p0-synthesize: memoryPath prefix match is path-boundary aware
  (p1Oldcomp no longer matches p1Oldcomp_v2); /memory non-JSON guard; only
  2xx issue POSTs counted as pushed.
- scripts/services-toml: --check now flags unparsable [services] lines that
  --write would silently drop (verified exit 1).
- scripts/belt-add: trailing --id/--port error instead of silent no-op;
  port regex needs word boundary ("export 5173" no longer a phantom port).

Docs:
- ARCHITECTURE.md + README: bridge counts 18→23 belt tools, 45→50 total.
- tools/memory-hub.tool.json: removed self-contradicting "No HTTP API" note.
- docs/DASHBOARD.md: /api/do row, verify flag, new build-progress UI text,
  doctor port-conflict clarification.
- CLAUDE.md/README (earlier): MCP 23 tools, test cmd path, belt json,
  p0-synthesize, zero-dep rule, LM Studio operator-only rule, eight tools.

## Queued for next iteration (test gaps found by audit)

Regression tests to add: stopTool ghost-pid handling; restCall guards
(full-URL reject, no-port tool, @file body, BOM strip, bad-JSON reject);
services-toml --check/--write/--out exit-code contract; buildIdea guards
(already-built, linkedActions dry-run shape, unregistered tool); addIdea
uniqueness; saveOutput traversal; MCP null-line survival.
