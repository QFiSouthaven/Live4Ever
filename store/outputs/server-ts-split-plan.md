# server.ts Split Plan — drive-app-builder (remix v3)

> **DONE 2026-12-10** — all steps 0-9 shipped, commits `2330cee..ced0f5e`. `server.ts` is now a
> 298-line thin entry; clusters live in `src/server/`, routes in `src/server/routes/`. Harness
> held 25 GREEN / 1 SKIP / 0 RED at every step. Details + report-only leftovers: the repo's
> `.continuity/CONTRACTS.md` (S28 section) and `LOG.md`. Idea marked `built`.

**Spike for belt idea `idea-mxh17fdd`** — split the 4,406-line `server.ts` into route/service modules
without breaking the specimen harness.

- Repo: `C:\Dev\Claude\Projects\remix_-drive-app-builder-3 (1)` @ HEAD `605b8f2` (2026-12-10)
- Baseline verified this session: `npm run harness` → **26 specimens | 25 GREEN | 1 SKIP | 0 RED** (exit 0).
  The SKIP is `S3-capture` (one-shot golden-regeneration guard, by design).
- This is a READ-ONLY spike: no file in the repo was modified.

## 0. Project rules that bind this work (read first)

From `CLAUDE.md` / `AGENTS.md` / `.continuity/CONTRACTS.md` / `harness/README.md`:

1. **Port 3210 is FROZEN** (Aether bridge dependency). The split must not change the entry
   (`tsx server.ts`) or the bind address (`127.0.0.1`).
2. **Harness contract** (`harness/README.md` rule 2): "Server code is exercised by SLICING the
   shipped function verbatim from server.ts (name-anchors, never line numbers)… NEVER import
   server.ts wholesale — it binds frozen port 3210." Any split must preserve verbatim-sliceability.
3. **CONTRACTS.md layer map** (line 38-40): server.ts is a "Candidate for layer extraction;
   **do not refactor opportunistically**." → the split must be a dedicated, scoped relay session
   with the stack lock, not a drive-by.
4. **Golden rule** (`harness/README.md` rule 7): a golden mismatch means STOP and report — never
   "fix" a golden. Prompt constants must move **byte-identical** (S3-golden gates them).
5. **Vite watch hazard** (`.continuity/LOG.md` 2026-07-18 ShelfLife incident + `vite.config.ts:29-45`):
   `**/server.ts` is in Vite's watch-ignore list because editing a watched server-only file forced
   page reloads that raced IndexedDB hydration and **wiped a user workspace**. New server module
   paths MUST be added to that ignore list **before** any of them is edited.
6. A1/A4: every step's "done" carries command output (`npm run lint` + `npm run harness`).
7. Session wrap ritual: update `.continuity/CONTRACTS.md` (layer map, hotspot note) and append
   `.continuity/LOG.md`.

## 1. Structure map of server.ts (4,406 lines)

Clusters in file order. "Harness" = specimens that anchor into this cluster (see §2).

