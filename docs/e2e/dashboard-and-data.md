# Dashboard, data stores & scripts

Reference for the three surfaces that sit on top of `lib.mjs`: the web dashboard
and its HTTP API (`serve.mjs`), the on-disk stores under `store/`, and the helper
scripts under `scripts/`. For the CLI that drives the same core see
[cli-reference.md](cli-reference.md); for `lib.mjs` internals see
[core-internals.md](core-internals.md); for the MCP surface see
[mcp-integration.md](mcp-integration.md); per-tool notes in
[tool-reference.md](tool-reference.md); operational procedures in
[runbook.md](runbook.md).

---

## Part 1 — Web dashboard (`serve.mjs`)

### Run

```
node serve.mjs
```

Serves **http://127.0.0.1:4810**. Details (all verified against `serve.mjs`):

- **Bind**: `127.0.0.1` only — never reachable from the network. No auth.
- **Port**: env `PORT` overrides 4810. The value is validated (round-10): a
  non-integer or out-of-range `PORT` silently falls back to 4810 instead of
  throwing at `listen()`. If the port is taken the server prints
  `serve.mjs: port <N> is already in use — is the dashboard already running?`
  and exits 1.
- **Timeouts**: `server.requestTimeout = 30000` (30 s) — a stalled client
  (half-sent body, slow-loris) cannot pin a socket open forever.
- **The page** (`GET /`) is one self-contained HTML file (inline CSS/JS, no
  CDNs), auto-refreshing every 5 s. For the visual tour see
  [../DASHBOARD.md](../DASHBOARD.md) — this document covers the API contract.
- **Security headers on `/`**: `X-Frame-Options: DENY` +
  `Content-Security-Policy: frame-ancestors 'none'` (clickjacking guard).
  `GET /favicon.ico` answers `204`.
- **Log injection guard**: every server-console log line has newlines stripped,
  so user strings (wish text, idea titles) cannot forge extra console lines.

### Global API rules

Every response is JSON (`Cache-Control: no-store`). Errors use one envelope:

```json
{ "ok": false, "message": "what went wrong" }
```

