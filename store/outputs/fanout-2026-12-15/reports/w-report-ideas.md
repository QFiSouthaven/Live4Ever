# W-ideas report — Ideas tab: status filter chips + linked-actions count

Worker: `ideas` · branch `fanout2/w-ideas` · commit `ce34d29`
Owned files touched: `ui/tabs/ideas.mjs`, `test/ui-ideas.test.mjs` (+ this report).
Nothing else was edited — `ui/shell.mjs`, `ui/page.mjs`, `ui/styles.mjs`, `serve.mjs`,
`lib/`, other tabs/tests/docs are untouched (diff stat below).

## What I built

**`ui/tabs/ideas.mjs`**

1. **Status filter chips** (`all / new / building / built`) rendered into a new static
   `#ideas-filters` row that lives in `markup()` (outside the re-rendered `#ideas`
   host). The pick is a **module var** `var FILTER = 'all'` — never localStorage — and
   `render()` calls `renderFilters()` + re-applies the filter on **every** render, so
   the 5 s poll cannot reset it. Chips are `button.chip[data-act="ideas-filter"][data-filter=…]`
   with `aria-pressed` and a live per-status count (`<span class="n">`).
   `onAction("ideas-filter", …)` sets the var, re-renders and **returns nothing**
   (local-only act → no toast, no refresh, no request).
   Chips filter on the *effective* status (`statusOf()`), i.e. the same value the pill
   shows: a live build marker on a `status:"new"` idea files that row under
   **building**, not new. `noted` groups under **new** (it is a pre-build status; a
   chip of its own was not in the brief, and matching it literally would make those
   rows invisible under every chip).
2. **Linked-actions indicator**: `linked actions: N` under the title
   (`span.ideas-links`, tools listed in the `title` tooltip), shown only when
   `linkedActions.length`. Columns are unchanged (Title / Status / Complexity / ETA / actions).
3. **buildProgress untouched** — same 45-min stale window, same comments, same
   `⏳` phase text; a live row still renders no buttons at all (the "disabled" state
   the brief says to keep), and a stale `building` row still gets `retry build`.
   `badge` (open = not built) and the empty-state CLI hint are byte-identical.
4. Scoped CSS only (`#tab-ideas …`), tokens only, no new colors hardcoded.

**`test/ui-ideas.test.mjs`** (new, 12 tests) — buildPage string pins (acts
`ideas-build`/`ideas-built`/`ideas-filter`, the four chip keys, the 45-min comment +
`45 * 60 * 1000`, the CLI empty-state hint, `linked actions:`, no literal `"${"`, no
backticks, no `localStorage.getItem/setItem`, CSS scoping) **plus** a stub-DOM/L4E
harness that runs the tab's real client through `new Function`, so the filter,
live/stale build rows, escaping, empty states and the POST payloads are executed,
not grepped.

## Exit commands — real output

### 1. `node --test test/ui-ideas.test.mjs`

```
✔ built page: no literal dollar-brace, no backticks in the ideas client (1.1001ms)
✔ ideas acts: build / built / filter chips present in the built page (0.2676ms)
✔ buildProgress: the 45-min stale-build guard and its comment survived (0.1505ms)
✔ ideas semantics kept verbatim: empty state, phases, retry, mark built (0.2326ms)
✔ ideas CSS is scoped to #tab-ideas / .ideas- (1.02ms)
✔ render: chips with counts, all chip shows every row (12.3902ms)
✔ filter chips are client-side, remembered across re-renders (0.9904ms)
✔ building chip: live marker on a status-new idea, buttons stay off that row (0.2414ms)
✔ linked-actions indicator + escaping in the row (0.3806ms)
✔ empty states: CLI hint with no ideas, show-all when the filter empties out (0.3465ms)
✔ acts: build / mark built POST the documented payloads (0.3262ms)
✔ badge counts open (not built) ideas (0.1477ms)
ℹ tests 12
ℹ suites 0
ℹ pass 12
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 166.3186
```

### 2. `node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/ui-ideas.test.mjs`

```
✔ ideas semantics kept verbatim: empty state, phases, retry, mark built (0.1465ms)
✔ ideas CSS is scoped to #tab-ideas / .ideas- (0.4996ms)
✔ render: chips with counts, all chip shows every row (6.4089ms)
✔ filter chips are client-side, remembered across re-renders (0.499ms)
✔ building chip: live marker on a status-new idea, buttons stay off that row (0.1398ms)
✔ linked-actions indicator + escaping in the row (0.1915ms)
✔ empty states: CLI hint with no ideas, show-all when the filter empties out (0.1887ms)
✔ acts: build / mark built POST the documented payloads (0.1803ms)
✔ badge counts open (not built) ideas (0.0811ms)
✔ built pages: nonce on every script, no literal dollar-brace, no external assets (1.746ms)
✔ tabbed page: 8 sections, nav links, badge slots, hints toggle, logic link (1.1508ms)
✔ serve: dashboard page headers + /api/state tools slice (isolated store) (178.4947ms)
ℹ tests 140
ℹ suites 0
ℹ pass 140
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 29285.3602
```

