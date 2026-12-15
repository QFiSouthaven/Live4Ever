# W4 — neon-bar UI slice (Logic layer face)

Built in `fanout/w4-ui` against the code at HEAD `d5c9a07` (scaffold commit),
coded against the FROZEN contract stubs as they sit in this worktree
(`lib/logic/progression.mjs`, `lib/logic/graph.mjs` — untouched). Owned files
only: `serve.mjs`, `test/logic-ui.test.mjs`, `docs/e2e/dashboard-and-data.md`,
plus this report. `lib/`, `belt.mjs`, `mcp/`, `test/belt.test.mjs` untouched;
no push, no branch switch, no store files committed.

## What landed

| Item | Where | Status |
|---|---|---|
| `GET /logic` neon-bar page | `LOGIC_PAGE` (serve.mjs:745), dispatch serve.mjs:351-353, shared headers `HTML_HEADERS` serve.mjs:319 | **done** |
| `POST /api/logic-wish` | `POST_ROUTES` serve.mjs:130, case serve.mjs:290-308 | **done** |
| Single-flight guard | `logicWishInflight` serve.mjs:129, 296, 306 | **done** |
| Contract pass-through | `runWishProgression` serve.mjs:302 (imported via the `lib.mjs` façade, serve.mjs:31) | **done** |
| `test/logic-ui.test.mjs` | banner replaced by 6 tests | **done** |
| `docs/e2e/dashboard-and-data.md` | page bullet, allowlist (nine→ten), endpoint row, two new sections, curl rows | **done** |

