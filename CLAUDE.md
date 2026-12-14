# Live4Ever Tool Belt — harness context

This folder is the **integration hub** for a personal tool belt: eight local-first
projects registered as tools that a harness (you) can discover, launch, and wire
together. The vision diagram is `EmbedThis.png` ("what do I want to do?" ->
tool selection -> output/save/send, with a data store, creative-idea pipeline,
and memory) — `docs/ARCHITECTURE.md` maps the diagram box-by-box. The hub itself
is **zero-dependency Node ESM** (no package.json — belt/lib/mcp/serve/scripts use
only Node built-ins + `node --test`); don't add npm deps here, tools carry their own.

## The belt

- `belt.mjs` / `belt.cmd` — CLI: `list | info | start <id|--all> | stop <id|--all> |
  status | doctor [--json] | logs <id> | call <id> <METHOD> <path> [body] [--start]
  [--save [name] (warns before overwriting)] | route "wish" [--no-llm] | do "wish" [--dry-run] [--no-llm] [--no-build] | llm "prompt" | open <id> (waits up to ~2 min for the port) | watch [secs] |
  backup | report | serve | test [<id|--all>] | json` (test with an id runs that
  tool's own suite, killed after 10 min if hung; backup nudges you to prune once
  `backups/` holds >10 snapshots; `json` dumps tools+ideas+backends for machine use). `call --start` auto-starts the tool and waits for its port (90s); `doctor` counts an open port
  as an issue, so it exits 1 while tools are running; `route` is the
  wish→tool router (LLM-assisted pick, lexical fallback); `do "wish"` is the one-shot
  wish→route→act path (app-builder wish → idea + detached verified build; other picks
  return a ready `belt call` hint).
  `idea add|list|next|build [--dry-run|--async] [--no-verify]|show|link|status|export|import` —
  `build` executes the idea: linkedActions (REST-path actions POSTed with the prompt,
  tools auto-started) or the drive-app-builder default. Builder builds are
  compile-verified by default (export-app + verify-build job; "built" requires the
  verify not to fail — a file-less build has nothing to verify and also lands
  "built"; `--no-verify` trusts the builder's word).
  `remember "text" [--tool id] [--kind label]`, `memory [n] [--grep t] [--tool id]`
  (entries carry `tool`/`kind` tags; buildIdea auto-logs build outcomes), `output save|list|copy`,
  `add <path>` (draft manifest). `list/status --json` for machine use.
- `lib.mjs` — shared core (import it for scripting: `loadTools`, `restCall`,
  `ensureUp`, `routeWish`, `doWish` (wish→route→idea/act), `llmChat` (LM Studio→Ollama fallback + model ladder),
  `ideaNext`, `buildIdea`, `verifyBuilderBuild` (export+compile-verify a builder
app), `toolLogPath`, `tailLog`, …)
- `mcp/belt-mcp.mjs` — MCP server (stdio). Registered in `.mcp.json` here, and in
  Aether Shunt's `bridge/mcp-servers.json`. 23 tools incl. `belt_route`/`belt_do` (wish→tool
  selection), `belt_ensure_up` (start+wait-for-port), `belt_call` (REST to any tool
  by id, `autoStart` supported), `belt_llm`, `belt_logs`, `idea_next`, `idea_build`,
  `belt_add`.
- `tools/*.tool.json` — one manifest per tool: `id`, `path`, `run.cmd`/`run.port`/
  `run.open`, `health` URL, `capabilities[]`, `requires`, `test.cmd` (what
  `belt test <id>` runs), `status`, `notes` (gotchas — read them). Add a tool by
  dropping a new manifest, or draft one by scanning a project: `belt add <path>
  [--write]` (read-only scan until `--write`, never overwrites).
- `store/` — `ideas.json` (creative-idea pipeline: complexity/mvp/eta + linked
  actions; a transient `ideas.json.lock/` dir appears during writes — cross-process
  lock, stolen after 5s, not corruption), `memory.jsonl` (shared memory log; mirrored to `E:\P0\memory.json`
  only when that file exists with an `activityLog` array — E: absent or file
  missing → silently skipped, `mirrored:false`), `outputs/` (saved artifacts), `runtime.json` (pids, written under a transient `runtime.json.lock/` cross-process lock like ideas.json;
  dead-pid records auto-prune on every `belt status` — the store self-heals
  after crashes/reboots),
  `logs/` (captured stdout/stderr of belt-started tools).
- `serve.mjs` — web dashboard on :4810 (`node serve.mjs`). JSON API:
  `GET /api/state`; `POST /api/start|stop|start-all|stop-all|idea|idea-status|
  idea-build|remember`, plus `/api/do {wish, dryRun?}` → doWish (the ideas panel's
  live wish box).
- `scripts/belt-add.mjs` — the manifest generator behind `belt add` (spawned by the
  CLI and MCP `belt_add`); read-only against the scanned project until `--write`.
- `scripts/services-toml.mjs` — belt → APL service-discovery sync
  (`%LOCALAPPDATA%\swarm\services.toml`; dry-run default, `--check`, `--write`).
- `scripts/p0-synthesize.mjs` — runs the P0 Resolution Synthesis agent
  (`E:\P0\p1Oldcomp`) and pushes its verdict into the memory-hub HTTP API (:4820,
  start it first with `belt start memory-hub`).
- `test/belt.test.mjs` — `node --test test/belt.test.mjs` self-check (manifests, stores, MCP,
  restCall serialization, verify/doWish paths). Use the explicit file path; the dir arg fails here.
  One test only: `node --test --test-name-pattern="<substring>" test/belt.test.mjs`.
- `.claude/commands/` — `/belt`, `/belt-start`, `/belt-idea`, `/belt-next`,
  `/belt-remember` slash commands.
- `docs/e2e/` — full reference set (start here for depth): `cli-reference.md`
  (every command/flag), `core-internals.md` (lib.mjs flows), `mcp-integration.md`
  (all 23 MCP tools + wiring), `tool-reference.md` (per-tool), `dashboard-and-data.md`
  (HTTP API + store formats), `runbook.md` (ops/troubleshooting).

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
   process command line is checked against the record). Flags accept the
   `--flag=value` form on parseFlags commands (`idea add --mvp=a=b` keeps
   everything after the first `=`); remember/memory/doctor accept the `=` form
   on their own flags too (`belt remember x --tool=y`).
9. `L4E_TOOLS_DIR` / `L4E_STORE_DIR` / `L4E_P0_MEMORY` redirect the registry,
   stores, and P0 mirror (test seams) — if set in your environment the belt
   reads/writes those dirs, not the hub defaults (warns once at import).
   `L4E_BACKUP_DIR` redirects `belt backup`'s output root; `L4E_LMSTUDIO_BASE`/
   `L4E_OLLAMA_BASE` redirect the LLM backends (these three do NOT trigger the
   import warning).
