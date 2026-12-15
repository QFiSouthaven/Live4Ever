# Tool Reference — the eight registered tools

One section per tool registered in `tools/*.tool.json`: what it is, where it lives,
how the belt runs / health-checks / tests it, its REST surface where discoverable,
and its gotchas. Siblings in this directory: [cli-reference.md](cli-reference.md),
[core-internals.md](core-internals.md), [mcp-integration.md](mcp-integration.md),
[dashboard-and-data.md](dashboard-and-data.md), [runbook.md](runbook.md).

## Port map

| Port | Tool | Note |
|---|---|---|
| 3000 | aether-shunt | SPA dev server (`npm run dev`) |
| 3210 | drive-app-builder | **FROZEN** — the Aether bridge expects exactly this port |
| 4805 | aether-bridge | loopback-only MCP daemon, token-authed |
| 4820 | memory-hub | P0 HTTP API (`belt start memory-hub`) |
| 8765 | prompt-enhancer | NiceGUI studio + REST |
| 8766 | round-robin | FastAPI + WebSocket |
| 8767 | apl-development | FastAPI builder service |
| — | foundry-player | **no port** — it is a GUI/agent suite (Tkinter + CLIs), not a service; `belt call` cannot target it |

Shared substrate: **LM Studio at `127.0.0.1:1234`** is the LLM backend most tools
use, with **Ollama at `:11434`** as fallback. Model loading/pulling on this machine
is strictly the operator's job — never load or pull models; if a needed model is
not loaded, report it and stop. Check what is up with `belt status`.

## How the belt runs a tool

`belt start <id>` spawns the manifest's `run.argv` **without a shell**
(`shell: false`) in a detached process with `cwd` set to the manifest `path` and
`run.env` merged over the environment, appending stdout/stderr to
`store/logs/<id>.log` (`belt logs <id>` tails it) and recording the pid (plus
`argv` and `cwd`) in `store/runtime.json`. A bare `run.cmd` string is **refused**
— nothing gets handed to `cmd.exe` unless the manifest opts in with
`"shell": true` (a legacy escape hatch; `belt doctor` warns on both shapes).
argv[0] containing a separator resolves against the tool cwd, and `.cmd`/`.bat`
shims are wrapped in `cmd.exe /c` at spawn time (Node can't spawn them directly).
A port already open, or a tracked live pid whose command line still matches,
prevents a double spawn. `belt stop` verifies the kill landed and never kills a
recycled pid: the recorded command line is probed against the live process — a
mismatch clears the record without killing, and an unprobeable pid (CIM probe
unavailable) **fails closed** and refuses until you vouch for it with `--force`.
`belt open <id>` starts the tool if needed and waits up to 60 s for its port,
then validates the URL is http(s) and hands it to `explorer.exe` directly (no
shell). `belt test <id>` runs the manifest `test.argv` the same shell-less way
in the tool's directory (`test.cmd` runs only behind `test.shell:true`; killed
after 10 min if it hangs).

`belt call <id> METHOD /path [body]` (and `restCall` in `lib.mjs`) always talks to
`http://127.0.0.1:<run.port>` — full URLs are rejected, the body must be valid
JSON (or `@file.json`), and `--start` auto-starts the tool and waits for the port
(`ensureUp`). `@file` bodies are confined to files inside the hub — a path
outside it is refused unless you pass `--allow-any-file` (CLI only; MCP rejects
`@file` outright). Health checks are a TCP probe of `run.port`; the manifest
`health` URL is the human-verifiable endpoint behind it.

> **Git Bash note:** `belt call <id> GET /api/health` paths get MSYS-mangled —
> prefix with `MSYS_NO_PATHCONV=1` (PowerShell/cmd are fine).

---

## prompt-enhancer

Multi-pass AI prompt enhancer: Intent → Weakness → Rewrite → Score, with optional
Persona / Magnitude / Skeleton-of-Thought transforms. Single-process Python with a
transport-agnostic core shared by a typer CLI (`enhancer enhance "..."`) and a
NiceGUI desktop studio; SQLite persistence, pluggable providers (LM Studio first,
Ollama/OpenAI/Anthropic), and an MCP client subpackage. Part of the APL umbrella
with round-robin and apl-development, which cross-discover via `services.toml` and
share a frozen `/api/activity` wire format.

