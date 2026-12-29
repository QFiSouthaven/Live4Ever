# Live4Ever Tool Belt — harness context

This folder is the **integration hub** for a personal tool belt: eight local-first
projects registered as tools that a harness (you) can discover, launch, and wire
together. The vision diagram is `EmbedThis.png` ("what do I want to do?" ->
tool selection -> output/save/send, with a data store, creative-idea pipeline,
and memory) — `docs/ARCHITECTURE.md` maps the diagram box-by-box. The hub itself
is **zero-dependency Node ESM** (no package.json — belt/lib/mcp/serve/scripts use
only Node built-ins + `node --test`); don't add npm deps here, tools carry their own.

## The belt

- `belt.mjs` / `belt.cmd` — CLI: `list | info | start <id|--all> | stop <id|--all> [--force] |
  status | doctor [--json] | logs <id> | call <id> <METHOD> <path> [body] [--start] [--allow-any-file]
  [--save [name] (warns before overwriting)] | route "wish" [--no-llm] | do "wish" [--dry-run] [--no-llm] [--no-build] | llm "prompt" | open <id> (waits up to ~2 min for the port) | watch [secs] |
  backup | report | serve | test [<id|--all>] | orchestrate <plan|run|status|collect> [--queue f] [--jobs N] [--dry-run] [--run id] |
  backends <list|key|register <name> <url> [key]|approve <id>|disable <id>|remove <id>|probe <id>|scan [--subnet=..] [--ports=a,b] [--approve]> |
  template <list|show|run> | json` (test with an id runs that
  tool's own suite, killed after 10 min if hung; backup nudges you to prune once
  `backups/` holds >10 snapshots; `json` dumps tools+ideas+backends for machine use). `call --start` auto-starts the tool and waits for its port (90s); `call` `@file` bodies are confined to the hub unless `--allow-any-file`; `doctor` counts an open port
  as an issue (exits 1 while tools are running), verifies the memory audit
  chain, and prints active `L4E_*` seams; `route` is the
  wish→tool router (LLM-assisted pick, lexical fallback); `do "wish"` is the one-shot
  wish→route→act path (app-builder wish → idea + detached verified build; other picks
  return a ready `belt call` hint); `orchestrate` is the queue-driven worker pool
  (headless `claude -p` workers from a queue file, argv spawn, state under
  `store/orchestrate/<runId>/` — gitignored; `plan`/`--dry-run` spawn nothing).
  `backends` is the external-LLM registry (halogen connection point): remote OpenAI-compatible
  servers register via `POST /connect/backend` (serve) carrying the registration key
  (`belt backends key`); every path probes `GET <base>/v1/models` before storing, and nothing
  joins the llmChat ladder until the operator approves it (`pending` until then; approved run
  between LM Studio and Ollama with a probed-model guard). `backends scan` is the auto-config:
  read-only LAN sweep of private /24s (SCAN_PORTS; `--subnet`/`--ports`/`--approve`, auto-approve
  hard-limited to private space) — the dashboard main page mirrors it as a registry panel +
  "scan LAN" button (`POST /api/backends-scan`, single-flight).
  `idea add|list|next|build [--dry-run|--async] [--no-verify]|show|link|status|export|import [--trust]` —
  `build` executes the idea: linkedActions (REST-path actions POSTed with the prompt,
  tools auto-started) or the drive-app-builder default. `import` STRIPS linkedActions
  unless `--trust` (which then drops actions naming unknown tools) — imported idea
  data is untrusted. Builder builds are
  compile-verified by default (export-app + verify-build job; "built" requires the
  verify not to fail — a file-less build has nothing to verify and also lands
  "built"; `--no-verify` trusts the builder's word).
  `remember "text" [--tool id] [--kind label]`, `memory [n] [--grep t] [--tool id]`
  (entries carry `tool`/`kind` tags; buildIdea auto-logs build outcomes), `output save|list|copy`,
  `add <path>` (draft manifest). `list/status --json` for machine use.
  `template list|show|run <id> [--seed "…"] [--dry-run]` runs a premade capsule chain from
  `store/templates.json`: `run` validates the chain against the capsule registry, materialises
  it as a Logic wish and records it in memory — it does NOT invoke the tools (the Logic layer
  plans; executing a chain is a separate decision, and a template that ran four tools to answer
  one question would be hard to undo). `run --dry-run` prints the plan and writes nothing.
- `lib.mjs` — façade re-exporting the split core `lib/` (import `./lib.mjs` for
  scripting either way): `lib/paths` (dirs + `L4E_*` seams), `lib/validate`
  (shared input guards — idea enums, bool coercion, text caps — used identically
  by CLI/serve/MCP), `lib/store` (atomic JSON + the mkdir lock), `lib/tools`
  (lifecycle: argv spawns, fail-closed kill, doctor), `lib/net` (loopback-pinned
  `restCall`), `lib/llm`, `lib/routing`, `lib/ideas`, `lib/wish`, `lib/memory`,
  `lib/capsules` (registry read side: `loadCapsules`/`getCapsule` + the `canFeed` port-match rule),
  `lib/templates` (premade chains over capsules: validate / plan / run),
  `lib/logic` (step-graph store + `runWishProgression` — the Logic layer),
  `lib/backends` (external-LLM registry: registration key, URL validation, probe, approval states, ladder rung)
  (`remember` + the SHA-256 audit chain + `verifyMemoryChain`). Public API
  unchanged: `loadTools`, `restCall`, `ensureUp`, `routeWish`, `doWish`,
  `llmChat`, `ideaNext`, `buildIdea`, `verifyBuilderBuild`, `toolLogPath`, `tailLog`, …
- `mcp/belt-mcp.mjs` — MCP server (stdio). Registered in `.mcp.json` here, and in
  Aether Shunt's `bridge/mcp-servers.json`. 24 tools incl. `belt_route`/`belt_do` (wish→tool
  selection), `belt_ensure_up` (start+wait-for-port), `belt_call` (REST to any tool
  by id, `autoStart` supported; rejects the CLI-only `@file` body form), `belt_stop`
  (`force` param for the fail-closed kill), `belt_llm`, `belt_logs`, `idea_next`,
  `idea_build`, `belt_add`, `belt_orchestrate` (worker pool; `run` returns the
  runId promptly via a detached supervisor).
