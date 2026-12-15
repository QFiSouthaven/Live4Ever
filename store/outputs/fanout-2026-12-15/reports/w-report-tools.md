# W-tools report — rich tool cards + hints

Worker: **tools** · branch `fanout2/w-tools` · commit `fce77fd`
Owned files touched: `ui/tabs/tools.mjs`, `test/ui-tools.test.mjs`, this report.
Nothing else was edited — `ui/shell.mjs`, `ui/page.mjs`, `ui/styles.mjs`, `serve.mjs`,
`lib/`, other tabs and other tests are untouched (`git diff --stat` below).

## What was built

### `ui/tabs/tools.mjs`

Card keeps the existing skeleton (dot / name / status pill / meta line / summary /
detail / actions) and adds the three brief items:

1. **Tag pills** — `tagRow()` renders `t.tags` as `<span class="pill tools-tag">`
   in a `.tools-tags` flex row directly under the meta line. Empty/whitespace-only
   entries are dropped; no row at all when a manifest has no tags.
2. **`.hint-block`** — `hintBlock()` emits the operator-facing layer, boxed by the
   foundation's `.hint-block` (styles.mjs:44-46 → `display:none` until
   `body.hints-on`, so it costs nothing on the normal view): capabilities as `<ul
   class="tools-caps"><li>` bullets, the `notes` line as `.tools-notes`, and the
   health URL as `<div class="meta tools-health">health <span class="muted">…`.
   The block is omitted entirely when a tool has none of the three (no empty box).
   **Health is plain muted text — never an `<a href>`** (CSP `default-src 'none'`
   forbids navigating out; the test greps the client source for `href=` and for any
   literal `http://`).
3. **Optimistic start/stop** — `onAction` still returns `L4E.busy(el, L4E.post(...))`
   and additionally swaps `el.textContent` to `starting…` / `stopping…` for the
   duration, restoring the original label on **both** the resolve and the reject
   path (the reject branch re-throws so the shell still toasts `e.message`).
4. **Sort** — `sortCards()` copies the array (`slice()`, so `L4E.state` is never
   mutated for the other tabs) and orders running-first, then `id` via
   `localeCompare`.
5. **Badge** — unchanged: running count, `null` at zero.

Every dynamic string goes through the tab's `esc()` before `innerHTML`. Client
source is ES5 house style — no backticks, no `${`. New CSS is scoped: every rule
in `css()` is anchored on `#tab-tools` (pinned by a test that splits the sheet and
asserts each selector). No new DOM ids were added; the new hooks are classes
(`.tools-tags`, `.tools-tag`, `.tools-caps`, `.tools-notes`, `.tools-health`).

### `test/ui-tools.test.mjs` (new, 5 tests)

| test | pins |
|---|---|
| built page | `data-act="tools-start"`, `hint-block`, the four hints fields present in the built page, no literal `${`, `#tab-tools`/`#nbadge-tools`, every tools CSS rule section-scoped |
| client source | no backtick, no `${`, no `href=`, no literal external URL, `L4E.busy(` still the primitive, both label swaps present |
| render() executed headlessly | the client is actually evaluated (`new Function("L4E","document", tab.client())`) against a stub `L4E`/`document`: running-before-stopped order, tag pill markup, `<li>` capability bullets, escaped notes (`gotcha &amp; caution`), health present **and** no `<a>` in the output, manifest `<b>` never raw, no empty hint-block, badge = running count / null at zero, empty-state line |
| start/stop settle | with a promise-controlling stub: label becomes `starting…` and `el.disabled` while in flight, resolves → label restored + envelope message reaches the shell + `/api/start` posted with the id; rejects → label restored, button released, the error still propagates, `/api/stop` posted; a foreign act returns `undefined` |
| serve `/api/state` | spawns `serve.mjs` on a reserved port with `L4E_STORE_DIR` = temp dir (same shape as the third test in `test/ui.test.mjs`): every tool has `capabilities` array, `notes` string, `tags` array, `health` string-or-null, and at least one tool really ships capabilities/tags |

## Exit criteria — real output