| | |
|---|---|
| Path | `C:\Dev\Claude\Projects\APL\prompt-enhancer` |
| Port | 8765 |
| Kind | service |
| Health | `http://127.0.0.1:8765/api/health` |
| Run | `.venv\Scripts\enhancer.exe ui` |
| Test | `belt test prompt-enhancer` → `.venv\Scripts\pytest.exe -q` |
| Open | `http://127.0.0.1:8765` |

**Using it through the belt**

```bash
belt call prompt-enhancer GET /api/health --start
belt call prompt-enhancer GET /api/runs        # also /api/sessions, /api/activity
belt open prompt-enhancer                      # the NiceGUI studio
```

**Gotchas**

- Needs LM Studio on `:1234` with a model loaded (operator loads models — never do it yourself).
- Frozen pipeline invariants, regression-guarded and also enforced at TOML-graph load time: Pass 1 → Pass 2 strictly serial (never `asyncio.gather`); Pass 4 awaited before Magnitude/SoT begin streaming; every `provider.chat_stream` call uses `idle_timeout=120`. Read `docs/EXTRACTION_GOTCHAS.md` before touching `pipeline.py`.
- The 36-member `EventType` enum is the API boundary (UI/CLI/REST/activity all consume it) — additive changes only.
- Test counts: the manifest no longer hardcodes a count (it points at STATUS.md — an old "~418" claim had drifted). STATUS.md claims 338 while the project's own CLAUDE.md counted ~369 test functions across 35 files (2026-06-04). Trust `pytest -q --collect-only` for the real number.
- Service discovery reads `%LOCALAPPDATA%\swarm\services.toml` — the APL docs' `%APPDATA%` claim is wrong (see the project's `docs/SERVICES-TOML.md`).
- The umbrella had no working git until it was re-initialized at `APL/.git` on 2026-12-10; pre-re-init commit hashes cited in STATUS.md are unresolvable. README.md's phase table is the stalest doc in the repo (phases 0–22 are done).

## round-robin

Two-LLM dialogue app: Alpha (this machine) and Bravo (another machine) converse
over LM Studio's **LM Link** mesh — every call goes to `localhost:1234` and the
requested *model name* is what routes to which machine. Pause/inject between
turns, anti-rambling/anti-yes-man dialogue intelligence, and an optional third
agent ("Charlie") that summarizes the finished transcript into a sandboxed
`summary.md` for downstream use.

| | |
|---|---|
| Path | `C:\Dev\Claude\Projects\APL\round-robin` |
| Port | 8766 |
| Kind | service |
| Health | `http://127.0.0.1:8766/api/health` |
| Run | `.venv\Scripts\python.exe app.py` |
| Test | `belt test round-robin` → `.venv\Scripts\pytest.exe -q` |
| Open | `http://127.0.0.1:8766` |

**Using it through the belt**

```bash
belt call round-robin GET /api/health --start
belt call round-robin GET /api/peers           # discovery table of APL siblings
```

**Gotchas**

- Needs LM Studio on `:1234`. Part of the APL umbrella — `Start.bat` boots all three siblings together.
- LM Link transport: there is no per-agent host URL; pick the model that lives on the machine you want. Without LM Link the app still works single-machine (yellow banner).
- The project's CLAUDE.md still describes a "random localhost port" launcher; current `app.py` resolves the port from `services.toml` and falls back to 8766, which is what the belt health-checks.
- REST surface: `/api/health`, `/api/models`, `/api/peers`, `/api/run/*`, `/api/presets/*`, `/api/sessions/*`, `/api/errors`, `POST /api/charlie/summarize`, plus WebSocket `/ws`.
- Charlie's sandbox rejects `..`, absolute paths, drive letters, hidden names, >2 MB files, and symlink escapes — writes are jailed to `data/charlie_workspace/`.

## apl-development

LLM code builder and the third APL sibling: drives a local LM Studio model through
a staged stack-app pipeline — Architect → Coder → Reviewer → Tester → Packager —
with all stages publishing events to a SQLite message board that peer products
(especially round-robin) subscribe to.

| | |
|---|---|
| Path | `C:\Dev\Claude\Projects\APL\development` |
| Port | 8767 |
| Kind | service |
| Health | `http://127.0.0.1:8767/api/health` |
| Run | `.venv\Scripts\python.exe app.py` |
| Test | `belt test apl-development` → `.venv\Scripts\pytest.exe -q` |
| Open | `http://127.0.0.1:8767` |