| # | Cluster | Lines | ~LOC | Contents | Shared state touched | Harness |
|---|---------|-------|------|----------|----------------------|---------|
| 1 | Bootstrap | 1–30 | 30 | imports, `app = express()`, `PORT`, json/urlencoded middleware | `app` | S7 (middleware ordering) |
| 2 | LLM JSON plumbing | 32–133 | 100 | `Type` token helper, `schemaTypeToJsonSchema`, `parseModelJson` | — | (used by schemas) |
| 3 | LLM transport + env | 134–212 | 80 | `postJsonNoHeaderTimeout`, `buildChatCompletionsUrl`, `LOCAL_LLM_*_MS`, `BUILD_JOB_LLM_TIMEOUT_MS`, `localLlmHeaders` | env | H0, S2 |
| 4 | Monitoring + log maintenance | 214–471 | 260 | `MonitorEvent`, ring buffers, `classifyLlmError`, `recordEvent`, `reconcileOrphanedAttempts`, `maintainLogFiles`, `sweepGateDumps`, log-retention consts | `monitorEvents`, `monitorCounters` | S2, S4, S8, S9 |
| 5 | S10 disk sweep | 473–592 | 120 | `TAURI_CACHE_SWEEP_ENABLED`, `dirSizeBytes`, `fmtBytes`, `sweepTauriCaches`, `reportGeneratedAppsDiskFootprint` | `EXPORT_ROOT` (default arg), `recordEvent` | S10 |
| 6 | Crash forensics | 594–620 | 27 | `process.on("uncaughtException"/"unhandledRejection")` | `recordEvent` | (banner anchor for S4/S8/S10) |
| 7 | Provider detect + LLM ladder | 622–988 | 370 | `localLlmCache`, `generationsInFlight`, `probeLocalLlm`, `detectLocalLlm`, `pickLocalModels`, `SETUP_HINT`, `resolveProvider`, `cancelledError`, `callLlmWithRetryAndFallback` | `localLlmCache`, `generationsInFlight`, `warnedMissingPins`, `lastLoadedSignature` | S2 |
| 8 | GET /api/health | 989–1023 | 35 | health route | `resolveProvider`, `pickLocalModels` | (banner anchor for S2) |
| 9 | Settings | 1025–1184 | 160 | `maskSecret`, `upsertEnvFile`, `currentSettingsView`, GET/POST `/api/settings` | `.env` file | — |
| 10 | Export | 1186–1322 | 137 | `EXPORT_ROOT`, `safeAppSlug`, `isSafeRelativePath`, POST `/api/export-app` | `EXPORT_ROOT` | — |
| 11 | Job store | 1293–1420 | 128 | `interface BuildJob` (1293), `buildJobs` Map (1325), `guardJob`, `JOB_LOGS_MAX_CHARS`, `appendJobLog`, `JOB_RETENTION_SLACK_MS`/`JOB_TTL_FALLBACK_MS`/`JOB_COUNT_CAP`, `sweepBuildJobs`, `runCmd` (1421) | `buildJobs` | S1, S5, S9 |
| 12 | Verify/cancel routes | 1434–1516 | 83 | POST+GET `/api/verify-build`, POST `/api/jobs/:jobId/cancel` | `buildJobs`, `runCmd`, `recordEvent` | S2, S9 |
| 13 | Repair | 1517–1667 | 150 | `REPAIR_SYSTEM`, POST `/api/repair-build` | `buildJobs`, `runCmd`, `callLlmWithRetryAndFallback` | S2 (banner) |
| 14 | Packaging helpers | 1669–1860 | 190 | `crc32`, `generateIconPng`, `writeTauriV2Scaffold` | fs | — |
| 15 | Package route | 1862–1982 | 120 | POST `/api/package-app` | `buildJobs`, `runCmd`, `EXPORT_ROOT` | S9 |
| 16 | Spec schema | 1984–2141 | 158 | `specResponseSchema` (Type-token) | `Type` | S9 (banner) |
| 17 | Analyze-spec route | 2142–2344 | 203 | POST `/api/analyze-spec` incl. **inline** `systemInstruction`/`userPrompt` prompts, async job path | `buildJobs`, `callLlmWithRetryAndFallback`, `recordEvent` | S2, S3-capture |
| 18 | Chat-spec route | 2346–2417 | 72 | POST `/api/chat-spec` | LLM ladder | S2 (banner) |
| 19 | Durable learnings | 2419–2531 | 113 | `DURABLE_LEARNINGS_PATH`, read/write/seed/normalize, `saveDurableLearningToServer`, `getEffectiveKnowledgeBase` | `data/durable-learnings.json`, `SOVEREIGN_KNOWLEDGE_BASE` | — |
| 20 | Prompt + schema builders | 2533–2771 | 240 | `BUILD_TASK_SCHEMA`, `FINISH_PERSONA_PATCH`, `SPEC_SYSTEM_PROMPT`, `buildSpecUserPrompt`, `formatSovereignKnowledge`, `buildTaskSystemBody`, `buildTaskUserPrompt`, `FINISH_SYSTEM_LEAN/RICH`, `safeParseFencedJson`, `staticScanUnfinished`, `mergeUnfinished`, vestigial `getActiveProvider`/`buildApiUrl`/`config` | `getEffectiveKnowledgeBase` | S3-golden, S3-capture |
| 21 | Build gate | 2773–3396 | 625 | `GATE_*` consts/options/tsconfig, `normalizeRelPath`, `gateResolveRawCompilerOptions`, `resolveGateCompilation`, `validateGeneratedFiles`, `gateAndRepairGeneratedFiles` | `EXPORT_ROOT`, `callLlmWithRetryAndFallback`, `recordEvent` | S2 |
| 22 | Build-task route | 3398–3585 | 188 | POST `/api/build-task` (async job, gate call, learning save) | `buildJobs`, gate, prompts, LLM | S2, S6a |
| 23 | Finish pass | 3587–3803 | 217 | `runFinishPass`, POST `/api/finish-task` | `buildJobs`, gate, LLM | S2, S6a |
| 24 | Request route | 3805–3964 | 160 | POST `/api/request` (2-phase ingress; **inline** prompt copies + `buildTaskResponseSchema` @3878) | `buildJobs`, prompts, LLM | S2, S3-capture |
| 25 | local-llm route | 3966–4171 | 206 | POST `/api/local-llm` (proxy + explicit mock) | LLM helpers | — |
| 26 | diagnose-update route | 4173–4286 | 114 | POST `/api/diagnose-update` | LLM, fs | — |
| 27 | Error middleware | 4288–4301 | 14 | 4-arg `app.use(err,…)` error net | — | S7 |
| 28 | Startup | 4303–4406 | 104 | `startServer()`: Vite middleware / static+SPA catchall, `listen(127.0.0.1)`, boot beacon, `maintainLogFiles`, `reconcileOrphanedAttempts`, sweeper interval, deferred disk sweep, provider status print | everything | S7 (end anchor) |