```
$ node --test test/ui-tools.test.mjs
✔ built page: tools acts + hints-layer markup, no literal dollar-brace (1.2519ms)
✔ tools client source: ES5 house style, CSP-safe, health never a link (0.1415ms)
✔ tools render(): running-first sort, tag pills, escaped hint block, health as text (0.6753ms)
✔ tools start/stop: label swaps while in flight and restores on settle (1.4097ms)
✔ serve: /api/state carries the hints slice for every tool (isolated store) (327.8694ms)
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 480.4958
```

```
$ node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/ui-tools.test.mjs
...
✔ built page: tools acts + hints-layer markup, no literal dollar-brace (1.1439ms)
✔ tools client source: ES5 house style, CSP-safe, health never a link (0.14ms)
✔ tools render(): running-first sort, tag pills, escaped hint block, health as text (0.5337ms)
✔ tools start/stop: label swaps while in flight and restores on settle (1.2945ms)
✔ serve: /api/state carries the hints slice for every tool (isolated store) (175.6582ms)
✔ built pages: nonce on every script, no literal dollar-brace, no external assets (1.0711ms)
✔ tabbed page: 8 sections, nav links, badge slots, hints toggle, logic link (0.7914ms)
✔ serve: dashboard page headers + /api/state tools slice (isolated store) (166.2394ms)
ℹ tests 133
ℹ suites 0
ℹ pass 133
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 31515.5243
```

```
$ node scripts/check-doc-refs.mjs
all 200 line citations verified
exit=0
```

```
$ git diff --stat cea97b1..HEAD
 test/ui-tools.test.mjs | 186 +++++++++++++++++++++++++++++++++++++++++++++++++
 ui/tabs/tools.mjs      |  69 ++++++++++++++++--
 2 files changed, 249 insertions(+), 6 deletions(-)
```
(`w-report-tools.md` is committed on top of that; it is the only addition.)

### Visual check (extra grounding, not an exit criterion)

Rather than trust the string assertions, I rendered the tab for real: a throwaway
harness (written under `.shot/`, run, then **deleted** — it is not in the commit)
imported `ui/styles.mjs` + the tab descriptor, built the tools slice straight from
`tools/*.tool.json` (two tools marked running), and Chrome headless screenshotted
the page with `body.hints-on`. Confirmed on the image: running tools first with
green dots + `Stop`, tag pills on the meta row, hint-blocks showing capability
bullets + the notes paragraph + `health http://127.0.0.1:8765/api/health` as muted
text, actions pinned to the card bottom. No `serve.mjs` run against the real store
and no tool was started, per COMMON.

## Contract notes / gaps

- **No foundation bug found.** `/api/state` delivers exactly the §4 slice
  (`serve.mjs:98-102`: `capabilities[]`, `notes`, `tags[]`, `health` normalised to
  a string URL or `null`), and the `.hint-block` / `body.hints-on` pair
  (`ui/styles.mjs:44-46`) works unchanged for a card-level block — only
  `margin-top` was overridden, scoped to `#tab-tools`.
- **Pre-existing test side effect (outside my ownership, not fixed):** running the
  exit suite dirties the real store. `test/belt.test.mjs:293`
  (`doWish routes a non-builder wish …`) calls `lib.doWish(...)` **in-process**
  with a fixture catalog but no `L4E_STORE_DIR` seam, so the `do-dispatch`
  security event `remember()` appends to the hub's real `store/memory.jsonl`.
  After my suite run `git status` showed `M store/memory.jsonl` with two new
  `"kind":"do-dispatch"` lines (and a line-ending-only `M store/ideas.json`). I
  left both **uncommitted** — they are not my files. Fix would be a seam on that
  test (or on `lib/memory`'s default path), which belongs to the foundation.
- `docs/UI-CONTRACT.md` §6 lists `.hint-block` as "boxed, under a control"; this
  tab uses it *inside a card*, which the base style handles fine — noting only in
  case Phase-3 polish assumes the single-control placement.

## Not done

Nothing from the brief was skipped. Deliberate choices worth flagging:

- The brief specified the label swap for a start in flight; I applied the symmetric
  `stopping…` to stop as well (same primitive, same restore), and pinned both in
  the test.
- No `onShow` handler was added — the tab's render is pure state, so activation
  already repaints through the shell's `activate()`.
