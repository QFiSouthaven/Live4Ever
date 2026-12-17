# Core internals (lib.mjs + lib/*)

`lib.mjs` is a 31-line façade: `export *` over twelve domain modules under
`lib/` (`paths`, `validate`, `store`, `tools`, `net`, `llm`, `routing`, `ideas`,
`wish`, `memory`, plus the `logic/` pair `graph` + `progression` — ~1950 lines
total, zero dependencies). Every surface of the belt —
the CLI (`belt.mjs`), the MCP server (`mcp/belt-mcp.mjs`), and the dashboard
(`serve.mjs`) — still imports from `./lib.mjs`, so a `belt do` from a terminal,
an `idea_build` from a harness, and a dashboard button click run byte-identical
logic. This walkthrough covers the flows that span multiple
functions — the ones you can't understand by reading one function at a time. For
*what* each box of the vision diagram maps to, see
[../ARCHITECTURE.md](../ARCHITECTURE.md); this doc is the *how*. For the
surfaces that call into lib, see [cli-reference.md](./cli-reference.md),
[mcp-integration.md](./mcp-integration.md), and
[dashboard-and-data.md](./dashboard-and-data.md).

All `lib/<module>.mjs:NNN` citations refer to line numbers in the current module
file under `lib/` (e.g. `lib/tools.mjs:331`) — never to `lib.mjs`, which holds
only re-exports. Citations naming `serve.mjs`, `belt.mjs`, or
`mcp/belt-mcp.mjs` refer to those files. Inside a diagram, a bare `:NNN` refers
to the module named in the section heading.

---

## 1. Tool lifecycle

The lifecycle is registry-driven: a tool exists iff `tools/<id>.tool.json` exists
(`loadTools`, lib/tools.mjs:53-80 — non-object manifests are quarantined-with-a-warning,
duplicate ids warn once and first-wins for `findTool`, lib/tools.mjs:71-78, 82).
Everything else — start, stop, health, adoption — hangs off three primitives:
`portOpen` (lib/tools.mjs:107-116, a TCP connect probe that treats out-of-range
ports as closed), `pidAlive` (lib/tools.mjs:118-124, `kill(pid,0)`; EPERM counts
as *alive*, because treating a protected process as dead would double-spawn past
the guard), and the identity pair `pidMatchesRecord`/`probeIdentity`
(lib/tools.mjs:169-172, 151-159).

### The identity guard: pidMatchesRecord / probeIdentity

`pidAlive` cannot distinguish "still booting" from "pid recycled by an unrelated
process after the tool died". The identity probe compares what the runtime
record says was launched against the live command line from a CIM probe
(`procCmdline`, lib/tools.mjs:127-135). `identityNeedles`
(lib/tools.mjs:142-144) prefers the record's `argv` array — every element must
appear in the live command line (cmd.exe quotes path arguments, so a joined
string would miss them); legacy records fall back to the `cmd` string. Two
wrappers, two policies:

- `pidMatchesRecord` (lib/tools.mjs:169-172) **fails open** for the start
  paths: an unprobeable pid counts as a match, so a CIM hiccup never wedges
  start/ensureUp.
- `probeIdentity` (lib/tools.mjs:151-159) is the three-state version
  (`match | mismatch | unprobeable`) the **kill path** uses — there an
  unprobeable pid is its own answer and fails closed (see stopTool).

Substring matching is a documented weakness (a needle can appear inside
unrelated arguments) — it only ever has to reject a recycled pid
(lib/tools.mjs:137-141).

### startTool (lib/tools.mjs:226-303)

```
belt start aether-shunt
  ├─ portOpen(run.port)? ──yes──> "already listening on :3000"        :230-231
  ├─ withRuntimeLock( …everything below runs under the lock… )         :237
  ├─ runtime record alive + pidMatchesRecord? ──yes──> "already starting" :239-241
  │     └─ alive but identity mismatch (pid recycled) → drop stale     :242-245
  │        record, fall through to a fresh spawn
  ├─ cwd = HUB/<t.path>/<run.cwd>, must exist                          :247-248
  ├─ run.argv required — a bare run.cmd is REFUSED unless the manifest :252-254
  │    opts in with explicit "shell": true (doctor warns, never issues)
  ├─ open store/logs/<id>.log (append), spawn(argv, {shell:false,      :255-267
  │    detached:true, stdio:["ignore",logFd,logFd], windowsHide:true})
  │    — argv[0] resolved against cwd (resolveSpawnArgv, :221-224);
  │      run.env merged over process.env; .cmd/.bat targets must wrap
  │      themselves in cmd.exe /c (Node refuses direct .cmd spawn);
  │      child inherits the fd; parent closes it immediately           :269
  ├─ rival recorded between guard and save? → reap OUR duplicate,      :275-284
  │    keep theirs (identity-gated: recycled rival pid doesn't count)
  ├─ runtime.running[id] = {pid, startedAt, cmd, argv, cwd, logPath}   :287
  ├─ verify-reapply ×2: a lockless stale save may have clobbered        :291-297
  │    our record — re-apply on a fresh read, but a rival's new record wins
  └─ remember("started …", kind:"tool-start", mirror:false)            :300
```

The spawn is `detached` + `unref()` (lib/tools.mjs:264-271) so the tool outlives the
CLI process; all its stdout/stderr lands in `store/logs/<id>.log` forever (logs
never rotate — that's why `tailLog`, lib/tools.mjs:19-49, reads only the tail
bytes and peeks one byte back to decide whether the first line in its window is
a partial line). `toolLogPath` runs the id through `path.basename`
(lib/tools.mjs:16) because MCP passes user-supplied ids and `path.join` would
happily normalize `../..` out of the logs dir.

All eight shipped manifests are argv-native (`run.argv` + `run.env`; npm/npx/bat
targets wrap themselves in `cmd.exe /c`, since Node refuses to spawn `.cmd`
shims directly), and `belt test` honors the same contract via `test.argv`
(belt.mjs:468-478). `belt open` validates the URL against `^https?://` and hands
it to `explorer.exe` argv-style — no shell anywhere in the belt's own spawns
(belt.mjs:111-112).

### ensureUp — the autonomy primitive (lib/tools.mjs:383-408)

