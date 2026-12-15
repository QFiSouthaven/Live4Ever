# Logic Layer Design — idea-mxnp3y36

Authored by the orchestrator session (the W2 worker dispatch was blocked by the
harness permission classifier; this doc is the sanctioned orchestrator fallback).
Grounded against scaffold commit `d5c9a07` and the operator's vision artifacts:
`store/outputs/law-of-progression-v2.png`, `store/outputs/final-ui.png`,
`store/outputs/meditate.png`, `store/ideas.json` (idea-mxnp3y36, idea-mxnnznwz),
and the operator's own words (belt = "the AIs Soul... it doesnt have a purpose,
its just there"; steps are first-hand human actions, cross-domain).

## 0. Ontology — what this layer is

The belt is the persistent self: memory (`memory.jsonl` audit chain, memory-hub)
is identity, the registered tools are faculties, telemetry is experience. It
carries **no standing purpose** — purpose is *borrowed*, injected per wish, and
dissolves when the guide completes. The Logic layer is how the soul thinks about
a borrowed purpose: wish in → researched, cross-domain **step-graph the human
executes** out. Machine actions are one step kind, not a separate lane.

The v2 diagram's two phases: **forward progression** (numbered 1–12: envision →
solution → counter → counter-part → opportunities, each transition supervised by
a reasoning stage, Mending analyzing, Review owning results) and **record +
replay** (Take note!, Replay event gate, replay-with-history, introspect).
This build implements the forward phase + its persistence; §4 designs the
replay hooks without building them.

## 1. Step-graph schema (pinned contract, elaborated)

Store: `store/logic.json` (`LOGIC_FILE`, lib/paths.mjs), shape:

```
{ wishes: [{
    id, wish, createdAt, updatedAt,
    stages:     [{ name, at, method, note }],
    steps:      [{ id, title, kind, status, tool?, action?, notes? }],
    transcript: [{ stage, prompt, response, at }] }] }
```

