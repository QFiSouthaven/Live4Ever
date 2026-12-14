# Core internals (lib.mjs)

`lib.mjs` (~1200 lines, zero dependencies) is the shared core every surface of the
belt is built on: the CLI (`belt.mjs`), the MCP server (`mcp/belt-mcp.mjs`), and
the dashboard (`serve.mjs`) all import the same functions, so a `belt do` from a
terminal, an `idea_build` from a harness, and a dashboard button click run
byte-identical logic. This walkthrough covers the flows that span multiple
functions — the ones you can't understand by reading one function at a time.
For *what* each box of the vision diagram maps to, see
[../ARCHITECTURE.md](../ARCHITECTURE.md); this doc is the *how*. For the
surfaces that call into lib, see [cli-reference.md](./cli-reference.md),
[mcp-integration.md](./mcp-integration.md), and
[dashboard-and-data.md](./dashboard-and-data.md).

All `lib.mjs:NNN` citations refer to line numbers in the current `lib.mjs`.

---

## 1. Tool lifecycle

The lifecycle is registry-driven: a tool exists iff `tools/<id>.tool.json` exists
(`loadTools`, lib.mjs:114-141 — non-object manifests are quarantined-with-a-warning,
duplicate ids warn once and first-wins for `findTool`, lib.mjs:143). Everything
else — start, stop, health, adoption — hangs off three primitives: `portOpen`
(lib.mjs:168-177, a TCP connect probe that treats out-of-range ports as closed),
`pidAlive` (lib.mjs:179-185, `kill(pid,0)`; EPERM counts as *alive*, because
treating a protected process as dead would double-spawn past the guard), and
`pidMatchesRecord` (lib.mjs:206-212).

### The identity guard: pidMatchesRecord

`pidAlive` cannot distinguish "still booting" from "pid recycled by an unrelated
process after the tool died". `pidMatchesRecord` compares the recorded `cmd`
string against the live command line via a CIM probe (`procCmdline`,
lib.mjs:188-196) and **fails open**: an unprobeable pid is treated as a match,
so a CIM hiccup never wedges start/stop. This one function is what makes
`stopTool` safe ("never kills a recycled pid") and `ensureUp` honest.

### startTool (lib.mjs:300-359)

```
belt start aether-shunt
  │
  ├─ portOpen(run.port)? ──yes──> "already listening on :3000"        :304
  ├─ withRuntimeLock( …everything below runs under the lock… )         :311
  ├─ runtime record alive + pidMatchesRecord? ──yes──> "already starting" :312-315
  │     └─ alive but cmd ≠ record (pid recycled) → drop stale record,  :316-319
  │        fall through to a fresh spawn
  ├─ cwd = HUB/<t.path>/<run.cwd>, must exist                          :321-322
  ├─ open store/logs/<id>.log (append), spawn(cmd, {shell:true,        :323-332
  │    detached:true, stdio:["ignore",logFd,logFd], windowsHide:true})
  │    — child inherits the fd; parent closes it immediately           :327-331
  ├─ rival recorded between guard and save? → reap OUR duplicate,      :333-344
  │    keep theirs (identity-gated: recycled rival pid doesn't count)
  ├─ runtime.running[id] = {pid, startedAt, cmd, cwd, logPath}         :346-347
  └─ verify-reapply ×2: a lockless stale save may have clobbered        :348-356
       our record — re-apply on a fresh read, but a rival's new record wins
```

The spawn is `detached` + `unref()` (lib.mjs:328) so the tool outlives the CLI
process; all its stdout/stderr lands in `store/logs/<id>.log` forever (logs
never rotate — that's why `tailLog`, lib.mjs:38-68, reads only the tail bytes
and peeks one byte back to decide whether the first line in its window is a
partial line). `toolLogPath` runs the id through `path.basename` (lib.mjs:35)
because MCP passes user-supplied ids and `path.join` would happily normalize
`../..` out of the logs dir.

### ensureUp — the autonomy primitive (lib.mjs:430-455)

