# Counter Pass - Attack Scenarios

Attack surface reviewed against the actual code: `lib.mjs`, `serve.mjs`, `belt.mjs`, `mcp/belt-mcp.mjs`, `scripts/`, `test/belt.test.mjs`, and the live `tools/*.tool.json` registry.

---

**1. S2's metacharacter quarantine quarantines the hub's own flagship tool.**
`tools/drive-app-builder.tool.json:14` is `"cmd": "set PORT=3210&& npx tsx server.ts"` — it contains `&`, which the plan's `loadTools()` validator list (`& | < > ^ " %`) quarantines. `tools/foundry-player.tool.json:14` wraps its path in `"` — also quarantined. Break sequence: Phase 2 lands → `loadTools()` drops drive-app-builder with a doctor issue → `buildIdea`'s default path hits `lib.mjs:1034` ("drive-app-builder is not registered with a port") → every idea build, every `belt do` app wish, every dashboard "build" button is dead; `routeWish`'s catalog silently loses the builder so wishes reroute to wrong tools. Phase 4's own acceptance gate ("`belt doctor` 0 issues") can never pass on the real registry. And the builder's cmd **cannot** be expressed as `run.argv` — `set PORT=3210&&` is cmd.exe syntax; the plan adds no `run.env` manifest field to replace it, so there is no compliant migration path.
**Severity: Critical.**

