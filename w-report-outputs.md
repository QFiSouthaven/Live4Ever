# W-outputs — report

Worker: **outputs** · branch `fanout2/w-outputs` · base `cea97b1`
Owned files touched: `ui/tabs/outputs.mjs`, `test/ui-outputs.test.mjs`, this report.

## What I built

`ui/tabs/outputs.mjs` — the Outputs tab upgraded from the bare `<ul class="files">`
name dump to the briefed list, still rendering **only** what `state.outputs`
actually carries (a plain `readdirSync(store/outputs)` name array — no invented
fields):

1. **Empty state kept** — `nothing saved yet — belt output save <name> [file]`
   (`.empty`, the baseline wording plus the `[file]` argument).
2. **Rows** — `<li class="out-row">` with the file name in a monospace
   `<code class="out-name">` (system mono stack only, CSP-safe) and a
   `copy name` button (`data-act="out-copy"`, `data-name="<name>"`, both
   `esc()`d). `onAction("out-copy")` copies via `navigator.clipboard.writeText`
   and **every** path ends in a toast:
   - no `navigator.clipboard` / no `writeText` → `clipboard unavailable — copy the name by hand`
   - `writeText` **throws** (wrapped in `try/catch`) → `clipboard refused the write — copy the name by hand`
   - `writeText` **rejects** (permissions / non-secure context) → `clipboard blocked — copy the name by hand`
   - success → `copied <name>` (ok toast)
   The button is pinned with `L4E.busy(el, …)` until the write settles. Per
   UI-CONTRACT §3 ("return nothing for local-only acts") the act returns nothing
   and toasts in-tab, so a copy does not trigger a pointless `/api/state` refresh.
3. **Count line** — `<div id="out-count" class="out-count" aria-live="polite">`,
   rendered as `N saved` on every `render(state)` (also in the empty state: `0 saved`).
4. **Hint block** — `.hint-block`: `belt output save <name> [file] writes here;
   belt output list shows the same` (hidden unless the hints layer is on, per §6).

CSS is scoped to `#tab-outputs …` only (4 selectors, tokens consumed via
`var(--muted)`/`var(--text)`, nothing redefined). Client JS is ES5 house style —
`var`/`function`/string concat, no backticks, no `${`.

Two judgement calls, both noted for the merge owner:
- `list.sort()` client-side: `listOutputs()` is a bare `readdirSync`
  (`lib/memory.mjs:114`) and readdir order is not contractual, so the list would
  otherwise be free to reshuffle between polls. Sorting names invents no field.
- Directories inside `store/outputs/` (e.g. `idea-mxhjmlbz/`) render as plain
  names with a copy button, same as files — the state slice cannot tell them apart.

## Exit commands — real output

### 1. `node --test test/ui-outputs.test.mjs`

```
✔ outputs tab: out-copy act present, count id present, no literal dollar-brace (0.5152ms)
✔ outputs tab: descriptor shape matches the frozen contract (0.2652ms)
✔ outputs tab: empty state kept, hint block names both belt commands (0.1114ms)
✔ outputs tab: clipboard is guarded and every path toasts (0.0736ms)
✔ outputs tab: no external assets, every script nonce'd (0.153ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 76.284
```

### 2. `node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/ui-outputs.test.mjs`

```
✔ outputs tab: out-copy act present, count id present, no literal dollar-brace (0.8317ms)
✔ outputs tab: descriptor shape matches the frozen contract (0.4126ms)
✔ outputs tab: empty state kept, hint block names both belt commands (0.6073ms)
✔ outputs tab: clipboard is guarded and every path toasts (0.1436ms)
✔ outputs tab: no external assets, every script nonce'd (0.2356ms)
✔ built pages: nonce on every script, no literal dollar-brace, no external assets (1.6698ms)
✔ tabbed page: 8 sections, nav links, badge slots, hints toggle, logic link (0.9214ms)
✔ serve: dashboard page headers + /api/state tools slice (isolated store) (164.1098ms)
ℹ tests 133
ℹ suites 0
ℹ pass 133
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 27271.5472
```