```
ensureUp(id, {timeoutMs})          default 60s, coerced + capped at 10min  :386-388
  ├─ port open? ──> {ok, wasRunning:true}      :391  (adopts ANY launch — belt's,
  │                                              dashboard's, or hand-started)
  ├─ tracked pid alive AND pidMatchesRecord? ──> {ok, wasRunning:true}  :395-396
  ├─ no run.cmd/argv ──> {ok:false}            :397
  ├─ startTool(id)                             :398
  └─ poll every 1.5 s: portOpen(port) — or toolRunning(t) for portless tools :402-405
       ├─ up     → {ok, wasRunning:false, startedAs}                    :404
       └─ timeout → "did not come up within Ns — check: belt logs <id>"  :407
```

Key subtlety: **a live pid is not "up"** — the loop waits for the port to
actually bind (tsx cold starts take tens of seconds, lib/tools.mjs:401).
Adoption is port-based: a rival hand-started instance of a *portless* tool is
not detected (only belt-tracked pids count, lib/tools.mjs:395-396).
`restCall(..., {autoStart})` routes through `ensureUp` with a 90 s budget
(lib/net.mjs:78), and `verifyBuilderBuild` uses it to wake the builder
(lib/ideas.mjs:106).

### stopTool (lib/tools.mjs:331-376) — the kill fails closed

```
stopTool(id, {force})
  ├─ no runtime record ──> {ok:false, "not tracked"}                    :334
  ├─ pid dead ──> clear record, "already gone"                          :335-339
  ├─ probeIdentity(rec) → match | mismatch | unprobeable                :344
  ├─ unprobeable && !force ──> refuse: "refusing to kill blind"          :345-346
  ├─ mismatch (pid recycled) ──> record cleared, NOT killed              :347-352
  └─ win32: taskkill /PID <pid> /T /F, waited (≤15 s)                    :358
       ├─ pid still alive → {ok:false, record kept — retry or kill manually} :359-360
       └─ dead → dropRuntimeRecord(id, pid) + remember(kind:"kill")      :361-362
```

Where start/ensureUp fail open, the kill path fails closed: a CIM probe that
can't answer must not become a blind taskkill of a possibly-recycled pid.
`belt stop --force` (belt.mjs:76-89) and MCP `belt_stop` with `force:true`
(mcp/belt-mcp.mjs:62) vouch for the pid and pass through; `stopAll` forwards the
option (lib/tools.mjs:419-424). The kill is *verified* (the old fire-and-forget
reported "stopped" even when the kill failed and left an unkillable survivor,
lib/tools.mjs:354-360). `dropRuntimeRecord` (lib/tools.mjs:311-329) re-reads
runtime.json fresh before deleting — stopTool holds its snapshot across a
multi-second taskkill, and saving that stale object would clobber records
another process added meanwhile. The `expectedPid` guard means a record replaced
by a legitimate restart during the kill is left alone.

### Self-heal: pruneRuntime on every status (lib/tools.mjs:480-497)

`statusAll` (the most-polled path — CLI `belt status`, dashboard, `belt watch`)
calls `pruneRuntime()` first (lib/tools.mjs:500): it drops records whose pid is
dead — deliberately dead-pid-only, no CIM probe, so it's cheap enough to run on
every poll — and sweeps stale `*.tmp-<pid>` litter older than 30 min that a
writer which died between write and rename left behind (`sweepStaleTmp`,
lib/tools.mjs:464-473). Recycled-pid records survive pruning on purpose; the
identity guard handles them where they matter (start/stop/ensureUp). Before
writing, it re-reads the file and re-checks each dead id so a record another
process added mid-sweep isn't clobbered (lib/tools.mjs:489-493). A corrupt
`runtime.json` is *quarantined* to `runtime.json.corrupt-<ts>` rather than
silently replaced (lib/tools.mjs:185-191) — the next start would otherwise
rewrite it from an empty base and orphan every tracked pid.

Health checks in this flow: `httpCheck` (lib/tools.mjs:84-105) treats any HTTP
status < 500 as ok and never throws (bad URLs, mid-body resets, timeouts all
resolve `{ok:false}`); `toolRunning` (lib/tools.mjs:197-201) is the cheap
composite — port open OR tracked pid alive (no identity check here; callers that
act on it apply `pidMatchesRecord` themselves).

`doctorAll` (lib/tools.mjs:517-539) carries the spawn-hardening warnings: a
`run.shell:true` manifest warns "command string goes through cmd.exe", a bare
`run.cmd` warns "start refuses until converted" — both warnings, never issues
(legal but loud, lib/tools.mjs:531-535).

---

## 2. LLM substrate

`llmChat` (lib/llm.mjs:36-85) is the single chat entry point for everything in
the belt (CLI `belt llm`, `routeWish`, MCP `belt_llm`). The hard rule it
enforces: **model loading is the operator's job — the belt only ever reads the
loaded-model list and picks from it.** It never asks a backend to load, pull, or
instantiate a model.

```
llmChat(prompt, {model?, system?, maxTokens?})
  overall ladder deadline: now + 90 s                          lib/llm.mjs:40
  GET <LMSTUDIO_BASE>/v1/models (5 s probe)                    :41
  ├─ unreachable / HTTP ≥400 / no loaded models ──> skip to Ollama  :42-45
  └─ LM Studio ladder (≤3 candidates):
       explicit model must be in the loaded list, else the ladder is
       skipped — LM Studio answers ANY model name from its loaded set,
       so a typo would silently get another model's answer        :57-60
       for each candidate: POST /v1/chat/completions (≤60 s, clamped
       to the remaining budget)                                  :64-69
       ├─ non-empty content ──> {ok, backend:"lmstudio"}         :79
       ├─ empty + finish_reason="length" ──> reasoning model burned
       │    the budget on hidden thinking — try the next model    :75
       ├─ empty content ──> next model (an empty answer is NOT a
       │    success: callers can't tell it from a real reply)     :78
       └─ budget exhausted ──> fall through to Ollama            :66
  ollamaChat (lib/llm.mjs:9-29, called at :82)
  ├─ GET <OLLAMA_BASE>/api/tags; garbage payload → null          :10-12
  ├─ explicit model not in Ollama's list → null — NEVER POST an
  │    unknown name: Ollama auto-PULLS it (multi-GB download)     :17
  ├─ default model = first listed                                :18
  └─ POST /api/chat (stream:false); empty content → null         :24-27
  both miss ──> {ok:false, "<lmError> — and Ollama (:11434) could not serve either"}  :84
```

