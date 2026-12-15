# AI frontend development agents — research + the pass-4 task force

Research pass (2026-12-15) into how AI frontend agents and multi-agent coding fleets
operate in 2026, distilled into the design of the **pass-4 task force** (six parallel
`belt orchestrate` workers enhancing the dashboard UI).

## The landscape (who does what)

| Tool class | Examples | Positioning |
|---|---|---|
| Agentic IDE | Cursor, Claude Code | terminal/editor-native agents; full-repo reasoning, diff + approval loops |
| UI/component generators | v0 (Vercel) | fast React/Next UI component generation from prompts |
| In-browser full-stack builders | bolt.new, Lovable, Replit Agent | prompt → running app; Lovable adds backend + deploy for non-devs |
| Design-to-code | Kombai, Frontman | visual edits against an existing app / Figma → code |
| Cloud runners | Codex, Devin, Jules | async agents on remote machines with their own verify step |

The common architecture across all of them is an **observe → plan → act → evaluate**
loop, where the *evaluate* step (tests, build, and increasingly **screenshot-based
visual verification**) is what separates usable output from hallucinated layout.

## What the parallel-agent literature converges on

1. **Spec-driven decomposition** — split work by *spec*, not by guesswork, so agents
   never edit the same file ([augmentcode guide](https://www.augmentcode.com/guides/how-to-run-a-multi-agent-coding-workspace)).
2. **Filesystem isolation via git worktrees** — 2–5+ agents on one repo, one worktree +
   branch each; ownership maps are the conflict-prevention mechanism
   ([codeongrass](https://codeongrass.com/blog/parallel-coding-agents-worktree-isolation-ownership/)).
3. **Wave-based batching + a validation stage** — compute parallel batches, then run an
   independent code-validation/scoring pass before merge
   ([arXiv 2606.03115](https://arxiv.org/pdf/2606.03115)); without a coordination model
   agents produce disjointed, redundant output
   ([infojini](https://www.infojiniconsulting.com/blog/multi-agent-orchestration)).
4. **Failure modes to guard**: duplicated effort, logical inconsistency across agents,
   unbounded autonomy ([arXiv 2601.13671](https://arxiv.org/html/2601.13671v1)).

This is exactly the belt's proven 2026-12-15 fan-out pattern (9 workers, zero merge
conflicts): disjoint `owns[]` per task, disposable worktrees, per-worker budget,
grounded verification (never trust the worker's self-report), ff-merge with a suite
gate after each merge. Pass 4 reuses it with one upgrade from the research: **every
worker runs the dashboard on its own port and screenshots its own work** before
reporting (the evaluate step), instead of leaving all visual checks to the integrator.

## Pass-4 task force roster (6 workers, disjoint ownership)

| Worker | Owns exclusively | Delivers |
|---|---|---|
| w4-shell | `ui/shell.mjs`, `ui/styles.mjs`, `test/ui.test.mjs` | command palette (Ctrl+K / `/`), 1–8 tab hotkeys, toast polish |
| w4-memory | `ui/tabs/memory.mjs`, `test/ui-memory.test.mjs` | scroll shadows, relative timestamps, kind-pill colors |
| w4-ideas | `ui/tabs/ideas.mjs`, `test/ui-ideas.test.mjs` | build-progress shimmer, filter-chip counts, row polish |
| w4-backends | `ui/tabs/backends.mjs`, `test/ui-backends.test.mjs` | `<dialog>` confirm for remove, click-to-copy model chips, pending pulse |
| w4-doctor | `ui/tabs/doctor.mjs`, `test/ui-doctor.test.mjs` | SVG donut gauge, `<details>` per-tool results, bad-item highlight |
| w4-outputs | `ui/tabs/outputs.mjs`, `test/ui-outputs.test.mjs` | empty-state inline SVG, copy feedback state, format polish |

Rules that make it safe (see `store/outputs/fanout4/briefs/COMMON.md`): zero deps, CSP
inline-only, ES5 client style **with the template-literal double-escape rule** (`/^\\d+/`),
CSS scoped to `#tab-<id>`, pinned ids/acts untouched, no store commits, no push,
full suite + `check-doc-refs` + own-port screenshot verification before report.

## Sources

- Cursor vs Bolt vs Lovable (2026) — https://lovable.dev/guides/cursor-vs-bolt-vs-lovable-comparison
- AI app builder comparison — https://socialanimal.dev/resources/ai-app-builder-comparison-2026-lovable-bolt-v0-cursor-replit/
- Multi-agent coding workspace guide — https://www.augmentcode.com/guides/how-to-run-a-multi-agent-coding-workspace
- Parallel agents in git worktrees — https://codeongrass.com/blog/parallel-coding-agents-worktree-isolation-ownership/
- Wave-based orchestration + validation — https://arxiv.org/pdf/2606.03115
- Multi-agent orchestration survey — https://arxiv.org/html/2601.13671v1
- Frontend agent architectures (observe→plan→act→evaluate) — https://frontman.sh/blog/best-ai-coding-agents-frontend-development-teams-2026/
- Agent harness comparison — https://www.firecrawl.dev/blog/best-ai-coding-agents
