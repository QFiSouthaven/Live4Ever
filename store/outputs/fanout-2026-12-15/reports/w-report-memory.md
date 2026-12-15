# W-memory report — Memory tab feed + filters

Worker: **memory** · branch `fanout2/w-memory` · base `cea97b1`
Owned files touched: `ui/tabs/memory.mjs`, `test/ui-memory.test.mjs`, this report.
Nothing else was modified (no shell/page/styles/serve/lib edits, no belt CLI calls, no tool starts).

## What I built

`ui/tabs/memory.mjs` — the Memory tab upgraded per the brief:

1. **mem-add kept exactly**: same `#mem-note` input + `data-act="mem-add"` button, same
   Enter→click handler on `#tab-memory button[data-act="mem-add"]`, same empty-input
   toast, and the same duplicate-entry guard — `L4E.busy(el, L4E.post('/api/remember', …))`
   so the button stays disabled until the POST lands (held Enter / double-click cannot
   duplicate an entry). The act still returns the Promise so the shell toasts + refreshes.
2. **Filter chips** (`data-act="mem-filter"`, host `#mem-filters`): built client-side over
   the loaded feed only — `all` plus one chip per distinct `e.by` actor seen in the feed
   (entries with no `by` group under `belt`, matching the old render fallback), sorted
   case-insensitively. Clicking a chip is a **local-only act** (returns nothing → no
   round-trip, no toast): it sets `FILTER` and re-renders from `state`. Because `render()`
   rebuilds the chips and re-applies `FILTER` on every call, the filter survives every
   5 s poll; if the selected actor ages out of the last-15 the filter falls back to `all`.
   Active chip gets `.mem-chip.on`.
3. **Count line** `#mem-count`: `showing N of M` (M = entries in the loaded feed, ≤15),
   with ` by <actor>` appended while filtered. Feed stays **newest-first**
   (`.slice().reverse()`, as before).
4. **Kind pill**: `e.kind` renders as a second pill (`<span class="pill mem-kind">`) only
   when present. Field check against the payload: `serve.mjs:136` sends `memory: memoryTail(15)`
   and `lib/memory.mjs:27-35` writes `{ at, by, actor, text, prev }` plus optional `tool`
   and `kind` — so I render only fields that exist (defensive `esc()` on everything, and
   `actorOf()` tolerates a missing/empty `by`). Unparseable lines (`memoryTail` falls back
   to `{ text: line }`) still render as text with the `belt` tag.
