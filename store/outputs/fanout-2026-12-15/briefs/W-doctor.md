# Worker W-doctor — doctor tab

Read C:/Users/Falki/Documents/Live4Ever/store/outputs/fanout-2026-12-15/briefs/COMMON.md FIRST and follow it exactly, then this brief. You are worker
doctor. Work only inside the current directory (your worktree).

## Owns (exclusively)
- ui/tabs/doctor.mjs
- test/ui-doctor.test.mjs
- w-report-doctor.md

## Mission
Upgrade the Doctor tab (state.doctor = [{id, ok, issues[]}]):

1. Show ALL tools: healthy ones as a muted one-line list with a green dot
   (currently only failures show — keep the "doctor: N/M ok" summary line);
   failing tools as cards with their issues list (red).
2. badge = failing count (keep).
3. Hint-block: "same checks as belt doctor — manifests, paths, node_modules,
   ports, memory audit chain; a port conflict is suppressed only when the
   belt owns the port".
4. Keep it quiet when all healthy (summary line + muted list, no alarm).

## Test (test/ui-doctor.test.mjs)
buildPage string tests: doctor summary id present, hint-block present,
no "${".