Coupling summary: `recordEvent` is called from ~36 sites across nearly every cluster (the monitor
module will be the most-imported file). `buildJobs` is shared by clusters 11–15, 17, 22–24 and the
startup sweeper. `EXPORT_ROOT` is shared by 5, 10, 12, 13, 15, 21. The LLM ladder (7) is shared by
8, 9, 13, 17, 18, 21, 22, 23, 24, 26, 28. No cluster is an island; the split is a **layered import
graph**, not independent files: `monitor ← llm ← jobs/gate ← routes`.

Other consumers of server.ts: **none import it** (client never imports it — `vite.config.ts:34`;
`npm run dev` = `tsx server.ts`; `npm run build` = esbuild bundle from the `server.ts` entry, which
follows imports fine). Docs referencing it: `AGENTS.md:7,29`, `README.md`, `docs/ARCHITECTURE-AUDIT-2026-07-15.md`,
`.continuity/CONTRACTS.md` (layer map + route table anchors) — update at wrap, not blockers.

## 2. Harness coupling analysis — how it actually slices

**Premise verified: TRUE.** `harness/lib/slice.mjs` slices functions **verbatim** out of files by
exact-string name anchors, transpiles with the repo's own TypeScript, and runs the slice as CJS
with a stubbed "globals" layer prepended:

- `sliceBetween(text, startAnchor, endAnchor, {includeEnd})` — `harness/lib/slice.mjs:21-28`:
  plain `indexOf` of the start anchor, then `indexOf` of the end anchor **after it, in the same
  file**; throws `slice: start/end anchor not found` if either is missing. **This is the exact
  failure mode of a split: an anchor that moved to another file throws → specimen RED.**
- `buildModule(dir, file, cjs, globals, exportNames)` — `slice.mjs:43-49`: writes
  `globals + cjsSource + exports.<name> = <name>` and `require()`s it. Slices carry **no import
  statements** (they start at the function/route text), so free variables (`app`, `buildJobs`,
  `recordEvent`, …) are satisfied by the specimen's stub layer — **module boundaries are invisible
  to a slice as long as the slice text itself is found.**
- `transpileToCjs` — `slice.mjs:31-37`: `ts.transpileModule` (no type-checking of the slice).

**12 of 26 specimens read `server.ts`** (`readRepo("server.ts")`): H0, S1, S2, S3-capture,
S3-golden, S4, S5, S6a, S7, S8, S9, S10. The other 14 (C1–C9, T1) slice client files
(`src/App.tsx`, `src/lib/pipeline.ts`, …) and are **unaffected** by any server split.