(Re-run at the final commit: same 5/5 and 133/133 — the pastes are verbatim from
real runs in this worktree, durations being the only thing that moves between
runs. That re-run appended the two `do-dispatch` lines to `store/memory.jsonl`
again, exactly as finding 4 below describes; reverted before staging.)

### 3. `node scripts/check-doc-refs.mjs`

```
all 200 line citations verified
```

### 4. `git diff --stat cea97b1..HEAD`

```
 test/ui-outputs.test.mjs |  68 ++++++++++++++++++++
 ui/tabs/outputs.mjs      |  67 +++++++++++++++++---
 w-report-outputs.md      | 160 +++++++++++++++++++++++++++++++++++++++++++++++
 3 files changed, 287 insertions(+), 8 deletions(-)
```

(owned files + this report only; measured after the final amend)

## Extra verification beyond the string tests

The client script was executed against a stub `document`/`window`/`L4E`
(throwaway script outside the worktree — nothing added to the repo) to check
behavior the string tests can only imply:

```
registered: outputs
empty count: "0 saved"
empty html : <div class="empty">nothing saved yet — belt output save &lt;name&gt; [file]</div>
count: "2 saved"
html : <ul class="files"><li class="out-row"><code class="out-name">a&lt;b&gt;.md</code><button class="btn small" data-act="out-copy" data-name="a&lt;b&gt;.md" title="copy this file name to the clipboard">copy name</button></li><li class="out-row"><code class="out-name">zzz.md</code><button class="btn small" data-act="out-copy" data-name="zzz.md" title="copy this file name to the clipboard">copy name</button></li></ul>
sync toasts: [
  'BAD clipboard unavailable — copy the name by hand',
  'BAD nothing to copy'
]
reject toast: BAD clipboard blocked — copy the name by hand | button re-enabled: true
throw toast: BAD clipboard refused the write — copy the name by hand
success toast: OK  copied a.md | button re-enabled: true
```

That confirms: escaping in both the text node and the `data-name` attribute,
sort order, the count in both states, all four clipboard outcomes, the button
re-enabling on both settle paths, and that a foreign `data-act` is ignored.

## Contract notes / gaps

1. **Act prefix** — `docs/UI-CONTRACT.md:60` says tab acts "must be prefixed with
   the tab id", which for this tab would read `outputs-`; my brief mandates
   `out-copy`. I followed the brief. `out-` is still a prefix of the tab id and
   collision-free, and the codebase already shortens elsewhere
   (`mem-add` in `ui/tabs/memory.mjs:18` for tab id `memory`), so this is a
   doc/implementation drift rather than a new violation. `test/ui.test.mjs:52`
   pins act names for the other tabs but not for outputs, so nothing broke.
2. **No badge** — the descriptor supports `badge(state)`; the brief did not ask
   for one and the other tabs use badges for actionable counts (running tools,
   pending backends), so the nav badge for `#outputs` stays empty. Easy follow-up
   if the merge owner wants `N` in the nav.
3. **No foundation UI bugs found.** `ui/shell.mjs`, `ui/page.mjs`, `ui/styles.mjs`,
   `serve.mjs` were read-only here and are untouched.
4. **Test-hygiene gap found while running the mandated suite** (not mine to fix):
   `test/belt.test.mjs:128` ("doWish dry-run routes an app wish **without touching
   the store**") and `test/belt.test.mjs:284` call `lib.doWish()` against the real
   store, and `lib/wish.mjs:22` `remember()`s every dispatch — dry-run included —
   as a `do-dispatch` audit entry. So the exit-criteria run appended two lines to
   `store/memory.jsonl` in this worktree despite the test name. I reverted them
   (`git checkout -- store/memory.jsonl store/ideas.json`) so nothing but my three
   owned files is staged; the suite needs an `L4E_STORE_DIR` seam in those two
   tests to stop writing audit entries as a side effect.

## Not done

- Nothing from the brief was skipped. No `serve.mjs` change was needed —
  `state.outputs` already ships the name list (`serve.mjs:137`).
- No belt CLI/tool/MCP usage, per COMMON rules; work is file-local to this worktree.
