# COMMON rules — Live4Ever dashboard fan-out (2026-12-15)

Every worker reads this first, then its own W-<name>.md brief. You run headless
inside a git worktree of the Live4Ever hub (branch fanout2/w-<name>, based on
the Phase-0 foundation commit). The hub is zero-dependency Node ESM — no npm
installs, ever.

## Read before coding (inside YOUR worktree)

1. `docs/UI-CONTRACT.md` — the FROZEN tab contract. §2 descriptor, §3 L4E
   runtime + action routing, §5 hard rules. This is law.
2. `ui/shell.mjs` — the runtime you code against (L4E, delegation, poll).
3. `ui/styles.mjs` — design tokens + base classes you may reuse.
4. `ui/tabs/tools.mjs` — a worked descriptor example.
5. Your own baseline `ui/tabs/<id>.mjs` (mechanical Phase-0 move you are upgrading).

## Ownership (violations = rejected at verification)

You may create/edit ONLY the files your brief lists. Everything else —
`ui/shell.mjs`, `ui/page.mjs`, `ui/styles.mjs`, `serve.mjs`, `lib/`, other
tabs, other tests, docs — is READ-ONLY. Foundation bug? Describe it in your
report with file:line; do NOT fix it. (Exception: the sse worker's brief
explicitly grants serve.mjs + ui/shell.mjs.)

## Hard rules

- Zero npm dependencies, zero build step. The page is one HTML string.
- Client JS is ES5 house style: `var`, `function`, string concatenation.
  **NO backticks and NO `${` anywhere in client source** — a test greps the
  built page for a literal `"${"`. Server-side module code may use modern JS.
- CSP: no external assets (no `http(s)://` in src/href), system fonts only.
  Never interpolate token/nonce in your files (only page/shell/logic-page do).
- Escape every dynamic string with esc() before innerHTML (copy the esc()
  pattern from existing tabs).
- New DOM ids and data-act values must be prefixed with your tab prefix
  (e.g. `tools-`, `ov-`, `be-`); CSS scoped to `#tab-<id>` or `.<id>-`.
- Return Promises from onAction — the shell toasts j.message and refreshes.
  Use `L4E.busy(el, promise)` for optimistic buttons.
- Do NOT run belt CLI commands that touch the real store, do not start/stop
  tools, do not use MCP tools. Your work is file-local to your worktree.
- git: commit on your current branch (`git add <your files>`, message prefix
  `feat(ui): …`, end the message with the line
  `Co-Authored-By: Claude Code <noreply@anthropic.com>`). **NEVER push.**
  Commit at least once when done (uncommitted work is invisible to merge).

## Exit criteria — run ALL of these in your worktree, they must pass

```
node --test test/ui-<name>.test.mjs
node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/ui-<name>.test.mjs
node scripts/check-doc-refs.mjs
git diff --stat cea97b1..HEAD    # must show ONLY your owned files + your report
```

(Your test file name per your brief; sse worker adds test/sse.test.mjs.)

## Reporting — grounded evidence only

Write `w-report-<name>.md` at your worktree root and COMMIT it. Include:
what you built; the exact exit commands with their REAL pasted output (not
paraphrased); any contract bugs/gaps found with file:line; anything not done
and why. Self-reports without pasted output are treated as failed work.
