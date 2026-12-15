# W-backends — report

Worker: **backends** (branch `fanout2/w-backends`, based on `cea97b1`).
Owned files touched: `ui/tabs/backends.mjs`, `test/ui-backends.test.mjs`, this report.
Nothing else was edited — `ui/shell.mjs`, `ui/page.mjs`, `ui/styles.mjs`, `serve.mjs`,
`lib/` and every other tab are untouched.

## What was built

`ui/tabs/backends.mjs` — the four brief items, on top of the Phase-0 mechanical move:

1. **Scan busy text.** New local `busyLabel(el, p, label)` primitive (the shell's
   `L4E.busy` only disables; it cannot swap a label). While the
   `POST /api/backends-scan` is in flight the button reads `scanning…` and stays
   disabled; the label and the enabled state are restored on **both** settle paths,
   so a single-flight 409 ("a scan is already running") does not leave a dead
   button. No extra toast was added — the shell already toasts `j.message`, and
   `/api/backends-scan` returns `scanned`/`found`/`results`/`message`.
2. **Registry table.** Added a `Source` column between URL and Models
   (`b.source === 'scan' ? 'scan' : 'manual'` — manual registrations in
   `lib/backends.mjs` carry no `source` field, so absent reads `manual`);
   disabled rows render `<tr class="dim">` (the frozen `tr.dim td{opacity:.55}`
   rule in `ui/styles.mjs:86`); every row gets a `remove` button
   (`btn small danger`, `data-act="be-remove"`, `data-id` + `data-name`) next to
   the state-specific action.
3. **Remove is confirm-gated.** `window.confirm('remove <name>? this deletes the
   stored key')` runs **before** the POST; cancelling returns `undefined` so the
   shell toasts nothing and does not refresh. On confirm it returns
   `L4E.busy(el, L4E.post('/api/backends-remove', { id }))` — the route already
   exists (`serve.mjs:310`, same `backendMutation` handler as approve/disable).
   `data-name` is `esc()`d on the way in and the browser decodes it back for the
   confirm text.
4. **Badge + approve/disable unchanged.** Badge is still the pending count
   (`state === 'pending'`, `null` when zero); `be-approve` / `be-disable` bodies
   are byte-identical to the baseline apart from the new column around them.
5. **Hint block.** A `.hint-block` under the chips stating the three facts: scan
   probes the private /24s read-only (`GET /v1/models`, starts nothing, never
   loads/pulls a model), nothing joins the chat ladder until approved here, and
   remote keys are redacted server-side before they reach the page.

Contract compliance: ES5 client (`var`/`function`/concat, no backticks, no `${`),
every dynamic string through `esc()`, all acts prefixed `be-`, no token/nonce
interpolation, no external assets, no new CSS needed (reused `table`/`pill`/`meta`/
`right`/`dim`/`hint-block`/`empty` from the frozen stylesheet).

## Tests — `test/ui-backends.test.mjs`

The brief's string tests (all four acts, `<th>Source</th>`, no literal `"${"`, no
external assets in the tab's own css+markup+client) plus a `node:vm` harness that
runs the tab's real client against a stub `L4E`/`document`, so behaviour is checked
rather than grepped: Source column order and scan/manual fallback, exactly one
`<tr class="dim">` for a disabled row, a remove button per row, escaping of a
`<img onerror>` name and a quote-breaking URL, badge counting, the scan label
swap/restore on success **and** on rejection, the remove confirm gate (yes posts
`/api/backends-remove {id}`, no posts nothing), and approve/disable payloads.

One harness note: objects created inside the vm have foreign prototypes, so
`deepStrictEqual` rejects them — posted bodies are compared through a JSON
round-trip (`plain()`).

## Exit commands — real output

```
$ node --test test/ui-backends.test.mjs
✔ built page: backends acts + Source column + hint block (1.2191ms)
✔ backends tab: no literal dollar-brace, no backticks, no external assets (0.206ms)
✔ renderRegistry: Source column, scan vs manual, dimmed disabled rows (1.1436ms)
✔ renderRegistry: dynamic strings are escaped (1.2147ms)
✔ badge = pending registrations only (1.1231ms)
✔ be-scan: label swaps to scanning… and restores when the sweep settles (1.3037ms)
✔ be-scan: a rejected sweep (single-flight 409) still restores the button (1.0324ms)
✔ be-remove: confirm-gated POST /api/backends-remove {id} (1.1125ms)
✔ approve/disable acts unchanged (1.0822ms)
ℹ tests 9
ℹ pass 9
ℹ fail 0
ℹ duration_ms 107.2595
```