**Using it through the belt**

```bash
belt call apl-development GET /api/health --start
belt call apl-development GET /api/peers
```

**Gotchas**

- Needs LM Studio on `:1234`.
- Test counts: the manifest no longer hardcodes a count (an old "25 tests" claim was badly stale); STATUS.md (v2.2.0, re-run 2026-05-04) reports 222 passed / 2 deselected.
- Beyond the manifest's `/api/health` and `/api/peers`, it also exposes `POST /api/build` (`{"goal": "..."}`), `GET /api/runs`, and an SSE stream at `/api/events` (replay-then-tail via `Last-Event-ID`).
- Integration tests (`pytest -m integration`) exercise the full 5-stage pipeline against a real LM Studio and auto-skip when it is unreachable or no chat model is loaded.
- Reviewer/Tester loopbacks are bounded and best-effort (a parse failure falls back to "approved") — treat its output as draft quality.

## aether-shunt

Local-first Cognitive OS SPA (React 19 + Vite, no backend): Shunt (text
transform), Weaver (planning), Foundry (multi-agent simulation), Chat, Oraculum
(telemetry), Chronicle, and the Mia assistant. All heavy data lives client-side in
IndexedDB; the dev server proxies `/v1` → LM Studio `:1234` and `/api` → Ollama
`:11434`. Pairs with the aether-bridge daemon for real shell/FS/MCP power.

| | |
|---|---|
| Path | `C:\Dev\Claude\Projects\aether-shunt-version-3` |
| Port | 3000 |
| Kind | web-app |
| Health | `http://localhost:3000` (root page — no API health endpoint) |
| Run | `cmd.exe /c npm.cmd run dev` |
| Test | `belt test aether-shunt` → `cmd.exe /c npm.cmd run test:run` (55 tests) |
| Open | `http://localhost:3000` |

**Using it through the belt**

```bash
belt open aether-shunt                         # starts `npm run dev`, waits for :3000
belt call aether-shunt GET /                  # just proves the dev server is serving
```

**Gotchas**

- **PRIME DIRECTIVE: the agent operates platform tools against the world (sealed pen `C:\Dev\Claude\Projects\aether-agent-workspace`); it never writes to project source.** This is the project's top rule for any agent working in or through Shunt.
- The Gemini `API_KEY` in `.env` is blank — cloud AI is dormant; local LLMs (LM Studio/Ollama) work fine. "Shunt spinning" usually means Gemini Flash rate limit when a key is present.
- Client-side only: heavy Foundry uploads can hit browser storage quota (Settings → Clear Storage). Some surfaces are intentionally mocked and labeled (Deploy shows a SIMULATION banner; scraper/ETL lab sims).
- `npm install` needs the committed `.npmrc` `legacy-peer-deps`.
- `start-all.bat` in the repo boots bridge + SPA + drive-app-builder together — the belt prefers starting each tool separately so pids stay tracked.
- The belt health check is a plain TCP probe of :3000; a 200 from the root page only means Vite is up, not that the LLM proxies have a model to talk to.

## aether-bridge

Zero-dependency Node MCP bridge daemon — the SPA's "hands": real shell execution,
workspace-confined file IO, and mounting of external stdio MCP servers via
`bridge/mcp-servers.json`. Also hosts the autonomy/initiative engines so the daemon
keeps running headless. Token-authed, loopback-only.

| | |
|---|---|
| Path | `C:\Dev\Claude\Projects\aether-shunt-version-3` (same repo as the SPA, `bridge/` subdir) |
| Port | 4805 |
| Kind | service |
| Health | `http://127.0.0.1:4805` (`GET /bridge/health` is tokenless liveness) |
| Run | `cmd.exe /c bridge\start-bridge.bat` |
| Test | `belt test aether-bridge` → `cmd.exe /c npx.cmd vitest run bridge/initiative-core.test.js` |
| Open | — (daemon; no UI) |

**Using it through the belt**

```bash
belt call aether-bridge GET /bridge/health --start
belt call aether-bridge GET /bridge/mcp/tools   # lists mounted MCP servers' tools
```

**Gotchas**