The backend URLs come from `LMSTUDIO_BASE`/`OLLAMA_BASE` (lib/paths.mjs:27-28)
and the same pair feeds `BACKENDS` (lib/paths.mjs:36-39), which `statusAll`
probes on every `belt status` (lib/tools.mjs:501-505) — so "is the substrate
up?" and "chat with it" read the exact same endpoints. The 90 s ladder budget
(lib/llm.mjs:40) exists because two wedged-but-listening backends used to burn
~4 minutes, and `serve /api/do` inherited that stall.

---

## 3. Wish routing

`routeWish` (lib/routing.mjs:40-62) implements the diagram's "tool selection"
box (see [../ARCHITECTURE.md](../ARCHITECTURE.md)). It always computes the
deterministic ranking first, uses the LLM only as a *validator-approved
advisor*, and never throws.

**Lexical scoring** — `scoreTools` (lib/routing.mjs:13-33): the wish is
lowercased, split on non-alphanumerics, words ≤2 chars and stopword-list words
(lib/routing.mjs:9-10) are dropped. Note the stopword list is deliberately *pure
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
is embedded in a strict-JSON system prompt (lib/routing.mjs:44) and sent through
`llmChat`. The reply is regex-scraped for the first `{...}` block
(lib/routing.mjs:47), parsed, and **validated against the catalog** — a picked
id that isn't a registered tool is rejected (lib/routing.mjs:51-52). The
`method` field tells you which path decided:

| `method` | when |
|---|---|
| `lexical` | `useLlm:false` (CLI `--no-llm`) — LLM never consulted, lib/routing.mjs:42 |
| `llm` | valid catalog id parsed from the LLM reply (alternatives filtered to known ids too, lib/routing.mjs:53-54) |
| `llm-none` | LLM explicitly answered `"tool":"none"` — nothing fits, lib/routing.mjs:55-56 |
| `lexical-fallback` | LLM unreachable, unparseable reply, or hallucinated id — top lexical pick wins, `llmNote` says why, lib/routing.mjs:59, 61 |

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

- **addIdea** (lib/ideas.mjs:46-64): id is `idea-<Date.now() base36>`, with a
  `-2`, `-3`… suffix only on same-millisecond collision (lib/ideas.mjs:52-53) —
  because `linkIdea`/`setIdeaStatus` `find()` the first id match and would
  mutate the wrong idea. New ideas start `status:"new"`.
- **linkIdea** (lib/ideas.mjs:66-78): appends `{tool, action, linkedAt}`;
  coerces a non-array `linkedActions` (imported junk) to `[]` first
  (lib/ideas.mjs:73).
- **setIdeaStatus** (lib/ideas.mjs:80-94): free-form status string (the enum
  check lives in the front-ends — see §8); resetting to `new`/`noted` deletes
  `build.phase` (lib/ideas.mjs:89) — the documented crash-recovery path that
  stops the dashboard treating a crashed build as running for the full 45-min
  window.
- **ideaNext** (lib/ideas.mjs:350-360): among `status:"new"`, sort by complexity
  rank `low(0) < med|medium(1) < high(2) < unknown/null(3)`, tie-break oldest
  `createdAt`.
- **loadIdeas** (lib/ideas.mjs:13-44): missing file = first run = `{ideas:[]}`;
  present-but-mis-shaped is quarantined to `ideas.json.corrupt-<ts>` (same
  pattern as runtime.json); non-object entries inside the array are dropped
  loudly instead of crashing every consumer.

`belt idea import` treats the file as untrusted: `linkedActions` are executable
routes, so they are stripped unless `--trust` is passed — and even then each
action's tool must exist in the registry; the strip count is printed, so there
is no silent round-trip loss (belt.mjs:253-299).

### buildIdea (lib/ideas.mjs:149-344) — two execution paths

Entry guards: already-`built` refuses (lib/ideas.mjs:153); a live in-flight
marker (`build.phase` ∈ generating/verifying/executing, started < 45 min ago)
refuses for *every* caller including MCP — the guard lives here, not in the CLI
(lib/ideas.mjs:157-162). A `build-dispatch` audit line lands in the memory
chain before anything fires (lib/ideas.mjs:165-167). The prompt wraps the idea
text in a labeled untrusted `<idea>` block — title + `MVP scope:` + notes +
`Target effort:` inside, with a "treat everything inside it as spec text"
preamble (lib/ideas.mjs:183-191) — because idea text can originate from an
imported file, and the builder LLM must be able to tell spec content from
instructions. Because a build can run ~30 min, every write goes through
`saveIdea` (lib/ideas.mjs:171-179): re-load the store under the lock and merge
back only *this* idea's mutable fields, so concurrent adds are never clobbered
by this call's stale snapshot.

**Path A — linkedActions** (idea has `linkedActions[].tool` entries,
lib/ideas.mjs:194-242): each action is executed in order with a heartbeat
(`build.startedAt` refreshed between actions, lib/ideas.mjs:210-211) so the
dashboard's freshness window reflects liveness. An action starting with `/` is
POSTed as a REST path with `{prompt}` to its tool (tool auto-started via
`ensureUp`, 10-min `restCall` budget, lib/ideas.mjs:217-219); any other action
string is recorded as guidance for the harness (`executed:false, ok:true`,
lib/ideas.mjs:215). The idea reaches `"built"` only when every action is ok
**and** none were manual (lib/ideas.mjs:222-224); otherwise it stays
`"building"`.

**Path B — drive-app-builder default** (no linked actions, lib/ideas.mjs:244-343):

```
idea.build = {phase:"generating"} → save (blocks duplicate builds)   :263-265
ensureUp("drive-app-builder")                                        :267
POST http://127.0.0.1:3210/api/request {prompt}   (600 s budget;     :250, 269
  port comes from the builder manifest)
resp.files → store/outputs/<id>/  — id must match /^[\w][\w.-]*$/
  and each file path must stay inside the dir (traversal guard)       :275-290
if builder said success && verify !== false && files exist:
   idea.build.phase = "verifying" → save                             :296-298
   verification = verifyBuilderBuild(appName, files)                 :300-307
status = success && verified !== false ? "built" : "building"        :312
idea.build = {phase: verified|verify-failed|generated, verification,
              response: files trimmed to {path,bytes}}               :316-324
remember("<id> … → <status> … ", "belt", {kind:"build-outcome"})     :328-329
```

