# Worker W-overview — wish-first Overview tab

Read C:/Users/Falki/Documents/Live4Ever/store/outputs/fanout-2026-12-15/briefs/COMMON.md FIRST and follow it exactly, then this brief. You are worker
overview. Work only inside the current directory (your worktree).

## Owns (exclusively)
- ui/tabs/overview.mjs
- test/ui-overview.test.mjs
- w-report-overview.md

## Mission
Upgrade the Overview tab into the wish-first landing page (the vision
diagram's "what do I want to do?").

1. **Wish hero** — keep id `ov-wish` + act `ov-wish` (POST /api/do logic stays
   byte-equivalent). Bigger visual treatment: prompt-style input + button,
   placeholder rotating through 3 example wishes is a nice touch if cheap.
2. **Status strip** — stat cards built from /api/state: tools running/total,
   LLM backends up/total, doctor ok/total (red when <total), backends pending,
   open ideas, memory entries. Each card clickable → L4E.go('#<tab>') to jump
   to that tab (add data-act ov-goto + data-go="<tabid>").
3. **Quick actions row** — small buttons: start all / stop all are already in
   the header (do not duplicate); instead: "scan LAN" jump, "open /logic" link,
   "wish a guide" jump to Logic tab.
4. Keep the existing hint-block text; add a .hint-block explaining the strip.
5. badge(state): return null (Overview is the default tab).

## Test (test/ui-overview.test.mjs)
String-level tests on buildPage({token:"t",nonce:"n"}): contains ov-wish,
ov-strip, ov-goto, the stat class, and no literal "${". Also assert every
data-go target is one of the 8 tab ids. Model on test/ui.test.mjs imports.