```
ensureUp(id, {timeoutMs})          default 60s, coerced + capped at 10min  :385-388
  ├─ port open? ──> {ok, wasRunning:true}      :391  (adopts ANY launch — belt's,
  │                                              dashboard's, or hand-started)
  ├─ tracked pid alive AND pidMatchesRecord? ──> {ok, wasRunning:true}  :395-396
  ├─ no run.cmd ──> {ok:false}                 :397
  ├─ startTool(id)                             :398-399
  └─ poll every 1.5 s: portOpen(port) — or toolRunning(t) for portless tools
       ├─ up     → {ok, wasRunning:false, startedAs}                    :402-404
       └─ timeout → "did not come up within Ns — check: belt logs <id>"  :407
```

Key subtlety: **a live pid is not "up"** — the loop waits for the port to
actually bind (tsx cold starts take tens of seconds, lib.mjs:448). Adoption is
port-based: a rival hand-started instance of a *portless* tool is not detected
(only belt-tracked pids count, lib.mjs:442-443). `restCall(..., {autoStart})`
routes through `ensureUp` with a 90 s budget (lib.mjs:633), and
`verifyBuilderBuild` uses it to wake the builder (lib.mjs:902).

### stopTool (lib.mjs:387-423)

```
stopTool(id)
  ├─ no runtime record ──> {ok:false, "not tracked"}                    :343
  ├─ pid dead ──> clear record, "already gone"                          :344-348
  ├─ pid alive but cmd ≠ record (recycled) ──> record cleared, NOT killed :349-354
  └─ win32: taskkill /PID <pid> /T /F, waited (≤15 s)                    :360
       ├─ pid still alive → {ok:false, record kept — retry or kill manually} :361-362
       └─ dead → dropRuntimeRecord(id, pid)                              :363
```

The kill is *verified* (the old fire-and-forget reported "stopped" even when the
kill failed and left an unkillable survivor, lib.mjs:403-406).
`dropRuntimeRecord` (lib.mjs:367-385) re-reads runtime.json fresh before
deleting — stopTool holds its snapshot across a multi-second taskkill, and
saving that stale object would clobber records another process added meanwhile.
The `expectedPid` guard means a record replaced by a legitimate restart during
the kill is left alone.

### Self-heal: pruneRuntime on every status (lib.mjs:509-525)

`statusAll` (the most-polled path — CLI `belt status`, dashboard, `belt watch`)
calls `pruneRuntime()` first (lib.mjs:528): it drops records whose pid is dead
— deliberately dead-pid-only, no CIM probe, so it's cheap enough to run on
every poll. Recycled-pid records survive pruning on purpose; the identity guard
handles them where they matter (start/stop/ensureUp). Before writing, it
re-reads the file and re-checks each dead id so a record another process added
mid-sweep isn't clobbered (lib.mjs:515-520). A corrupt `runtime.json` is
*quarantined* to `runtime.json.corrupt-<ts>` rather than silently replaced
(lib.mjs:221-233) — the next start would otherwise rewrite it from an empty
base and orphan every tracked pid.

Health checks in this flow: `httpCheck` (lib.mjs:145-166) treats any HTTP
status < 500 as ok and never throws (bad URLs, mid-body resets, timeouts all
resolve `{ok:false}`); `toolRunning` (lib.mjs:279-283) is the cheap composite —
port open OR tracked pid alive (no identity check here; callers that act on it
apply `pidMatchesRecord` themselves).

---

## 2. LLM substrate

`llmChat` (lib.mjs:690-739) is the single chat entry point for everything in the
belt (CLI `belt llm`, `routeWish`, MCP `belt_llm`). The hard rule it enforces:
**model loading is the operator's job — the belt only ever reads the loaded-model
list and picks from it.** It never asks a backend to load, pull, or instantiate
a model.

