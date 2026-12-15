# W-doctor report — Doctor tab upgrade

Worker: doctor · branch `fanout2/w-doctor` · base `cea97b1`

## Files touched (owned only)

- `ui/tabs/doctor.mjs` — the upgraded tab (css + markup + client)
- `test/ui-doctor.test.mjs` — new test
- `w-report-doctor.md` — this file

Nothing else. `git status --porcelain` before commit:

```
 M ui/tabs/doctor.mjs
?? test/ui-doctor.test.mjs
```

## What was built

`state.doctor` is one entry per registered tool — `{ id, ok, issues[], warnings[] }`
(the `warnings` field is already in the payload from `doctorAll`, `lib/tools.mjs:536`;
`serve.mjs:111-115` passes it through and does the belt-owns-the-port suppression).

1. **All tools show.** Failing tools render as `.card.doctor-bad-card` (red border,
   red `failing` pill, `dot down`) with their `issues[]` as a red list; healthy tools
   render below as a muted one-line list, one `<li>` per tool with a green `dot up`.
   The `doctor: N/M ok` summary line is kept (`#doctor-summary`), green when nothing
   fails, red when something does. Empty registry → `doctor: no tools registered`.
2. **Badge unchanged** — `badge(state)` still returns the failing count, `null` at 0.
3. **Hint-block** added to `markup()` with the brief's exact wording:
   "same checks as belt doctor — manifests, paths, node_modules, ports, memory audit
   chain; a port conflict is suppressed only when the belt owns the port".
4. **Quiet when all healthy** — no cards, no alarm styling, just the green summary
   line and the muted dot list (verified in a browser below).

Markup ids: `doctor-summary`, `doctor-bad`, `doctor-ok` (tab-prefixed). All new CSS
selectors start with `#tab-doctor` (pinned by a test); `.card/.card-head/.dot/.pill/
.muted/.grid/.hint-block/.doctor-bad` are reused from the frozen `ui/styles.mjs`.
Client JS is ES5 (`var`/`function`/string concat), no backticks, no `${`, every
dynamic string through `esc()`.

**Small deliberate superset:** `warnings[]` (e.g. `run.shell=true — command string
goes through cmd.exe`) are rendered — amber list lines inside a failing card, and a
`· N warning(s)` note on a healthy tool's line. The Phase-0 baseline dropped them;
`belt doctor` prints them, so hiding them made the tab under-report vs the CLI. No
new acts, no POSTs, no new state fields.

## Exit commands — real output

```
$ node --test test/ui-doctor.test.mjs
✔ doctor tab: client is ES5 house style, css is scoped (0.2493ms)
✔ doctor tab: all healthy stays quiet — summary line + muted green-dot list (0.5261ms)
✔ doctor tab: failures render as cards with their issues; healthy tools still listed (0.4454ms)
✔ doctor tab: no tools registered (0.1639ms)
ℹ tests 5
ℹ pass 5
ℹ fail 0
ℹ duration_ms 109.2179

$ node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/ui-doctor.test.mjs
✔ doctor tab: no tools registered (0.104ms)
✔ built pages: nonce on every script, no literal dollar-brace, no external assets (1.0973ms)
✔ tabbed page: 8 sections, nav links, badge slots, hints toggle, logic link (0.7193ms)
✔ serve: dashboard page headers + /api/state tools slice (isolated store) (166.2085ms)
ℹ tests 133
ℹ pass 133
ℹ fail 0
ℹ duration_ms 28846.6284

$ node scripts/check-doc-refs.mjs
all 200 line citations verified

$ git diff --stat cea97b1..HEAD
 test/ui-doctor.test.mjs | 103 +++++++++++++++++++++++++++++++++
 ui/tabs/doctor.mjs      |  71 +++++++++++++++++++----
 w-report-doctor.md      | 158 ++++++++++++++++++++++++++++++++++++++++++++++++
 3 files changed, 320 insertions(+), 12 deletions(-)
```

Only owned files; `git status --porcelain` is clean afterwards (the two
`store/memory.jsonl` lines the suite appended were reverted — see finding 3).

The 5 doctor tests: three `buildPage` string pins required by the brief (summary id
present, hint-block present with the exact wording, no literal `"${"`), plus a
stub-DOM run of the tab's own client script that exercises the render contract
(all-healthy quiet / mixed / empty) and the badge, plus an ES5-and-CSS-scoping pin.