Page behaviour implemented per the brief's visual spec: search bar → screen turns
black → neon bar rises from the bottom and glides to the top-left → bar grows
requirement segments while the wish is researched → guide renders as a checklist,
bar stays top-left as the rail (one segment per step, lit = done/current).
Steps unlock in order **in the client**: only the first step that is neither
`done` nor invalidated gets a checkbox, later `pending` steps render without one
plus a `locked — finish step N first` note; `status: null` renders struck-through
with `invalidated by replan`; no progression on record renders the built-in mock
(field-for-field the stub contract, badged `mock`). Dark bg, one neon accent
(`#46f7b2`), monospace, zero frameworks, zero external assets, inline template
following the existing `PAGE` pattern (nonce-carrying `<script nonce="${CSP_NONCE}">`
and the embedded `x-belt-token`, same as serve.mjs's main page).

## Verification (all run in this worktree)

- `node --test --test-concurrency=1 test/belt.test.mjs test/logic-ui.test.mjs` →
  **96/96 pass** (90 pre-existing belt tests + 6 new), 28.7 s.
- `node scripts/check-doc-refs.mjs` → **all 163 line citations verified**
  (was 157 before the new doc citations).
- `node --check serve.mjs` clean.
- **Live browser QA** (headless Chromium via the browser-automation skill) against
  a real `serve.mjs` on a temp port + `L4E_STORE_DIR`: **0 console errors, 0 failed
  requests**. Observed states, measured from the page:
  - initial: mock guide rendered (1 step), rail at top-left, 1 segment;
  - researching: `body.researching`, background `rgb(0,0,0)`, `#stage` opacity 0,
    bar transform mid-glide `matrix(1,0,0,1,110.8,120.8)`, segments growing (2);
  - after the stub reply: `guide ready — 1 step`, meta `stub stub-1`, bar back at
    `matrix(1,0,0,1,26,30)`;
  - ticking the only step → `li.done`, checkbox returns disabled (forward-only);
  - a 4-step plan injected via a route stub (`done` / `null` / `pending` /
    `pending`) rendered exactly the contract semantics: step 1 checked+disabled,
    step 2 struck-through `invalidated by replan` with no checkbox, step 3 the
    only live checkbox, step 4 `locked — finish step 3 first` with none; after
    ticking step 3, step 4 unlocked and the rail lit 3 of 4 segments.
  Screenshots were read (initial / researching / checklist / multi-step) — no
  clipped or overlapping text, no blank regions.
- HTTP matrix checked against a live server: `GET /logic` 200 + `no-store` +
  `X-Frame-Options: DENY` + nonce CSP + token embedded; foreign `Host` → 403;
  `POST /api/logic-wish` no token → 401, wrong token → 401, foreign `Origin` →
  403, missing/blank/non-string wish → 400, non-`application/json` → 415, invalid
  JSON → 400, `GET` on the POST route → 405, unknown route → 404.

## Decisions (and why)

- **`200` even when `ok:false`.** `/api/logic-wish` returns the contract body
  verbatim at 200, mirroring `/api/do`'s existing convention — the request
  succeeded, the progression's verdict is in the body. Documented.
- **Own guard, not the `/api/do` one.** A `/api/do` and a progression are
  different work and must not block each other; two progressions would
  interleave writes to one step graph. Same `finally`-clear idiom.
- **Step ticking is client-side only.** The frozen contract exposes no
  step-status route and the brief scoped me to two endpoints, so the UI enforces
  ordering locally and forward-only. `lib/logic/graph.mjs:setStepStatus` is the
  obvious landing spot for a follow-up `POST /api/logic-step` — deliberately not
  invented here.
- **No streaming.** The API answers in one shot, so the bar's segment growth is
  cosmetic pacing on a timer (min 1.5 s floor so an instant stub reply doesn't
  flash). Commented at the constant. A W3 streaming/SSE contract could replace it.
- **`transcript` passes through untrimmed** (the page renders only `stage` names).
  Flagged as a residual below rather than silently truncating contract data.
- **Line-count-neutral edits to the pre-existing parts of `serve.mjs`.** My first
  pass shifted every later line by +2…+30, which broke 4 citations in
  `docs/e2e/core-internals.md` — **W3's owned file**. Rather than edit a file I do
  not own, the additions were made line-count-neutral above line 290 (merged
  docblock/import/guard lines) and the new `case` was appended after
  `/api/remember`, so every citation `core-internals.md` makes below the switch
  (`serve.mjs:49`, `129/269/280`, `286`, `POST_ROUTES:130`) still resolves and
  `check-doc-refs` passes with that file pristine.

## Residuals / hand-offs

1. **`docs/e2e/core-internals.md` (W3 owns it) has 9 now-stale `serve.mjs` line
   citations** caused by my +19/+26 insertions below the switch. `check-doc-refs`
   does **not** flag them (those doc lines carry no backticked symbol next to the
   citation), so the gate is green — but they should be bumped when W3's branch
   merges: `311-319`→340-348, `314-315`→343-344, `316-317`→345-346, `326`→323,
   `336-343`→360-367, `488`→514, `517`→543, `624`→650, `627`→653.
2. **The 409 single-flight branch is not deterministically reachable while the
   stub resolves synchronously** — the guard window is one microtask, and HTTP
   pipelining does not overlap it either (verified: two pipelined requests on one
   socket both return 200). `test/logic-ui.test.mjs` therefore pins the guard's
   actual guarantee, as the brief allows: every concurrent wish is 200-or-409, any
   409 carries `one wish at a time`, at least one 200 lands, and the guard
   releases afterwards. When W3's real loop makes `runWishProgression` actually
   slow, the same test will start seeing real 409s with no edit.
3. **`transcript` size.** A real progression's prompts/responses go on the wire
   untrimmed (unlike `/api/state`, which strips multi-MB build payloads). If W3's
   transcript gets large, cap it at the route or add a `?slim=1`.
4. **Dashboard header now links to `/logic`** (one `<a class="btn small">` in
   `PAGE`, plus `text-decoration:none;display:inline-block` on `.btn` so the
   anchor matches the buttons). Trivial merge-conflict candidate if anyone else
   touched that header line.
5. **`store/memory.jsonl` / `store/ideas.json`** were dirtied by the belt test run
   (two `do-dispatch` selftest lines) and restored with `git checkout` before the
   commit — not committed, per the brief.