```
llmChat(prompt, {model?, system?, maxTokens?})
  overall ladder deadline: now + 90 s                          :645
  GET <LMSTUDIO_BASE>/v1/models (5 s probe)                    :646
  ├─ unreachable / HTTP ≥400 / no loaded models ──> skip to Ollama  :647-650
  └─ LM Studio ladder (≤3 candidates):
       explicit model must be in the loaded list, else the ladder is
       skipped — LM Studio answers ANY model name from its loaded set,
       so a typo would silently get another model's answer        :655-665
       for each candidate: POST /v1/chat/completions (≤60 s, clamped
       to the remaining budget)                                  :669-674
       ├─ non-empty content ──> {ok, backend:"lmstudio"}         :684
       ├─ empty + finish_reason="length" ──> reasoning model burned
       │    the budget on hidden thinking — try the next model    :680
       ├─ empty content ──> next model (an empty answer is NOT a
       │    success: callers can't tell it from a real reply)     :682-683
       └─ budget exhausted ──> fall through to Ollama            :671
  ollamaChat (lib.mjs:663-683, called at :736)
  ├─ GET <OLLAMA_BASE>/api/tags; garbage payload → null          :615-619
  ├─ explicit model not in Ollama's list → null — NEVER POST an
  │    unknown name: Ollama auto-PULLS it (multi-GB download)     :620-622
  ├─ default model = first listed                                :623
  └─ POST /api/chat (stream:false); empty content → null         :629-632
  both miss ──> {ok:false, "<lmError> — and Ollama (:11434) could not serve either"}  :689
```

The backend URLs come from `LMSTUDIO_BASE`/`OLLAMA_BASE` (lib.mjs:30-31) and
the same pair feeds `BACKENDS` (lib.mjs:75-78), which `statusAll` probes on
every `belt status` (lib.mjs:529-533) — so "is the substrate up?" and "chat with
it" read the exact same endpoints. The 90 s ladder budget (lib.mjs:694) exists
because two wedged-but-listening backends used to burn ~4 minutes, and
`serve /api/do` inherited that stall.

---

## 3. Wish routing

`routeWish` (lib.mjs:775-797) implements the diagram's "tool selection" box
(see [../ARCHITECTURE.md](../ARCHITECTURE.md)). It always computes the
deterministic ranking first, uses the LLM only as a *validator-approved
advisor*, and never throws.

**Lexical scoring** — `scoreTools` (lib.mjs:748-768): the wish is lowercased,
split on non-alphanumerics, words ≤2 chars and stopword-list words
(lib.mjs:744-745) are dropped. Note the stopword list is deliberately *pure
function words only* — "app", "build", "tool" are signal in this catalog, not
noise. Each remaining word is a substring match against each tool:

| matched field | weight |
|---|---|
| `id` + `name` | 3 |
| `capabilities[]` joined | 2 |
| `summary` | 1 |

Tools with score 0 are dropped; the rest sort by score descending. The ranked
list is returned in **every** routeWish result, so callers can show the
fallback even when the LLM won.

**LLM-assisted pick** (default): the catalog (id/name/kind/summary/capabilities)
is embedded in a strict-JSON system prompt (lib.mjs:779) and sent through
`llmChat`. The reply is regex-scraped for the first `{...}` block, parsed, and
**validated against the catalog** — a picked id that isn't a registered tool is
rejected (lib.mjs:786-787). The `method` field tells you which path decided:

| `method` | when |
|---|---|
| `lexical` | `useLlm:false` (CLI `--no-llm`) — LLM never consulted, lib.mjs:777 |
| `llm` | valid catalog id parsed from the LLM reply (alternatives filtered to known ids too, lib.mjs:788-789) |
| `llm-none` | LLM explicitly answered `"tool":"none"` — nothing fits, lib.mjs:790-791 |
| `lexical-fallback` | LLM unreachable, unparseable reply, or hallucinated id — top lexical pick wins, `llmNote` says why, lib.mjs:792-796 |

---

## 4. Idea pipeline

The ideas store (`store/ideas.json`, shape `{ideas:[...]}`) is the diagram's
"Data Store: create / link able actions". Real record shape (from the live
store, trimmed):

```json
{ "id": "idea-mxh0bh2s", "title": "Wire belt MCP into Aether bridge",
  "notes": "", "complexity": "low", "mvp": "add entry to mcp-servers.json",
  "eta": "10m", "status": "built",
  "linkedActions": [{ "tool": "aether-bridge", "action": "mount", "linkedAt": "…" }],
  "createdAt": "…", "updatedAt": "…" }
```