## Browser verification (beyond the exit criteria)

`serve.mjs` was started twice on spare ports against an **isolated** store
(`L4E_STORE_DIR`), never the real one; no tool was started or stopped, no belt CLI
used. Headless Chromium (browser-automation skill) loaded `#doctor`, read the DOM and
screenshotted the section.

Real registry, all healthy (`PORT=4899`):

```json
{ "summary": "doctor: 8/8 ok", "summaryClass": "doctor-summary doctor-summary-ok",
  "badCards": [], "okDots": 8, "badge": "(hidden)",
  "okList": ["aether-bridge","aether-shunt","apl-development","drive-app-builder",
             "foundry-player","memory-hub","prompt-enhancer","round-robin"] }
console errors/warnings (0):   requests failed (0):
```

Same store with a **copied** manifest dir (`L4E_TOOLS_DIR`, temp copy only — the
repo's `tools/` was untouched) where `round-robin`'s `path` was pointed at a missing
dir + `requires.node_modules`, and `aether-shunt` got `run.shell=true`:

```json
{ "summary": "doctor: 7/8 ok", "summaryClass": "doctor-summary doctor-summary-bad",
  "badge": "1",
  "badCards": [{ "tool": "round-robin", "issues": [
      "path missing: C:\\Users\\Falki\\Documents\\fanout-2026-12-15\\w-doctor\\does-not-exist\\round-robin",
      "node_modules missing — run npm install there",
      ".venv missing — provision the venv (see tool docs)"], "warns": [] }],
  "okList": ["aether-bridge","aether-shunt · 1 warning","apl-development",
             "drive-app-builder","foundry-player","memory-hub","prompt-enhancer"],
  "okDots": 7, "hintVisible": "block" }
console errors/warnings (0):   requests failed (0):
```

Screenshot read back: red summary line, one red-bordered card with the `failing`
pill and three red issue lines, then the muted green-dot list of the seven healthy
tools with `aether-shunt · 1 warning` in amber, hint-block as the dashed box. No
overlap, clipping or blank region. Both servers and the temp dirs were torn down after.

## Contract gaps / findings (not fixed — not my files)

1. **Absolute paths reach the page through doctor issues.** `docs/UI-CONTRACT.md:104`
   (§5.6) says the dashboard never renders absolute paths because "the server already
   strips them" — but `lib/tools.mjs:522` builds the issue as
   `` `path missing: ${toolPath}` `` (HUB-resolved, absolute) and `serve.mjs:111-115`
   forwards `issues` untouched, so the tab renders a full `C:\Users\…` path (visible
   in the screenshot above). Pre-existing: the Phase-0 baseline printed the same
   string. The fix belongs in `serve.mjs`/`lib` (strip or relativize to HUB), not in
   the tab; the brief asks the tab to show the issues list verbatim.
2. **The mandated hint over-promises one check.** The hint text (given verbatim by
   the brief) lists the "memory audit chain", but the dashboard's doctor slice comes
   from `doctorAll()` (`lib/tools.mjs:517-539`), which checks manifest path,
   node_modules/.venv/env files and port-in-use only — `verifyMemoryChain` is
   CLI-side (`belt doctor`) and `serve.mjs` never calls it (no `chain` match in the
   file). Either the state slice gains a chain-check entry or Phase-3 trims the hint;
   I used the brief's wording as specified.
3. **`test/belt.test.mjs` writes to the real store when run without the seam.** The
   file's own header comment (`test/belt.test.mjs:25`) claims "the real store/ is
   never touched", but the two in-process `doWish` tests (`test/belt.test.mjs:128`,
   `test/belt.test.mjs:284`) call `lib.doWish` in-process with no `L4E_STORE_DIR`, so
   running the mandated suite appended two `do-dispatch` lines to `store/memory.jsonl`
   in this worktree. I reverted them (`git checkout -- store/…`) so the diff is only
   my owned files; the audit chain itself stayed valid (`check-doc-refs` and the
   doctor/chain tests pass). Worth fixing in the test file by the owner.

## Not done

- Nothing from the brief was skipped. The only judgement calls are the `warnings[]`
  rendering (superset, documented above) and keeping the issue text verbatim
  (finding 1).