- `tools/*.tool.json` — one manifest per tool: `id`, `path`, `run.argv` +
  `run.env`/`run.port`/`run.open`, `health` URL, `capabilities[]`, `requires`,
  `test.argv` (what `belt test <id>` runs), `status`, `notes` (gotchas — read
  them). Spawning is argv-native (`shell:false`, never a cmd.exe string); a
  manifest with only `run.cmd` is REFUSED at start unless it sets explicit
  `"shell": true` (doctor warns about both). npm/npx need the `.cmd` shims
  wrapped: `["cmd.exe","/c","npm.cmd",…]`. Add a tool by
  dropping a new manifest, or draft one by scanning a project: `belt add <path>
  [--write]` (read-only scan until `--write`, never overwrites).
- `store/` — `ideas.json` (creative-idea pipeline: complexity/mvp/eta + linked
  actions; a transient `ideas.json.lock/` dir appears during writes — cross-process
  lock, stolen after ~10s, not corruption), `memory.jsonl` (shared memory log,
  **SHA-256 audit-chained**: each entry carries `prev` = hash of the previous
  line + an `actor` tag (cli/mcp/dashboard/auto); legacy unchained lines are a
  legal prefix, `belt doctor` verifies the chain — never hand-edit this file;
  mirrored to `E:\P0\memory.json`
  only when that file exists with an `activityLog` array — E: absent or file
  missing → silently skipped, `mirrored:false`; security events (tool-start/kill/
  build-dispatch/do-dispatch) skip the mirror by design), `outputs/` (saved artifacts), `dashboard.token` (per-startup API token written by serve, gitignored),
`backends.json` + `backend-reg.key` (external-LLM registry + registration secret, both gitignored —
the registry may hold remote API keys; listings redact them), `runtime.json` (pids + argv/cwd, written under a transient `runtime.json.lock/` cross-process lock like ideas.json;
  dead-pid records auto-prune on every `belt status` — the store self-heals
  after crashes/reboots),
  `logs/` (captured stdout/stderr of belt-started tools),
  `capsules.json` (the **capsule registry** — one descriptor per registered tool: identity,
  `access{url,port,launchArgv}`, `ports{input,output}`, `invoke{via,call,body,reads}`,
  `requires`; sourced from `tools/*.tool.json` and consumed by
  `scripts/gen-site-registry.mjs`. A capsule is chainable only through its ports: a step's
  input must match a prior step's output, `text` being the universal port. `invoke.call` is
  recorded ONLY where a manifest documents the call — `via:"none"` + a `gap` note otherwise
  (apl-development has no functional route yet, so it cannot be chained); every capsule also
  names its resident `agent{name,role:"telemetry"}`),
  `templates.json` (premade capsule chains: `seed{port,label}` + ordered steps whose `from` is
  the seed or an earlier step — validated against `capsules.json`, then run as Logic wishes;
  a step's output is never stored, only read from the capsule it names, so a template cannot
  drift from the registry the way the landing page drifted from its tool list)