- **wishProgression.id** — `"wish-" + Date.now().toString(36)` (ideas.mjs idiom).
- **wish** — raw wish text, `asText` capped (lib/validate.mjs).
- **step.kind** — `"human" | "machine"`. Human steps are first-life actions
  ("Run 4 miles, no stopping", "let her know", "don't buy anything until
  paycheck"); machine steps carry `tool` + `action` as a *belt call hint* — the
  Logic layer never executes them itself.
- **step.status** — `"pending" | "done" | null`. `isStepStatus`
  (lib/validate.mjs) validates the two states; **null is deliberately not an
  enum member** — it is the stale marker: a step invalidated because reality
  moved (injury, paycheck, new information). Null steps are never deleted —
  history is sacred (audit-chain principle).
- **Lifecycle**: `pending → done` (completed) or `pending → null` (invalidated).
  `done`/`null` are terminal. The **no-skip rule** is a contract rule, not a
  status: step *i+1* is actionable only when step *i* is `done` or `null`.
- **Replan** appends new steps and nulls the stale ones; steps are append-only
  within a wish.
- **stages[]** — one entry per progression stage; `method` records
  `llm | fallback | no-llm` so a future replay can tell reasoned runs from
  degraded ones.
- **transcript[]** — full LLM prompt/response per stage. This *is* the telemetry
  the replay phase (diagram phase B) consumes; keep it complete.

Concurrency: all mutations under `withFileLock(LOGIC_FILE + ".lock")`
(lib/store.mjs) with the `saveIdea` re-read-under-lock merge idiom
(lib/ideas.mjs:171-179); corrupt-file quarantine per lib/ideas.mjs:13-44.

## 2. The borrowed-purpose loop — `runWishProgression(wish, {useLlm, dryRun})`

Stages, each appended to `stages` + `transcript`:

| # | stage | what it does | on LLM failure |
|---|---|---|---|
| 1 | envision | restate wish as an achievable goal + note intake gaps | skip, method fallback |
| 2 | route | `routeWish(wish)` (lib/routing.mjs:40) — detect machine fit | lexical fallback (built-in) |
| 3 | plan | strict-JSON step plan: `{steps:[{title,kind,tool?,action?,notes?}]}`; prompt REQUIRES cross-domain coverage (physical/skills/admin/nutrition/social/financial where relevant) | deterministic single manual step |
| 4 | review | critique every step (verdicts: sound / needs-work / broken) | keep plan as-is |
| 5 | counter | adversarial: what derails this plan for THIS person | keep plan as-is |
| 6 | mend | revise steps from review+counter findings (drop broken, add countermeasures) | keep plan as-is |
| 7 | persist | `addWishProgression(...)` + `remember()` one-liner (kind `logic-outcome`, actor `auto`, `mirror:false` — wish.mjs:22-23 idiom) | — |

Every llmChat stage copies the strict-JSON idiom at lib/routing.mjs:44-58:
system prompt demands ONE JSON object, regex-extract `{...}`, `JSON.parse` in
try/catch, validate against known sets, deterministic fallback, `method` string.
`llmChat` (lib/llm.mjs:36) never throws — `{ok:false}` when backends are down.
The loop itself **never throws**: total failure lands a one-step manual plan,
`method:"fallback"`. `useLlm:false` skips stages 1,3–6 with a deterministic
plan, `method:"no-llm"`. `dryRun:true` still persists (the transcript is the
point) but guarantees no machine-step execution — execution stays with the
caller (`doWish` wrap stays dry by default).

Return shape (frozen): `{ ok, wishId, steps, transcript, method, message? }`.

## 3. Review / Counter / Mending passes

Working proof they earn their cost: the security refactor's Review + Counter
CLI workers found 10+18 defects in plan v1 (store/memory.jsonl:41; reports
`security-plan-review.md`, `security-plan-counter.md`). Formats to reuse:

- **Review** — per-item verdict table (`sound / needs-work / broken as written`)
  + numbered defects + fix list. Attacks: wrong order, missing prerequisites,
  steps that can't be done as written.
- **Counter** — numbered derailment scenarios with severity. Attacks: real-life
  failure modes (schedule collisions, money, motivation, missing info) — the
  plan's immune system.
- **Mending** — consumes both verdict sets, emits the revised step list; every
  dropped/changed step carries a `notes` reason (transcript fidelity).

## 4. Telemetry / replay hooks (designed, NOT built this run)

- `transcript[]` is the telemetry timeframe: every future replay re-runs
  reasoning over recorded prompts/responses with `history`.
- Completed wishProgressions are the diagram's Outcome records; `Take note!`
  maps to `belt remember` entries (the audit chain is the chain of memory).
- `introspect (claude code)` = a future headless pass reading logic.json +
  memory and proposing plan improvements. The `stages[].method` field lets the
  replay distinguish reasoned vs degraded runs.
- Schema leaves room: replan appends; nothing is deleted; method/stages are
  append-only.

## 5. Neon-bar UI contract (final-ui.png)

- `GET /logic` — page states: **idle** (search bar) → **researching** (black
  screen, neon bar appears bottom, glides top-left, grows one segment per
  discovered requirement) → **guide** (checklist; no-skip enforced client-side:
  only the first non-terminal step is actionable; `null` steps render
  struck-through "invalidated by replan").
- `POST /api/logic-wish {wish}` → `runWishProgression(wish)` →
  `{ok,wishId,steps,transcript,method}`. Token-gated (`x-belt-token`),
  single-flight like `/api/do` (serve.mjs:269-281): concurrent wishes → 409.
- Bar segments = steps discovered; active segment = first non-terminal step.
- The bar *is* the reasoning chain made visible; the guide is the articulated
  output (diagram: reason → Articulate manifestation → Respond → User).

## 6. Open questions for the operator

1. **Intake questions**: asked once at first contact, or re-derived from memory
   each wish? (Soul-memory says: ask once, then remember.)
2. **Step completion check-ins**: user marks steps done in the UI, or the belt
   proactively asks ("did you run the 4 miles?")?
3. **Concurrency**: one borrowed purpose at a time (single-flight suggests yes) —
   confirm multi-wish is out of scope for v1.
4. **Machine-step auto-execution**: today hints-only; when should the belt offer
   to run `tool/action` steps itself?
5. **Replay phase (diagram phase B)**: schedule as the follow-on idea once the
   forward loop is built and used for real wishes.
