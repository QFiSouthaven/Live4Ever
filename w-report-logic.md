# W-logic report — shared neon-bar view (tab + standalone)

Worker: `logic` · branch `fanout2/w-logic` · base `cea97b1` · 2026-12-15

## What I built

**`ui/logic-view.mjs` (new)** — one implementation of the neon-bar progression
view, exported as `logicView({ prefix, host, post, toast }) → { css, markup, client }`:

- `prefix` drives every DOM id **and** the wish action name. `""` keeps the
  pinned standalone originals (`wish`/`bar`/`guide`/`go`/`status`/`meta`/
  `toast`/`stage`, `data-act="wish"`); `"logic-"` produces the tabbed ids
  (`logic-wish`, `logic-bar`, `logic-guide`, …, `data-act="logic-wish"`).
- `host: "page"` → the standalone wiring (own click/Enter handlers, own toast
  element) and **requires** the caller's `post`/`toast` client source — the
  per-startup token never enters this module (UI-CONTRACT §5.1). `host: "tab"` →
  `L4E.registerTab` + `L4E.post` + `L4E.toast`, no token, no nonce.
- `css` is emitted through a scope string (`""` standalone page-level,
  `"#tab-logic "` in the tab), so the neon palette never leaks into the
  dashboard; the tab scopes `--neon`/`--neon-dim` onto `#tab-logic` and maps
  `--warn`/`--bad` onto the dashboard's amber/red instead of redefining tokens.
- The flow internals are literally one copy: `MOCK`, `SEG_W`, `MAX_SEGS`,
  `beginBar` glide, `actionable()` forward-only ticking, the
  `invalidated by replan` note, `renderBar/renderMeta/renderGuide`, `apply()`.
  `submit()` now returns a Promise resolving to `{ message }` so the shell can
  toast it in the tab, and rejects after the local error UI so the standalone
  can toast its own.

**`ui/logic-page.mjs` (refactored)** — assembles from
`logicView({ prefix: "", host: "page", post, toast })`; keeps only page chrome
(`:root` neon tokens, monospace body, `#stage`, header/`.home`) and hands in the
token-carrying `post()`. Every pinned hook survives: `id="wish"`,
`data-act="wish"`, `id="bar"`, `id="guide"`, `invalidated by replan`, token
embed, `<script nonce>`, no external assets. One deliberate behavior change:
the researching class now toggles on the stage element (`.lv-stage.researching`)
instead of `document.body`, and the page keeps its black-background effect via
`body:has(.lv-stage.researching)` — that is what lets one client serve both hosts.
`buildLogicPage` stays on **line 10** (see contract notes).

**`ui/tabs/logic.mjs` (refactored)** — embeds the prefixed view inline (no
iframe), `poll: false`, keeps `href="/logic"` as a "full-screen view" link
inside the section, and its CSS is the scoped view CSS plus tab-only extras
(palette scope, `.lv-top`/`.lv-full` link, bar park position).

**`test/ui-logic.test.mjs` (new)** — 6 tests: prefix mapping on both hosts (and
that `host:"page"` refuses to run without its own `post()`), the tab section
carrying `logic-wish`/`logic-bar`/`logic-guide` + `href="/logic"` with no
unprefixed standalone hooks leaking into the dashboard, the tab client being
L4E-only (no token/nonce/template syntax), tab CSS scoping (every selector
`#tab-logic`-rooted, keyframes excepted), every `logic-ui.test.mjs` pin re-checked
at the builder level, and no literal `${` in either built page.

`test/logic-ui.test.mjs` was **not touched** and passes unchanged.

## Exit commands — real output

```
$ node --test test/ui-logic.test.mjs
✔ logicView prefixes every id and the wish action (1.3085ms)
✔ dashboard page: the Logic tab embeds the prefixed view inline (no iframe) (0.3754ms)
✔ tab client: L4E runtime only — no token, no nonce, no literal dollar-brace (0.2072ms)
✔ tab CSS is scoped to #tab-logic (keyframes excepted) (0.8187ms)
✔ standalone page: every hook pinned by test/logic-ui.test.mjs survives the refactor (0.2737ms)
✔ built pages: no literal dollar-brace, nonce on every script, no external assets (0.2719ms)
ℹ tests 6
ℹ suites 0
ℹ pass 6
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 100.2946
EXIT=0
```

```
$ node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs \
      test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/ui-logic.test.mjs
✔ GET /logic serves the neon-bar page with the dashboard's page headers (135.751ms)
✔ GET /logic is navigable without a token but keeps the Host gate (2.6833ms)
✔ POST /api/logic-wish is behind the S1 token gate (1.6684ms)
✔ POST /api/logic-wish returns the frozen progression contract (18.0454ms)
✔ POST /api/logic-wish validates its body (5.1826ms)
✔ POST /api/logic-wish is single-flight (one wish at a time) (36.6025ms)
✔ standalone page: every hook pinned by test/logic-ui.test.mjs survives the refactor (0.2977ms)
ℹ tests 134
ℹ pass 134
ℹ fail 0
```

