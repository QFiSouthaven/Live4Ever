# Worker W-memory — memory feed + filters

Read C:/Users/Falki/Documents/Live4Ever/store/outputs/fanout-2026-12-15/briefs/COMMON.md FIRST and follow it exactly, then this brief. You are worker
memory. Work only inside the current directory (your worktree).

## Owns (exclusively)
- ui/tabs/memory.mjs
- test/ui-memory.test.mjs
- w-report-memory.md

## Mission
Upgrade the Memory tab (feed = last 15 of the audit-chained log):

1. Keep mem-add + Enter handling + the duplicate-entry guard exactly.
2. **Filter chips** (client-side over the loaded 15): all + one chip per
   distinct e.by actor seen in the feed; re-apply filter after each render.
3. Show entry count ("showing N of 15") and keep newest-first.
4. Render e.kind when present as a second tag pill (entries carry
   tool/kind tags per the belt memory format — check what fields exist in
   the state payload; render defensively: only fields present).
5. Hint-block: "belt remember mirrors to the P0 hub when E: is present;
   never hand-edit store/memory.jsonl (SHA-256 chain)".

## Test (test/ui-memory.test.mjs)
buildPage string tests: mem-add act, filter act mem-filter, count line id,
no "${".