5. **Hint block**: `<div class="hint-block">belt remember mirrors to the P0 hub when E: is
   present; never hand-edit store/memory.jsonl (SHA-256 chain)</div>` under the note row
   (hidden unless hints are on, per the shell's hints layer).

CSS is scoped to `#tab-memory` (`.mem-filters`, `.mem-chip`, `.mem-count`, `.mem-kind`) and
reuses the base `chips`/`chip`/`pill`/`tag`/`log`/`empty`/`meta` classes and design tokens —
no hardcoded colors. Client JS is ES5 house style: `var`/`function`/string concat, no
backticks, no `${`.

`test/ui-memory.test.mjs` — 5 buildPage string tests: mem-add act (+ `/api/remember` +
the `L4E.busy` guard), filter act `mem-filter` + `#mem-filters` + `data-actor`, count-line
id `#mem-count`, kind pill / newest-first / hint-block text, and the foundation rules
(no literal `"${"`, no external assets, only `mem-add`/`mem-filter` acts, every CSS
selector scoped to `#tab-memory`).

## Grounded verification

### Exit command 1 — own test

```
$ node --test test/ui-memory.test.mjs
✔ memory tab: remember box + mem-add act (0.8945ms)
✔ memory tab: filter chips use the mem-filter act (0.1534ms)
✔ memory tab: count line has its own id (0.5099ms)
✔ memory tab: kind pill, newest-first feed, SHA-256 hint block (0.1253ms)
✔ memory tab: no literal dollar-brace, no external assets, prefixed acts only (0.5875ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 77.1689
```

### Exit command 2 — full suite

```
$ node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/ui-memory.test.mjs
✔ memory tab: count line has its own id (0.6572ms)
✔ memory tab: kind pill, newest-first feed, SHA-256 hint block (0.186ms)
✔ memory tab: no literal dollar-brace, no external assets, prefixed acts only (0.8667ms)
✔ built pages: nonce on every script, no literal dollar-brace, no external assets (1.0467ms)
✔ tabbed page: 8 sections, nav links, badge slots, hints toggle, logic link (0.7675ms)
✔ serve: dashboard page headers + /api/state tools slice (isolated store) (171.128ms)
ℹ tests 133
ℹ suites 0
ℹ pass 133
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ duration_ms 27497.7426
```

### Exit command 3 — doc refs

```
$ node scripts/check-doc-refs.mjs
all 200 line citations verified
```

### Extra: behaviour check against a DOM stub (not committed)

The tab's client script was executed with a stubbed `document`/`L4E` and a 3-entry feed
(`cli`+kind, `mcp` no kind, `cli`+kind, XSS attempt in the text) — real output:

```
CHIPS: <button class="chip mem-chip on" data-act="mem-filter" data-actor="all">all</button><button class="chip mem-chip" data-act="mem-filter" data-actor="cli">cli</button><button class="chip mem-chip" data-act="mem-filter" data-actor="mcp">mcp</button>
COUNT: showing 3 of 3
FEED: <ul class="log"><li><span class="meta">4:02:00 AM</span> <span class="tag">cli</span> <span class="pill mem-kind">gotcha</span> third</li><li><span class="meta">4:01:00 AM</span> <span class="tag">mcp</span> second &lt;script&gt;</li><li><span class="meta">4:00:00 AM</span> <span class="tag">cli</span> <span class="pill mem-kind">learning</span> first</li></ul>

FILTERED COUNT: showing 1 of 3 by mcp
FILTERED FEED: <ul class="log"><li><span class="meta">4:01:00 AM</span> <span class="tag">mcp</span> second &lt;script&gt;</li></ul>
CHIPS AFTER: mcp chip marked .on

AGED-OUT COUNT: showing 1 of 1 | <ul class="log"><li><span class="meta">x</span> <span class="tag">cli</span> only cli</li></ul>

EMPTY: <div class="empty">memory log is empty</div> | showing 0 of 0

UNKNOWN ACT: undefined
MEM-ADD RETURNS PROMISE: true
INPUT CLEARED: ""
```

That confirms: chips from distinct actors, `.on` marking, filter + count, kind pill only
when present, newest-first, `<script>` escaped, empty state, actor-aging-out fallback,
unknown acts return undefined (local-only), mem-add returns a Promise and clears the input.
The scratch file was deleted before committing (it is not an owned file).

### Exit command 4 — diff scope

```
$ git diff --stat cea97b1..HEAD
 test/ui-memory.test.mjs |  56 +++++++++++++++++
 ui/tabs/memory.mjs      |  61 +++++++++++++++---
 w-report-memory.md      | 161 ++++++++++++++++++++++++++++++++++++++++++++++++
 3 files changed, 270 insertions(+), 8 deletions(-)
```

## Contract notes / gaps (reported, not patched)

- No shell/page/styles bug found. Everything the tab needed existed: `chips`/`chip` base
  classes (`ui/styles.mjs:54-56`), `hint-block` (`ui/styles.mjs:44-46`), and the
  local-only-act path in the shell (`ui/shell.mjs:196-200` — a non-Promise return from
  `onAction` is a no-op, which is exactly what a client-side filter needs).
- Minor UX consequence of the frozen poll loop (`ui/shell.mjs:205` + `renderActive()`):
  `render()` runs every 5 s for the active tab, so the chip row is rebuilt each poll and a
  keyboard-focused chip loses focus. Unavoidable without shell support for partial renders;
  the filter state itself is preserved.
- **Test-isolation gap (pre-existing, not mine to fix)**: `test/belt.test.mjs:128-141`
  ("doWish dry-run routes an app wish without touching the store") calls `lib.doWish()`
  in-process with no `L4E_STORE_DIR` seam, and `doWish` remembers its dispatch — so running
  the exit-criteria suite appended two `kind:"do-dispatch"` entries to this worktree's
  `store/memory.jsonl` (visible as ` M store/memory.jsonl`, left uncommitted on purpose).
  The test guards ideas but not the memory log; the belt's own `L4E_STORE_DIR` seam would
  isolate it.
- Payload note for whoever owns `serve.mjs`: `memoryTail(15)` returns the raw JSONL
  entries, so each entry's `prev` (the previous line's SHA-256) ships to the browser in
  `/api/state`. Harmless on loopback behind the token gate and nothing renders it, but a
  field-whitelist in the state slice would be tidier. Left alone — out of my ownership.
- `e.tool` is also present on tagged entries (`lib/memory.mjs:33`). The brief asked for
  `e.kind` as the second pill only, so that is what I rendered; a `tool` pill / tool filter
  is a one-line follow-up if wanted.

## Not done

Nothing from the brief was skipped. The only judgement call is the one above (kind pill
only, no tool pill), made to stay inside the brief's scope.