- `serve.mjs` — web dashboard on :4810 (`node serve.mjs`); the tabbed page is
  assembled by `ui/` modules (`ui/page.mjs` + `ui/tabs/<id>.mjs`, plus the standalone
  `ui/logic-page.mjs`/`ui/logic-view.mjs` pair served at `GET /logic`; frozen contract in
  `docs/UI-CONTRACT.md` — shell/styles/page are foundation-owned, tabs own their file, and
  only page/shell/logic-page may interpolate `${token}`/`${nonce}`). JSON API:
  `GET /api/state`; `GET /api/events` (SSE — `sse.mjs` broadcasts `event: changed` from every
  mutating endpoint; the shell's 5 s poll stays the fallback, the stream is an optimization
  never a dependency); `POST /api/start|stop|start-all|stop-all|idea|idea-status|
  idea-build|remember|logic-wish|backends-approve|backends-disable|backends-remove|backends-scan`,
  plus `/api/do {wish, dryRun?}` → doWish (the ideas panel's
  live wish box; single-flight — concurrent wishes get 409) and `GET /api/backends`
  (registry listing, keys redacted). Every `/api/*` call
  (GET too) is gated: Host allowlist → Origin allowlist → `x-belt-token` header
  matching `store/dashboard.token` (per-startup CSPRNG; stale tabs 401 → reload);
  foreign Host/Origin → 403; POSTs need `application/json` (415). The page's
  inline script runs under a per-startup CSP nonce.
- `scripts/belt-add.mjs` — the manifest generator behind `belt add` (spawned by the
  CLI and MCP `belt_add`); read-only against the scanned project until `--write`.
- `scripts/orchestrate.mjs` — the queue-driven worker pool behind `belt orchestrate`
  (argv-spawned headless `claude -p` workers, detached supervisor, state under
  `store/orchestrate/<runId>/`); `scripts/orchestrate.example.queue.json` is the sample queue.
- `scripts/services-toml.mjs` — belt → APL service-discovery sync
  (`%LOCALAPPDATA%\swarm\services.toml`; dry-run default, `--check`, `--write`).
- `scripts/gen-site-registry.mjs` — generates the qfinstall landing page's `src/projects.ts`
  from `store/capsules.json` (validates unique ids, port/invoke enums, and that a null
  `call` pairs with `via:"none"`; `--check` exits 1 on drift, `--yes` overwrites a
  hand-edited target). Reads the store through `lib/paths.mjs`, so `L4E_STORE_DIR` redirects it.
- `scripts/p0-synthesize.mjs` — runs the P0 Resolution Synthesis agent
  (`E:\P0\p1Oldcomp`) and pushes its verdict into the memory-hub HTTP API (:4820,
  start it first with `belt start memory-hub`).
- `test/belt.test.mjs` — `node --test test/belt.test.mjs` self-check (manifests, stores, MCP,
  restCall serialization, verify/doWish paths). Use the explicit file path; the dir arg fails here.
  One test only: `node --test --test-name-pattern="<substring>" test/belt.test.mjs`.
  Other core suites (same explicit-path rule): `test/logic.test.mjs` (Logic step-graph),
  `test/orchestrate.test.mjs` (worker pool), `test/backends.test.mjs` (external-LLM registry).
  Dashboard frontend pins: `test/ui.test.mjs` (foundation contract), `test/ui-<tab>.test.mjs`
  per tab, `test/sse.test.mjs` (push channel), `test/logic-ui.test.mjs` (standalone /logic).
- `triSpectra/` — the blind-judge introspection experiment (README-only, designed not yet
  built; spec mirrored in Belt memory as `kind=triSpectra`). Not a registered tool — no manifest.
- `.claude/commands/` — `/belt`, `/belt-start`, `/belt-idea`, `/belt-next`,
  `/belt-remember` slash commands.
