# Operations runbook

Day-to-day operations for the Live4Ever tool belt: first-time setup, the daily loop, health checks, testing, backup, and troubleshooting. Read [cli-reference.md](./cli-reference.md) for the full command surface, [core-internals.md](./core-internals.md) for how `lib.mjs` works, [tool-reference.md](./tool-reference.md) for per-tool detail, [mcp-integration.md](./mcp-integration.md) for harness wiring, and [dashboard-and-data.md](./dashboard-and-data.md) for `serve.mjs` and the stores.

## 1. Prerequisites

- **Node.js** — this machine runs **v24.21.0** (`node --version`). The hub itself is zero-dependency ESM: `belt.mjs`, `lib.mjs`, `serve.mjs`, and `mcp/belt-mcp.mjs` import only Node built-ins (`node:fs`, `node:path`, `node:http`, `node:net`, `node:child_process`, `node:url`) plus the built-in `node --test` runner. There is no `package.json` in the hub — do not add npm deps here; each registered tool carries its own dependencies (venvs, `node_modules`).
- **LM Studio at `http://127.0.0.1:1234`** — the primary LLM backend. The belt probes `GET /v1/models` (read-only). `belt llm`, `belt route`, and `belt do` use it first.
- **Ollama at `http://127.0.0.1:11434`** — fallback only, probed via `GET /api/tags`. Harmless when down while LM Studio is up.
- **E: drive (optional)** — `belt remember` mirrors entries into `E:\P0\memory.json` (P0 Root Memory Hub) when mounted. Everything works without it; the mirror is silently skipped.
- **Tool dependencies live with the tools** — APL tools need their `.venv`, Node tools need `node_modules`, drive-app-builder needs its checkout at the path in its manifest. `belt doctor` checks all of this (see §4).

Hard rule: **never load, pull, or unload models on LM Studio.** This machine hosts the harness itself and model management can wedge it. Model management is strictly the operator's job. Read-only probing is fine; if a needed model isn't loaded, report it and stop.

## 2. Setup

1. **Clone/keep the hub at `C:\Users\Falki\Documents\Live4Ever`.** Tool manifests (`tools\*.tool.json`) reference sibling checkouts by absolute path (`C:\Dev\Claude\Projects\...`, `E:\P0`); if you relocate the hub or a tool, update the manifests — `belt doctor` flags any `path missing`.
2. **Add the folder to PATH** so `belt` works anywhere. PowerShell (user scope, new shells pick it up):
   ```powershell
   [Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path","User") + ";C:\Users\Falki\Documents\Live4Ever", "User")
   ```
   The `belt.cmd` wrapper is one line — `node "%~dp0belt.mjs" %*` — so it works from any directory.
3. **Verify the install:**
   ```bat
   belt list          :: every tool + live status
   belt doctor        :: static checks: paths, deps, ports
   belt status        :: live probes: LLM backends + tool health
   ```