- This is the belt's most important integration seam: any MCP server added to `bridge/mcp-servers.json` becomes visible to Aether Shunt. It currently mounts `live4ever-belt` (this hub's own MCP server), `foundry-harness`, `foundry-conductor`, `agent-tools`, `appbuilder`, and `test`. `POST /bridge/mcp/reload` picks up edits without a restart.
- Every route except `/bridge/health` requires the `x-bridge-token` header; the token lives in `bridge/data/token.txt` (printed at startup, gitignored — never commit it). `belt call` does not add the header, so tokened routes need a raw HTTP client.
- `exec` runs with `cwd = workspaceRoot`, a destructive-command denylist, and a hard timeout (60 s default / 120 s max) — it is **not** a sandbox. `fs/read`/`fs/write` reject any path escaping `workspaceRoot` (`PATH_ESCAPE`). Errors are loud: `AUTH_REQUIRED`, `SECURITY_BLOCK`, `PATH_ESCAPE`, `EXEC_TIMEOUT`, `UNKNOWN_MCP_SERVER`, `VALIDATION`.
- Binds 127.0.0.1 only and refuses non-allowlisted origins (the custom token header forces a CORS preflight).

## drive-app-builder

Local-first AI app factory: spec ingestion → Kanban tasks → build → auto-repair
loop (≤3 rounds) → export/ZIP → Tauri packaging. Express + Vite single server
(`server.ts`, thin entry since the S28 split) serving a React client; AI is local
only (LM Studio `:1234` / Ollama `:11434`, zero-config auto-detect, no cloud keys).
`generated-apps/` holds previously built apps.

| | |
|---|---|
| Path | `C:\Dev\Claude\Projects\remix_-drive-app-builder-3 (1)` |
| Port | 3210 — **FROZEN** |
| Kind | service |
| Health | `http://127.0.0.1:3210/api/health` |
| Run | `cmd.exe /c npx.cmd tsx server.ts` (manifest `run.env` pins `PORT=3210`) |
| Test | `belt test drive-app-builder` → `cmd.exe /c npm.cmd run harness` (~26 specimens, never binds 3210) |
| Open | `http://localhost:3210` |

**Using it through the belt**

```bash
belt call drive-app-builder GET /api/health --start
belt call drive-app-builder POST /api/analyze-spec @spec.json
```

**Gotchas**

- **Port 3210 is FROZEN** — the Aether bridge expects exactly this port; do not change it.
- The server runs under `tsx` with no watch: it needs a manual restart after `server.ts` edits. Wait for the old process to die before relaunching (EADDRINUSE on record).
- `http://localhost:3210` and `http://127.0.0.1:3210` are **separate IndexedDB origins** — switching between them perfectly mimics a state wipe. Drive the UI at `localhost:3210`.
- REST surface: `/api/analyze-spec`, `/api/build-task`, `/api/finish-task`, `/api/request`, `/api/repair-build`, `/api/export-app`, `/api/package-app`, `/api/verify-build` (+ `GET /api/verify-build/<jobId>` to poll), `/api/monitor`, `/api/health`. The belt's `idea build` path uses export-app + a verify-build job and only marks an idea "built" on a passing verify.
- The repair loop patches files in 2-file batches (larger batches truncate local-model JSON), ≤3 rounds, then an honest fail.
- `tsc --noEmit` (`npm run lint`) passes — keep it that way. Known open issue: `saveDurableLearningToServer` string-splices LLM output into `src/data/sovereignKnowledge.ts`; do not add writers to that mechanism.
- Its `.env` pins the LM Studio model name (KEEPER config); after any LM Studio restart, re-verify the draft model + JIT settings. Model loading itself stays operator-only.
- `module.json` is a declarative manifest consumed by the Aether bridge.

## memory-hub

P0 Root Memory Hub: a file-based multi-agent memory system — a root
`E:\P0\memory.json` registry plus per-project `memory/` folders (blueprint,
issues, agents, snapshots, `ledger.jsonl`). A Resolution Synthesis agent
statically analyzes `src` trees (dep-graph, circular deps, layer rules) and the
belt bridges its verdicts into the hub.

| | |
|---|---|
| Path | `E:\P0` |
| Port | 4820 |
| Kind | memory |
| Health | `http://127.0.0.1:4820/health` |
| Run | `node E:\P0\memory-api.js` |
| Test | — (no `test` command in the manifest) |
| Open | `http://127.0.0.1:4820/health` |