- **addIdea** (lib.mjs:842-860): id is `idea-<Date.now() base36>`, with a `-2`,
  `-3`… suffix only on same-millisecond collision (lib.mjs:848-849) — because
  `linkIdea`/`setIdeaStatus` `find()` the first id match and would mutate the
  wrong idea. New ideas start `status:"new"`.
- **linkIdea** (lib.mjs:862-874): appends `{tool, action, linkedAt}`; coerces a
  non-array `linkedActions` (imported junk) to `[]` first.
- **setIdeaStatus** (lib.mjs:876-890): free-form status string; resetting to
  `new`/`noted` deletes `build.phase` — the documented crash-recovery path that
  stops the dashboard treating a crashed build as running for the full 45-min
  window (lib.mjs:882-885).
- **ideaNext** (lib.mjs:1135-1145): among `status:"new"`, sort by complexity
  rank `low(0) < med|medium(1) < high(2) < unknown/null(3)`, tie-break oldest
  `createdAt`.
- **loadIdeas** (lib.mjs:801-832): missing file = first run = `{ideas:[]}`;
  present-but-mis-shaped is quarantined to `ideas.json.corrupt-<ts>` (same
  pattern as runtime.json); non-object entries inside the array are dropped
  loudly instead of crashing every consumer.

### buildIdea (lib.mjs:945-1129) — two execution paths

Entry guards: already-`built` refuses (lib.mjs:949); a live in-flight marker
(`build.phase` ∈ generating/verifying/executing, started < 45 min ago) refuses
for *every* caller including MCP — the guard lives here, not in the CLI
(lib.mjs:953-958). The prompt is title + `MVP scope:` + notes + `Target effort:`
joined (lib.mjs:971-976). Because a build can run ~30 min, every write goes
through `saveIdea` (lib.mjs:962-970): re-load the store under the lock and
merge back only *this* idea's mutable fields, so concurrent adds are never
clobbered by this call's stale snapshot.

**Path A — linkedActions** (idea has `linkedActions[].tool` entries,
lib.mjs:979-1027): each action is executed in order with a heartbeat
(`build.startedAt` refreshed between actions, lib.mjs:995-996) so the
dashboard's freshness window reflects liveness. An action starting with `/` is
POSTed as a REST path with `{prompt}` to its tool (tool auto-started via
`ensureUp`, 10-min `restCall` budget, lib.mjs:1002-1005); any other action string
is recorded as guidance for the harness (`executed:false, ok:true`,
lib.mjs:1000). The idea reaches `"built"` only when every action is ok **and**
none were manual (lib.mjs:1007-1009); otherwise it stays `"building"`.

**Path B — drive-app-builder default** (no linked actions, lib.mjs:1029-1129):

```
idea.build = {phase:"generating"} → save (blocks duplicate builds)   :1048-1050
ensureUp("drive-app-builder")                                        :1033
POST http://127.0.0.1:3210/api/request {prompt}   (600 s budget)     :1035
resp.files → store/outputs/<id>/  — id must match /^[\w][\w.-]*$/
  and each file path must stay inside the dir (traversal guard)       :1041-1056
if builder said success && verify !== false && files exist:
   idea.build.phase = "verifying" → save                             :1063-1064
   verification = verifyBuilderBuild(appName, files)                 :1066
status = success && verified !== false ? "built" : "building"        :1078
idea.build = {phase: verified|verify-failed|generated, verification,
              response: files trimmed to {path,bytes}}               :1082-1090
remember("<id> … → <status> … ", "belt", {kind:"build-outcome"})     :1094-1095
```

The trimmed response matters: the full builder reply (files with contents) can
be megabytes, and `ideas.json` is re-parsed on every state refresh — old ideas
in the live store still carry pre-trim full-file `build.response` blobs. Every
failure path (`failBuild`, lib.mjs:1038-1043, and the outer catch,
lib.mjs:1123-1128) retires the live marker as `phase:"failed"` with the error,
so a crash never wedges the idea for 45 minutes. `dryRun` returns the payload
without calling anything and doesn't even require the builder to be registered
(lib.mjs:1031-1033).