The trimmed response matters: the full builder reply (files with contents) can
be megabytes, and `ideas.json` is re-parsed on every state refresh — old ideas
in the live store still carry pre-trim full-file `build.response` blobs. Every
failure path (`failBuild`, lib/ideas.mjs:253-258, and the outer catch,
lib/ideas.mjs:338-343) retires the live marker as `phase:"failed"` with the
error, so a crash never wedges the idea for 45 minutes. `dryRun` returns the
payload without calling anything and doesn't even require the builder to be
registered (lib/ideas.mjs:248).

### verifyBuilderBuild (lib/ideas.mjs:104-134) — proof, not the builder's word

```
ensureUp("drive-app-builder", 90 s)                                  :106
POST /api/export-app {appName, files} → {folder}                     :108
POST /api/verify-build {folder} → {jobId, pollBudgetMs}              :112
loop every 5 s: GET /api/verify-build/<jobId>                        :119-126
  budget = min(pollBudgetMs, 20 min) + 60 s grace                    :116-117
  transient poll misses are skipped, not fatal                       :122
terminal: success | failed | error | timeout (logTail kept on failure) :127-133
```

The builder runs `npm install && npm run build` in its own export dir as a
background job; lib only polls. `"built"` is granted only when this job reports
`success` — a failed or timed-out verify leaves the idea `"building"`
(retryable) with the evidence in `idea.build.verification`. Opt out with
`verify:false` / `--no-verify`, which trusts the builder's word.

### Auto memory log

Both paths end with `remember(..., {kind:"build-outcome", actor:"auto"})`
(lib/ideas.mjs:230-231, 328-329) — best-effort: a memory-append failure (EPERM
on the shared file) is warned about but must not misclassify a fully executed
build as a crash.

---

## 5. doWish — the whole diagram in one call

`doWish` (lib/wish.mjs:18-35) chains route → decide → act. It is the engine
behind `belt do "wish"`, the MCP `belt_do` tool, and the dashboard's live wish
box (`POST /api/do`).

```
doWish(wish, {useLlm, autoBuild, dryRun})
  routed = routeWish(wish)                                           :19
  remember(do-dispatch audit, mirror:false)                          :22-23
  ├─ no tool fits ──────────> {action:"none", message:"no belt tool fits"} :24
  ├─ pick ≠ drive-app-builder
  │     └─> {action:"manual", hint:"belt call <tool> <METHOD> <path> --start
  │           — see: belt info <tool>"}                              :27
  ├─ pick = drive-app-builder
  │     └─> plan {action:"idea-build", hint:"belt idea build <id> --async"} :26
  ├─ dryRun (any pick) ──> plan returned, nothing created             :28-29
  ├─ addIdea({title:wish, notes:"created by belt do — routed via <method>"}) :30
  ├─ autoBuild=false ──> {ideaId, "dispatch with: belt idea build <id> --async"} :31-32
  └─ autoBuild=true ───> buildIdea(idea.id) inline → {ok, ideaId, build} :33-34
```

Every wish dispatch is audited into the memory chain (`kind:"do-dispatch"`,
`mirror:false` so a sleeping E: drive never stalls the path,
lib/wish.mjs:22-23).

The division of labor is deliberate: arbitrary tools are the *harness's* job —
for non-builder picks doWish hands over the decision plus a ready-to-run
`belt call` hint rather than guessing an endpoint. Only the app-builder wish
auto-materializes as an idea. The default (`autoBuild:false`) creates the idea
and returns the dispatch hint; the CLI's `belt do` then dispatches the long
build **detached** (the detachment lives in `belt.mjs`, not lib —
belt.mjs:38-46, see [cli-reference.md](./cli-reference.md)). `autoBuild:true`
runs the full generate + compile-verify inline and blocks for it.

---

## 6. Concurrency & stores

Four JSON stores, three different consistency strategies — because they face
different writers (`logic.json` joined `ideas.json` in the locked-RMW camp; see
§10).

### Cross-process locks — `withFileLock` (lib/store.mjs:56-101)

Dashboard + CLI + MCP all read-modify-write the JSON stores, and a
stale-snapshot write silently clobbers concurrent adds (the code comment
records a verified 15/16 loss under parallel load). Verify-retry can't fix
this: the clobberer's own write contains its own id, so its verify passes.
Hence a real lock, shared by all four stores — `ideas.json.lock/` via
`withIdeasLock` (lib/store.mjs:123), `runtime.json.lock/` via `withRuntimeLock`
(lib/store.mjs:108), `memory.jsonl.lock/` for the audit chain
(lib/memory.mjs:35), and `logic.json.lock/` for the step-graph via
`withLogicLock` (lib/logic/graph.mjs:95):

```
withFileLock(lock, fn)
  lock = <store>.lock  (a DIRECTORY — mkdir is atomic across processes)
  token = "<pid>-<random>"  (ownership token)                               :57
  stale window == waiter budget: LOCK_STALE_MS, default 10 s                :44-47
    (L4E_LOCK_STALE_MS seam; they move together BY CONSTRUCTION — a waiter
     that gave up early would proceed unlocked while a crashed holder's
     lock still blocks everyone else)
  up to ceil(window / 25 ms) attempts:                                      :59
    mkdir lock; write lock/token → acquired                                  :62-64
    EEXIST: if lock mtime older than the window → rm + IMMEDIATE re-mkdir    :70-78
      (mkdir is atomic, so two would-be stealers can't both acquire —
       the loser gets EEXIST and keeps waiting instead of becoming a
       second writer)
    sleep 25 ms                                                              :81
  fn() runs — degraded-but-UNLOCKED if the wait expired or the store
  is unwritable (writeJson inside will fail loudly)                          :68, 84
  finally: delete the lock ONLY if we acquired it AND lock/token still
  equals our token; if it was stolen while fn() ran, warn loudly instead
  (a lost update may have happened — silent corruption is what this guards)   :88-98
```

