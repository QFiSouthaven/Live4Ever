# Live4Ever — the Tool Belt

One command surface over every local project, so a human **or an AI harness**
can answer the diagram's first question — *"what do I want to do?"* — by picking
a tool, launching it, and wiring it to the others.

## Quick start

```bat
cd C:\Users\Falki\Documents\Live4Ever
belt list          :: every tool + live status
belt status        :: LLM backends (LM Studio/Ollama) + tool health
belt doctor        :: static checks: paths, deps, ports
belt start aether-shunt
belt start drive-app-builder
belt logs drive-app-builder      :: tail the captured log of a started tool
belt call drive-app-builder GET /api/health   :: REST through the registry
belt llm "hello belt"            :: one-shot chat against LM Studio
belt route "what I want to do"   :: wish -> best tool (LLM-assisted, lexical fallback)
belt do "what I want" --dry-run  :: wish -> route -> idea + detached verified build (or a ready call hint)
belt idea next                   :: next actionable idea (lowest complexity)
belt idea build <id> [--dry-run] :: hand an idea to drive-app-builder (the diagram's "Build from")
belt add <path>                  :: draft a manifest for a new project (--write to register)
belt memory --grep <text>        :: search the shared memory log
belt start --all / stop --all    :: boot or stop the whole belt
belt watch [secs]                :: live one-line status loop
belt backup                      :: snapshot hub state to backups/belt-<ts>/ (nudges to prune past 10)
belt test                        :: belt self-test
belt test <tool-id>              :: run a tool's OWN suite (pytest/harness/vitest/selftest; killed after 10 min)
belt test --all                  :: every tool suite, one scoreboard
belt open <id>                   :: start (waits up to ~2 min for the port) + open in browser
belt idea export [file] / import <file>  :: portable idea store
belt report                      :: markdown snapshot -> store/outputs/
belt serve                       :: web dashboard on http://127.0.0.1:4810
```

Add this folder to your PATH and `belt` works from anywhere.
Claude Code sessions opened here get slash commands: `/belt`, `/belt-start`,
`/belt-idea`, `/belt-next`, `/belt-remember`.

## What's in the belt

| tool | one-liner |
|---|---|
| `prompt-enhancer` | multi-pass prompt enhancer (Intent→Weakness→Rewrite→Score) |
| `round-robin` | two-LLM dialogue over LM Studio LM Link |
| `apl-development` | LLM code builder |
| `aether-shunt` | local-first "Cognitive OS" SPA (Shunt/Weaver/Foundry/Chat) |
| `aether-bridge` | MCP daemon: shell/FS power + mounts stdio MCP servers |
| `drive-app-builder` | app factory: spec → tasks → build → auto-repair → export |
| `memory-hub` | P0 file-based cross-project agent memory (E:\P0) |
| `foundry-player` | Python agent suite: supervisor, conductor, harness, GUI |

## Harness integration (the point of all this)

- **Claude Code**: open this folder — `.mcp.json` auto-equips the `live4ever-belt`
  MCP server (23 tools: list/start/stop/status/doctor, call, route/do, ensure_up,
  llm, logs, ideas, memory, outputs, add), and `CLAUDE.md` loads the belt context
  automatically.
- **Aether Shunt**: the belt is registered in `bridge/mcp-servers.json`, so the
  Shunt sees belt tools through its own bridge. The Foundry player's MCP servers
  (`foundry-harness` 9 tools, `foundry-conductor` 4 tools) are mounted there too
  — the bridge serves 6 servers / 50 tools to Aether.
- **Anything else**: `mcp/belt-mcp.mjs` is a zero-dependency stdio MCP server —
  point any MCP client at `node mcp/belt-mcp.mjs`.

## Extras

- `serve.mjs` — web dashboard (`node serve.mjs` → :4810): tool cards with
  start/stop, ideas table, memory feed, outputs. See `docs/DASHBOARD.md`.
- `scripts/services-toml.mjs` — syncs the belt registry into APL's service
  discovery file (`%LOCALAPPDATA%\swarm\services.toml` — note: LOCALAPPDATA,
  the APL docs' %APPDATA% claim is wrong). Dry-run default; `--check`, `--write`.
  See `docs/SERVICES-TOML.md`.
- **P0 memory hub HTTP API**: `belt start memory-hub` → :4820 — GET/POST the
  hub + project memories over HTTP (`E:\P0\memory-api.js`).
- `scripts/p0-synthesize.mjs` — runs the P0 Resolution Synthesis agent
  (`E:\P0\p1Oldcomp`) and pushes its verdict into the memory-hub API (:4820).
- `test/belt.test.mjs` — `node --test test/belt.test.mjs` self-check (use the
  explicit file path; the dir arg fails here): manifests, idea store, MCP
  handshake, restCall serialization, verify/doWish paths, generator, syntax gates.

## The stores (from the diagram)

- `store/ideas.json` — creative ideas with complexity / MVP / ETA and linked
  actions: `belt idea add "..." --complexity med --mvp "..." --eta "2h"`,
  `belt idea link <id> <tool> <action>`, `belt idea status <id> building`.
- `store/memory.jsonl` — shared memory log (`belt remember "..."`), mirrored to
  the P0 Root Memory Hub (`E:\P0\memory.json`) when the drive is mounted.
- `store/outputs/` — saved artifacts (`belt output save report.md notes.txt`).

## Layout

```
belt.mjs / belt.cmd   CLI entry
lib.mjs               shared core (CLI + MCP server both use it)
mcp/belt-mcp.mjs      MCP server for harnesses
tools/*.tool.json     one manifest per tool — add tools by adding a file
store/                ideas, memory, outputs, runtime pids
docs/ARCHITECTURE.md  how this maps to EmbedThis.png
docs/e2e/             full reference set: CLI, internals, MCP, tools, dashboard/data, runbook
docs/MORNING-REPORT.md / docs/EVENING-REPORT.md  integration + enhancement pass reports
```