### verifyBuilderBuild (lib.mjs:900-930) — proof, not the builder's word

```
ensureUp("drive-app-builder", 90 s)                                  :883
POST /api/export-app {appName, files} → {folder}                     :885
POST /api/verify-build {folder} → {jobId, pollBudgetMs}              :889
loop every 5 s: GET /api/verify-build/<jobId>                        :896-903
  budget = min(pollBudgetMs, 20 min) + 60 s grace                    :893-894
  transient poll misses are skipped, not fatal                       :899
terminal: success | failed | error | timeout (logTail kept on failure) :904-910
```

The builder runs `npm install && npm run build` in its own export dir as a
background job; lib only polls. `"built"` is granted only when this job reports
`success` — a failed or timed-out verify leaves the idea `"building"`
(retryable) with the evidence in `idea.build.verification`. Opt out with
`verify:false` / `--no-verify`, which trusts the builder's word.

### Auto memory log

Both paths end with `remember(..., {kind:"build-outcome"})` (lib.mjs:1015-1016,
1094-1095) — best-effort: a memory-append failure (EPERM on the shared file)
is warned about but must not misclassify a fully executed build as a crash.

---

## 5. doWish — the whole diagram in one call

`doWish` (lib.mjs:1156-1169) chains route → decide → act. It is the engine
behind `belt do "wish"`, the MCP `belt_do` tool, and the dashboard's live wish
box (`POST /api/do`).

```
doWish(wish, {useLlm, autoBuild, dryRun})
  routed = routeWish(wish)                                           :1138
  ├─ no tool fits ──────────> {action:"none", message:"no belt tool fits"} :1139
  ├─ pick ≠ drive-app-builder
  │     └─> {action:"manual", hint:"belt call <tool> <METHOD> <path> --start
  │           — see: belt info <tool>"}                              :1142
  ├─ pick = drive-app-builder
  │     └─> plan {action:"idea-build", hint:"belt idea build <id> --async"} :1141
  ├─ dryRun (any pick) ──> plan returned, nothing created             :1143-1144
  ├─ addIdea({title:wish, notes:"created by belt do — routed via <method>"}) :1145
  ├─ autoBuild=false ──> {ideaId, "dispatch with: belt idea build <id> --async"} :1146-1147
  └─ autoBuild=true ───> buildIdea(idea.id) inline → {ok, ideaId, build} :1148-1149
```

The division of labor is deliberate: arbitrary tools are the *harness's* job —
for non-builder picks doWish hands over the decision plus a ready-to-run
`belt call` hint rather than guessing an endpoint. Only the app-builder wish
auto-materializes as an idea. The default (`autoBuild:false`) creates the idea
and returns the dispatch hint; the CLI's `belt do` then dispatches the long
build **detached** (the detachment lives in `belt.mjs`, not lib — see
[cli-reference.md](./cli-reference.md)). `autoBuild:true` runs the full
generate + compile-verify inline and blocks for it.

---

## 6. Concurrency & stores

Three JSON stores, three different consistency strategies — because they face
different writers.

### Cross-process locks — `withFileLock` (lib.mjs:244-270)

Dashboard + CLI + MCP all read-modify-write the JSON stores, and a
stale-snapshot write silently clobbers concurrent adds (the code comment
records a verified 15/16 loss under parallel load). Verify-retry can't fix
this: the clobberer's own write contains its own id, so its verify passes.
Hence a real lock, shared by both stores — `ideas.json.lock/` via
`withIdeasLock` (lib.mjs:840) and `runtime.json.lock/` via `withRuntimeLock`
(lib.mjs:277):