Anchor inventory against server.ts (file:line of each anchor's current home):

| Specimen | Slices (start → end anchor) | Cluster(s) |
|---|---|---|
| H0-smoke | `function buildChatCompletionsUrl(` → `\n}\n` | 3 |
| S1-ttl-sweeper | `const JOB_RETENTION_SLACK_MS` → `\nfunction runCmd(`; `async function guardJob(` → same; static regex `interface BuildJob {…finishedAt…}` | 11 |
| S2-cancel | `function classifyLlmError(` → `function recordEvent(`; `function postJsonNoHeaderTimeout(` → `function buildChatCompletionsUrl(`; `function cancelledError(` → `// Health check endpoint`; route `app.post("/api/jobs/:jobId/cancel"` → `// POST /api/repair-build`; route `app.post("/api/analyze-spec"` → `// POST Spec Chat assistant endpoint`; route `app.post("/api/build-task"` → `// Finishing-pass core`; route `app.post("/api/finish-task"` → `// POST Programmatic ingress endpoint`; `async function gateAndRepairGeneratedFiles(` → `app.post("/api/build-task"`; `async function runFinishPass(` → `// POST Finishing pass`; static `interface BuildJob {…abort…}` | 4,3,7,12,17,22,23,21 |
| S3-capture | inline prompt consts in routes: `const systemInstruction = \`You are an veteran` (analyze-spec), `const systemInstructionSpec = …` (request), `const userPrompt = \`${fileContext}Please analyze`, `const systemInstruction = \`You are an elite` (build-task), `const systemInstructionTask = …` (request), `const userPrompt = \`### TASK TO BUILD`, `const FINISH_PERSONA_PATCH = \``; **plus a check that `const formattedKnowledge = getEffectiveKnowledgeBase().map(block => {` appears TWICE in the one file and both copies are byte-identical** (build-task + request sites) | 17,22,23,24,20 |
| S3-golden | `const FINISH_PERSONA_PATCH = \``, `const SPEC_SYSTEM_PROMPT = \``, `function buildSpecUserPrompt(`, `function formatSovereignKnowledge(`, `function buildTaskSystemBody(`, `function buildTaskUserPrompt(` (all module-level, cluster 20) | 20 |
| S4-log-maintenance | `const LLM_EVENTS_MAX_BYTES` → `function classifyLlmError(`; `function reconcileOrphanedAttempts(` → `// CRASH FORENSICS`; `function recordEvent(` → `F7-1 (fault 7` | 4 |
| S5-job-crash-proof | `async function guardJob(` → `\nfunction runCmd(` | 11 |
| S6a-build-budget | route `app.post("/api/build-task"` → `// Finishing-pass core`; inner `const pollBudgetMs` → `+ 60000;`; route `app.post("/api/finish-task"` → `// POST Programmatic ingress endpoint`; static `interface BuildJob {…pollBudgetMs…}` | 22,23,11 |
| S7-error-envelope | static: exactly one `app.use((err…` ; **≥1 top-level `app.(get|post|…)(` registration in server.ts, middleware AFTER the last one, BEFORE `app.use(vite.middlewares)`/`express.static`/`app.get("*"`**; slice MW → `async function startServer(` | 1,27,28 |
| S8-retention-2 | same consts/funcs as S4 + `function maintainLogFiles(): void {` → `\nfunction sweepGateDumps(): void {` | 4 |
| S9-budget-parity | route `app.post("/api/verify-build"` → `// GET /api/verify-build/:jobId`; route `app.post("/api/package-app"` → `// Spec extraction schema definition`; `function recordEvent(` → `F7-1 (fault 7`; `function appendJobLog(` → `\n// S1 TTL sweeper`; `const JOB_LOGS_MAX_CHARS` → same | 12,15,4,11 |
| S10-tauri-cache-sweep | `const TAURI_CACHE_SWEEP_ENABLED` → `// CRASH FORENSICS` | 5 |

**Cross-file end-anchor pairs** (the real breakage list — start and end anchors that land in
*different* clusters, so a naive per-cluster move splits them):
`cancelledError → // Health check endpoint` (7→8), `guardJob/JOB_RETENTION → \nfunction runCmd(`
(11 internal — safe if `runCmd` moves with the job store), `reconcileOrphanedAttempts →
// CRASH FORENSICS` (4→6), `TAURI_CACHE_SWEEP_ENABLED → // CRASH FORENSICS` (5→6),
`cancel route → // POST /api/repair-build` (12→13), `analyze route → // POST Spec Chat…` (17→18),
`build-task route → // Finishing-pass core` (22→23), `finish-task route → // POST Programmatic
ingress` (23→24), `gateAndRepairGeneratedFiles → app.post("/api/build-task"` (21→22),
`package-app route → // Spec extraction schema definition` (15→16), `verify-build route →
// GET /api/verify-build/:jobId` (12 internal).

**S7's structural assertion** (`S7-error-envelope.mjs:25-39`) is the only *semantic* coupling
beyond anchors: it requires server.ts to still contain top-level route registrations, with the
error middleware registered after them and before the Vite/static/SPA mounts.

**S3-capture's dual-site check** (`S3-capture.mjs:123-128`) requires both `formattedKnowledge`
prompt copies in the one file it reads — it breaks if build-task and request routes land in
different files. (It is SKIP-guarded in the sweep, so it won't go RED mid-migration; it only bites
when someone regenerates goldens — fix it in the same step that splits those routes.)

## 3. Proposed module layout

Matches the clusters above; one-way import direction (no cycles):
`monitor ← llm ← jobs/gate/learnings ← routes ← server.ts`.

```
server.ts                      # entry (~250 lines): express app + body parsers, route-module
                               # registration, GET /api/health (kept here — see S7), error
                               # middleware, crash forensics, startServer + boot hooks
src/server/
  monitor.ts                   # cluster 4  (recordEvent, classifyLlmError, log maintenance)
  llm.ts                       # clusters 2+3+7 (Type tokens, transport, provider detect, ladder)
  jobs.ts                      # cluster 11 (BuildJob, buildJobs, guardJob, appendJobLog, sweep, runCmd)
  disk-sweep.ts                # cluster 5
  learnings.ts                 # cluster 19
  prompts.ts                   # clusters 16+20 (schemas + prompt builders; byte-identical moves)
  gate.ts                      # cluster 21
  paths.ts                     # EXPORT_ROOT, safeAppSlug, isSafeRelativePath (shared by 5,10,12,13,15,21)
  routes/
    settings.ts                # cluster 9
    export-app.ts              # cluster 10
    jobs.ts                    # clusters 12+13 (verify/cancel/repair — keeps S2/S9 pairs in-file)
    packaging.ts               # clusters 14+15
    spec.ts                    # clusters 17+18 (analyze-spec + chat-spec — keeps S2 pair in-file)
    build.ts                   # clusters 22+23 (build-task + runFinishPass + finish-task)
    request.ts                 # cluster 24
    misc.ts                    # clusters 25+26 (local-llm, diagnose-update)
```

Route modules export `registerXRoutes(app: Express)`; the route bodies move **verbatim** (the
`app.post("…")` text is what the harness anchors on, and a slice starting mid-function already
transpiles standalone — S2 already runs route slices against a stub `app`). Shared state
(`buildJobs`, `recordEvent`, `EXPORT_ROOT`, LLM fns) moves to its module and is imported; the
slices never include import lines, so stub-based specimens are unaffected by the new imports.
Keep `GET /api/health` inline in server.ts: it is boot-adjacent and keeps S7's "top-level route
exists, middleware after it" assertion honest for free.

## 4. Incremental migration order

Every step = one commit: move code verbatim (with its banner comments) + update the named
specimens' `readRepo` paths/anchors in the **same commit** + `npm run lint` exit 0 +
`npm run harness` green (25 GREEN / 1 SKIP / 0 RED) + paste outputs (A4). Server restart after
each step for the live app (tsx, no watch).

**Step 0 — prep (no code move).** Add `'**/src/server/**'` to the `ignored` array in
`vite.config.ts` (the ShelfLife-incident guard — do this BEFORE any new file is edited).
Optionally add to `slice.mjs` a `sliceToEnd(text, startAnchor)` option (slice from anchor to EOF)
— the escape hatch for cross-file end anchors. Harness untouched, green trivially.

**Step 1 — monitor → `src/server/monitor.ts`.** Update S4, S8, S9 readRepo paths; S4/S8's
`reconcileOrphanedAttempts → // CRASH FORENSICS` end anchor: the crash-forensics banner stays in
server.ts (process handlers are startup), so switch that slice to `sliceToEnd` (the function is
last in monitor.ts) or re-anchor to the next in-file declaration. S2's classify→recordEvent pair
and S9's recordEvent→F7-1 pair move together (in-file). Green gate.

**Step 2 — LLM (clusters 2+3+7) → `src/server/llm.ts`.** Update H0, S2. S2's
`cancelledError → // Health check endpoint` becomes cross-file (health banner stays in server.ts):
use `sliceToEnd` (callLlmWithRetryAndFallback is the last decl in llm.ts). Largest single move
(~550 lines) but zero route entanglement.

**Step 3 — job store (cluster 11) → `src/server/jobs.ts`** (incl. `runCmd`). Update S1, S5, S9
paths + the three `interface BuildJob` static regexes (S1/S2/S6a) to read jobs.ts. All S1/S5/S9
pairs stay in-file (runCmd and the `// S1 TTL sweeper` banner move with the cluster).

**Step 4 — disk sweep (cluster 5) → `src/server/disk-sweep.ts`.** Update S10; its
`→ // CRASH FORENSICS` end anchor becomes `sliceToEnd`.

**Step 5 — gate (cluster 21) → `src/server/gate.ts`.** Update S2's `gateAndRepairGeneratedFiles →
app.post("/api/build-task"` slice to `sliceToEnd` (gate fn is last in gate.ts). No other specimen
anchors the gate.

**Step 6 — learnings (19) + prompts/schemas (16+20) → `learnings.ts`, `prompts.ts`.** Update
S3-golden readRepo path (all six of its anchors are module-level consts in cluster 20 — they move
together; **bytes must not change** or the golden rule fires STOP). S3-capture's module-level
anchors (`FINISH_PERSONA_PATCH`) move to prompts.ts; its inline-route anchors stay until step 8f/8g.

**Step 7 — small routes: settings (9) → `routes/settings.ts`; export (10, with `paths.ts`) →
`routes/export-app.ts`; misc (25+26) → `routes/misc.ts`.** No specimen anchors these. server.ts
drops ~600 lines.

**Step 8 — pipeline routes (the anchor-dense ones), one commit each:**
- 8a jobs routes (12+13) → `routes/jobs.ts`: S2 cancel slice + S9 verify slice stay in-file
  (banners move with their routes). Update S2, S6a, S9 paths.
- 8b packaging (14+15) → `routes/packaging.ts`: S9's `package-app → // Spec extraction schema
  definition` becomes cross-file → `sliceToEnd` (package route last in file).
- 8c spec routes (17+18) → `routes/spec.ts`: S2's analyze→chat banner pair stays in-file.
- 8d build routes (22+23) → `routes/build.ts`: S2's build-task→`// Finishing-pass core` and
  finish-task→`// POST Programmatic ingress` — the finish-task end banner describes the request
  route, so either move that banner to the top of `routes/request.ts` and switch S2/S6a to
  `sliceToEnd` on build.ts, or keep request.ts's banner adjacent. Update S2, S6a.
- 8e request (24) → `routes/request.ts`: **also update S3-capture's dual-`formattedKnowledge`
  check** to read both `build.ts` and `request.ts` (it is SKIP-guarded in the sweep, so this is a
  manual re-verify, not a sweep gate — do not regenerate goldens mid-migration).

**Step 9 — finalize server.ts as the thin entry** (health route + error middleware + crash
forensics + startServer remain). S7 should pass unchanged (health route keeps a top-level
registration before the middleware; middleware still before Vite/static/SPA mounts). Update
`AGENTS.md` (line count, structure), `.continuity/CONTRACTS.md` (layer map row 3, hotspot note,
route-table anchors), `harness/README.md` (rule 2 wording: "sliced verbatim from server.ts and
src/server/**"), and `docs/` references. Run `npm run build` (esbuild bundle) once as a wrap gate.

At which step the harness must be adapted: **every step that moves an anchored cluster (1–8)** —
but the adaptation is mechanical: change `readRepo("server.ts")` to the new module path (12
specimens total, ~1–3 lines each) and switch ~6 cross-cluster end anchors to `sliceToEnd`.
No specimen logic, stubs, or goldens change.

## 5. Risks & mitigations

| # | Risk | Sev | Mitigation |
|---|------|-----|-----------|
| 1 | New server modules not in Vite watch-ignore → reload storm overwrites live user IndexedDB state (ShelfLife precedent) | **High** | Step 0 lands the ignore entry first; never edit `src/server/**` before it exists |
| 2 | Cross-file end anchors throw `anchor not found` → specimen RED | Med | `sliceToEnd` helper + per-step same-commit specimen updates; harness run per step catches instantly |
| 3 | S7 static ordering assertion breaks when routes leave server.ts | Med | Keep `GET /api/health` inline in server.ts (or adapt S7's regex to also scan `src/server/routes/*.ts`) |
| 4 | S3-capture dual-site knowledge check spans two route files | Low | Fixed in step 8e; specimen is SKIP-guarded so it cannot silently pass wrong — it throws loudly when re-run |
| 5 | Prompt bytes drift during move → S3-golden mismatch | High-annoyance | Move prompt consts byte-identical (copy, don't retype; no formatter runs on them); golden rule: mismatch = STOP, report, never edit golden |
| 6 | Shared mutable state duplicated instead of imported (e.g. two `EXPORT_ROOT` consts) → split-brain caches | Med | Single-home rule per §3; `tsc --noEmit` catches duplicate exports; import direction is one-way (monitor←llm←jobs/gate←routes) so no ESM cycles |
| 7 | esbuild production bundle breaks | Low | `npm run build` bundles from the `server.ts` entry and follows imports; run once at step 9 |
| 8 | Concurrent relay session edits server.ts mid-split (baton protocol) | Med | Declare the stack lock in CONTRACTS.md at session boot; the split is one scoped session, not opportunistic (CONTRACTS: "do not refactor opportunistically") |
| 9 | tsx/esbuild import-extension quirks (`allowImportingTsExtensions: true`) | Low | Use extensionless relative imports, matching existing `server.ts:16-17` style |
| 10 | Live server restarts required between steps (tsx no watch) — brief 3210 downtime | Low | Restart between commits, per existing ops ritual; port/bind untouched |

**Effort estimate:** ~3–4 focused sessions at the project's relay cadence (≈2–3 working days):
steps 0–1 ≈ half session; steps 2–6 ≈ one session (mechanical moves + 6 specimen path edits);
step 7–8 ≈ one to one-and-a-half sessions (route wrapping + remaining anchor updates + S3-capture
fix); step 9 + docs/wrap ≈ half session. The harness adaptation itself is small (~12 specimen
edits + one `slice.mjs` helper); the cost is in verbatim-move discipline and per-step verification.

## 6. Recommendation: **GO** — with conditions

The "harness slices verbatim out of server.ts" premise is **confirmed true** (`slice.mjs:21-28`,
README rule 2) — but it is **not a blocker**: the slicing is name-anchor-based and import-blind,
so verbatim code moves keep working as long as (a) specimens read the file the code now lives in,
(b) ~6 cross-cluster end anchors are switched to a to-EOF variant, and (c) prompt bytes and S7's
middleware-ordering invariant are preserved. 14 of 26 specimens never touch server.ts at all.
The split was already envisioned by the project itself (CONTRACTS layer map: "Candidate for layer
extraction"). Conditions: dedicated scoped session with the stack lock; step 0 (vite watch-ignore)
first; every move ships with its specimen updates and a green `npm run harness` in the same commit;
goldens byte-frozen; CONTRACTS/AGENTS/harness-README updated at wrap.