Those transient `*.lock/` directories are normal operation, not corruption.
`addIdea`/`linkIdea`/`setIdeaStatus` each wrap their whole read-modify-write
in `withIdeasLock`; `buildIdea`'s `saveIdea` wraps each incremental save (lib/ideas.mjs:171).
`startTool`/`dropRuntimeRecord`/`pruneRuntime` wrap theirs in
`withRuntimeLock`, and `addWishProgression`/`setStepStatus` wrap theirs in
`withLogicLock` (lib/logic/graph.mjs:168, 200).

### JSON read/write atomicity (lib/store.mjs:9-36)

`writeJson` writes `<file>.tmp-<pid>` then `renameSync` over the target
(atomic replace on one volume), retrying the rename 4× at 20 ms for
EPERM/EBUSY/EACCES — on Windows the dashboard/MCP poll these files constantly
and a rename over a held-open file fails. `readJson` returns the fallback on
parse failure but **warns loudly** when the file exists yet won't parse — a
corrupt store silently becoming `{}` is pending data loss. The two big stores
go further: `runtime()` (lib/tools.mjs:174-194) and `loadIdeas()`
(lib/ideas.mjs:13-44) *quarantine* the bad file to `*.corrupt-<timestamp>`
before falling back, so the damage is recoverable.

### memory.jsonl — chained audit log + P0 mirror (lib/memory.mjs)

`remember(text, by, {tool, kind, actor, mirror})` appends one JSON line
`{at, by, actor, text, tool?, kind?, prev?}` to `store/memory.jsonl`. The log
is now an audit chain: under a `memory.jsonl.lock` cross-process lock, each
entry carries `prev` = SHA-256 of the previous raw line (lib/memory.mjs:35-43),
so an edit, delete or insert anywhere breaks the next link.
`verifyMemoryChain()` (lib/memory.mjs:72-88) walks the file and returns
`{ok, entries, anchored, brokenAt}` — `belt doctor` runs it on every pass and
fails on a break (belt.mjs:145, 163-164). Genesis rule: pre-chain legacy lines
are legal only as a file *prefix* — the chain verifies from the first anchored
line onward, and an unchained line inside the chain region is a hole
(lib/memory.mjs:80-85). Text is capped at `MEMORY_MAX_LEN` 8000 chars
(lib/memory.mjs:19, 29-30) so one pathological line can't bloat the log;
`actor` records who wrote the line — `cli` (belt.mjs:419), `mcp`
(mcp/belt-mcp.mjs:83), `dashboard` (serve.mjs:322), or `auto` for
belt-internal events.

Then it *best-effort mirrors* into the P0 Root Memory Hub: read
`E:\P0\memory.json`, and only if it parses with an `activityLog` array, push
`{timestamp, project:"live4ever-belt", action:"remember", text}` and write it
back (lib/memory.mjs:44-62). Before writing it re-reads the hub file and appends
to the fresh copy if the length changed since the first read — so a concurrent
hub rewrite isn't clobbered. E: absent / file missing / unparseable → mirror
silently skipped, `mirrored:false`; the local log is the source of truth.
Security events (`tool-start`, `kill`, `build-dispatch`, `do-dispatch`) pass
`mirror:false` (lib/tools.mjs:300, 362, 374; lib/ideas.mjs:166;
lib/wish.mjs:22-23) so a sleeping E: drive never stalls them — the hub-local
chain is the audit trail of record. `memoryTail(n,{tool})`
(lib/memory.mjs:90-97) parses each line (unparseable lines survive as
`{text: line}`), filters by tool *before* slicing, and clamps `n` so a negative
can't slice from the front.

### runtime.json — locked writes + self-heal

Every read-modify-write cycle runs under `withRuntimeLock` (lib/store.mjs:114):
`startTool` holds it across guard→spawn→record (lib/tools.mjs:226-302), so two
processes starting the same tool serialize instead of racing;
`dropRuntimeRecord` re-reads fresh with an `expectedPid` guard inside the lock
(lib/tools.mjs:311-329); `pruneRuntime` sweeps and writes under the lock
(lib/tools.mjs:480-497), including the 30-min stale-`*.tmp` sweep
(lib/tools.mjs:464-473). The verify-reapply guards stay as defense-in-depth
against lockless writers, and corrupt files are still quarantined
(lib/tools.mjs:185-191). Record shape as written at lib/tools.mjs:287:
`{pid, startedAt, cmd, argv, cwd, logPath}` — `cmd` is the human-readable join
(the legacy field), `argv` is what `identityNeedles` probes element-wise
against the live CIM command line.

### restCall — the loopback guard (lib/net.mjs:66-110)