```
$ node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/ui-backends.test.mjs
…
✔ built page: backends acts + Source column + hint block (0.7345ms)
✔ backends tab: no literal dollar-brace, no backticks, no external assets (0.1632ms)
✔ renderRegistry: Source column, scan vs manual, dimmed disabled rows (0.8048ms)
✔ renderRegistry: dynamic strings are escaped (0.9225ms)
✔ badge = pending registrations only (0.4534ms)
✔ be-scan: label swaps to scanning… and restores when the sweep settles (0.8457ms)
✔ be-scan: a rejected sweep (single-flight 409) still restores the button (0.6691ms)
✔ be-remove: confirm-gated POST /api/backends-remove {id} (0.7964ms)
✔ approve/disable acts unchanged (0.4961ms)
✔ built pages: nonce on every script, no literal dollar-brace, no external assets (1.0429ms)
✔ tabbed page: 8 sections, nav links, badge slots, hints toggle, logic link (0.8163ms)
✔ serve: dashboard page headers + /api/state tools slice (isolated store) (185.3209ms)
ℹ tests 137
ℹ pass 137
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 31549.5025
```

```
$ node scripts/check-doc-refs.mjs
all 200 line citations verified
```

```
$ git show --stat --oneline HEAD
2499f3f feat(ui): backends tab — Source column, remove act, scan busy label
 test/ui-backends.test.mjs | 161 ++++++++++++++++++++++++++++++++++++++++++++++
 ui/tabs/backends.mjs      |  34 ++++++++--
 w-report-backends.md      | 133 ++++++++++++++++++++++++++++++++++++++
 3 files changed, 321 insertions(+), 7 deletions(-)

$ git diff --stat cea97b1..HEAD
 test/ui-backends.test.mjs | 161 ++++++++++++++++++++++++++++++++++++++++++++++
 ui/tabs/backends.mjs      |  34 ++++++++--
 w-report-backends.md      | 133 ++++++++++++++++++++++++++++++++++++++
 3 files changed, 321 insertions(+), 7 deletions(-)
```

Only the three owned files are in the diff. Not pushed, per the brief.

**Working-tree noise that is NOT mine (left uncommitted):** after the mandated
suite run, `git status` also showed `store/ideas.json` and `store/memory.jsonl`
as modified. `ideas.json` is a pure LF→CRLF autocrlf artifact (empty `numstat`);
`memory.jsonl` gained two `kind:"do-dispatch"` lines written by `belt.test.mjs`'s
doWish dry-run tests at 09:10:43/09:10:45, which run against the hub store
because `L4E_STORE_DIR` is unset for that suite. I staged only my own three
paths, so neither landed in the commit — whoever merges should decide whether the
suite belongs on an isolated store (that is a `test/` concern, outside my
ownership).

## Contract gaps / notes found (not fixed — read-only for me)

- **Brief vs. server shape.** The brief describes the scan response as
  `{found, approved, results:[…]}`; `serve.mjs:306` actually returns
  `{scanned, found, results, message}` — there is no `approved` field. Nothing
  broke (the tab only relies on the shell toasting `message`), but a future
  "auto-approved N" line in the UI would need the server to add it.
- **`test/ui.test.mjs:52`** pins the act list `[…, "be-scan", "be-approve",
  "be-disable"]` and does not include `be-remove`. My own test pins it; the
  foundation list is read-only for me, so it stays as-is.
- **`ui/styles.mjs` has no `.dim` rule for non-table rows** — `tr.dim td` is the
  only dim selector, which is exactly what this table needs; worth knowing before
  another tab reaches for `class="dim"` on a card.

## Not done

Nothing from the brief was skipped. I did not open the page in a browser (no
`serve.mjs` run) — the DOM strings are asserted directly from the real client
script in the vm harness instead, and the tab adds no layout that needs visual
verification.