**Using it through the belt**

```bash
belt call memory-hub GET /memory --start
belt call memory-hub POST /remember '{"text":"learned something"}'
```

**Gotchas**

- **CANONICAL tree is `E:\P0\p1Oldcomp`** — the copy at `E:\p1Oldcomp` is stale (its `agent.js` parses but the `../memory/manager` dep is absent; see `E:\p1Oldcomp\DEPRECATED.md`). `p2`/`p3` are empty stubs.
- The HTTP API is `E:\P0\memory-api.js` (zero-dep `node:http`, loopback only, started via `belt start memory-hub`). Direct JSON-file access also works without the server.
- Endpoints: `GET /health`, `GET /memory`, `GET /memory/:project`; `POST /memory/:project/issues|log|snapshot`, `POST /remember`. Writes are atomic (tmp+rename), validated (400 on bad JSON), serialized, and bump the hub `updated` field; project paths resolve only through the registry, never from the URL; bodies over 1 MB get 413.
- E: drive may be absent on other machines — the belt degrades gracefully (the `belt remember` mirror to `E:\P0\memory.json` is skipped).
- `belt remember "..."` mirrors into the hub's `activityLog`; `node scripts/p0-synthesize.mjs` runs the synthesis agent and pushes deduped verdicts/issues via the API (start the hub first).
- `memory/manager.js` is require-able directly (`addIssue`/`addAgentLog`/`addSnapshot`/`initProject`).

## foundry-player

Zero-dependency, pure-stdlib Python 3.10+ local-LLM agent suite with one shared
brain (LM Studio/Ollama via an OpenAI-compatible API) and several mouths: App2
codex-clone CLI, App3 supervisor router, App4 conductor mission queue with
machine-verified acceptance, App5 Foundry harness (9-tool agent + MCP server +
Tkinter GUI), and App6 client-finder lead pipeline.

| | |
|---|---|
| Path | `C:\Dev\Claude\BACKUP'\Player-big update\player` |
| Port | — (no port: GUI/agent suite, not a service) |
| Kind | suite |
| Health | — (manifest `health` is null) |
| Run | `cmd.exe /c C:\Dev\Claude\BACKUP'\Player-big update\player\run.bat --gui` |
| Test | `belt test foundry-player` → same `run.bat` with `--selftest` |
| Open | — (`belt start foundry-player` launches `run.bat --gui`, a Tkinter window) |

**Using it through the belt**

```bash
belt start foundry-player        # GUI; there is no REST surface — belt call will refuse (no run.port)
belt test foundry-player         # run.bat --selftest (harness + conductor + MCP)
```

For headless work use its own entry points: `run.bat --quick "task"` (direct
harness), `--task "task"` (supervisor auto-routes to Harness/Conductor/Codex),
`--queue`, `--status`.

**Gotchas**

- Needs LM Studio on `:1234` **with a model loaded**; `harness_config.json`'s `model` is blank = auto-detect picks the first loaded model (`detect_model`). The old pin (`qwen3.6-35b-a3b-...`) was blanked 2026-12-10 because it was no longer loaded anyway — selftest 6/6 after. (App5's README still describes the old pin; the manifest note is current.)
- The path contains an apostrophe (`BACKUP'`) and a space — quote it carefully in any shell.
- Tidied 2026-12-10: App6 code moved from `App5\Leads\App6` into `App6\client-finder` (reference-checked, nothing imported the old path); `start-harness.bat` recreated as a `run.bat --quick` wrapper; top-level README added. Stale absolute paths under the old `C:\Dev\player` root survive only in historical run transcripts.
- File access is jailed to `App5\workspace\` (path-escape tricks tested and blocked); destructive shell commands are refused even in auto-approve mode; shell asks permission by default. Shared long-term memory: `App5/memory/ledger.json` (plain JSON).
- MCP servers: `App5/mcp_server.py` (foundry-harness) and `App4/mcp_server.py` (foundry-conductor), both stdio — the aether-bridge mounts both. If AnythingLLM stops showing them, `python App5/install_mcp.py` / `python App4/install_mcp.py` repair the registration.
- Conductor missions are JSON (or one-sentence `.txt`) dropped in `App4/missions/inbox/`, verified via `file_exists` / `file_contains` / `file_min_bytes` / `answer_contains` with bounded heal cycles, then an honest FAIL.
