# Review Agent - Plan Review

Reviewed against the actual code at `C:\Users\Falki\Documents\Live4Ever` (lib.mjs, serve.mjs, belt.mjs, mcp/belt-mcp.mjs, scripts/, test/belt.test.mjs, tools/*.tool.json, .gitignore) and both input reports. The audit's file:line citations themselves check out (serve.mjs:131-139, 255-293; lib.mjs:199-212, 244-270, 328, 341, 639-642; belt.mjs:105, 221-253, 427, 445; belt-add.mjs:157-160, 221, 241; p0-synthesize.mjs:85-93 — all verified). The plan's own citations have the defects below.

## Verdicts by section

| Section | Verdict |
|---|---|
| Phase 0 — land the research | **sound** |
| Phase 1 — lib.mjs façade split | **needs-work** (conclusion holds, but backup + premise defects) |
| Phase 2 S1 — dashboard auth gate | **needs-work** |
| Phase 2 S2 — spawn hardening | **needs-work** (as written, quarantines two working tools) |
| Phase 2 S3 — import quarantine | **sound** |
| Phase 2 S4 — kill fails closed | **broken as written** (global fail-open inversion) |
| Phase 2 S5 — lock hardening | **needs-work** (stale window vs wait budget) |
| Phase 2 S6 — p0-synthesize | **sound** |
| Phase 3 — hardening polish | **needs-work** (hash-chain genesis undefined) |
| Phase 4 — tests, docs, land | **needs-work** (test list incomplete; "doctor 0 issues" contradicts S2) |
| Out of scope | **sound** |

## Defects and findings

**D1 (S4, broken).** "pidMatchesRecord probe-unavailable → no match" applied to `pidMatchesRecord` itself inverts behavior at *every* call site, not just the kill path. Call sites: lib.mjs:314 (startTool double-spawn guard), :339 (rival reap), :396 (stopTool), :443 (ensureUp). With the probe down, startTool would treat a live, genuinely-booting pid as recycled (lib.mjs:316-319: drop record, spawn fresh) — reintroducing exactly the orphaned-double-spawn the guard exists to prevent (comment at lib.mjs:306-310), and ensureUp would double-start portless tools. The audit's own fix scoped fail-closed to the kill path only ("refuse the kill", audit M2). Also, test/belt.test.mjs:491-511 explicitly pins the current fail-open ("unprobeable pid must fail open"); the plan never mentions updating it.

**D2 (S2, critical).** The metacharacter quarantine set (`& | < > ^ " %`) quarantines two currently-working manifests: `tools/drive-app-builder.tool.json:14` (`"set PORT=3210&& npx tsx server.ts"` — contains `&`) and `tools/foundry-player.tool.json:14,32` (quoted `.bat` path — contains `"`). As written, `belt start drive-app-builder`/`belt start foundry-player` break and `belt doctor` reports issues — directly contradicting Phase 4's "belt doctor 0 issues" exit criterion. The pattern must be refined (e.g., flag only when the string cannot be expressed as a safe argv, or exempt known-static hub manifests) or those manifests converted to `run.argv` in the same phase.

**D3 (S2).** The plan adds `run.argv` as *optional* and falls back to `shell:true` for static `run.cmd` strings — but all eight current manifests are static `run.cmd` strings (tools/*.tool.json), so without converting them, H2 remains live for every registered tool and the fix is infrastructure-only. The plan never says the manifests get converted. Additionally, argv+`shell:false` cannot spawn `.bat`/`.cmd` targets on patched Node (EINVAL) and `npm`/`npx` are `.cmd` shims on Windows (tools/aether-shunt.tool.json:14, drive-app-builder.tool.json:14, aether-bridge.tool.json:33) — argv conversion needs `npm.cmd`/`npx.cmd` or a `cmd.exe /c <string>` wrapper (the audit's own suggestion, H2 fix). None of this is in the plan.

**D4 (S2).** `startTool` records `cmd: t.run.cmd` in runtime.json (lib.mjs:346) and `pidMatchesRecord` substring-matches it against the live command line (lib.mjs:211). With argv spawns the recorded `cmd` must be the joined argv or the identity guard silently stops matching — and with S4's fail-closed that would refuse legitimate stops. The plan doesn't mention the runtime-record/identity-match interaction.

**D5 (S1).** The token design works for the served page (PAGE is a template literal, serve.mjs:297, interpolation is trivial) and curl users (runbook row planned), but the plan's test claim is wrong as stated: the existing serve test at test/belt.test.mjs:760 does **not** read any token today — it POSTs via `lib.httpRequest` (test/belt.test.mjs:767), which cannot send custom headers at all (headers are hardcoded to content-type/length, lib.mjs:582-584). The test needs a new raw-http POST helper, and the gate ordering flips an existing assertion: POST without content-type currently expects 415 (test/belt.test.mjs:791-792); with the token gate before handler dispatch it becomes 401. The plan must spell out this rework, not parenthesize it. Also specify the token path as `STORE`-seam-based (L4E_STORE_DIR), not literal `store/` — the test spawns serve with the seam (test/belt.test.mjs:760-762), and `store/dashboard.token` is not yet in .gitignore.

**D6 (S5).** Raising the stale-steal window 5s→30s without touching the wait budget makes things *worse*: `withFileLock` spins only 25ms×200 = 5s then proceeds degraded-unlocked (lib.mjs:255-257, 260-268). A crashed holder's lock would then force every writer into unlocked mode for up to 30s — a wider double-writer window than today. Two existing tests pin the 5s behavior and will fail: "a stale lock (>5s old) is stolen fast" seeds a 6s-old lock and asserts steal <2s (test/belt.test.mjs:1842-1857 and the runtime twin at :1883-1898). The plan must raise the spin budget with the window and update both tests. Also, the plan's "re-verify the lock dir is still absent" is weaker than the audit's fix ("re-check the token after `fn()` completes", audit M3) — the post-`fn()` token check is what closes the stalled-holder-clobbers-stealer lost update; the plan dropped it.

**D7 (Phase 3, audit chain).** The `prev` SHA-256 chain has no genesis/legacy story: the existing `store/memory.jsonl` has no `prev` fields, so the new `belt doctor` chain-integrity check fails on day one against the real store. Worse, the test suite rewrites memory.jsonl in place to strip `__selftest__` lines (test/belt.test.mjs:654-655), severing the chain on every run. Define: lines without `prev` are legacy-unanchored (chain starts at first anchored line), and make the test cleanup chain-aware.

**D8 (Phase 1).** `backupHub`'s include list is `["tools", "store", …, "lib.mjs", …]` (lib.mjs:480) — after the split, backups silently omit the new `lib/` directory, i.e. the entire core. The plan's "pure move, no logic edits" misses this required edit. (Also: the parse test at test/belt.test.mjs:228-231 checks only the four root files; add `lib/*.mjs`.)

**D9 (Phase 1, factual).** "All consumers … import lib.mjs via `import * as lib`" is false: serve.mjs:22-26, scripts/belt-add.mjs:25, scripts/services-toml.mjs:37, scripts/p0-synthesize.mjs:12 use *named* imports. The conclusion still holds — `export *` re-exports named bindings, so the façade works — but the stated premise is wrong and the façade must be verified against named imports (it will pass). Module-range citations are mostly accurate (lib.mjs:13-31, 71-78, 80-108, 244-277, 567-660, 690-739, 801-1145, 1156-1169, 1173-1228 all check out); minor slips: `ollamaChat` (lib.mjs:663-683) falls in the net.mjs range but belongs to llm.mjs; `toolLogPath`/`tailLog` (lib.mjs:35-68) are assigned to tools.mjs but sit outside the cited 114-565 range. No import cycle exists in the proposed graph (net→tools, llm→net, routing→llm+tools, ideas→store+tools+net+memory, wish→routing+ideas) — the "no cycles" claim holds.

**D10 (completeness).** Every audit High/Medium/Low is addressed or explicitly deferred (L3 accepted at plan line 56) — good. Gaps against the external report's recommendations, neither adopted nor deferred: minimal `env` for spawned children (rec §2 Subprocess), reject-unknown-fields on store writes (§2 Input validation), generic HTTP error bodies (serve.mjs:276 still echoes `e.message`), M2's CreationDate match strengthening, M1's "delimit idea text in builder prompts", and the audit's note to document the residual fail-open tradeoff wherever it survives D4's fix. `/api/state` staying tokenless keeps the audit's local-process info leak (memory entries, doctor paths) open by design — acceptable, but should be written down as an accepted risk like L3.

**D11 (test adequacy).** Phase 4's new-test list is good but misses: the fail-open pin at :491 (D1), the two stale-lock tests at :1842/:1883 (D6), the serve-test header-helper/415→401 rework (D5), backup coverage of `lib/` (D8), chain-genesis behavior (D7), and an argv-spawn regression for `.bat`/npm-shim handling (D3). The cited anchors for import (:706) and stop (:421) tests are correct.

## Required changes

1. **Scope S4 fail-closed to the kill path only.** Do not flip `pidMatchesRecord` globally (lib.mjs:314/:339/:443 must keep fail-open); have `procCmdline` failure surface as a distinct state that `stopTool` refuses on, and update the plan to amend the fail-open pin at test/belt.test.mjs:491-511 accordingly.
2. **Fix S2's quarantine pattern against the real manifests** — drive-app-builder's `&&` (tools/drive-app-builder.tool.json:14) and foundry-player's quoted path (tools/foundry-player.tool.json:14) must not be quarantined — and **convert all eight manifests to `run.argv` in the same phase** (with `npm.cmd`/`npx.cmd` or a `cmd.exe /c` wrapper for shims and `.bat` targets), or H2 stays live for every current tool.
3. **Specify the runtime-record `cmd` format under argv spawns** (lib.mjs:346 + pidMatchesRecord match at lib.mjs:211) so the identity guard keeps matching after S2.
4. **Rewrite the S1 test story**: acknowledge the existing serve test (test/belt.test.mjs:744-803) must be reworked — token read from the `L4E_STORE_DIR` seam, a POST helper that can set `x-belt-token` (lib.httpRequest cannot, lib.mjs:582-584), and the 415→401 ordering change at :791. State the token file path as seam-aware and add it to .gitignore.
5. **Pair S5's 30s stale window with a raised `withFileLock` wait budget** (currently 5s, lib.mjs:257) and update the two stale-lock tests (test/belt.test.mjs:1842, :1883); restore the audit's post-`fn()` token re-check the plan dropped.
6. **Define hash-chain genesis/legacy handling** for pre-existing unchained `memory.jsonl` lines and make the suite's memory-cleanup (test/belt.test.mjs:654-655) chain-aware, or the new doctor check fails on the real store immediately.
7. **Add `lib/` to `backupHub`'s include list** (lib.mjs:480) as part of Phase 1, and extend the parse test to `lib/*.mjs`.
8. **Correct the Phase 1 premise** (consumers use named imports too; façade must preserve them) and fix the module-range slips (ollamaChat→llm.mjs; toolLogPath/tailLog ranges).
9. **Close the completeness gaps**: explicitly adopt or defer minimal child env, store-write unknown-field rejection, generic HTTP error bodies, and record the tokenless `/api/state` residual as an accepted risk alongside L3.
10. **Extend Phase 4's test list** per D11 and reconcile the exit criterion "belt doctor 0 issues" with whatever S2's final quarantine semantics are.