4. **Claude Code in this folder auto-equips the belt.** The project `.mcp.json` registers the `live4ever-belt` MCP server (`node mcp/belt-mcp.mjs`, 23 tools), `CLAUDE.md` loads the belt context, and `/belt`, `/belt-start`, `/belt-idea`, `/belt-next`, `/belt-remember` slash commands are available.
5. **Register the belt for other Claude Code projects** (user scope; the server resolves its own hub path, so cwd doesn't matter):
   ```bat
   claude mcp add --scope user live4ever-belt -- node "C:\Users\Falki\Documents\Live4Ever\mcp\belt-mcp.mjs"
   ```
   Any other MCP client can mount the same stdio server: `node mcp/belt-mcp.mjs`.

## 3. Daily loop

1. `belt status` — check LM Studio/Ollama and which tools are up. This also prunes dead runtime records (see §7).
2. `belt start <id>` — launch what you need (`--all` boots everything startable). Already-listening tools are adopted, not double-spawned.
3. `belt open <id>` — start if needed (waits up to 60 s for the port, then polls up to 60 s more) and open the tool in the browser.
4. `belt call <id> GET /api/health` — REST through the registry; add `--start` to auto-start and wait for the port, `--save [name]` to drop the response into `store\outputs\` (warns before overwriting).
5. `belt logs <id> [n]` — tail the captured log of a belt-started tool (default last 40 lines).
6. `belt watch [secs]` — live one-line status loop (default every 5 s, minimum 2 s): backends + tool dots, Ctrl+C to stop.
7. `belt report` — markdown snapshot (backends, tools, doctor, last `belt test --all` scoreboard, ideas, recent memory) into `store\outputs\report-<date>.md`.
8. `belt serve` — web dashboard on `http://127.0.0.1:4810` (foreground, Ctrl+C to stop). See [dashboard-and-data.md](./dashboard-and-data.md).

Wish workflow (the diagram's pipeline): `belt route "what I want to do"` (LLM-assisted pick, lexical fallback, `--no-llm` to force lexical), `belt do "wish" [--dry-run]` (route → idea + detached verified build for app-builder picks, or a ready `belt call` hint), `belt idea add|next|build|...`, `belt remember "..."` / `belt memory [n] [--grep t]`. Full syntax in [cli-reference.md](./cli-reference.md).

## 4. Health checks & diagnostics

Two complementary views — run both when something feels off:

- **`belt doctor [--json]` — static checks, no live traffic** (plus a free-port probe). Per tool: manifest path exists, `node_modules` present when `requires.node_modules`, `.venv` when `requires.venv`, required `env_file`s present, and `run.port` free (a taken port is reported as `port :N already in use (already running?)`). Exits non-zero when problems exist.
- **`belt status [--json]` — live probes.** Checks LM Studio (`/v1/models`) and Ollama (`/api/tags`), then each tool's `health` URL (falling back to a TCP probe of `run.port`). Side effect: prunes dead-pid records from `store\runtime.json`, so the store self-heals after crashes and reboots.
- `belt list --json` / `belt json` — machine-readable state for scripts.

**Logs:** every belt-started tool's stdout+stderr is captured to `store\logs\<id>.log` (the id is basename-sanitized, so ids can't escape the log dir). Read them with `belt logs <id> [n]` — it tails efficiently even for huge logs. Detached idea builds log to `store\logs\build-<idea-id>.log` (`belt logs build-<idea-id> 100`). Logs never rotate; `store\logs\` is gitignored and excluded from backups.

## 5. Testing

Three levels:

1. **Belt self-test** — `belt test` (equivalent to `node --test test/belt.test.mjs`). ~80 tests: manifest integrity, idea-store round-trip, MCP handshake, restCall serialization, verify/doWish paths, services-toml generator, syntax gates. **Use the explicit file path — the bare `node --test test/` dir arg fails on this setup.** Rule: don't run it while an idea-build is in flight (dashboard or CLI) — its merge-writes land after the store snapshot/restore tests clean up.
2. **Single test** — filter by name substring:
   ```bat
   node --test test/belt.test.mjs --test-name-pattern="manifest"
   ```
3. **Per-tool suites** — `belt test <id>` runs the tool's own `test.cmd` from its manifest (pytest / `npm run test:run` / `npm run harness` / vitest / `run.bat --selftest`), killed after 10 minutes if hung. `belt test --all` runs every tool that declares a `test.cmd` (7 of the 8 registered tools — memory-hub has none) and prints a scoreboard; results also land in `store\test-results.json` and are folded into `belt report`.

## 6. Backup & stores

`belt backup` snapshots hub state to `backups\belt-<UTC-timestamp>\`. It copies `tools\`, `docs\`, `scripts\`, `mcp\`, `test\`, `belt.mjs`, `lib.mjs`, `serve.mjs`, `CLAUDE.md`, `README.md`, and — from `store\` — **data files only**: `ideas.json`, `memory.jsonl`, `runtime.json` (log noise and `outputs\` bulk are skipped). Once `backups\` holds more than 10 snapshots it prints a prune nudge naming the oldest; it never auto-deletes. Prune by deleting old `belt-*` folders.

What's gitignored (transient, don't commit): `store\runtime.json`, `store\logs\`, `backups\`, `*.tmp-*`. What's committed: `store\ideas.json` and `store\memory.jsonl` — the durable stores.

Store self-defense (details in [core-internals.md](./core-internals.md)): JSON stores are written tmp+rename with brief EPERM retries; a corrupt `runtime.json` or `ideas.json` is quarantined to `<file>.corrupt-<ts>` instead of being silently overwritten — restore the good copy from a backup's `store\` folder if that happens.

## 7. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `belt start <id>` says `already listening on :PORT` (or doctor flags `port :N already in use`) but you didn't start it | A rival process — a manual launch or a leftover — holds the port. The belt **adopts** it: `ensureUp`/`startTool` treat an open port as "up" and never double-spawn. | If it's the tool itself, nothing to do — `belt call`/`belt open` work against it. If it's a squatter, find it (`netstat -ano \| findstr :PORT`, then Task Manager by PID), kill it, and `belt start <id>`. |
| Tool shows `running` but the port is closed; `belt open` waits ~60 s then says the port "never opened" | The tracked pid is alive but the process hasn't bound its port (crash-loop, or a slow cold start — tsx dev servers take tens of seconds). | Read `belt logs <id> 100`. Fix the tool's startup error; a tracked-but-booting pid is never double-spawned, so wait or `belt stop` + `belt start` once fixed. |
| Tool shows `off` after a crash or reboot, or `belt stop` says `pid ... already gone — record cleared` | `store\runtime.json` held a dead pid. | Nothing to do — every `belt status` prunes dead-pid records automatically (the store self-heals). |
| `store\ideas.json.lock\` directory is present | Transient cross-process write lock (mkdir-based) around ideas.json read-modify-write — dashboard, CLI, and MCP all write it. **Not corruption.** | Wait; it lives only for the write. A lock left by a crashed holder is stolen after 5 s, so the store never wedges. If a command stalls >5 s repeatedly, a writer is stuck — retry it. |
| `store\runtime.json.lock\` directory is present | Transient cross-process write lock (mkdir-based) around runtime.json read-modify-write (start/stop/prune) — same mechanism as `ideas.json.lock`. **Not corruption.** | Wait; it lives only for the write and a crashed holder's lock is stolen after 5 s. |
| From Git Bash, `belt call <id> GET /api/health` hits a mangled path (MSYS rewrites `/api/...` into a Windows path) | Git Bash path conversion. | Prefix the command: `MSYS_NO_PATHCONV=1 belt call <id> GET /api/health`. PowerShell and cmd don't need it. |
| `belt llm` / `belt route` / `belt do` fail with `LM Studio reports no loaded models` or `model "X" is not loaded in LM Studio` | LM Studio is up but has no (or the wrong) model loaded. | **STOP and report to the operator. Never load, pull, or unload models on this machine — it's the harness host and model management can wedge it.** Meanwhile `belt route --no-llm` still works via lexical scoring, and Ollama serves as fallback if up. |
| `belt status` shows Ollama `[down]` | Ollama isn't running. | Harmless while LM Studio is up — Ollama is fallback only. Start it only if you actually want the fallback. |
| E: drive missing; `belt doctor` flags memory-hub `path missing: E:\P0`; `belt remember` prints no "mirrored" note | P0 hub lives on E:, which is optional on other machines. | Nothing to fix — the mirror degrades gracefully and `store\memory.jsonl` remains the record of record. |
| `warn: runtime.json is not readable JSON — starting fresh` (or the ideas.json equivalent) | A store file was corrupted (power loss, hand-edit). | The bad file was quarantined to `*.corrupt-<ts>` next to it. Copy the good version back from `backups\belt-<ts>\store\`. |
| `belt stop <id>` says `not tracked as running by belt (may have been started elsewhere)` | The tool was launched outside the belt (etiquette: use `belt start`). | Belt refuses to kill untracked processes. Stop it via its own launcher, or kill it by PID. |
| `belt stop` says `pid ... is alive but no longer matches the recorded command (pid recycled?) — NOT killed, record cleared` | Windows recycled the dead tool's pid for an unrelated process; the identity guard refused to murder it. | Working as designed. Re-run `belt start <id>`; the record was cleared for you. |
| `belt idea build` refuses: `a build is already in flight (generating/verifying, started ...)` | A previous build crashed and left its live marker (guard window: 45 min). | Reset with `belt idea status <id> new` — note this does **not** cancel a genuinely running build, only the marker. |
| `warn: L4E_*_DIR seam active — ... (hub defaults NOT used)` on every command | An `L4E_TOOLS_DIR`/`L4E_STORE_DIR`/`L4E_P0_MEMORY` env var leaked into your shell/profile and silently redirects every read/write. | Unset the variable (see §8) unless you set it deliberately. |

## 8. Environment-variable seams

All six are test seams — point a component at temp dirs or fake backends so tests never touch the real hub. The first three **warn once at import** (suppressed inside the test runner via `NODE_TEST_CONTEXT`); the last three are silent.

| Variable | Redirects | Default | Warns at import |
|---|---|---|---|
| `L4E_TOOLS_DIR` | tool manifest registry dir | `<hub>\tools` | yes |
| `L4E_STORE_DIR` | stores dir (ideas, memory, runtime, logs, outputs) | `<hub>\store` | yes |
| `L4E_P0_MEMORY` | P0 memory mirror file | `E:\P0\memory.json` | yes |
| `L4E_BACKUP_DIR` | `belt backup` output root | `<hub>\backups` | no |
| `L4E_LMSTUDIO_BASE` | LM Studio base URL | `http://127.0.0.1:1234` | no |
| `L4E_OLLAMA_BASE` | Ollama base URL | `http://127.0.0.1:11434` | no |

Set them **before** Node imports `lib.mjs` (they're read at import time). If one is set in your environment, the belt reads/writes those locations instead of the hub defaults — that's what the import-time warning is telling you.

## Port map

| Port | Tool | Notes |
|---|---|---|
| 3000 | aether-shunt | Cognitive OS SPA |
| 3210 | drive-app-builder | **FROZEN** — the Aether bridge expects it |
| 4805 | aether-bridge | MCP daemon, token-authed |
| 8765 | prompt-enhancer | APL |
| 8766 | round-robin | APL |
| 8767 | apl-development | APL |
| 4810 | serve.mjs dashboard | belt's own dashboard |
| 4820 | memory-hub | P0 HTTP API (`belt start memory-hub`) |
| 1234 | LM Studio | shared substrate, never managed by the belt |
| 11434 | Ollama | fallback backend |