- `docs/e2e/` — full reference set (start here for depth): `cli-reference.md`
  (every command/flag), `core-internals.md` (lib/* flows + accepted security
  residuals), `mcp-integration.md`
  (all 24 MCP tools + wiring), `tool-reference.md` (per-tool), `dashboard-and-data.md`
  (HTTP API + store formats), `runbook.md` (ops/troubleshooting); `docs/UI-CONTRACT.md`
  (the frozen tab/shell contract for the dashboard frontend). After editing
  any doc with `file.mjs:NNN` citations, run `node scripts/check-doc-refs.mjs` —
  it verifies every citation's target line actually contains the symbol cited.
- `docs/` beyond `e2e/`: `DASHBOARD.md` (page tour), `SERVICES-TOML.md` (APL sync),
  `MORNING-REPORT.md`/`EVENING-REPORT.md` (point-in-time reports), `ai-frontend-agents.md`
  and `eyecandy-research.md` (the 2026-12-15/16 frontend research the recent `ui/` commits came from).

## Registered tools (see `belt list` for live status)

| id | what | port |
|---|---|---|
| prompt-enhancer | 4-pass prompt enhancer (APL) — CLI `enhancer enhance "..."` | 8765 |
| round-robin | two-LLM dialogue (APL) | 8766 |
| apl-development | LLM code builder (APL) | 8767 |
| aether-shunt | Cognitive OS SPA (Shunt/Weaver/Foundry/Chat) | 3000 |
| aether-bridge | MCP daemon, mounts stdio MCP servers, shell/FS power | 4805 |
| drive-app-builder | app factory: spec -> build -> repair -> export | 3210 (FROZEN) |
| memory-hub | P0 file-based agent memory (E:\P0) — HTTP API via `belt start memory-hub` | 4820 |
| foundry-player | Python agent suite (supervisor/conductor/harness/GUI) | — |

Those eight manifests resolve to five upstream repos, linked into this repo as git
submodules under `vendors/`: `APL` (prompt-enhancer + round-robin + apl-development, one
repo whose subdirs the manifests name), `aether-shunt-version-3` (aether-shunt +
aether-bridge), `drive-app-builder`, `foundry-player` and `P0` (memory-hub). Each submodule
is pinned to the commit the belt actually runs — for `APL` and `aether-shunt-version-3` that
is the `windows-*` branch, not `main`, whose histories are unrelated to those copies.
`vendors/` is the link, **not** the runtime path: the manifests' `path` fields still name the
standalone working copies (`C:\Dev\Claude\Projects\...`, `/home/falki/projects/...`), so
`belt start` behaviour is unchanged. `qfinstall-site` and the stray
`C:\Users\Falki\round-robin` are deliberately not vendored.

## Shared substrate

- **LM Studio at `127.0.0.1:1234`** is the LLM backend nearly everything uses.
  Ollama at `:11434` is the fallback. Check with `belt status` before assuming.
- **Never load/pull/unload models on LM Studio.** This machine (the M5) is the host
  the harness itself runs on and model loading can wedge it — model management is
  strictly the operator's job. Read-only probing (`GET /v1/models`) is fine; if a
  needed model isn't loaded, report it and stop.
- Port map: 3000 shunt, 3210 appbuilder (frozen), 4805 bridge, 8765/8766/8767 APL,
  4820 memory-hub.
- Each tool has its own CLAUDE.md/AGENTS.md with project-specific rules — read
  them before editing inside a tool's directory. Notably: Aether Shunt's PRIME
  DIRECTIVE (agents act on the world, never on project source) and the frozen
  3210 port for appbuilder.

## Etiquette for harnesses

1. Use `belt start <id>` / `belt status` instead of hand-launching scripts —
   pids get tracked and `belt stop` works.
2. Don't hardcode paths; read `tools/*.tool.json`.
3. New idea? `belt idea add "..." --complexity X --mvp "..." --eta "..."` then
   `belt idea link <id> <tool> <action>` — that's the diagram's creative pipeline.
4. Learned something worth keeping? `belt remember "..."` (mirrors to P0 hub).
5. Outputs/artifacts: `belt output save <name> [file]`.
6. E: drive may be absent on other machines — memory-hub degrades gracefully.
7. From Git Bash, `belt call <id> GET /path` paths get MSYS-mangled — prefix
   with `MSYS_NO_PATHCONV=1` (PowerShell/cmd are fine).
8. `belt stop` verifies the kill landed and never kills a recycled pid (live
   process command line is checked against the record). The kill path fails
   closed: if the probe can't verify the pid, stop refuses ("kill blind") —
   verify the pid yourself, then `belt stop <id> --force`. Flags accept the
   `--flag=value` form on parseFlags commands (`idea add --mvp=a=b` keeps
   everything after the first `=`); remember/memory/doctor accept the `=` form
   on their own flags too (`belt remember x --tool=y`).
9. `L4E_TOOLS_DIR` / `L4E_STORE_DIR` / `L4E_P0_MEMORY` redirect the registry,
   stores, and P0 mirror (test seams) — if set in your environment the belt
   reads/writes those dirs, not the hub defaults (warns once at import).
   `L4E_BACKUP_DIR` redirects `belt backup`'s output root; `L4E_LMSTUDIO_BASE`/
   `L4E_OLLAMA_BASE` redirect the LLM backends; `L4E_LOCK_STALE_MS` sets the
   store-lock stale window == waiter budget (default 10000 ms); `L4E_SITE_DIR` points
   `scripts/gen-site-registry.mjs` at the qfinstall checkout (default
   `C:\Users\Falki\Documents\code`) (these do NOT trigger the import warning).
