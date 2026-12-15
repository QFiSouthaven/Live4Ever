# Worker W3 — Logic layer core (idea-mxnp3y36 build half)

Implemented against the actual frozen contract in `briefs/W3.md` and the real
house idioms it names (`lib/store.mjs`, `lib/ideas.mjs:13-44`,
`lib/ideas.mjs:171-179`, `lib/routing.mjs:44-58`, `lib/wish.mjs:22-23`,
`test/belt.test.mjs:28-49`), in worktree `fanout/w3-logic`, commit `efe005b`.
Owned files only: `lib/logic/graph.mjs`, `lib/logic/progression.mjs`,
`test/logic.test.mjs`, `docs/e2e/core-internals.md`. `lib.mjs`, `lib/paths.mjs`,
`lib/validate.mjs`, `serve.mjs`, `belt.mjs`, `mcp/`, `test/belt.test.mjs` were
not touched (`git show --stat efe005b`).

## Verification (commands run in this worktree, actual output)

| Check | Command | Result |
|---|---|---|
| full suite | `node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs` | **99 pass / 0 fail** (90 pre-existing belt + 9 new logic), 32.4 s |
| doc citations | `node scripts/check-doc-refs.mjs` | **all 186 line citations verified** (scaffold doc had 157 `file.mjs:NN` citations; §10 + its cross-references add 29) |
| no npm deps | imports in both new modules | `node:fs`, `node:path` + sibling `lib/*` only |
| no real LLM | `L4E_LMSTUDIO_BASE` fake on an ephemeral loopback port, `L4E_OLLAMA_BASE` pinned to `127.0.0.1:9` | LM Studio :1234 never contacted; no model loaded/pulled anywhere |
| no real store | every store test via `L4E_STORE_DIR` temp seam + `L4E_P0_MEMORY` | `store/logic.json` never created in the hub |

## Frozen-contract conformance

| Contract item | Status | Where |
|---|---|---|
| `loadLogic()` / `saveLogic(obj)` | done | lib/logic/graph.mjs:56, :106 |
| `addWishProgression({wish,stages,steps,transcript}) → wishProgression` | done | lib/logic/graph.mjs:165 |
| `setStepStatus(wishId, stepId, status)`, status ∈ pending\|done\|null, returns step or null | done | lib/logic/graph.mjs:198 |
| `listSteps(wishId)`, `[]` for unknown | done | lib/logic/graph.mjs:215 |
| store shape at `LOGIC_FILE` (imported from `../paths.mjs`) | done | lib/logic/graph.mjs:29, §Store below |
| `async runWishProgression(wish,{useLlm,dryRun}) → {ok,wishId,steps,transcript,method,message?}` | done | lib/logic/progression.mjs:120 |
| stages envision→route→step-plan→Review→Counter→Mending→persist | done | lib/logic/progression.mjs:134-202 |
| strict-JSON idiom copied from `lib/routing.mjs:44-58` | done | `parseSteps` lib/logic/progression.mjs:59-85 |
| never throws; `llmChat {ok:false}` → deterministic fallback, `method:"fallback"` | done | lib/logic/progression.mjs:128, 213-217 |
| `useLlm:false` → deterministic plan, documented method value `"no-llm"` | done | `deterministicSteps` lib/logic/progression.mjs:102 |
| `dryRun` persists, executes nothing; machine steps carry hints only | done | lib/logic/progression.mjs:201-212 |
| `remember()` one-liner, kind `logic-outcome`, actor `auto`, `mirror:false` | done | lib/logic/progression.mjs:204-207 |
| `method` ∈ `"llm"\|"fallback"\|"no-llm"`, documented | done | module docstring lib/logic/progression.mjs:28-33 |
| stub docstrings kept accurate | done | both file headers rewritten, contract text preserved |

**Additive-only deviation (W4 must be told):** the resolved promise carries two
extra fields beyond the contract — `stages` (the persisted stage records, so the
UI does not need a second read) and `dryRun:true` echoed only when set
(lib/logic/progression.mjs:208-212). No contract field was renamed, removed or
retyped; a consumer reading only the frozen fields is unaffected.

## What landed

**`lib/logic/graph.mjs` (218 lines)** — `store/logic.json` as the fourth locked
JSON store.
- `loadLogic` (lib/logic/graph.mjs:56): ENOENT = first run; a present-but-mis-shaped
  file is renamed to `logic.json.corrupt-<ts>` (lib/logic/graph.mjs:68) before
  the fallback, so a half-written or hand-edited file is recoverable instead of
  silently overwritten by the next write — the `loadIdeas` rule
  (lib/ideas.mjs:19-35). Non-object wishes are dropped loudly.
- `withLogicLock` (lib/logic/graph.mjs:95) wraps every mutation in
  `withFileLock(LOGIC_FILE + ".lock")` (lib/store.mjs:56) and re-reads the store
  inside the lock, merging only its own record — the `saveIdea` idiom
  (lib/ideas.mjs:171-179).
- `addWishProgression` (lib/logic/graph.mjs:165): `wish-<base36>` id with a
  `-2` suffix only on collision; inputs normalized on the way in
  (`normalizeStep`, lib/logic/graph.mjs:113) — unique step ids, unknown `kind`
  → `human`, `null` status preserved while junk statuses → `pending`, list
  lengths capped (lib/logic/graph.mjs:41-47).