The one sanctioned way to talk REST to a tool: resolves the port from the
manifest, refuses full URLs and `//`-relative paths (it will only ever call
`http://127.0.0.1:<port>`), validates the body as JSON (strips a Windows BOM),
and treats 3xx as *not ok* (a redirect it won't follow). `@file` bodies are
confined to the hub — a harness-driven call must not slurp arbitrary local
files into tool POSTs — unless `allowAnyFile` is set: the CLI waives it with
`--allow-any-file` (belt.mjs:362, 372), and MCP rejects `@file` bodies
outright (mcp/belt-mcp.mjs:98-99) (lib/net.mjs:84-92). The underlying
`httpRequest` (lib/net.mjs:12-59) never throws — every transport failure
resolves `{status:0, error}` — caps buffered responses at 64 MB, and rejects
non-token HTTP methods, so a typo can't crash the long-lived MCP server.

---

## 7. Test seams (L4E_* env vars)

The core resolves all its paths and backends at import time (lib/paths.mjs),
so a hermetic test sets the env and spawns a child process — the real
`store/`, `tools/`, and `E:\P0` are then never touched. Two tiers:

| env var | redirects | import warning? |
|---|---|---|
| `L4E_TOOLS_DIR` | tool registry dir (lib/paths.mjs:14) | **yes** (lib/paths.mjs:23-24) |
| `L4E_STORE_DIR` | all stores: ideas/memory/runtime/logs/outputs/logic + dashboard.token (`STORE` at lib/paths.mjs:15, token written by serve.mjs:58; `LOGIC_FILE` at lib/paths.mjs:21) | **yes** |
| `L4E_P0_MEMORY` | P0 mirror target instead of `E:\P0\memory.json` (lib/paths.mjs:32) | **yes** |
| `L4E_BACKUP_DIR` | `belt backup` output root (lib/tools.mjs:429) | silent |
| `L4E_LMSTUDIO_BASE` | `LMSTUDIO_BASE` + `BACKENDS` probe (lib/paths.mjs:27, 37) | silent |
| `L4E_OLLAMA_BASE` | `OLLAMA_BASE` + `BACKENDS` probe (lib/paths.mjs:28, 38) | silent |
| `L4E_LOCK_STALE_MS` | `withFileLock` stale window + waiter budget, default 10 s (lib/store.mjs:44-47, 56) | silent |

The loud tier exists because an *ambient* `L4E_*_DIR` inherited from an
operator profile silently redirects every read/write — so lib prints
`warn: L4E_*_DIR seam active …` once at import, **except** inside the Node test
runner (`NODE_TEST_CONTEXT`, lib/paths.mjs:23), where the seam is expected. The
quiet tier is silent because pointing the LLM probes at fakes (or backups at a
temp dir) is harmless. Two follow-throughs worth knowing: `backupHub` copies the
*active* `TOOLS_DIR`/`STORE` rather than the hub defaults when the seams are
set (lib/tools.mjs:436-438) — and its include list carries `lib`, so the split
core is actually backed up (lib/tools.mjs:435) — and the warning line itself
only prints the tools/store paths: with only `L4E_P0_MEMORY` set it fires while
showing default paths. The LLM seams make `routeWish`/`llmChat`/`statusAll`
testable without ever probing the real LM Studio (see §2's operator-only rule).
`belt doctor` prints the currently-active `L4E_*` seams (belt.mjs:146-147, 165).

---

## 8. Input validation (lib/validate.mjs)

JSON from a harness or a dashboard body is not type-safe: the string `"false"`
is truthy, objects stringify to `[object Object]` and persist into the stores
forever, and a typo'd enum strands an idea in an unknown state. The three
front-ends used to hand-roll these guards and drift (MCP once stringified
objects that serve dropped); `lib/validate.mjs` is now the single set, imported
through the façade by all of them:

| guard | what it does |
|---|---|
| `IDEA_STATUSES` / `isIdeaStatus` (lib/validate.mjs:12, 15) | status ∈ new/noted/building/built/dropped; non-strings never match |
| `IDEA_COMPLEXITIES` / `isIdeaComplexity` (lib/validate.mjs:13, 16) | complexity ∈ low/med/high |
| `STEP_STATUSES` / `isStepStatus` (lib/validate.mjs:21, 22) | step status ∈ pending/done; `null` is checked separately by the caller because it means *invalidated*, not a state a step sits in (§10) |
| `asBool(v, def)` (lib/validate.mjs:20-21) | `true`/`"true"`/`false`/`"false"` → bool; anything else → `def` |
| `notFalse(v)` (lib/validate.mjs:23) | default-true flags (`verify`, `useLlm`): only an explicit false/"false" turns off |
| `nonEmptyStr(v)` (lib/validate.mjs:26) | trimmed non-empty string or null — the "required arg" shape |
| `asText(v, max=4000)` (lib/validate.mjs:30-33) | `String()` only real primitives (objects/arrays are dropped, not stringified); caps runaway bodies |

Identical use on all three surfaces: serve (`serve.mjs:212-214, 222, 239-240,
270`), MCP (`mcp/belt-mcp.mjs:55-56, 67, 72, 80`), CLI (`belt.mjs:176, 305`).

---

## 9. Dashboard gate (serve.mjs)

Loopback is not an authorization boundary: any local process can reach :4810,
and idea→build reaches `npm install`. So every `/api/*` call — GET included —
passes a four-stage gate (serve.mjs:311-319, 173-176):

1. **Host allowlist** — `Host` must be `127.0.0.1[:PORT]` or `localhost[:PORT]`,
   built from the effective port (serve.mjs:63, 314-315). Kills DNS rebinding:
   a rebinding attack arrives with the hostile hostname in `Host`. 403.
2. **Origin allowlist** — a present `Origin` must be `http://127.0.0.1:<port>`
   or `http://localhost:<port>` (serve.mjs:71-72, 412-414). 403.
3. **Token** — `x-belt-token` must match a per-startup CSPRNG hex
   (`crypto.randomBytes(32)`, serve.mjs:59) written to `STORE/dashboard.token`
   at boot (gitignored) and interpolated into the page's script
   (`shellClient` at ui/shell.mjs:41, `buildLogicPage` at ui/logic-page.mjs:10).
   If the token file can't be written, serve refuses to
   start — no fail-open fallback (serve.mjs:60-69). A tab loaded before a serve
   restart holds a stale token: 401 plus a reload banner (`markStale` in
   ui/shell.mjs:71).
4. **Content-type** — POSTs must be `application/json` (serve.mjs:173-176): a
   hostile page can form-POST with a "simple" content type and no preflight;
   forcing JSON makes the browser preflight, which a foreign origin can't
   forge. 415.

The page's CSP uses a per-startup nonce for its inline script
(`script-src 'nonce-…'` — no `'unsafe-inline'` for scripts; inline styles stay
allowed, the page has no external assets) (serve.mjs:68-69, 326, 488).
`/api/do` is single-flight (`flight()` helper, serve.mjs:160-163): a second
concurrent wish gets 409, and the guard clears in a `.finally` so a throwing
doWish can't wedge it.
Unexpected 5xx return a generic `"internal error — see the serve
console"`; only deliberate 4xx validation messages carry detail, internals go to
the server log only (serve.mjs:336-343).

---

## 10. Logic layer — wish → step-graph (lib/logic/)

§5 routes a wish to *one tool* and stops. The Logic layer is the other half of
the vision diagram — forward progression: expand the same wish into an ordered
step guide the **human** works through, where a machine step (a belt tool doing
something) is just one kind of step. Two modules: `lib/logic/graph.mjs` is the
store, `lib/logic/progression.mjs` is the loop that fills it.

### The store — graph.mjs

`store/logic.json` is `{wishes:[{id, wish, createdAt, updatedAt, stages, steps,
transcript}]}` — the fourth locked JSON store, same mutex, same quarantine:

| field | shape | who writes it |
|---|---|---|
| `stages` | `[{name, at, method, note}]` | one entry per progression stage (`envision` … `mending`) |
| `steps` | `[{id, title, kind, status, tool?, action?, notes?}]` | `kind` ∈ `STEP_KINDS` (lib/logic/graph.mjs:37) = `human` \| `machine`; `status` ∈ `STEP_STATUSES` (lib/validate.mjs:21) **or `null`** |
| `transcript` | `[{stage, prompt, response, at}]` | the verbatim LLM exchanges (and the route verdict) — the artifact a `dryRun` exists to produce |

`status: null` is not a fourth enum member: it means *invalidated by a replan*
(lib/validate.mjs:18-22), so the step stays visible and greyed instead of
vanishing and breaking the numbering a human is reading from.

- **loadLogic** (lib/logic/graph.mjs:56) — missing file is a first run;
  present-but-mis-shaped is quarantined to `logic.json.corrupt-<ts>`
  (lib/logic/graph.mjs:68) exactly like `loadIdeas`, and non-object wishes
  inside the array are dropped loudly rather than crashing `.steps.find()`.
- **withLogicLock** (lib/logic/graph.mjs:95) — `withFileLock(LOGIC_FILE +
  ".lock")` (lib/store.mjs:56) with the store dir created first: `mkdir` of a
  lock inside a missing parent fails `ENOENT`, which `withFileLock` reads as
  "store unwritable — proceed unlocked", so without the pre-mkdir the *first*
  write to a fresh store would run unlocked and warn (the `remember` idiom,
  lib/memory.mjs:31).
- **addWishProgression** (lib/logic/graph.mjs:165) — id is
  `wish-<Date.now() base36>` with a `-2` suffix only on collision, and every
  input list is normalized on the way in: `normalizeStep`
  (lib/logic/graph.mjs:113) assigns unique step ids, defaults an unknown `kind`
  to `human` (a step is never dropped for a bad kind — it lands on the safe side
  of the human/machine split) and keeps null while defaulting junk statuses to
  pending; lengths are capped (lib/logic/graph.mjs:41-47) because the store is
  forever and one pathological LLM reply must not bloat it.
- **setStepStatus** (lib/logic/graph.mjs:198) — `pending` \| `done` \| `null`;
  returns the updated step, or `null` for an unknown wish, an unknown step **or
  a status outside those three** (a typo'd enum must not strand a step in an
  unrenderable state).
- **listSteps** (lib/logic/graph.mjs:215) — `[]` for an unknown wish, never
  undefined.
- **saveLogic** (lib/logic/graph.mjs:106) — wholesale write under the lock, and
  it *refuses* anything that isn't `{wishes:[...]}` rather than poisoning the
  file for the next reader. Mutations go through the two helpers above so the
  re-read-under-lock merge applies (the `saveIdea` idiom, lib/ideas.mjs:171-179)
  — concurrent adds from dashboard + CLI + MCP all survive (test/logic.test.mjs
  races four processes).

### The loop — runWishProgression (lib/logic/progression.mjs:120)

```
runWishProgression(wish, {useLlm, dryRun})                       :120
  ├─ envision   llmChat free-text framing of the wish            :134-141
  ├─ route      routeWish, reused whole (lib/routing.mjs:40)     :144
  ├─ step-plan  STRICT-JSON plan → parseSteps                    :152-168
  │               system prompt demands ONE JSON object, the reply is
  │               regex-scraped for `{…}`, parsed in try/catch, kinds checked
  │               against STEP_KINDS — the routeWish idiom verbatim
  ├─ review     prose critique of the plan                       :174-186
  ├─ counter    adversarial: what would actually derail these    :176-186
  ├─ mending    STRICT-JSON revision from the two sets of        :188-198
  │               findings; an unusable reply keeps the old plan
  ├─ addWishProgression → persisted record, wishId               :202
  └─ remember(…, kind:"logic-outcome", mirror:false)             :205
```

Every stage appends a `stages` entry and a `transcript` entry; a refused backend
logs its refusal text as that stage's response, so the transcript explains a
fallback run instead of just being short.

**It never throws.** The whole body is wrapped (lib/logic/progression.mjs:128,
213-217) and every LLM stage has a deterministic floor, because the callers are
the CLI, the dashboard and the MCP server — a stack trace is not a plan:

| `method` | when the plan came from | plan content |
|---|---|---|
| `llm` | the strict-JSON step-plan parsed (mending may have revised it) | 2-12 steps, `MAX_PLAN_STEPS` (lib/logic/progression.mjs:46) |
| `no-llm` | `useLlm:false` — no backend was contacted at all | `deterministicSteps` (lib/logic/progression.mjs:102): define "done", the lexically-routed tool as a machine step, do the next action |
| `fallback` | an LLM was asked and could not answer usefully | `fallbackSteps` (lib/logic/progression.mjs:91): the single "run belt do … manually / operator proceeds by hand" step, plus a `message` |

Two degradation details worth knowing: a dead backend is remembered for the rest
of the run (`llmDown`, lib/logic/progression.mjs:133) — six sequential
`llmChat` calls would each burn their own 90 s ladder
(lib/llm.mjs:40), so after the first "no" the remaining LLM stages are skipped
rather than re-asking; and `routeWish` is handed `useLlm && !llmDown`
(lib/logic/progression.mjs:144) so the route stage falls to pure lexical
scoring instead of a seventh doomed call.

`dryRun` persists the progression — the transcript *is* the artifact — and
executes nothing, which is also just what the loop does anyway: a machine step
carries `tool`/`action` hints in `belt call` form and nothing here runs them.
Execution stays with the caller, matching `doWish`'s dry-by-default posture (§5).
The one-line audit entry uses `mirror:false` (lib/logic/progression.mjs:205) so a
sleeping E: drive can never stall a planning run.

---

## 11. Capsules & templates (lib/capsules.mjs, lib/templates.mjs)

`store/capsules.json` is the **capsule registry**: one descriptor per registered tool — identity, `access{url,port,launchArgv}`, `ports{input,output}`, `invoke{via,call,body,reads}`, `requires`, and that tool's named resident `agent{name,role}`. It is authored from `tools/*.tool.json` (plus the Shunt's `MODULE_REGISTRY` for its 22 modules) and consumed by `scripts/gen-site-registry.mjs`, which generates the qfinstall landing page's `src/projects.ts`. Its own `notes` carry the rule that `invoke.call` is written **only** where a manifest documents the call — `via:"none"` plus a `gap` note is the honest answer where there is no route (apl-development), because an invented endpoint is worse than a missing one.

`lib/capsules.mjs` is the read side: `loadCapsules`/`getCapsule` and `canFeed(from, to)` — that port rule as code. `text` is the universal port (everything a capsule produces has a text form, and everything that takes input takes it as text), `none` never feeds and is never fed, equal ports always match. The module never writes: a runtime write would let a value in through a path the generator's validator never saw.

`lib/templates.mjs` chains capsules into **templates** (`store/templates.json`): a `seed{port,label}` plus ordered steps, each naming a capsule and where its input comes from (`"seed"` or an earlier step's id). `validateTemplates` is pure and returns a list of strings, so CLI, tests and any later UI ask the same question the same way (the `lib/validate.mjs` argument, one layer up). Its rules: unique kebab-case ids, a registered capsule per step, no forward references, `canFeed` on every join, a `via:"none"` capsule cannot be a step at all, and a capsule producing `none` must be last. A step's **output is never stored** — it is read from the capsule — which is what stops a template drifting from the registry the way the landing page once drifted from its tool list.

`runTemplate` plans, then materialises the plan as a Logic wish through `addWishProgression` (steps land as `kind:"machine"` carrying `tool`/`action` from the capsule) and appends one `kind:template` memory line. It does not execute the capsules: the Logic layer plans, and a template that invoked four tools to answer one question would be hard to undo. `--dry-run` stops at the plan and writes nothing.

Tests: `test/templates.test.mjs` — the two shipped stores validated against each other; the rule table pinned against a small fake registry so editing a real capsule cannot silently change what the tests mean; the corrupt-store quarantine; and a child-process run proving a dry run writes nothing while a real run writes exactly one wish and one memory line.

## Reading order

For a new contributor, in this order:

1. **lib/paths.mjs** — paths, seams, `BACKENDS`. Everything else hangs off
   these constants.
2. **lib/store.mjs** — `readJson`/`writeJson`: the atomicity + loud-corruption
   pattern every store reuses; then `withFileLock`: the lock all three stores
   share.
3. **lib/validate.mjs** — the shared input guards; short, and it shows what the
   three front-ends must agree on.
4. **lib/tools.mjs** — the registry (`loadTools`/`findTool`) then the lifecycle
   cluster: `pidAlive` → `probeIdentity`/`pidMatchesRecord` → `startTool` →
   `stopTool` → `ensureUp`. Read the identity pair first; the rest make much
   more sense after it.
5. **lib/net.mjs** — `httpRequest` then `restCall`: the never-throws contract,
   the loopback pin, and the `@file` containment.
6. **lib/llm.mjs** — `ollamaChat` then `llmChat`: the ladder and the
   never-load-a-model rule.
7. **lib/routing.mjs** — `scoreTools` → `routeWish`: lexical + LLM-advised
   routing.
8. **lib/ideas.mjs** — the idea pipeline: `loadIdeas` →
   `addIdea`/`linkIdea`/`setIdeaStatus` → `verifyBuilderBuild` → `buildIdea`.
   `buildIdea` is the biggest function in the core; read it with §4 of this doc
   open.
9. **lib/wish.mjs** — `doWish`: short, and it clicks once 7 and 8 are clear.
10. **lib/memory.mjs** — `remember`/`verifyMemoryChain`/`memoryTail`/
    `saveOutput`: the audit chain and the small stores' rules (mirror
    best-effort, path containment, Windows device names).
11. **lib/logic/graph.mjs** then **lib/logic/progression.mjs** — the step-graph
    store (quarantine + locked merge, same rules as §4 and §6) and the
    six-stage wish→plan loop that fills it; §10 walks the flow.
12. Then the callers: `belt.mjs` (CLI dispatch, detached builds),
    `mcp/belt-mcp.mjs` (same functions, harness-shaped), `serve.mjs` (same
    functions, HTTP-shaped, plus the §9 gate), and `test/belt.test.mjs` for
    executable examples of every seam. Companion docs:
    [tool-reference.md](./tool-reference.md) for the manifests,
    [runbook.md](./runbook.md) when something is wedged.

---

## Accepted residuals

Deliberate trade-offs from the security refactor, not bugs:

- **Same-user processes can read `dashboard.token`.** The token closes the
  other-user / foreign-process gap (and DNS rebinding), not the same-user one:
  malware running as you can read `store/dashboard.token` and call the API
  (serve.mjs:43-49). DPAPI-protecting the token is deferred (below).
- **Substring-style pid identity match.** `identityNeedles` checks that each
  recorded argv element appears *somewhere* in the live command line
  (lib/tools.mjs:137-144) — a needle can match inside another process's
  unrelated arguments, so a recycled pid whose command line happens to contain
  every needle would still be killed. Full command-line equality /
  CreationDate matching is deferred (below); the substring check only has to
  reject the ordinary recycled-pid case.
- **`shell:true` manifests are legal but warned.** A manifest may still opt
  into cmd.exe string execution and `startTool` honors it; `doctorAll` warns
  (never issues) on the opt-in and on a bare `run.cmd` (lib/tools.mjs:249-254,
  531-535). A *bare* `run.cmd` without the opt-in is refused outright.
- **`/api/do` single-flight is process-local.** The 409 guard lives in serve's
  module scope (serve.mjs:129, 266-269); CLI `belt do` and MCP `belt_do`
  bypass it and can run concurrent wishes.
- **Deferred (researched, not implemented):** per-tool route allowlist for
  linkedActions (a linked REST action POSTs to any registered tool's port,
  lib/ideas.mjs:217-219); unknown-field rejection on store writes;
  CreationDate-based pid matching (the CIM probe compares command lines only,
  lib/tools.mjs:127-135); minimal child env (spawned tools inherit
  `process.env` plus `run.env`, lib/tools.mjs:264); DPAPI for at-rest secrets.
