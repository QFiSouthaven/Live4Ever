# Worker W-backends — backends/registry/scan tab

Read C:/Users/Falki/Documents/Live4Ever/store/outputs/fanout-2026-12-15/briefs/COMMON.md FIRST and follow it exactly, then this brief. You are worker
backends. Work only inside the current directory (your worktree).

## Owns (exclusively)
- ui/tabs/backends.mjs
- test/ui-backends.test.mjs
- w-report-backends.md

## Mission
The operator's must-have tab ("endpoint set up / auto find live endpoints").
Keep chips + registry table + scan button semantics, then upgrade:

1. **Scan button**: while the scan POST is in flight show "scanning…" (busy
   already disables; swap text). On success the shell toasts j.message — the
   scan response includes {found, approved, results:[...]}; if found>0 the
   toast already says it; no extra work needed beyond the busy text.
2. Registry table: add a Source column (b.source — "scan" or "manual"), dim
   disabled rows (tr.dim), and add a **remove** button per row
   (act be-remove → POST /api/backends-remove {id}; confirm via
   window.confirm("remove <name>? this deletes the stored key") first).
3. Keep badge = pending count. Keep approve/disable acts unchanged.
4. Hint-block under the chips explaining: scan is read-only probing of private
   /24s, nothing joins the ladder until approved, keys are redacted server-side.

## Test (test/ui-backends.test.mjs)
buildPage string tests: be-scan/be-approve/be-disable/be-remove present,
Source column header, no "${", no external assets in your markup.
