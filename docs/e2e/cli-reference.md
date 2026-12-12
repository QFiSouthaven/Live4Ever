# belt CLI reference

Complete reference for `belt` — the zero-dependency Node ESM command surface over the Live4Ever tool belt (`belt.mjs` over `lib.mjs`).

Invoke it as `belt <cmd>` (the folder's [`belt.cmd`](../../belt.cmd) wrapper runs `node belt.mjs` — add the hub folder to `PATH`), or call it directly from anywhere: `node C:\Users\Falki\Documents\Live4Ever\belt.mjs <cmd>`. Every command exits `0` on success and `1` on the failure paths listed under [Exit codes](#exit-codes); there are no other exit codes except where a command deliberately propagates a child's status (`test`, `serve`, `add`).

How the belt finds and tracks tools (manifests, `store/runtime.json`, pid-identity checks, the ideas-store lock) is covered in [core-internals.md](core-internals.md); per-tool details (ports, endpoints, gotchas) live in [tool-reference.md](tool-reference.md); the wish→tool diagram mapping is [../ARCHITECTURE.md](../ARCHITECTURE.md).

## Synopsis

| Command | What it does |
|---|---|
| `belt list [--json]` | Table of every registered tool with live status |
| `belt info <id>` | Print a tool's full manifest as JSON |
| `belt start <id\|--all>` | Launch a tool (detached, logged, pid-tracked) |
| `belt stop <id\|--all>` | Stop belt-tracked tool(s), with pid-identity verification |
| `belt open <id>` | Start if needed (waits for the port) and open in the browser |
| `belt status [--json]` | LLM backends + tool health; auto-prunes dead pid records |
| `belt doctor [--json]` | Static checks: paths, deps, env files, port conflicts |
| `belt watch [secs]` | Live one-line status loop (Ctrl+C to stop) |
| `belt backup` | Snapshot hub state to `backups/belt-<timestamp>/` |
| `belt logs <id> [n]` | Tail a tool's captured log (default 40 lines) |
| `belt call <id> <METHOD> <path> [body] [--start] [--save [name]]` | REST call against a tool's local API |
| `belt llm "prompt" [flags]` | One-shot chat: LM Studio first, Ollama fallback |
| `belt route "wish" [--no-llm]` | Wish → best tool (LLM-assisted, lexical fallback) |
| `belt do "wish" [--dry-run] [--no-llm] [--no-build]` | Wish → route → idea + detached build, or a ready call hint |
| `belt idea add\|list\|next\|show\|link\|status\|build\|export\|import` | The creative-idea pipeline |
| `belt remember "text" [--tool id] [--kind label]` | Append to the shared memory log |
| `belt memory [n] [--grep t] [--tool id]` | Read/search the shared memory log |
| `belt output save\|list\|copy` | Manage saved artifacts in `store/outputs/` |
| `belt add <path> [--id slug] [--port N] [--write]` | Draft a manifest for a new project |
| `belt serve` | Web dashboard on :4810 (foreground) |
| `belt test [<id>\|--all]` | Belt self-test, one tool's suite, or all suites |
| `belt report` | Markdown snapshot of everything → `store/outputs/` |
| `belt json` | Machine-readable dump: tools + ideas + backends |

An unknown command (or no command at all) prints the usage block and exits 1.

---

## belt list

Table of every tool from `tools/*.tool.json` with live running status.

```
belt list [--json]
```

| Flag | Meaning |
|---|---|
| `--json` | Emit `[{id, name, kind, status, port, summary}]` instead of the table |

`status` is `running` when the tool's port is open or a belt-tracked pid is alive; otherwise it falls back to the manifest's `status` field (all shipped tools use `runnable`).

```bat
belt list
belt list --json
```

## belt info

Print one tool's full manifest (including the injected `__file` field) as JSON.

```
belt info <id>
```

```bat
belt info drive-app-builder
```

Unknown id → `no tool with id "..."` on stderr, exit 1.

## belt start

Launches a tool detached (`shell: true`), with stdout/stderr appended to `store/logs/<id>.log` and the pid recorded in `store/runtime.json`. Does **not** wait for the port to bind — use `belt open`, `belt call --start`, or poll `belt status`.

```
belt start <id>
belt start --all
```

Behavior notes (all exit 0 unless stated):

- Port already open → `already listening on :PORT` (no second spawn).
- A tracked pid that is still booting (and whose live command line matches the record) → `already starting/running (pid N)` — no double-spawn. A recycled pid is detected and replaced with a fresh spawn.
- Tool has no `run.cmd` (e.g. a `reference`-kind manifest) → error, exit 1.
- Manifest `path` missing on disk → `path missing: ...`, exit 1.
- On success with a manifest `run.open`, also prints `open: <url>`.
- `--all` starts every tool that has a `run.cmd` (tools without one are silently skipped) and prints one `[ok]`/`[skip]` line per tool; **any failure makes the whole command exit 1**.

```bat
belt start aether-shunt
belt start --all
```

## belt stop

Stops a belt-tracked tool. On Windows this runs `taskkill /PID <pid> /T /F` and **verifies the pid actually died** before clearing the record.

```
belt stop <id>
belt stop --all
```

- Not tracked (started outside belt, or already pruned) → `"id" not tracked as running by belt (may have been started elsewhere)`, exit 1.
- Recorded pid already dead → record cleared, exit 0.
- Recorded pid alive but running a **different program** (pid recycled after a crash) → the process is **not killed**, the record is cleared, exit 1. This is the guard that keeps `belt stop` from murdering an innocent process.
- `taskkill` failed to kill the pid → record kept, exit 1, retry or kill manually.
- `--all` stops everything in `runtime.json`; prints `[ok]`/`[!!]` per tool; any failed stop → exit 1. Nothing tracked → `nothing tracked as running`, exit 0.

```bat
belt stop prompt-enhancer
belt stop --all
```

## belt open

Opens the tool's URL in the default browser, starting the tool first if its port is closed. URL precedence: `run.open` → `http://127.0.0.1:<run.port>` → `health`.

```
belt open <id>
```

If the port is closed, `belt open` calls `ensureUp` (start + wait up to **60 s** for the port; it also adopts a rival process already launching the same tool) and then polls up to a further 60 s when a tracked pid hasn't bound its port yet. Even if the wait fails, the browser is opened anyway and the command exits 1. Tools with no port/open/health URL at all (e.g. `foundry-player`) → `no URL to open`, exit 1.

```bat
belt open aether-shunt
belt open memory-hub
```

## belt status

LLM backend probes + per-tool health. Also the self-healing path: every `status` run prunes `runtime.json` records whose pid is dead (crash/reboot leftovers).

```
belt status [--json]
```

- Backends probed: LM Studio `GET http://127.0.0.1:1234/v1/models`, Ollama `GET http://127.0.0.1:11434/api/tags` (redirect targets are configurable via `L4E_LMSTUDIO_BASE` / `L4E_OLLAMA_BASE` test seams).
- Tool detail: the manifest `health` URL (`healthy` / `no health response`), else `port :N open/closed`.

```bat
belt status
belt status --json
```

> Model management on this machine is strictly the operator's job — the belt only probes backends read-only. If a needed model isn't loaded, that's an operator action outside the belt.

## belt doctor

Static preflight checks per tool (no LLM, no starts):

- manifest `path` exists on disk;
- `requires.node_modules` / `requires.venv` present;
- each `requires.env_file` present;
- `run.port` **not** already in use.

```
belt doctor [--json]
```

`--json` emits `{checked, problems, results:[{id, ok, issues}]}` (the `--json=<anything>` form is accepted too).

> **Gotcha:** a *running* ported tool fails doctor — `port :N already in use (already running?)` counts as an issue, so `belt doctor` exits 1 on a fully healthy belt with tools up. Run doctor before starting things, or read the issue text rather than the exit code.

```bat
belt doctor
belt doctor --json
```

## belt watch

Infinite one-line status loop: backends as `▲LM Studio`/`▾Ollama`, tools as `●id`/`○id`, one line per tick.

```
belt watch [secs]
```

`secs` defaults to 5 and is clamped to a minimum of 2. Ctrl+C to stop.

## belt backup

Snapshots hub state to `backups/belt-<ISO-timestamp>/`. Included: `tools/`, `docs/`, `scripts/`, `mcp/`, `test/`, `belt.mjs`, `lib.mjs`, `serve.mjs`, `CLAUDE.md`, `README.md`, and from `store/` only the data files `ideas.json`, `memory.jsonl`, `runtime.json` (logs and outputs are skipped).

```
belt backup
```

Once `backups/` holds **more than 10** `belt-*` snapshots, every backup prints a prune nudge on stderr (it never auto-deletes). `L4E_BACKUP_DIR` redirects the output root.

## belt logs

Tail the captured stdout/stderr of a belt-started tool (`store/logs/<id>.log`).

```
belt logs <id> [n]
```

`n` defaults to 40. Only the tail bytes are read, so gigabyte logs don't stall the caller. No log yet → friendly message + `belt start` hint, exit 0. Detached idea builds log to `build-<idea-id>.log`, so:

```bat
belt logs drive-app-builder
belt logs build-idea-mc3x7k 100
```

## belt call

REST call against a belt tool's local API: `http://127.0.0.1:<run.port><path>`. The belt will **only** talk to `127.0.0.1` — a full URL (`http://…` or `//…`) as the path is rejected outright; a leading `/` is added if missing.

```
belt call <tool-id> <METHOD> <path> [json-body|@file.json] [--start] [--save [name]]
```

| Flag | Meaning |
|---|---|
| `--start` | If the port is closed, auto-start the tool and wait up to **90 s** for the port before calling |
| `--save [name]` | Save the response body to `store/outputs/<name>`; without a name, auto-generates `call-<id>-<method><path>-<timestamp>.json`. Windows-invalid chars are sanitized out of the name; existing files get an overwrite warning first; an empty body is not saved |

- `path` defaults to `/` when omitted.
- Body is sent as-is after validation: it must parse as JSON (a UTF-8 BOM from a Windows-written file is stripped first). `@file.json` reads the body from a file (relative to your cwd).
- Output: `METHOD url -> STATUS statusText`, then the body (pretty-printed when it parses as JSON).
- Transport failure (tool down without `--start`, tool has no `run.port`, bad method, timeout at 30 s) → error message, exit 1. HTTP status ≥ 400 → response is still printed, exit 1.

```bat
belt call drive-app-builder GET /api/health
belt call prompt-enhancer GET /api/runs --start
belt call memory-hub GET /memory --save p0-memory.json
belt call drive-app-builder POST /api/analyze-spec @spec.json
```

> **Git Bash gotcha:** MSYS rewrites `/api/health` into a Windows path before `belt` sees it. Prefix the command: `MSYS_NO_PATHCONV=1 belt call prompt-enhancer GET /api/runs`. PowerShell and cmd are fine.

## belt llm

One-shot chat against the local LLM ladder: LM Studio (`:1234`, OpenAI-compatible) first, Ollama (`:11434`) as fallback. The prompt must be the **first** argument.

```
belt llm "prompt" [--model name] [--system "..."] [--max-tokens N]
```

| Flag | Meaning |
|---|---|
| `--model name` | Must already be loaded in LM Studio (or present in Ollama's tags) — the belt never loads or pulls models; model management is operator-only |
| `--system "..."` | System prompt |
| `--max-tokens N` | Response cap |

Without `--model`, the ladder tries up to 3 loaded LM Studio models (a reasoning model that burns its budget on hidden thinking answers empty and is skipped), then falls to Ollama's first model. Overall ladder budget is 90 s. Both backends failing → error naming both, exit 1.

```bat
belt llm "summarize what a tool belt is" --max-tokens 200
belt llm "hello" --model=<a-model-already-loaded-in-LM-Studio>
```

## belt route

Wish → best tool. LLM-assisted when a local backend answers (strict-JSON pick validated against the catalog); always falls back to deterministic lexical scoring (id/name ×3, capabilities ×2, summary ×1).

```
belt route "what I want to do" [--no-llm]
```

| Flag | Meaning |
|---|---|
| `--no-llm` | Skip the LLM entirely; pure lexical ranking (never touches :1234/:11434) |

Output: `pick: <id> [llm|lexical|llm-none|lexical-fallback via <model>]`, the `why`, an `llmNote` when the LLM was skipped/unparseable, alternatives, and the top-5 lexical ranking. No tool matched → `pick: (none)` + error line, exit 1.

```bat
belt route "enhance this prompt before I paste it"
belt route "two models arguing about my spec" --no-llm
```

## belt do

The full diagram path in one shot: route the wish, then act where the belt can act generically.

```
belt do "what I want" [--dry-run] [--no-llm] [--no-build]
```

| Flag | Meaning |
|---|---|
| `--dry-run` | Route and print the plan only — creates nothing |
| `--no-llm` | Lexical routing only |
| `--no-build` | When the pick is `drive-app-builder`: create the idea but don't dispatch the build |

- Pick is `drive-app-builder` → an idea is created from the wish and the build is **dispatched detached** (log: `belt logs build-<id> 100`; progress: `belt idea show <id>`). With `--no-build` you get the idea id and the `belt idea build <id> --async` hint instead.
- Any other pick → prints a ready `belt call <id> <METHOD> <path> --start` hint for the harness to run.
- Nothing fits → `action: none`, exit 1.

```bat
belt do "a tiny app that tracks my vinyl collection" --dry-run
belt do "compare two LLMs debating a design"
```

## belt idea

The creative-idea pipeline (`store/ideas.json`). Statuses: `new`, `noted`, `building`, `built`, `dropped`.

### belt idea add

```
belt idea add "title" [--complexity low|med|high] [--mvp "..."] [--eta "2h"] [--notes "..."]
```

Title is required and must not start with `--`. Flags are free-form strings (`idea next` ranks complexity `low < med|medium < high`, unknown last). `--flag=value` works and keeps everything after the first `=`: `--mvp=login only=v2` stores `login only=v2`.

```bat
belt idea add "Vinyl tracker" --complexity med --mvp "add/list entries" --eta "2h"
```

### belt idea list / next / show

- `list` — one line per idea: `id [status] title (cx:…, eta:…)`.
- `next` — the next actionable idea: status `new`, lowest complexity, oldest first; prints complexity/mvp/notes and linked actions.
- `show <id>` — full JSON for one idea, including the live `build` marker. Unknown id → `no such idea`, exit 1.

### belt idea link

```
belt idea link <idea-id> <tool-id> [action]
```

`action` defaults to `use`. At build time, an action starting with `/` is POSTed to that REST path on the tool (tool auto-started, body `{prompt}`); any other action is recorded as manual guidance for the harness. Unknown idea id prints the usage line (not "no such idea"), exit 1.

```bat
belt idea link idea-mc3x7k aether-shunt "review the plan"
belt idea link idea-mc3x7k drive-app-builder /api/request
```

### belt idea status

```
belt idea status <idea-id> <new-status>
```

`<new-status>` must be one of `new, noted, building, built, dropped` (typos rejected, exit 1). Setting `new` or `noted` also clears a stale `build.phase` marker — this is the documented crash-recovery reset (it does **not** cancel a genuinely running build).

### belt idea build

Hand an idea to its executor. Default executor is `drive-app-builder` (`POST /api/request`, 10-min budget); if the idea has `linkedActions`, those run instead (each tool auto-started).

```
belt idea build <idea-id> [--dry-run] [--async] [--no-verify]
```

| Flag | Meaning |
|---|---|
| `--dry-run` | Print the prompt and what *would* run; touches nothing |
| `--async` | Dispatch the build detached (own process, log at `store/logs/build-<id>.log`) and return the pid immediately; ignored with `--dry-run` |
| `--no-verify` | Skip compile verification; the builder's own "success" is trusted |

- Compile verification is **on by default**: export via `/api/export-app`, then a `/api/verify-build` job (npm install + build) polled to a terminal state. The idea reaches `built` only on a passing verify; a failed verify leaves it `building` (retryable) with evidence under `idea.build.verification`.
- In-flight guard: a live marker (`generating`/`verifying`/`executing` started < 45 min ago) blocks a second build, exit 1, and tells you to reset with `belt idea status <id> new`. Ctrl+C on a foreground build leaves a stale marker — same reset.
- A flag in the id slot (`belt idea build --async`) is rejected rather than treated as an id.
- Generated files are saved to `store/outputs/<idea-id>/`.

```bat
belt idea build idea-mc3x7k --dry-run
belt idea build idea-mc3x7k --async
belt idea build idea-mc3x7k --no-verify
```

### belt idea export / import

- `export [dest.json]` — writes the whole store; default `store/outputs/ideas-export.json`; creates parent dirs.
- `import <file.json>` — merges by idea id under the store lock: existing ids skipped, entries without a string `id` skipped, non-enum statuses coerced to `new`, `building` demoted to `new`, and every imported `build` marker stripped (import is idea content, not live build state).

```bat
belt idea export C:\backup\ideas.json
belt idea import C:\backup\ideas.json
```

## belt remember

Append a note to the shared memory log (`store/memory.jsonl`), tagged `by: "belt"`. When `E:\P0\memory.json` is present (E: mounted, `activityLog` array), the note is mirrored there too and the output says so.

```
belt remember "text" [--tool id] [--kind label]
```

`--tool` and `--kind` accept both `--flag value` and `--flag=value`. `--kind` is a free-form label (`learning`, `gotcha`, `decision`, `build-outcome`, …).

```bat
belt remember "appbuilder needs manual restart after server.ts edits" --tool drive-app-builder --kind gotcha
```

## belt memory

Read the memory log back.

```
belt memory [n] [--grep text] [--tool id]
```

`n` = how many recent entries (default 20; defaults to 1000 when `--grep`/`--tool` filters are active so old matches survive). `--grep` is a case-insensitive substring match on the text; `--tool` is an exact tag match. Lines print as `[at] [tool] (kind) text`.

```bat
belt memory 50 --grep appbuilder
belt memory --tool=memory-hub
```

## belt output

Manage saved artifacts in `store/outputs/`.

```
belt output save <name> [source-file]
belt output list
belt output copy <name>
```

- `save` — if `source-file` exists it is copied in; otherwise the remaining args are joined as the text content. Names that escape the store (`..\…`) or hit Windows reserved device names (`nul`, `con.txt`, …) are rejected, exit 1.
- `copy` — prints the absolute path of a stored output (for piping into other tools); same containment guard.

```bat
belt output save notes.txt C:\temp\notes.txt
belt output list
belt output copy report-2026-12-12.md
```

## belt add

Draft a manifest for a new project by scanning it. Delegates to `scripts/belt-add.mjs` and propagates its exit code.

```
belt add <path> [--id slug] [--port N] [--write]
```

| Flag | Meaning |
|---|---|
| `--id slug` | Force the tool id (lowercase slug); default is derived from the directory name |
| `--port N` | Force the port; default is mined from configs/launchers/docs (weighted), vite default as last resort |
| `--write` | Actually write `tools/<id>.tool.json` — without it the scan is **read-only** and prints the draft |

The draft header separates evidence-backed `INFERRED` fields from `GUESSED / UNCERTAIN` ones — verify the uncertain list before trusting the manifest. Collisions (existing id, already-registered directory, existing manifest file) fail with exit 1; a port already used by another tool is a stderr warning only.

```bat
belt add C:\Dev\my-new-tool
belt add C:\Dev\my-new-tool --id my-tool --port 8899 --write
```

## belt serve

Runs the web dashboard (`serve.mjs`) in the **foreground** on `http://127.0.0.1:4810` — tool cards, ideas panel, memory feed, outputs. Ctrl+C to stop. Exit code is serve's own. Full details: [../DASHBOARD.md](../DASHBOARD.md).

```bat
belt serve
```

## belt test

Three modes:

```
belt test            :: belt self-test (node --test test/belt.test.mjs)
belt test <id>       :: that tool's own suite (manifest test.cmd)
belt test --all      :: every tool with a test.cmd, one scoreboard
```

- No id → runs the belt's own suite; propagates its exit code. (Use the explicit file path form if invoking `node --test` yourself — the bare directory arg fails here.)
- With `<id>` → runs `test.cmd` from the manifest in `path.resolve(HUB, tool.path, test.cwd || ".")` with inherited stdio, **killed after 10 minutes** if hung (the suite's own child processes may be orphaned by the kill). Exit code is the suite's; a timeout exits 1. Tools without a `test.cmd` → error, exit 1.
- `--all` → runs each tool's suite sequentially (same 10-min cap each), prints a `✅/❌` scoreboard and `N/M suites green`, writes `store/test-results.json` (picked up by `belt report`), exit 1 if any suite is red. Tools without `test.cmd` are excluded — currently that means 7 suites (`memory-hub` has none).

```bat
belt test
belt test prompt-enhancer
belt test --all
```

## belt report

Writes a markdown snapshot — backends, tool status, doctor results, last `belt test --all` scoreboard (if any), all ideas, last 5 memory entries — to `store/outputs/report-<YYYY-MM-DD>.md` and prints the path. Re-running the same day overwrites the file.

```bat
belt report
```

## belt json

Machine-readable dump for harnesses: `{generatedAt, tools (full manifests), ideas, backends}`. It does **not** include memory, outputs, or runtime pids — use `belt status --json` / `belt list --json` for those.

```bat
belt json
```

---

## Exit codes

`belt` uses only `0` (success) and `1` (failure), except `test`/`serve`/`add`, which propagate the child process's exit code. Failure paths that set exit 1:

| Command | Exits 1 when |
|---|---|
| *(any)* | The command throws (store EPERM, bad dest…) — a clean one-line error, not a stack dump |
| unknown / none | Usage block printed |
| `info` | Unknown tool id |
| `start` | Start failed (no `run.cmd`, path missing); `--all`: **any** tool failed to start |
| `stop` | Not tracked; pid recycled (not killed); taskkill failed; `--all`: any failed stop |
| `open` | Unknown tool, no URL, or the port never opened (browser is opened anyway) |
| `doctor` | ≥ 1 issue found — **including a running tool's port being "in use"** |
| `logs` | Missing `<id>` argument (a missing log file is exit 0) |
| `call` | Missing args; tool unknown/portless; transport failure; HTTP status ≥ 400; `--save` write failed |
| `llm` | No prompt; both backends failed; requested model not loaded |
| `route` | No wish; no tool matched |
| `do` | No wish; routing threw; nothing fits the wish |
| `idea` | Usage errors; unknown idea (`show`); bad status enum; in-flight build guard; build failure |
| `remember` | Empty text |
| `output` | Usage errors; store-escape / reserved-name rejection; missing output |
| `add` | `belt-add` failed (bad args, id/path/file collision) |
| `test` | Unknown tool; no `test.cmd`; suite failed (its own code); 10-min timeout; `--all`: any suite red |

## Gotchas

- **Git Bash mangles `belt call` paths.** MSYS rewrites `/api/health` into a Windows path. Prefix: `MSYS_NO_PATHCONV=1 belt call prompt-enhancer GET /api/runs`. PowerShell/cmd are unaffected.
- **`--flag=value` works only where flags are parsed by `parseFlags`** — `list`, `status`, `doctor`, `idea add`, `llm` — plus `remember`/`memory`, which accept `=` on their own flags. The value is everything after the **first** `=`, so `belt idea add "x" --mvp=a=b` stores `a=b`. Commands that check flags literally (`route --no-llm`, `do --dry-run/--no-build`, `idea build --dry-run/--async/--no-verify`, `call --start/--save`) expect the **bare** form; `--no-llm=true` is silently dropped from the wish and does not set the flag.
- **`call --start` waits up to 90 s** for the port; **`open <id>` waits up to 60 s** (and up to ~60 s more when a tracked pid hasn't bound yet), then opens the browser anyway with exit 1.
- **`belt doctor` exits 1 while tools are running** — an open port is reported as an issue. That's expected; read the issue list, not the exit code.
- **`test` semantics:** no id = belt self-test; a tool id = that tool's own suite, killed at 10 min (its child processes may survive the kill); `--all` = scoreboard over only the tools that declare `test.cmd`, results mirrored to `store/test-results.json` for `belt report`.
- **`idea build` in-flight guard:** a live build marker (45-min freshness window) blocks re-builds. A crashed/Ctrl+C'd build leaves a stale marker — clear it with `belt idea status <id> new` (this does not cancel a genuinely running build). `--async` is ignored with `--dry-run`.
- **`belt do` strips every word starting with `--` from the wish** — don't put such words in the wish text. `--no-build` still creates the idea; `--dry-run` creates nothing.
- **`belt llm` never loads or pulls models.** An explicit `--model` must already be loaded in LM Studio (or exist in Ollama's tags) or the call fails rather than triggering a download. Model loading is operator-only on this machine.
- **`belt stop` only stops what `belt start` tracked.** Tools launched by hand or by another harness report "not tracked as running"; a recycled pid is never killed (record cleared instead, exit 1).
- **`belt idea link` / `idea status` with a bad idea id print the usage line**, not "no such idea" — only `idea show` says that.
- **`belt memory` default window changes with filters:** 20 entries plain, 1000 when `--grep`/`--tool` is active.
- **`belt call` is loopback-only** (`127.0.0.1`), rejects full URLs as the path, requires the body to be valid JSON (BOM stripped), and resolves `@file` bodies relative to your cwd.
- **`belt output save` / `call --save` sanitize names** — store escapes and Windows reserved device names are rejected; `--save` warns before overwriting and silently skips empty bodies.
- **`belt idea import` strips build markers and coerces odd statuses** (`building` → `new`, non-enum → `new`); entries without a string `id` are skipped.
- **Detached builds** (`idea build --async`, `belt do`) log to `store/logs/build-<id>.log` — read them with `belt logs build-<id> 100`.
- **`belt backup` nudges past 10 snapshots** and only copies store *data* files (no logs/outputs).
- **`belt add` is read-only until `--write`** and refuses to overwrite or collide; always review the GUESSED/UNCERTAIN header before registering.
- **`belt serve` is foreground** — start it in its own terminal (or `belt start` nothing for it; it is not a registered tool). See [../DASHBOARD.md](../DASHBOARD.md).
- **`L4E_TOOLS_DIR` / `L4E_STORE_DIR` / `L4E_P0_MEMORY`** in your environment silently redirect the registry and stores (the belt warns once at import); `L4E_BACKUP_DIR`, `L4E_LMSTUDIO_BASE`, `L4E_OLLAMA_BASE` redirect the backup root and LLM backends without the warning. Details in [core-internals.md](core-internals.md).

---

*See also:* [ARCHITECTURE.md](../ARCHITECTURE.md) (how the belt maps to the vision diagram) · [tool-reference.md](tool-reference.md) (per-tool ports/endpoints) · [mcp-integration.md](mcp-integration.md) (the same surface as MCP tools) · [dashboard-and-data.md](dashboard-and-data.md) (the stores behind `idea`/`memory`/`output`) · [runbook.md](runbook.md) (troubleshooting flows) · [SERVICES-TOML.md](../SERVICES-TOML.md) (APL service-discovery sync).