```
$ node scripts/check-doc-refs.mjs
all 200 line citations verified
exit=0
```

```
$ git diff --stat cea97b1..HEAD
 test/ui-logic.test.mjs | 120 ++++++++++++++++++++
 ui/logic-page.mjs      | 294 ++++++++++--------------------------------------
 ui/logic-view.mjs      | 296 +++++++++++++++++++++++++++++++++++++++++++++++++
 ui/tabs/logic.mjs      |  47 +++++---
 w-report-logic.md      | 174 ++++++++++++++++++++++++++++++
 5 files changed, 677 insertions(+), 254 deletions(-)
```

## Browser verification (grounded, beyond the tests)

`node serve.mjs` on a spare port with `L4E_STORE_DIR` pointed at a temp dir, then
driven headless (patchright/Chromium). Zero console errors, zero failed requests
on both pages.

Logic tab (`/#logic`) after typing a wish and clicking `wish`:

```json
"tab": { "guideSteps": 1, "guideText": "1 stub stepHUMAN", "barSegs": 1,
  "meta": "mock no progression on record — stub contract demo stub mock",
  "neonBtnColor": "rgb(70, 247, 178)", "wishFont": "system-ui, -apple-system, \"Seg",
  "fullScreenLink": true, "shellToast": true, "ownToastEl": false, "otherTabsHidden": 1 },
"tabAfterWish": { "status": "guide ready — 1 step",
  "meta": "fallback wish-mxoikfd7 stages: envision → route", "barClass": "live top",
  "barTop": "matrix(1, 0, 0, 1, 26, 104)", "toast": "guide ready — 1 step",
  "toastShown": "toast show ok", "stageFaded": "lv-stage", "tickableBoxes": 1 },
"tick": "clicked", "tabAfterTick": { "done": 1, "notes": [], "barLit": 1 }
```

So on the tab: the mock guide paints before any wish, the wish goes through the
shell's `data-act` delegation (the shell toast reads "guide ready — 1 step"),
the meta line shows the real stub progression (`fallback`, `stages: envision →
route`), the bar glides and parks, and the one actionable checkbox ticks a step
done with a real click. The standalone (`/logic`) reported all eight original ids present, monospace input font, neon button,
`body` background `rgb(5, 7, 11)`, and the same working wish flow
(`barTransform: matrix(1, 0, 0, 1, 26, 30)`).

Two visual defects found by looking at the screenshots and fixed:

1. The tab's bar-park override lost to the shared CSS (identical specificity,
   earlier in the cascade) — the bar parked at y=30 over the dashboard header.
   Tab overrides now come **after** `view.css()`; verified `matrix(1,0,0,1,26,104)`.
2. At y=104 the parked bar sat behind the sticky nav / on top of the `LOGIC`
   heading. Now `#tab-logic{padding-top:26px}` + park at `translate(26px,140px)`
   with `z-index:4` so it slides under the nav; measured
   `{ "top": 140, "left": 26, "navBottom": 123, "belowNav": true }` and confirmed
   on a screenshot (bar in the clear band between nav and heading, no overlap).

## Contract gaps / notes for the integrator

- **`ui/shell.mjs:138`** — `activate()` only calls `onShow` inside
  `if (L4E.state && t)`, and `renderActive()` skips `poll:false` tabs, so on a
  cold load of `#logic` (before the first `/api/state` lands) `onShow` never
  fires for a `poll:false` tab. Worked around inside my ownership: the tab client
  paints the mock guide at script time and `onShow` is the same idempotent
  `boot()`. Foundation may want to call `onShow` regardless of `L4E.state`.
- **`docs/e2e/core-internals.md:609`** cites `ui/logic-page.mjs:10` for
  `buildLogicPage`, and `scripts/check-doc-refs.mjs` enforces it positionally.
  Docs are read-only for me, so the refactor keeps the export on line 10 (the
  page-chrome `PAGE_CSS` const moved below the builder, with a comment saying
  why). Any later edit to that file has the same constraint.
- **Cascade rule for shared view modules**: a tab's own rules must be emitted
  *after* the shared scoped CSS — `#tab-logic #logic-bar.top` from the view and
  from the tab have the same specificity, so only source order decides.
- **Pre-existing, not mine**: running `node --test test/belt.test.mjs` dirties the
  repo store — `store/memory.jsonl` gains two `do-dispatch` entries and
  `store/ideas.json` is rewritten, from the tests at `test/belt.test.mjs:128`
  ("…without touching the store") and `:293`, whose `doWish` calls let
  `remember()` hit the default store instead of the `L4E_STORE_DIR` seam. I
  reverted both files before committing; `git diff --stat` below shows only my
  owned files.

## Not done

Nothing in the brief was skipped. Out of scope by ownership: the `onShow` gate in
`ui/shell.mjs` (reported above, not patched) and the store-dirtying
`belt.test.mjs` cases (reported, not patched).