- `setStepStatus` (lib/logic/graph.mjs:198) returns the updated step, or `null`
  for an unknown wish, an unknown step **or** a status outside
  `pending|done|null` — `isStepStatus` from `lib/validate.mjs:22`, with `null`
  checked separately as the invalidated-by-replan marker.
- `saveLogic` (lib/logic/graph.mjs:106) writes under the lock and *throws* on a
  non-`{wishes:[...]}` object rather than poisoning the file.

**`lib/logic/progression.mjs` (218 lines)** — the six-stage loop, documented in
`docs/e2e/core-internals.md` §10.

**`test/logic.test.mjs` (9 tests, all via temp-store seams)** — façade surface;
round-trip + normalization; status transitions (incl. the `null` stale marker
surviving the JSON round-trip, and four distinct `null` returns); 4-process
concurrent `addWishProgression` behind a start barrier with
`L4E_LOCK_STALE_MS=30000`; corrupt-file quarantine + `saveLogic` rejection;
no-backend fallback; the full six-stage loop against a fake LM Studio (asserts
exactly 6 backend calls, the mended plan winning, and the on-disk transcript
matching the returned one); `--no-llm` opening **zero** connections; and an
unparseable plan falling back.

**`docs/e2e/core-internals.md`** — new §10 (store table, loop diagram, `method`
table, fallback semantics) plus the cross-references it invalidates: façade
module count, §6 "four JSON stores" + the `logic.json.lock` entry, the
`L4E_STORE_DIR` seam row, the `STEP_STATUSES` guard row, and the reading order.

## Findings made while implementing

**F1 (fixed, would have been a silent first-write race).** `withFileLock`
treats a non-`EEXIST` mkdir failure as "store unwritable — proceed unlocked"
(lib/store.mjs:68), and `mkdir` of a lock inside a **missing parent** fails
`ENOENT`. So the first write to a fresh `store/` would have run unlocked *and*
printed the degraded-mode warning. `withLogicLock` mkdirs the store dir first —
the same reason `remember` does it at lib/memory.mjs:31. `ideas.json` still has
this shape (`withIdeasLock`, lib/store.mjs:123 has no pre-mkdir); out of my
ownership, flagged for the integrator rather than fixed.

**F2 (design, cost-driven).** Six LLM stages means up to six `llmChat` calls,
each with its own 90 s ladder budget (lib/llm.mjs:40) — a wedged backend would
have made one wish take ~9 minutes. The first `ok:false` sets `llmDown`
(lib/logic/progression.mjs:133), which skips the remaining LLM stages and is
also handed to `routeWish` as `useLlm && !llmDown`
(lib/logic/progression.mjs:144) so routing falls to pure lexical scoring
instead of a seventh doomed call. The refusal text is written into the
transcript, so a fallback run explains itself instead of just being short.

**F3 (semantics decision, documented).** The `route` stage appends a
`transcript` entry even under `--no-llm` (lib/logic/progression.mjs:146): the
brief says every stage appends to `stages` *and* `transcript`, and the routing
verdict is a real decision record, not a fabricated exchange. A `--no-llm` run
therefore has exactly one transcript entry (`route`), asserted in
`test/logic.test.mjs` ("useLlm:false never contacts a backend").

**F4 (validation boundary).** A `machine` step's `tool` is kept as the LLM wrote
it and is **not** checked against the tool registry, unlike `routeWish`'s pick
(lib/routing.mjs:51-52). A step is guidance for a human; a hallucinated tool id
is a bad hint, not an executable route, and nothing here executes it. If the
integrator wants registry-checked steps, that is a one-line filter in
`parseSteps` (lib/logic/progression.mjs:59) — deliberately not decided here.

**F5 (test-hygiene, not mine to fix).** Running the required
`node --test … test/belt.test.mjs test/logic.test.mjs` dirties `store/` — the
pre-existing doWish tests append two `do-dispatch` lines to the real
`store/memory.jsonl` and rewrite `store/ideas.json`. Both were restored with
`git checkout --` before committing (the brief forbids committing them), so the
integrator will see the same dirt after any full-suite run. My own tests never
touch the hub store.

## Residuals / explicitly not done

- **No surface wired.** No `belt` subcommand, MCP tool or dashboard route calls
  `runWishProgression` — `serve.mjs`, `belt.mjs` and `mcp/` are outside my
  ownership. W4 codes against the frozen shapes; `loadLogic()` is the read path
  for a `/logic` view.
- **Nothing executes machine steps.** By contract: steps carry `tool`/`action`
  hints in `belt call` form; execution stays with the caller, matching
  `doWish`'s dry-by-default posture (lib/wish.mjs:28-29).
- **No replan path yet.** `setStepStatus(…, null)` is the invalidated marker and
  is tested, but no function yet re-runs a wish and nulls its superseded steps —
  that is a caller-level flow (call `runWishProgression` again, then null the old
  steps) and no brief asked for it.
- **`store/logic.json` is not in `.gitignore`** (not my file). It is a runtime
  store like `ideas.json`; the integrator may want it ignored or backed up —
  `backupHub`'s include list copies `store/` wholesale.
- **Caps are silent-ish**: over-cap lists are truncated with a `console.error`
  (lib/logic/graph.mjs:154-157) rather than rejected; 64 steps / 200 transcript
  entries per wish.