```
withFileLock(lock, fn)
  lock = <store>.lock  (a DIRECTORY — mkdir is atomic across processes)
  token = "<pid>-<random>"  (ownership token)                               :245
  up to 200 attempts:                                                       :247
    mkdir lock; write lock/token → acquired                                 :249-252
    EEXIST: if lock mtime older than 5 s → rm -rf and retry (stale steal)    :256
    sleep 25 ms            (25 ms × 200 = 5 s max wait)                      :257
  fn() runs — degraded-but-UNLOCKED if the 5 s wait expired or the store
  is unwritable (writeJson inside will fail loudly)                          :255,260
  finally: delete the lock ONLY if we acquired it AND lock/token still
  equals our token — a holder whose lock was stolen must never delete
  the stealer's lock (that cascade let a third writer in)                    :263-269
```

Those transient `*.lock/` directories are normal operation, not corruption.
`addIdea`/`linkIdea`/`setIdeaStatus` each wrap their whole read-modify-write
in `withIdeasLock`; `buildIdea` wraps each incremental save (lib.mjs:962).
`startTool`/`dropRuntimeRecord`/`pruneRuntime` wrap theirs in
`withRuntimeLock`.

### JSON read/write atomicity (lib.mjs:80-107)

`writeJson` writes `<file>.tmp-<pid>` then `renameSync` over the target
(atomic replace on one volume), retrying the rename 4× at 20 ms for
EPERM/EBUSY/EACCES — on Windows the dashboard/MCP poll these files constantly
and a rename over a held-open file fails. `readJson` returns the fallback on
parse failure but **warns loudly** when the file exists yet won't parse — a
corrupt store silently becoming `{}` is pending data loss. The two big stores
go further: `runtime()` (lib.mjs:214-234) and `loadIdeas()` (lib.mjs:801-832)
*quarantine* the bad file to `*.corrupt-<timestamp>` before falling back, so
the damage is recoverable.

### memory.jsonl — append + P0 mirror (lib.mjs:1173-1207)

`remember(text, by, {tool, kind})` appends one JSON line
`{at, by, text, tool?, kind?}` to `store/memory.jsonl` (real line:
`{"at":"2026-12-12T20:20:28Z","by":"belt","text":"iteration-10 …","tool":"belt","kind":"hardening"}`).
Then it *best-effort mirrors* into the P0 Root Memory Hub: read
`E:\P0\memory.json`, and only if it parses with an `activityLog` array, push
`{timestamp, project:"live4ever-belt", action:"remember", text}` and write it
back (lib.mjs:1180-1195). Before writing it re-reads the hub file and appends
to the fresh copy if the length changed since the first read — so a concurrent
hub rewrite isn't clobbered. E: absent / file missing / unparseable → mirror
silently skipped, `mirrored:false`; the local log is the source of truth.
`memoryTail(n,{tool})` (lib.mjs:1200-1207) parses each line (unparseable lines
survive as `{text: line}`), filters by tool *before* slicing, and clamps `n` so
a negative can't slice from the front.

### runtime.json — locked writes + self-heal

Every read-modify-write cycle runs under `withRuntimeLock` (lib.mjs:277):
`startTool` holds it across guard→spawn→record (lib.mjs:311-358), so two
processes starting the same tool serialize instead of racing;
`dropRuntimeRecord` re-reads fresh with an `expectedPid` guard inside the lock
(lib.mjs:367-385); `pruneRuntime` sweeps and writes under the lock
(lib.mjs:509-525). The verify-reapply guards stay as defense-in-depth against
lockless writers, and corrupt files are still quarantined (lib.mjs:221-233).
Dead-pid records self-heal on every `belt status` via `pruneRuntime`
(lib.mjs:528). Record shape as written at lib.mjs:346:
`{pid, startedAt, cmd, cwd, logPath}` — `cmd` is what `pidMatchesRecord`
compares against the live process.

### restCall — the loopback guard (lib.mjs:621-660)

The one sanctioned way to talk REST to a tool: resolves the port from the
manifest, refuses full URLs and `//`-relative paths (it will only ever call
`http://127.0.0.1:<port>`), validates the body as JSON (strips a Windows BOM,
supports `@file` bodies), and treats 3xx as *not ok* (a redirect it won't
follow). The underlying `httpRequest` (lib.mjs:567-614) never throws — every
transport failure resolves `{status:0, error}` — caps buffered responses at
64 MB, and rejects non-token HTTP methods, so a typo can't crash the long-lived
MCP server.