### 3. `node scripts/check-doc-refs.mjs`

```
all 200 line citations verified
exit=0
```

### 4. `git diff --stat cea97b1..HEAD` (code commit `ce34d29`, before this report was added)

```
 test/ui-ideas.test.mjs | 200 +++++++++++++++++++++++++++++++++++++++++++++++++
 ui/tabs/ideas.mjs      |  85 +++++++++++++++++++--
 2 files changed, 277 insertions(+), 8 deletions(-)
```

### Extra (not required): live `serve.mjs` on an isolated store

Ran a throwaway script outside the repo (`L4E_STORE_DIR` = temp dir, temp port, real
`serve.mjs`, 4 fixture ideas) to confirm the payload assumption behind the new
indicator — the brief's claim that the state slice carries `linkedActions`:

```
=== /api/state ideas slice ===
[ … "id": "idea-a", … "linkedActions": [ { "tool": "prompt-enhancer", "action": "POST /enhance", … } ] …
  "id": "idea-b", "build": { "phase": "generating", "startedAt": … } …
  "id": "idea-c", "build": { "phase": "verifying", "startedAt": <1 h ago> } … ]
=== page checks ===
ok   id="ideas-filters"
ok   data-act="ideas-filter"
ok   data-act="ideas-build"
ok   data-act="ideas-built"
ok   linked actions:
ok   45 min
page has literal dollar-brace: false
secret path leaked into state: false
```

(`build.response`/`savedTo` stayed stripped, as `serve.mjs:127-135` intends.)

## Contract notes / gaps (reported, not patched)

- **No gap found in the frozen contract** for what this tab needed: `ideas-filter`
  follows the prefix rule (`docs/UI-CONTRACT.md:59`), the local-only act path is
  exactly the documented "Return nothing for local-only acts"
  (`docs/UI-CONTRACT.md:57`), and `markup()` is static so a re-render cannot wipe
  the chip row.
- **Minor UX limitation, foundation-level:** the shell re-renders the active tab on
  every 5 s state arrival (`ui/shell.mjs:139`, `ui/shell.mjs:112`), and my
  `renderFilters()` rebuilds the chip row's `innerHTML` to keep the counts honest.
  A chip that currently has keyboard focus therefore loses it when the poll lands
  (the *selection* survives — it is a module var — only focus resets). Fixing that
  needs shell support (preserve focus across `render()`), so I left it; a tab cannot
  solve it without dropping live counts.
- `test/ui.test.mjs:52` pins the list of prefixed acts and does not include
  `ideas-filter`; that file is foundation-owned, so the new act is pinned in
  `test/ui-ideas.test.mjs` instead. Worth adding upstream if the foundation wants a
  single act registry.
- `noted` is a real idea status (`ui/tabs/ideas.mjs` build-button branch, and
  `lib/ideas.mjs`) but has no chip of its own in the brief's chip set; it is grouped
  under **new** (documented in the client comment and pinned by a test).
- **Pre-existing test-hygiene bug (not mine, not patched): the mandated suite writes
  to the real store.** Running exit-criterion #2 in this worktree left
  `store/memory.jsonl` modified — two `do-dispatch` entries appended at 09:13:25/26.
  Cause: `test/belt.test.mjs:137` and `test/belt.test.mjs:293` call `lib.doWish(...)`
  **in-process** (module-scope `lib` import, no `L4E_STORE_DIR` seam), and `doWish`
  `remember()`s the dispatch — contradicting the file's own header claim at
  `test/belt.test.mjs:24-25` ("the real store/ is never touched") and the test name
  at `test/belt.test.mjs:128` ("…without touching the store"). Every worker that runs
  criterion #2 will get the same two lines. I reverted them (`git checkout --
  store/memory.jsonl`) so the merge stays clean; the fix belongs to whoever owns
  `test/belt.test.mjs` (wrap both calls in the `inStore` seam). `store/ideas.json`
  also flips to "modified" with an empty content diff (EOL normalization by the
  same tests) — left as-is.

## Not done / deviations

- Nothing from the brief was skipped. Two deliberate judgment calls, both tested:
  (a) chips filter on the *effective* status so a live build on a `new` idea lands
  under **building**; (b) `noted` counts as **new**.
- Filtered-empty is a distinct message (`no <filter> ideas — [show all]`) rather than
  reusing the CLI hint; the CLI hint itself is unchanged and still shown when there
  are no ideas at all (pinned by a test).
- No browser/pixel render was taken (no headless browser run in this worktree);
  verification is the string pins, the stub-DOM execution of the real client, and
  the live `serve.mjs` payload check above.
- No belt CLI/store-touching commands were run, no tools started, no MCP tools used,
  nothing pushed.
