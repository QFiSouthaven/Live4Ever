# W2 report — Logic layer design doc

**Provenance note (honest):** this deliverable was authored by the orchestrator
session, not by a dispatched W2 headless worker. The W2 dispatch
(`claude -p ... --dangerously-skip-permissions`) was blocked three times by the
harness auto-mode permission classifier ("Create Unsafe Agents" / evaluation
failure), so the orchestrator executed the brief directly per the approved
plan's fallback ("blocked deliverables → orchestrator implements").

## Deliverables

- `store/outputs/logic-layer-design.md` — complete design per the brief's six
  required sections: step-graph schema (elaborated from the frozen stub
  contract), borrowed-purpose loop with per-stage llmChat mapping + fallback
  ladder, Review/Counter/Mending pass specs (grounded in the
  security-plan-review/-counter precedent), telemetry/replay hooks (design-only),
  neon-bar UI contract, open questions for the operator.

## Grounding

- Schema elaborated from the frozen stubs at `lib/logic/graph.mjs` /
  `progression.mjs` (scaffold d5c9a07) — no schema invented beyond the pin.
- Code citations in the doc point at real lines: lib/routing.mjs:40/44-58
  (routeWish + strict-JSON idiom), lib/llm.mjs:36 (never-throws llmChat),
  lib/store.mjs (withFileLock), lib/ideas.mjs:171-179 (re-read-under-lock merge),
  lib/ideas.mjs:13-44 (quarantine), lib/wish.mjs:22-23 (remember idiom),
  serve.mjs:269-281 (/api/do single-flight), lib/validate.mjs (STEP_STATUSES).
- Vision grounding: law-of-progression-v2.png (two-phase loop), final-ui.png
  (neon bar), operator ontology quotes.

## Deviations from brief

- Author is the orchestrator, not a sub-agent-fanning worker (classifier block).
- No docs/ARCHITECTURE.md pointer added (optional in brief; left for merge time).

## Known gaps

- §6 open questions are genuinely open — operator input needed before the
  intake/check-in mechanics get built.
- Replay phase (diagram phase B) is designed but unbuilt by scope.
