# Worker W-outputs — outputs list

Read C:/Users/Falki/Documents/Live4Ever/store/outputs/fanout-2026-12-15/briefs/COMMON.md FIRST and follow it exactly, then this brief. You are worker
outputs. Work only inside the current directory (your worktree).

## Owns (exclusively)
- ui/tabs/outputs.mjs
- test/ui-outputs.test.mjs
- w-report-outputs.md

## Mission
Upgrade the Outputs tab (store/outputs listing — state.outputs is an array of
file names ONLY; do not invent fields):

1. Keep the empty state (belt output save hint).
2. List rows: file name in monospace + a "copy name" button (act
   ov... NO — prefix is out-: act out-copy) using navigator.clipboard.writeText
   with a toast fallback message; guard clipboard absence (may throw —
   try/catch, toast on failure).
3. Count line ("N saved").
4. Hint-block: "belt output save <name> [file] writes here; belt output list
   shows the same".

## Test (test/ui-outputs.test.mjs)
buildPage string tests: out-copy act present, count id present, no "${".
