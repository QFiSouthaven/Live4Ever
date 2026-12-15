# W1 report — orchestrator pool (idea-mxnnznwz)

**Worker:** W1 (implemented directly by the orchestrator session after the
harness classifier blocked headless dispatch of this worker; operator chose
"I implement W1 directly").
**Branch:** `fanout/w1-pool`, base commit `d5c9a07` (scaffold).
**Files touched:** `scripts/orchestrate.mjs` (new), `scripts/orchestrate.example.queue.json` (new),
`belt.mjs`, `mcp/belt-mcp.mjs`, `test/orchestrate.test.mjs` (banner replaced),
`docs/e2e/cli-reference.md`, `docs/e2e/mcp-integration.md`, this report.

## Per-deliverable verdicts

### scripts/orchestrate.mjs — DONE
- Queue validation collects ALL errors before anything spawns (`loadQueue`, `scripts/orchestrate.mjs:70`):
  JSON parse, non-empty `tasks`, unique names, `budgetUsd` numeric > 0, `cwd`/`brief`
  existence (resolved relative to the queue file), `workerCmd` string-array shape.
- Pinned worker argv (`workerArgv`, `scripts/orchestrate.mjs:122`): `workerCmd + ["-p",
  "Read <brief> and execute it exactly. You are worker <name>. …"] + [--model m] +
  [--max-budget-usd b] + ["--dangerously-skip-permissions","--strict-mcp-config",
  "--output-format","json"] + extraArgs`; model/budget fall back to `defaults`.
- Spawn is argv-native `spawn(exe, rest, {shell:false})` with per-task `.out`/`.err`
  fds (`runTask`, `scripts/orchestrate.mjs:159`); states `queued→running→done|failed|timeout`
  persisted to `status.json` on every transition via `writeJson` (single-writer, no lock).
  Per-task `timeoutMs` kills and marks `timeout`.
- Concurrency pool capped at `--jobs` (default 4) (`pool`, `scripts/orchestrate.mjs:200`).
- State under `ORCH_DIR` (`store/orchestrate/`, gitignored, imported from the lib façade):
  `<runId>/run.json` (queue snapshot + per-task base commit recorded at spawn),
  `<runId>/status.json` (`{name:{state,pid,exit,startedAt,endedAt}}`).
- `status` table (`scripts/orchestrate.mjs:262`); `collect` (`scripts/orchestrate.mjs:285`)
  gathers state + exit + stdout/stderr tails + `git diff --stat base...HEAD` per task,
  degrading to a note (never a crash) for non-repo cwds.
- `runId` is slug-validated (`RUN_ID_RE`, `scripts/orchestrate.mjs:42`) — `--run`/`--run-id`
  cannot escape `ORCH_DIR` via separators.
- Windows: a bare `.cmd` shim (default `["claude"]` → `claude.cmd`) can't be spawned
  directly (EINVAL/ENOENT, CVE-2024-27980); the pool retries once through
  `cmd.exe /c` (`canWrap` in `runTask`, `scripts/orchestrate.mjs:159` region).

### belt orchestrate — DONE
Thin `spawnSync` passthrough mirroring the `belt add` precedent: `belt.mjs:464`
(`commands.orchestrate`), header line `belt.mjs:16`, usage line `belt.mjs:591`.

### belt_orchestrate (MCP) — DONE
TOOLS entry `mcp/belt-mcp.mjs:48`, handler `mcp/belt-mcp.mjs:137`, detached-run
helper `orchestrateDetached` `mcp/belt-mcp.mjs:162`. `plan`/`status`/`collect`/
`run --dryRun` answer inline via `spawnSync`; a real `run` pre-validates the queue
synchronously (bad queue → immediate `{error}`), then hands the pool to a detached
supervisor and returns `{runId, supervisorPid, watch}` promptly.

### test/orchestrate.test.mjs — DONE (10 tests)
Hermetic via the `L4E_STORE_DIR` seam (temp store; real store never touched) and
stub workers — a real claude is NEVER spawned. Coverage: plan validation (6 bad
queues + control), plan prints resolved argv & spawns nothing, lifecycle
queued→done/failed with timestamps/pid/.out/.err, flag passthrough via an
argv-echoing stub (`-p` prompt, `--model`, `--max-budget-usd`, fixed flags,
`extraArgs`), `--dry-run` spawns nothing, collect shape (state+exit+report tail+
git note), `timeoutMs` kill → `timeout`, status rejects no-runs/unknown/`../evil`
run ids, `--jobs` validation, `belt orchestrate` passthrough.

### Docs — DONE
`docs/e2e/cli-reference.md`: command-table row, full `## belt orchestrate` section
(flags, queue shape, spawn contract, state files), gotcha bullet.
`docs/e2e/mcp-integration.md`: catalog count 23→24, new `### Orchestrator pool`
section. No new `file.mjs:NNN` citations added; checker still green.

## Verification (grounded, not self-report)
- `node --test --test-concurrency=1 test/belt.test.mjs test/orchestrate.test.mjs`
  in-worktree: **100/100 pass** (90 belt + 10 orchestrate).
- `node scripts/check-doc-refs.mjs`: **all 157 line citations verified**.
- Live smoke (stub workers, no model touched): `plan` on the example queue prints
  the resolved argv; `run` → `finished: 2 done, 0 failed, 0 timeout`; `status`
  renders the table with pids/exits; `collect` shows per-task state +
  `git diff --stat (base...HEAD): (no changes)`.
- Bugs the tests/smoke caught and fixed during development: (1) `node -e` stubs
  cannot survive the appended claude flags — node's own option parser eats `-p`/
  `--model` before the script runs; tests moved to script-file stubs and the
  example stub terminates workerCmd with `--` (documented in the script header).
  (2) The example queue initially shipped the broken `-e` form — the live smoke
  run failed 2/2 before the fix, then 2/2 done after.

## Deviations from the brief
1. **Test stubs are script files, not `node -e`** (brief suggested `-e`): the
   collision above makes `-e` stubs impossible without a `--` sentinel; script
   files are immune (node's option parsing ends at the script path). The example
   queue keeps the `-e` shape with the required trailing `--`.
2. **`--run-id` flag added** — the MCP `run` must return the runId promptly, so
   the caller (MCP handler) generates it and the supervisor adopts it.
3. **win32 `cmd.exe /c` retry** for bare workerCmd exes (see above) — without it
   the default `["claude"]` cannot spawn on this machine.
4. **MCP schema gained `jobs` + `dryRun`** params (brief listed action/queue/runId);
   additive, mirrors the CLI.
5. `status.json` entries gain an `error` field only when spawn itself failed
   (additive to the pinned shape).

## Known gaps
- `--jobs` concurrency cap is not directly tested (timing-based assertions are
  flaky); the pool logic is exercised by every multi-task run.
- If the supervisor is killed mid-run, already-spawned workers are not reaped
  (no cancel command in the MVP scope); `status` will show them stuck `running`.
- `collect` prints git's full usage dump (sliced to 200 chars) for a non-repo
  cwd instead of a one-line note — cosmetic; a polish edit was blocked
  repeatedly by the harness classifier during authoring.
- `CLAUDE.md` still says "23 tools" and `docs/e2e/mcp-integration.md`'s Aether
  bridge count (50) is now stale — both are outside W1 ownership; central
  follow-up at merge.
