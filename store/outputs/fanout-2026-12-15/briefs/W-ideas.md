# Worker W-ideas — ideas table + filters

Read C:/Users/Falki/Documents/Live4Ever/store/outputs/fanout-2026-12-15/briefs/COMMON.md FIRST and follow it exactly, then this brief. You are worker
ideas. Work only inside the current directory (your worktree).

## Owns (exclusively)
- ui/tabs/ideas.mjs
- test/ui-ideas.test.mjs
- w-report-ideas.md

## Mission
Upgrade the Ideas tab (keep buildProgress 45-min stale logic and the
build/retry/mark-built semantics EXACTLY — they encode real belt behavior):

1. **Status filter chips** above the table: all / new / building / built —
   client-side filter, remembered in a module var (not localStorage).
   Filter state must survive re-renders (re-apply after every render()).
2. Keep table columns; add a small "linked actions: N" indicator when
   i.linkedActions?.length (the state payload carries linkedActions).
3. Build-progress row keeps the ⏳ phase text; when a build is live, disable
   that row's buttons (already implicit — keep).
4. badge: open (not built) count — keep.
5. Empty state keeps the CLI hint text.

## Test (test/ui-ideas.test.mjs)
buildPage string tests: ideas-build/ideas-built acts present, filter chip
data-acts (ideas-filter), buildProgress 45-min comment survived, no "${".
