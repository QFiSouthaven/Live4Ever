# Worker W-tools — rich tool cards + hints

Read C:/Users/Falki/Documents/Live4Ever/store/outputs/fanout-2026-12-15/briefs/COMMON.md FIRST and follow it exactly, then this brief. You are worker
tools. Work only inside the current directory (your worktree).

## Owns (exclusively)
- ui/tabs/tools.mjs
- test/ui-tools.test.mjs
- w-report-tools.md

## Mission
Upgrade the Tools tab cards using the hints slice now on /api/state
(t.capabilities[], t.notes, t.tags[], t.health):

1. Card keeps current structure (dot/name/pill/meta/summary/actions) and adds:
   - tags as small pills next to the meta line;
   - a `.hint-block` (visible only when hints toggle is on) listing
     capabilities as bullets + the notes line + health URL when present —
     this is the operator-facing "what does this tool do / gotchas" layer;
   - health URL rendered as muted text (never a clickable external link —
     CSP forbids navigating out; plain text is fine).
2. Optimistic start/stop: keep L4E.busy wiring; while a start is in flight the
   button shows "starting…" (swap textContent, restore on settle — the shell
   re-renders on refresh anyway).
3. badge: running count (already there — keep).
4. Sort: running tools first, then by id.

## Test (test/ui-tools.test.mjs)
buildPage string tests: tools-start act present, hint-block class present,
capabilities/notes/health referenced in client source, no literal "${".
Plus a /api/state slice test like the third test in test/ui.test.mjs (spawn
serve on a temp store, assert every tool has capabilities/notes/tags/health).
