# W-overview — report (worker: overview)

Branch `fanout2/w-overview`, base `cea97b1`. Owned files touched:
`ui/tabs/overview.mjs`, `test/ui-overview.test.mjs`, this report. Nothing else.

## What was built

`ui/tabs/overview.mjs` — the Overview tab is now the wish-first landing page
(the diagram's "what do I want to do?" box).

1. **Wish hero** — boxed hero: `what do you want to do?` headline + sub-line +
   prompt-style input (16 px, `#ov-wish`) + `wish it` button. The act stays
   `ov-wish` and the POST payload is byte-equivalent to Phase 0
   (`L4E.post('/api/do', { wish: wish, dryRun: false })` plus the same
   `idea-build` / `manual` / fallback message rewriting and the same Enter-key
   handler). Placeholder rotates through 3 example wishes every 4.5 s, and skips
   the rotation while the input is focused or non-empty.
2. **Status strip** (`#ov-strip`) — six `.stat` cards, each a
   `<button data-act="ov-goto" data-go="<tab>">`: tools running/total →
   `#tools`, llm backends up/total → `#backends`, doctor ok/total → `#doctor`
   (red `.bad` when ok < total), backends pending → `#backends` (amber `.warn`
   when > 0), open ideas → `#ideas`, memory entries → `#memory`.
   The cards are **static markup**; `render(state)` only writes `textContent`
   into `#ov-stat-*` and toggles classes on `#ov-card-*`, so nothing from
   `/api/state` reaches `innerHTML` in this tab at all (pinned by a test).
3. **Quick actions row** — `scan LAN` (jump to `#backends`), `open /logic`
   (plain `href="/logic"` anchor), `wish a guide` (jump to `#logic`). No
   start-all/stop-all duplication — those stay in the shell header.
4. **Hints** — the Phase-0 wish hint-block text is kept verbatim; a second
   `.hint-block` under the strip explains what the cards mean and that red /
   amber are the two states worth acting on.
5. `badge()` returns `null` (Overview is the default tab).

`onAction` handles `ov-goto` locally (`L4E.go('#' + data-go)`, returns nothing —
local-only per contract §3) and `ov-wish` with the Promise-returning shape the
shell toasts/refreshes on.

## Exit criteria — real output

```
### CMD 1: node --test test/ui-overview.test.mjs
✔ overview page: wish hero, status strip, quick jumps, no literal dollar-brace (1.5963ms)
✔ overview strip: every stat card is a delegated button and every data-go is a real tab (0.5236ms)
✔ overview descriptor: badge stays null, CSS stays scoped, client stays ES5 house style (1.0811ms)
ℹ tests 3
ℹ suites 0
ℹ pass 3
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 141.3619

### CMD 2: node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/ui-overview.test.mjs
✔ overview descriptor: badge stays null, CSS stays scoped, client stays ES5 house style (0.2819ms)
✔ built pages: nonce on every script, no literal dollar-brace, no external assets (2.2861ms)
✔ tabbed page: 8 sections, nav links, badge slots, hints toggle, logic link (1.2145ms)
✔ serve: dashboard page headers + /api/state tools slice (isolated store) (325.7953ms)
ℹ tests 131
ℹ suites 0
ℹ pass 131
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 42691.7859

### CMD 3: node scripts/check-doc-refs.mjs
all 200 line citations verified
exit=0

### CMD 4: git diff --stat cea97b1..HEAD   (before the report commit)
 test/ui-overview.test.mjs |  77 +++++++++++++++++++++++++++++++++
 ui/tabs/overview.mjs      | 108 +++++++++++++++++++++++++++++++++++++---------
 2 files changed, 164 insertions(+), 21 deletions(-)
```

CMD 4 re-run after this report is committed shows exactly those two files plus
`w-report-overview.md`.

## Grounded verification beyond the tests

The string tests prove the page text; they do not prove the client runs. Two
extra checks, both against a throwaway `serve.mjs` on port 4977 with
`L4E_STORE_DIR` pointed at a temp dir (no belt CLI, no tool start/stop, port
freed afterwards):

1. **Stub-DOM run of the tab client** (extracted `client()` executed with a fake
   `document`/`L4E`): values compute, the two state classes land, badge is null,
   `ov-goto` calls `L4E.go('#doctor')` and returns undefined.

   ```
   tools     = 1/3
   backends  = 1/2
   doctor    = 2/3 classes:bad
   pending   = 1  classes:warn
   ideas     = 1
   memory    = 15+
   badge: null
   go -> #doctor
   goto act: undefined
   ```

2. **Real browser** (headless Chromium via the browser-automation skill) on the
   served page: `console errors/warnings (0)`, `requests failed (0)`; all six
   cards visible and filled (`0/8 tools running`, `0/2 llm backends up`,
   `8/8 doctor ok`, `0 backends pending`, `0 open ideas`, `0 memory entries`);
   quick jumps read `scan LAN -> backends`, `open /logic -> /logic`,
   `wish a guide -> logic`; the placeholder rotated
   (`what do you want to do? …` → `example: enhance this prompt — …`); clicking
   `#ov-card-doctor` set `location.hash = "#doctor"` and `#tab-doctor` became
   the only visible section; with hints on both `.hint-block`s render; clicking
   `wish it` with an empty input produced toast `describe the wish first`
   (`toast show bad`) — that branch returns before the POST, so it is the one
   wish path exercised without dispatching anything. Screenshot read back: hero,
   strip and quick-jump row lay out cleanly, no clipped or overlapping text.

   A real wish POST was deliberately **not** exercised — `doWish` can dispatch a
   builder build / start tools, which COMMON forbids a worker from doing.

## Contract gaps / findings (reported, not patched)

- **`/api/state` has no memory total.** `serve.mjs:136` ships
  `memory: memoryTail(15)`, so a "memory entries" count caps at 15. The card
  shows `15+` when the tail is full rather than pretending to be a total. A true
  count needs a field in `buildState` (foundation-owned).
- **Clickable cards must be `<button>`.** The shell's delegation is
  `ev.target.closest('button[data-act]')` (`ui/shell.mjs:188`), so a
  `<div data-act>` or `<a data-act>` card is silently inert. Worth a line in
  `docs/UI-CONTRACT.md` §3; my test pins the button-ness so a future edit cannot
  regress it.
- **`badge()` is client-side, so string tests cannot call it.** §3 lists `badge`
  under `L4E.registerTab`, not the server descriptor, so `tab.badge` does not
  exist server-side; the pin is a regex on the client source
  (`badge: function(){ return null; }`). Not a bug — a shape note for other
  workers writing per-tab tests.
- **Pre-existing test hygiene: the exit suite dirties the real store.**
  `test/belt.test.mjs:128` and `test/belt.test.mjs:284` call `doWish`
  in-process, and `lib/wish.mjs:23` appends a `do-dispatch` entry to
  `store/memory.jsonl` (the hub file, since the suite runs without
  `L4E_STORE_DIR`). After CMD 2 my worktree showed `M store/memory.jsonl`
  (+2 audit-chained lines) and a CRLF-only `M store/ideas.json`; I restored both
  with `git checkout --` so the branch diff stays mine. Foundation should set the
  seam in those tests; I did not touch them.

## Not done / choices

- Nothing in the brief was skipped. Two judgement calls: the memory card reads
  `15+` instead of a fake total (see above), and the pending card turns amber
  (not just doctor red) because an unapproved backend is the other state the
  operator has to act on — both are cosmetic and inside the token palette.
- No new colors, tokens, ids outside the `ov-` prefix, or CSS outside
  `#tab-overview …` / `.ov-…` (a test asserts the scoping).