| Rule | Status |
|---|---|
| Unknown `/api/*` path (checked **before** method, so `GET /api/typo` is 404, not 405) | `404` |
| Known POST route called with a non-POST method | `405` |
| POST without `Content-Type: application/json` (CSRF guard — forces a CORS preflight a foreign origin cannot forge; a hostile page's form-POST would otherwise need no preflight) | `415` |
| Body larger than **64 KB** (`MAX_BODY`) | `413` |
| Body is not valid JSON | `400` |
| Non-object JSON body (`null`, `5`, `"x"`) | treated as `{}` (empty body) |
| Unhandled server error | `500` |

The POST allowlist is exact — these nine paths and nothing else:
`/api/start`, `/api/stop`, `/api/start-all`, `/api/stop-all`, `/api/idea`,
`/api/idea-status`, `/api/idea-build`, `/api/do`, `/api/remember`
(`POST_ROUTES`, serve.mjs:93). `GET /api/state` is handled before the
allowlist.

### Endpoint reference

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | `/api/state` | — | `200` state object (below) | `500` |
| POST | `/api/start` | `{id}` | `200 {ok:true, message, pid?, open?, logPath?}` | `400` missing id / unknown tool / no run cmd / path missing. "already listening" is `200 ok:true` |
| POST | `/api/stop` | `{id}` | `200 {ok:true, message}` | `400` missing id / not tracked / taskkill failed / pid recycled (record cleared, process untouched) |
| POST | `/api/start-all` | — (empty `{}` fine) | `200 {ok:true, results:[{id, ok, message}]}` — one entry per tool with a run cmd | — |
| POST | `/api/stop-all` | — | `200 {ok:true, results:[{id, ok, message}]}` — everything tracked in `runtime.json` | — |
| POST | `/api/idea` | `{title, complexity?, mvp?, eta?}` | `201 {ok:true, idea}` (new idea, `status:"new"`) | `400` missing/blank title |
| POST | `/api/idea-status` | `{id, status}` | `200 {ok:true, idea}` | `400` missing id/status, or status not in `new\|noted\|building\|built\|dropped`; `404` no such idea |
| POST | `/api/idea-build` | `{id, dryRun?, verify?}` | `200 {ok:true, started:true}` (+`dryRun:true`) — build runs in background | `400` missing/unknown id, already built, builder unregistered; `409` build in flight |
| POST | `/api/do` | `{wish, dryRun?}` | `200` doWish result (below) — can take ~10 s (LLM routing) | `400` missing/blank wish |
| POST | `/api/remember` | `{text}` | `200 {ok:true, mirrored}` (logged as `by:"dashboard"`) | `400` missing/blank text |

Input validation added in the round-10 hardening (serve.mjs):

- `/api/idea` coerces types: `complexity` must be exactly `low`/`med`/`high`
  (anything else is dropped, not stored); `mvp`/`eta` accept string or number
  (stringified) and drop objects/arrays outright — a JSON body can't persist
  `"[object Object]"` into `ideas.json` anymore.
- `/api/idea-build` and `/api/do` accept `dryRun` as `true` **or** the string
  `"true"` (same for `verify:false` / `"false"`); `verify` defaults **true**
  (compile-verify). String forms can't silently invert the flag.
- `/api/idea-build` pre-checks that `drive-app-builder` is registered with a
  port before answering `started:true` — but only for real builder builds:
  `dryRun` and ideas with `linkedActions` must not 400 over a missing builder.
- In-flight guard: a fresh live build marker (`build.phase` in
  `generating|verifying|executing`, `startedAt` within **45 min**) returns
  `409 {ok:false, message:"build already in flight (<phase>) — watch: belt idea show <id>"}`.
  A stale `building` status (crashed build) is retryable — only `built` is final.

### `GET /api/state` shape

```json
{
  "generatedAt": "2026-12-12T14:55:02.118Z",
  "backends": [
    { "id": "lmstudio", "label": "LM Studio", "url": "http://127.0.0.1:1234/v1/models", "up": true, "detail": "HTTP 200" },
    { "id": "ollama",   "label": "Ollama",   "url": "http://127.0.0.1:11434/api/tags",  "up": false, "detail": "ECONNREFUSED" }
  ],
  "tools": [
    { "id": "round-robin", "name": "Round Robin", "kind": "service",
      "status": "running", "port": 8766, "summary": "two-LLM dialogue (APL)",
      "running": true, "detail": "healthy", "canRun": true }
  ],
  "doctor": [ { "id": "aether-shunt", "ok": false, "issues": ["node_modules missing — run npm install there"] } ],
  "ideas": [ /* full idea objects, slimmed — see below */ ],
  "memory": [ /* last 15 memory.jsonl entries, oldest first */ ],
  "outputs": [ "health-probe.json", "idea-mxhjmlbz", "report-2026-12-10.md" ]
}
```

Notes:

- Concurrent `/api/state` requests share **one** in-flight probe pass
  (deduped `buildState()`), so the page's 5 s refresh never piles up probes.
- `tools[].running`/`detail` come from live port/health probes; `canRun` is
  whether the manifest has `run.cmd`.
- `doctor` issues matching `/already in use/` are suppressed **only** when the
  belt owns the port (live tracked pid in `runtime.json`); a foreign squatter
  keeps the conflict visible.
- Ideas are slimmed before they go on the wire: `build.response`,
  `build.savedTo` and `build.verification.folder` are stripped (multi-MB
  payloads and absolute local paths stay off the wire; the page only reads
  `build.phase` / `startedAt` / `verification.phase`).

### `POST /api/do` result shapes

`doWish(wish, {useLlm:true, autoBuild:false, dryRun})` — three terminal shapes:

```jsonc
// wish routed to drive-app-builder → an idea was created (not built yet)
{ "ok": true, "action": "idea-build", "ideaId": "idea-mxk1a2b3",
  "routed": { "tool": "drive-app-builder", "method": "llm", "model": "…", "why": "…", "ranked": [ … ] },
  "hint": "belt idea build <id> --async (build + compile-verify)",
  "message": "idea idea-mxk1a2b3 created — dispatch with: belt idea build idea-mxk1a2b3 --async" }

// routed to any other tool → harness acts via belt call
{ "ok": true, "action": "manual",
  "routed": { "tool": "prompt-enhancer", "method": "lexical-fallback", "llmNote": "…", "ranked": [ … ] },
  "hint": "belt call prompt-enhancer <METHOD> <path> --start — see: belt info prompt-enhancer" }

// nothing fits / dry-run
{ "ok": true, "action": "none", "routed": { "tool": null, "method": "llm-none", "ranked": [] },
  "message": "no belt tool fits this wish" }
```

`dryRun:true` routes only (no idea created) and adds `"dryRun": true`.
`routed.method` is one of `llm`, `llm-none`, `lexical`, `lexical-fallback`.

### curl examples

In PowerShell `curl` is an alias for `Invoke-WebRequest` — call **`curl.exe`**
explicitly. The `'{\"key\":\"value\"}'` quoting below is the PowerShell-safe
form (in cmd.exe use `"{\"key\":\"value\"}"` instead). Every POST **must** send
`Content-Type: application/json` or it is rejected with 415.

```powershell
# state (the only GET API route)
curl.exe http://127.0.0.1:4810/api/state

# start / stop one tool
curl.exe -X POST http://127.0.0.1:4810/api/start -H "Content-Type: application/json" -d '{\"id\":\"round-robin\"}'
curl.exe -X POST http://127.0.0.1:4810/api/stop  -H "Content-Type: application/json" -d '{\"id\":\"round-robin\"}'

# everything at once (empty body is fine — header still required)
curl.exe -X POST http://127.0.0.1:4810/api/start-all -H "Content-Type: application/json"
curl.exe -X POST http://127.0.0.1:4810/api/stop-all  -H "Content-Type: application/json"

# ideas
curl.exe -X POST http://127.0.0.1:4810/api/idea -H "Content-Type: application/json" -d '{\"title\":\"do the thing\",\"complexity\":\"low\",\"eta\":\"30m\"}'
curl.exe -X POST http://127.0.0.1:4810/api/idea-status -H "Content-Type: application/json" -d '{\"id\":\"idea-mxh17fbp\",\"status\":\"built\"}'
curl.exe -X POST http://127.0.0.1:4810/api/idea-build  -H "Content-Type: application/json" -d '{\"id\":\"idea-mxh17fbp\"}'
curl.exe -X POST http://127.0.0.1:4810/api/idea-build  -H "Content-Type: application/json" -d '{\"id\":\"idea-mxh17fbp\",\"dryRun\":true}'

# wish box and memory
curl.exe -X POST http://127.0.0.1:4810/api/do       -H "Content-Type: application/json" -d '{\"wish\":\"a tiny coin-flip web app\"}'
curl.exe -X POST http://127.0.0.1:4810/api/remember -H "Content-Type: application/json" -d '{\"text\":\"dashboard smoke test\"}'
```

PowerShell-native alternative (no quoting gymnastics):

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4810/api/start `
  -ContentType "application/json" -Body '{"id":"round-robin"}'
```

`/api/idea-build` is fire-and-forget: it returns `started:true` immediately and
the build (builder auto-start → generate → export → compile-verify, minutes)
runs in the background; progress surfaces on the next `/api/state` refresh via
`idea.build.phase`. Build errors go to the server console, never the response.

---

## Part 2 — Data stores (`store/`)

All paths resolve through `lib.mjs` and honor the test seams: `L4E_STORE_DIR`
redirects the whole store dir, `L4E_TOOLS_DIR` the registry, `L4E_P0_MEMORY`
the P0 mirror, `L4E_BACKUP_DIR` the backup root (see
[cli-reference.md](cli-reference.md) §env seams). JSON stores are written
atomically: tmp file + rename, with a brief retry for Windows `EPERM/EBUSY`
when another process holds the file open.

| File | Written by | Purpose |
|---|---|---|
| `store/ideas.json` | CLI, dashboard, MCP (all via `lib.mjs`, under lock) | creative-idea pipeline |
| `store/memory.jsonl` | `remember()` — CLI, dashboard, MCP, build outcomes | shared memory log (append-only) |
| `store/runtime.json` | `startTool`/`stopTool`/`pruneRuntime` | pid records of belt-started tools |
| `store/outputs/` | `belt output save`, builder builds (`idea-<id>/`) | saved artifacts |
| `store/logs/` | belt-started tools, detached builds | captured stdout/stderr |
| `backups/belt-<stamp>/` | `belt backup` (`backupHub()` in lib.mjs) | snapshots |

### `store/ideas.json`

Top level: `{ "ideas": [ … ] }`. One array, every idea an object. Real sample
(the large `build.response` elided; see the failed-build variant below):

```json
{
  "ideas": [
    {
      "id": "idea-mxh0bh2s",
      "title": "Wire belt MCP into Aether bridge",
      "notes": "",
      "complexity": "low",
      "mvp": "add entry to mcp-servers.json",
      "eta": "10m",
      "linkedActions": [
        { "tool": "aether-bridge", "action": "mount", "linkedAt": "2026-12-10T04:05:17.896Z" }
      ],
      "status": "built",
      "createdAt": "2026-12-10T03:38:07.540Z",
      "updatedAt": "2026-12-10T04:05:17.834Z"
    }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `id` | string | `idea-` + `Date.now()` in base36 (8 chars, e.g. `idea-mxh0bh2s`). Same-millisecond collisions get a `-2`, `-3`… suffix — ids are unique but **not** always the bare 8-char shape |
| `title` | string | required |
| `notes` | string | `""` when unset |
| `complexity` | `"low"`\|`"med"`\|`"high"`\|`null` | the HTTP `/api/idea` route whitelists the three values; `ideaNext()` ranks `low < med/medium < high`, unknown/null last |
| `mvp` | string\|`null` | minimum-viable-scope line |
| `eta` | string\|`null` | free-form effort ("30m", "1 day") |
| `linkedActions` | array | `{tool, action, linkedAt}` entries (`belt idea link`). `action` starting with `/` = REST path POSTed with `{prompt}` at build time; anything else is manual guidance for the harness |
| `status` | enum | `new` \| `noted` \| `building` \| `built` \| `dropped`. Only `built` is final for rebuilds; `building` with no live marker means "retry me" |
| `createdAt` / `updatedAt` | ISO 8601 UTC | `updatedAt` absent until first mutation |
| `build` | object, optional | present once a build ran — variants below |

The `build` sub-object has three shapes, written by `buildIdea()`:

```jsonc
// live marker (drive-app-builder path): phase generating → verifying
{ "startedAt": "…", "builder": "drive-app-builder", "phase": "generating" }

// terminal (builder path) — phase: "verified" | "verify-failed" | "generated" | "failed"
{ "startedAt": "…", "builder": "drive-app-builder", "phase": "failed",
  "error": "builder returned 422: {\"error\":\"Sovereign validation gate failed…\"}",
  "failedAt": "2026-12-11T05:32:56.340Z" }
// on success also: builderStatus, appName, savedTo ("store\\outputs\\idea-<id>"),
// verification {jobId, phase, status, ok, folder, error?, logTail?},
// response = builder reply slimmed to files:[{path, bytes}] (contents live in outputs/)

// linkedActions path: live marker {startedAt, via:"linkedActions", phase:"executing"}
// (startedAt is re-stamped between actions as a heartbeat);
// terminal: {startedAt, via:"linkedActions", results:[{tool, action, ok, executed?, status?, response?}]}
```

The live-marker phases `generating|verifying|executing` with `startedAt` inside
45 min are what the dashboard and `/api/idea-build` treat as "in flight"
(409). A crashed build leaves the marker behind; `belt idea status <id> new`
(or `noted`) clears `build.phase`.

**Lock semantics — `ideas.json.lock/`.** Dashboard + CLI + MCP all
read-modify-write this file, and a stale-snapshot write silently clobbers
concurrent adds (verify-retry can't fix it — the clobberer's own write contains
its own id). So every mutation runs inside `withIdeasLock()` (the same
mechanism guards `runtime.json` via `withRuntimeLock()` — see that section):

- The lock is a **directory** `store/ideas.json.lock/` (`mkdir` is atomic
  across processes). It is transient — you only see it mid-write.
- Inside it, a `token` file holds an ownership token
  `<pid>-<random>` (round-10). A holder whose lock is older than **5 s** is
  considered crashed and the waiter `rm -rf`s the lock (steal). Each holder's
  cleanup only deletes the lock if the token still matches its own — a
  timed-out waiter can never delete a live holder's lock.
- Waiters poll every 25 ms, max 200 attempts (5 s); after that they proceed
  **unlocked** (degraded) rather than wedge forever.

**Corruption handling**: a present-but-unparseable or mis-shaped
(`{}`, `[]`, non-object entries) `ideas.json` is quarantined to
`ideas.json.corrupt-<iso-stamp>` and the store restarts empty — loudly, on
stderr. Never silently overwritten.

### `store/memory.jsonl`

Append-only JSON Lines — one `remember()` entry per line, newest at the end.
Real lines (long ones truncated):

```json
{"at":"2026-12-10T03:38:07.661Z","by":"belt","text":"Belt boot: 8 tools registered, LM Studio up, Ollama down."}
{"at":"2026-12-10T11:45:38.131Z","by":"dashboard","text":"dashboard smoke test"}
{"at":"2026-12-12T20:20:28.118Z","by":"belt","text":"iteration-10 hardening landed (e0d7bff): ideas-lock ownership token…","tool":"belt","kind":"hardening"}
```

| Field | Always? | Notes |
|---|---|---|
| `at` | yes | ISO 8601 UTC |
| `by` | yes | writer: `belt` (CLI/lib default), `dashboard` (POST /api/remember), … |
| `text` | yes | the note (single line — CLI strips newlines) |
| `tool` | optional | tool the note is about (only written when non-null) |
| `kind` | optional | free-form label; seen in the wild: `learning`, `gotcha`, `decision`, `build-outcome`, `iteration`, `iteration-summary`, `hardening` |

Reads go through `memoryTail(n, {tool})`: unparseable lines degrade to
`{text: "<raw line>"}` instead of throwing; `--tool` filters **before**
slicing so old matches survive. The dashboard shows the last 15.

**P0 mirror**: after appending locally, `remember()` also appends to
`E:\P0\memory.json` (`L4E_P0_MEMORY` overrides) — but only if that file exists
and contains an `activityLog` array. The mirror entry shape is
`{timestamp, project:"live4ever-belt", action:"remember", text}` and the file's
`updated` field is re-stamped; a concurrent rewrite of the hub file between
read and write is detected (length check) and the append re-targets the fresh
copy. **E:-absent degradation**: the whole mirror is wrapped in try/catch — no
E: drive (or no hub file) simply means `mirrored:false` in the response and the
local `memory.jsonl` is the record. Nothing fails.

### `store/runtime.json`

pid records of belt-started tools. Currently empty on this machine:

```json
{ "running": {} }
```

Populated shape (one key per running tool):

```json
{
  "running": {
    "drive-app-builder": {
      "pid": 18204,
      "startedAt": "2026-12-11T22:19:04.512Z",
      "cmd": "npm run dev",
      "cwd": "E:\\dev\\drive-app-builder",
      "logPath": "…\\store\\logs\\drive-app-builder.log"
    }
  }
}
```

| Field | Notes |
|---|---|
| key | tool id |
| `pid` | spawned process id (detached, shell:true wrapper) |
| `startedAt` | ISO stamp |
| `cmd` / `cwd` | recorded launch command + resolved working dir — `pidMatchesRecord()` compares `cmd` against the live process command line (Windows CIM probe) so a recycled pid is never killed |
| `logPath` | captured stdout/stderr file |

- **Auto-prune**: `pruneRuntime()` runs on every `statusAll()` (so every
  `belt status`, `belt watch`, and dashboard refresh) and drops records whose
  pid is dead — the store self-heals after crashes/reboots. Reused-pid records
  are handled by the identity guard in start/stop, not by prune.
- **Corruption**: an unreadable/mis-shaped `runtime.json` is quarantined to
  `runtime.json.corrupt-<iso-stamp>` before the fresh `{running:{}}` fallback
  (so the loss is recoverable — the next start would otherwise rewrite it from
  the empty base and orphan every tracked pid).
- **Lock**: every read-modify-write cycle runs under `withRuntimeLock()`
  (`runtime.json.lock/`, same mkdir-lock mechanism as ideas) — `startTool`,
  `dropRuntimeRecord`, and `pruneRuntime` each hold it across their
  read→save. The verify-reapply guards remain as defense-in-depth.

### `store/outputs/`

Plain artifact directory — `listOutputs()` is just `readdirSync` (names only,
files and dirs mixed, unsorted). Current contents:

```
builder-model-pin-report.md   hardening-2026-12-11.md   health-probe.json
idea-mxhjmlbz/                ideas-export.json         report-2026-12-10.md
server-ts-split-plan.md
```

- `idea-<id>/` subdirectories are generated apps saved by `buildIdea`
  (builder `resp.files` written under `store/outputs/<idea-id>/`, with a path
  traversal guard and a filesystem-safe-id check).
- `belt output save <name> [file]` (`saveOutput`) refuses names that escape
  the dir and Windows reserved device names (`con`, `nul`, `com1`… with or
  without extension, trailing dots/spaces stripped).

### `store/logs/`

Captured stdout/stderr, append-mode, **never rotated** (`tailLog` reads only
the tail bytes for that reason):

| Name pattern | Written by |
|---|---|
| `<tool-id>.log` | every `belt start <id>` / dashboard start (id passed through `path.basename` — `../..` can't escape the dir) |
| `build-<idea-id>.log` | detached `belt idea build --async` runs |
| `__selftest__-spawn.log` | belt's own test suite |

Real listing: `__selftest__-spawn.log`, `build-idea-mxijdagz.log`,
`drive-app-builder.log`, `memory-hub.log`.

### `belt backup` (`backupHub()` in lib.mjs)

`belt backup` snapshots to `backups/belt-<ISO-stamp>/` (`L4E_BACKUP_DIR`
redirects the root). Included, when present: `tools/`, `docs/`, `scripts/`,
`mcp/`, `test/`, `belt.mjs`, `lib.mjs`, `serve.mjs`, `CLAUDE.md`, `README.md`
— plus **`store/` data files only** (`ideas.json`, `memory.jsonl`,
`runtime.json`; `logs/` noise and `outputs/` bulk are skipped). With the
`L4E_*_DIR` seam active it captures the redirected dirs, not the defaults.
Output: `backed up to <dest>\n  included: <items>`.

Prune nudge: when the backup root holds **more than 10** `belt-*` snapshots,
each backup prints `note: <root> holds N snapshots — oldest is <first>; prune
if you don't need them` (stderr). It never auto-deletes operator data.

---

## Part 3 — Helper scripts (`scripts/`)

All three are zero-dep Node ESM, run from the hub root.

### `scripts/belt-add.mjs` — manifest drafter (behind `belt add`)

```
node scripts/belt-add.mjs <path> [--id slug] [--port N] [--write]
```

**Read-only against the scanned project** — it never writes inside the target
dir; the only write is `tools/<id>.tool.json`, and only with `--write` (which
also refuses to overwrite an existing file). Without `--write` it prints a
header comment separating **INFERRED** (evidence-backed: `run.port` from
weighted port mining — config/launcher weight 3 vs docs weight 1, infra ports
1234/11434/4820 ignored outside configs) from **GUESSED / UNCERTAIN** items to
verify, then the draft manifest JSON to stdout.

- Infers `kind` (`web-app`|`service`|`suite`|`reference`), `run.cmd`
  (`npm run dev`/`npm start`/`python app.py`/first `.bat`…), `health` URL,
  `requires` (node_modules/venv/missing env templates), `docs`, `capabilities`,
  `tags`, `status`.
- `--id` must be a lowercase slug; `--port` a decimal 1–65535.
- Exit 1 on: id colliding with a registered tool, the directory already
  registered (case-insensitive path compare), the output file existing, bad
  args. Warns (no fail) when the inferred port is already used by another tool.

### `scripts/services-toml.mjs` — belt → APL service-discovery sync

```
node scripts/services-toml.mjs            # dry run — print TOML to stdout (default)
node scripts/services-toml.mjs --check    # diff generated vs existing; exit 1 on drift
node scripts/services-toml.mjs --write    # back up, then write atomically
node scripts/services-toml.mjs --out PATH # override target (testing)
```

Full contract in [../SERVICES-TOML.md](../SERVICES-TOML.md); essentials: the
belt registry is the source of truth, regenerated `[services]` maps the three
APL peers (`prompt_enhancer`, `round_robin`, `development`) to
`http://127.0.0.1:<run.port>`; target is `%LOCALAPPDATA%\swarm\services.toml`
(the `%APPDATA%` in APL docs is stale), overridable via `--out` or
`SWARM_SERVICES_TOML`. `[models]` (with its doc-comment block) is preserved
verbatim on `--write`; the previous file is backed up to
`services.toml.bak-<timestamp>-<pid>`; hand-written lines `--write` would drop
are listed as warnings. Exit codes: 0 in sync / wrote, 1 drift, 2 usage error
(including "no APL-registered tools found").

### `scripts/p0-synthesize.mjs` — P0 Resolution Synthesis → memory hub

```
node scripts/p0-synthesize.mjs [project-dir]    # default: E:\P0\p1Oldcomp
```

**Requires the memory-hub HTTP API up first**: `belt start memory-hub` (:4820)
— the script probes `GET /health` and exits 1 with exactly that hint if it
isn't reachable. Path/port come from the `memory-hub` manifest (env overrides:
`P0_CANON`, `P0_API`). Steps: run the canonical agent
(`<CANON>/src/synthesis/agent.js`, 120 s cap) against the target's `src/`;
refuse to push a `synthesis-result.json` older than the run (stale-verdict
guard); resolve the hub project by matching its `memoryPath` prefix
(boundary-aware: `p1Oldcomp` won't match a `p1Oldcomp_v2` registration); then
`POST /memory/<project>/log` (always) and `POST /memory/<project>/issues`
per issue, deduped by message. Prints
`pushed to hub project "<name>": log=ok new-issues=N (dupes skipped: M)`;
non-2xx pushes exit 1. E:-absent note: the default target and the hub both
live on E: — without the drive, nothing here can run (the belt's own
`memory.jsonl` mirror degrades gracefully instead, see Part 2).