**2. The argv/`shell:false` migration dies on Windows `.cmd`/`.bat` shims — H2 stays open or the registry breaks.**
Real manifests: `npm run dev` (aether-shunt), `npx vitest run …` (aether-bridge test), `bridge\start-bridge.bat` (aether-bridge run). `spawn("npm", ["run","dev"], {shell:false})` → ENOENT (npm is `npm.cmd`; Node refuses `.bat`/`.cmd` without a shell — EINVAL since the CVE fix). So either every npm/npx/.bat manifest keeps the `shell:true` fallback (the plan's "fall back for static `run.cmd` strings" — and *all* current manifests are static strings, so the argv path is dead code and H2 is unfixed for 100% of the real registry), or `belt start aether-shunt` / `belt test aether-bridge` break with spawn errors. The audit's suggested middle path (`spawn("cmd.exe", ["/c", cmd], {shell:false})`) still hands the string to cmd's parser — `start&calc.bat` still runs both commands — so the only real control is the metachar quarantine, which collides head-on with scenario 1. The plan has not noticed that its security fix and its existing registry are mutually contradictory.
**Severity: Critical.**

**3. S5's 30s stale window against the unchanged 5s waiter budget re-opens the exact lost-update race the lock exists to fix.**
`withFileLock` (`lib.mjs:244-260`) waits 200×25 ms ≈ 5 s, then deliberately "proceeds degraded-but-unlocked." Today window == wait == 5 s, so a waiter that gives up coincides with steal-eligibility. With a 30 s window and the same 5 s budget: a crashed holder (killed `buildIdea` mid-`saveIdea`) leaves `ideas.json.lock`; every CLI/dashboard/MCP writer waits 5 s, then **all proceed unlocked simultaneously for the remaining 25 s** — concurrent RMW clobbers on `ideas.json`/`runtime.json`, the verified "15/16 lost under parallel load" bug from the comment at `lib.mjs:834-839`. The plan raises the window but never raises the acquire budget. It also reddens the existing suite: `test/belt.test.mjs:1842` and `:1883` assert a >5 s lock is stolen in <2000 ms — with a 30 s default that fails unless the seam is set in those tests, which the plan's test list doesn't mention. And "after a steal, re-verify the lock dir is still absent" is not an acquire: two stealers both observe absence, both proceed (TOCTOU intact); the correct fix is re-`mkdir` (atomic), which the plan doesn't say.
**Severity: High.**

**4. S4 fail-closed, applied to the shared `pidMatchesRecord`, wedges both start and stop when the CIM probe is down.**
The plan's wording ("probe unavailable → no match") changes the shared function used by `startTool`'s double-spawn guard (`lib.mjs:314,339`) and `ensureUp` (`lib.mjs:443`), not just `stopTool`. Scenario: GPO blocks `powershell.exe`, or the 8 s probe timeout (`lib.mjs:188-196`) fires under load. Then: every `stopTool` refuses (probe unprobeable → "no match" → refuse); `stopAll` reports every tool failed and exits 1; the dashboard's stop-all shows a wall of failures; `stop-all` has **no `--force`** (the plan adds it only to `belt stop <id>`). If the flip is in the shared function, it's worse: `startTool` treats a live tracked pid as recycled → deletes its record → double-spawns → the orphaned first instance holds the port and is now unkillable via belt (record gone). `stopAll` also serially spawns up to 8 s of PowerShell per tool — 8 tools ≈ 64 s hang before the refusals. Recovery is manual Task Manager/taskkill, the exact thing the belt exists to prevent. The plan must scope fail-closed to the kill path only and give `stop --all` an escape hatch; as written it is a self-inflicted availability outage.
**Severity: High.**

**5. S1's token breaks the existing serve test suite and silently bricks the live dashboard on every restart.**
(a) The cited test (`test/belt.test.mjs:744-803`) POSTs via `lib.httpRequest`, which hardcodes headers to content-type/content-length (`lib.mjs:582-584`) — it **cannot send `x-belt-token`**; every POST in that test gets 401. The plan's note "test at :760 reads `store/dashboard.token`" is doubly wrong: the test runs under `L4E_STORE_DIR` (token lands in the temp store, not `store/dashboard.token`), and the CSRF assertion at `:791` expects **415** for a token-less POST — with the gate running "before any handler dispatch" it becomes 401, a red test the plan never lists for updating. (b) One fixed token path + token generated at startup: every serve restart invalidates every open dashboard tab — `GET /api/state` stays token-open so the auto-refresh keeps ticking ("updated 12:03:07") while every button 401s; the page looks healthy and is dead until a manual reload. Two serve instances (any `PORT` override) overwrite each other's token file. (c) `.gitignore` does **not** currently contain `store/dashboard.token` — the plan asserts "gitignored" but never adds the line; miss it and the live token is committed and pushed to the private GitHub remote (store/ is tracked per L3).
**Severity: High.**

**6. The token closes less of H1 than the plan claims (lip service).**
Under DNS rebinding, `attacker.com:4810` is same-origin to the hostile page, so attacker JS can `fetch("/")`, regex the interpolated token out of the served HTML, and POST with it — the **Host/Origin check** is the only thing stopping rebinding; the token contributes nothing there. Against "any local process" (the audit's second H1 clause): any process running as the operator reads `store/dashboard.token` — same-user malware, the exact class the external report says DPAPI "does not defend against," trivially reads the file. The token's real value is only against other-user local processes — near-zero on a single-user M5. Meanwhile the audit's explicit `/api/state` leak ("memory entries, idea contents, absolute paths … to any local process") is left open by design ("stays GET-open"). The browser half of H1 is genuinely closed; the local-process half is papered over, and the plan should say so instead of counting H1 closed.
**Severity: Medium (planning defect).**

**7. S3 silently breaks the export→import round-trip and drops half of M1.**
`belt idea export` writes `linkedActions`; `belt idea import` without `--trust` now strips them. Operator does the documented backup/restore cycle (or moves ideas between machines) and every linked action is silently gone — the import summary ("imported N new idea(s)") doesn't mention defanging. With `--trust`, only tool membership is checked; the audit's per-tool REST-route allowlist is dropped, so `buildIdea` still POSTs `{prompt}` to **any** path on any registered tool (`lib.mjs:1004`), and the "treat idea text as untrusted when composing builder prompts (delimit/label)" half of M1 appears nowhere in the plan.
**Severity: Medium.**

**8. The tamper-evident hash chain false-alarms on its own concurrency and on legacy data.**
`remember()` appends with `appendFileSync` under no lock (`lib.mjs:1179`); dashboard note + CLI remember + the detached build's build-outcome remember + MCP can interleave. `prev = SHA-256(last line)` is a read-then-append race → two entries share a `prev` → `belt doctor`'s new chain-integrity check reports **tampering on a clean store**. Existing `memory.jsonl` lines have no `prev` (no genesis/migration rule in the plan); the store is git-tracked and operator-committed (L3), so any hand-edit breaks the chain permanently with no re-chain command. And actor attribution is unspecified: `startTool`/`stopTool`/`buildIdea` live in lib and are called from CLI, MCP, dashboard, and auto-start paths (`ensureUp` inside `restCall`/`buildIdea`) — the plan never says how `actor` reaches those call sites; defaulting to `"belt"` makes the attribution column fiction, which is the audit literature's core requirement ("attributable to an agent principal").
**Severity: Medium.**

**9. Security events route every start/stop through the E: drive synchronously.**
`remember()` does a synchronous `readJson(P0_MEMORY)` + `writeJson` against `E:\P0\memory.json` (`lib.mjs:1181-1196`); the try/catch handles *absence*, not a present-but-spinning-up or slow E:. Emitting `tool-start`/`kill` events through `remember()` puts that sync E: round-trip on every `startTool`/`stopTool`/dashboard button press. CLAUDE.md explicitly warns E: may be flaky; a sleeping drive turns every `belt start` into a multi-second stall.
**Severity: Medium-low.**

**10. L2's CSP is header theater for its stated threat.**
`script-src 'unsafe-inline'` (the audit admits it's required for the inline page) means the exact future bug L2 defends against — one unescaped interpolation injecting `<script>` or an inline `onclick=` — **still executes**. The header only closes external script loads and most exfil channels (`img-src`/`form-action` fall back to `default-src 'none'`; top-level-navigation exfil via `location=` still works). The page does *not* break (no rendering failure), but the plan must not count L2 as the defense-in-depth it claims. The real fix — a per-startup nonce on the single inline script, cheap once the page is already interpolated for the token — is absent.
**Severity: Low-Medium.**

**11. `backupHub` silently stops backing up the core after Phase 1.**
The copy list at `lib.mjs:480` names `"lib.mjs"` explicitly; after the façade split the real code lives in `lib/`, which is not in the list. Every `belt backup` snapshot then contains a ~10-line re-export stub and zero logic — a backup that passes every existing assertion while having lost the hub. Phase 4 never mentions updating the list.
**Severity: Medium.**

**12. The docs re-sync script produces confidently wrong citations.**
`docs/e2e/core-internals.md` alone carries 98 `lib.mjs:NNN` references. A script that rewrites `lib.mjs:341` → `lib/tools.mjs:341` keeps the **old line number**; in the new module the code sits at a different line (each file has its own header/imports). Every citation silently off by the module-header delta; the plan's "same per-replacement-count method" does not recompute offsets.
**Severity: Low.**

**13. `pruneRuntime`'s tmp sweep races a suspended writer.**
Laptop sleep (or process suspend) between `writeFileSync(tmp)` and `renameSync` in `writeJson`; the machine resumes >10 min later; the dashboard's 5 s status poll → `pruneRuntime` has already deleted the `*.tmp-*`; the resumed writer's `renameSync` hits ENOENT, which is **not** in `writeJson`'s retry set (`EPERM/EBUSY/EACCES`, `lib.mjs:100`) → throws out of `saveIdea`/`startTool`. Rare, but the sweep has no floor tied to "no writer can plausibly be mid-write."
**Severity: Low.**

**14. `pidMatchesRecord` breaks on the argv era it creates.**
`rec.cmd` records the spawned string (`lib.mjs:346`) and the identity check is substring containment (`lib.mjs:211`) — it works today because `shell:true` keeps the cmd string verbatim in the wrapper's CommandLine. An argv-spawned tool records a joined argv that won't substring-match the live CommandLine (full exe path + args) → the guard calls a live tool "recycled" → `startTool` double-spawns, `stopTool` refuses. The plan never defines the argv-era `rec.cmd` format. (Also: the audit's second M2 half — the weak substring match, `"npm run dev"` matching any unrelated `npm run dev` — is silently dropped from the plan.)
**Severity: Medium (contingent on scenario 2 forcing argv adoption).**

**15. `belt-add`'s metachar rejection refuses legitimate layouts.**
Any inferred quoted cmd for a path containing spaces (foundry-player's own shape: `"C:\Dev\Claude\BACKUP'\Player-big update\player\run.bat"`) contains `"` → rejected. The manifest generator starts refusing the machine's own directory layout.
**Severity: Low-Medium.**

**16. L1's single-flight is process-local and can wedge.**
The 429-while-busy flag lives in the serve process; CLI `belt do` and MCP `belt_do` run in separate processes and bypass it entirely — the LLM-pinning half of L1 is half-closed. A `/api/do` that throws without a `finally`-clear wedges the flag → 429 forever until serve restart.
**Severity: Low.**

**17. Phase 1's `lib/paths.mjs` HUB gotcha.**
`HUB = path.dirname(fileURLToPath(import.meta.url))` (`lib.mjs:13`) copied verbatim into `lib/paths.mjs` resolves to `<HUB>/lib` → `TOOLS_DIR`, `STORE`, logs, outputs all point inside `lib/`. The suite catches it (everything is HUB-relative), but only after someone debugs the cascade; worth a line in the plan.
**Severity: Low.**

**18. Missing entirely: rollback and live-data migration.**
One commit per phase gives code rollback, but Phase 2's data side effects do not revert: linkedActions stripped by an `import` are gone unless the operator exported first; quarantined manifests stay quarantined; memory lines written with `prev`/`actor` by new code are read by old code after a revert (benign, but the doctor chain check on the old/new boundary is unspecified). No per-phase abort criterion ("if `belt test --all` regresses on the FROZEN builder tool, revert the phase") — and `belt test --all` is explicitly "best-effort" in Phase 4, so a spawn-change regression inside a tool's own suite never gates the merge. Also unspecified: serve startup behavior when STORE is unwritable (token write before `listen` → dashboard won't boot), and the `Origin` allowlist must be built from the effective `PORT` (serve honors `PORT` env) or a dashboard on a custom port rejects its own page.
**Severity: Medium (process gap).**

---

## The 3 scariest

1. **Scenario 1 + 2 together (S2 vs. the real registry).** The security fix quarantines `drive-app-builder` (`&&` in its cmd) and `foundry-player` (quotes), killing the hub's flagship idea→build→verify flow and making the plan's own "doctor 0 issues" gate unpassable — while the npm/npx/.bat shims mean the argv alternative either doesn't spawn or everything stays on `shell:true` and H2 is not actually fixed. The plan can "complete" with the flagship broken *and* the High still open.
2. **Scenario 3 (S5 lock).** Raising the steal window to 30 s without raising the 5 s waiter budget converts every crashed-holder situation into 25 seconds of fully concurrent unlocked writers to `ideas.json`/`runtime.json` — silently reintroducing the exact lost-update corruption the lock was built to stop, two phases after the plan's own M3 fix claims to close it.
3. **Scenario 4 (S4 fail-closed).** A CIM-probe hiccup (GPO, slow PowerShell) turns the belt unable to stop anything (no `--force` on `--all`) and, if the flip lands in the shared `pidMatchesRecord`, unable to start cleanly either (double-spawn + orphaned unkillable instances) — a total control-plane outage triggered by the environment, with no documented recovery path.

