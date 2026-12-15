# Worker W-logic — shared neon-bar view (tab + standalone)

Read C:/Users/Falki/Documents/Live4Ever/store/outputs/fanout-2026-12-15/briefs/COMMON.md FIRST and follow it exactly, then this brief. You are worker
logic. Work only inside the current directory (your worktree).

## Owns (exclusively)
- ui/tabs/logic.mjs
- ui/logic-view.mjs   (NEW — shared neon-bar view)
- ui/logic-page.mjs   (refactor to compose from logic-view)
- test/ui-logic.test.mjs
- w-report-logic.md
- test/logic-ui.test.mjs is READ-ONLY — it must stay green UNCHANGED.

## Mission
Fold the neon-bar progression view into the Logic TAB while the standalone
/logic page keeps every pinned hook byte-identically.

1. Create ui/logic-view.mjs exporting logicView({prefix}) → {css, markup,
   client} — one implementation of the bar/guide/wish flow (MOCK contract,
   SEG_W, beginBar glide, actionable() forward-only ticking, "invalidated by
   replan" note). prefix "" → ids wish/bar/guide/go/status/meta/toast
   (standalone); prefix "logic-" → tabbed ids (logic-wish, logic-bar, ...).
   The client factory takes the prefix so getElementById calls use prefixed
   ids; the standalone keeps its own post() (token is interpolated by
   logic-page.mjs); the TAB client uses L4E.post (no token in tab files!) and
   L4E.toast.
2. ui/logic-page.mjs: refactor to assemble from logicView({prefix:""}) —
   output must keep: id="wish", data-act="wish", id="bar", id="guide",
   "invalidated by replan", token embed, <script nonce>, no external assets
   (test/logic-ui.test.mjs pins these — run it).
3. ui/tabs/logic.mjs: embed the prefixed view inline (no iframe). poll:false;
   onShow renders the mock guide once (idempotent). Keep an href="/logic"
   link ("full-screen view") inside the tab. The tab's neon CSS is scoped
   under #tab-logic (the standalone keeps its page-level CSS).
4. The tab client must NOT contain the token or any ${ — it uses L4E.post.

## Test (test/ui-logic.test.mjs)
buildPage contains logic-wish/logic-bar/logic-guide + href="/logic";
buildLogicPage still contains every pinned hook from test/logic-ui.test.mjs;
no literal "${" in either. Run test/logic-ui.test.mjs — it must pass UNCHANGED.