---

## 7. Test seams (L4E_* env vars)

`lib.mjs` resolves all its paths and backends at import time (lib.mjs:14-31),
so a hermetic test sets the env and spawns a child process — the real
`store/`, `tools/`, and `E:\P0` are then never touched. Two tiers:

| env var | redirects | import warning? |
|---|---|---|
| `L4E_TOOLS_DIR` | tool registry dir (lib.mjs:17) | **yes** (lib.mjs:26-27) |
| `L4E_STORE_DIR` | all stores: ideas/memory/runtime/logs/outputs (lib.mjs:18) | **yes** |
| `L4E_P0_MEMORY` | P0 mirror target instead of `E:\P0\memory.json` (lib.mjs:71) | **yes** |
| `L4E_BACKUP_DIR` | `belt backup` output root (lib.mjs:476) | silent |
| `L4E_LMSTUDIO_BASE` | `LMSTUDIO_BASE` + `BACKENDS` probe (lib.mjs:30, 76) | silent |
| `L4E_OLLAMA_BASE` | `OLLAMA_BASE` + `BACKENDS` probe (lib.mjs:31, 77) | silent |

The loud tier exists because an *ambient* `L4E_*_DIR` inherited from an
operator profile silently redirects every read/write — so lib prints
`warn: L4E_*_DIR seam active …` once at import, **except** inside the Node test
runner (`NODE_TEST_CONTEXT`, lib.mjs:26), where the seam is expected. The quiet
tier is silent because pointing the LLM probes at fakes (or backups at a temp
dir) is harmless. Two follow-throughs worth knowing: `backupHub` copies the
*active* `TOOLS_DIR`/`STORE` rather than the hub defaults when the seams are
set (lib.mjs:481-483), and the warning line itself only prints the tools/store
paths — with only `L4E_P0_MEMORY` set it fires while showing default paths.
The LLM seams make `routeWish`/`llmChat`/`statusAll` testable without ever
probing the real LM Studio (see §2's operator-only rule).

---

## Reading order

For a new contributor, in this order:

1. **lib.mjs:13-35** — paths, seams, `toolLogPath`. Everything else hangs off
   these constants.
2. **lib.mjs:80-108** — `readJson`/`writeJson`: the atomicity + loud-corruption
   pattern every store reuses.
3. **lib.mjs:114-143** — `loadTools`/`findTool`: the manifest registry.
4. **lib.mjs:179-455** — the lifecycle cluster: `pidAlive` → `pidMatchesRecord`
   → `startTool` → `stopTool` → `ensureUp`. Read `pidMatchesRecord` first; the
   rest make much more sense after it.
5. **lib.mjs:663-739** — `ollamaChat` then `llmChat`: the ladder and the
   never-load-a-model rule.
6. **lib.mjs:744-797** — `scoreTools` → `routeWish`: lexical + LLM-advised routing.
7. **lib.mjs:801-1145** — the idea pipeline: `loadIdeas` → `withIdeasLock` →
   `addIdea`/`linkIdea`/`setIdeaStatus` → `verifyBuilderBuild` → `buildIdea` →
   `ideaNext`. `buildIdea` is the biggest function in the file; read it with
   §4 of this doc open.
8. **lib.mjs:1156-1169** — `doWish`: short, and it clicks once 6 and 7 are clear.
9. **lib.mjs:1173-1228** — `remember`/`memoryTail`/`saveOutput`: the small
   stores' rules (mirror best-effort, path containment, Windows device names).
10. Then the callers: `belt.mjs` (CLI dispatch, detached builds),
    `mcp/belt-mcp.mjs` (same functions, harness-shaped), `serve.mjs` (same
    functions, HTTP-shaped), and `test/belt.test.mjs` for executable examples of
    every seam. Companion docs: [tool-reference.md](./tool-reference.md) for
    the manifests, [runbook.md](./runbook.md) when something is wedged.
