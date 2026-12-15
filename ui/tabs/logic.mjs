/**
 * ui/tabs/logic.mjs — Logic tab (#logic): the neon-bar progression view,
 * embedded inline from ui/logic-view.mjs with prefix "logic-" (no iframe). The
 * standalone /logic page composes the same view with prefix "" and keeps its
 * pinned hooks; the tab keeps the href="/logic" escape hatch as a
 * "full-screen view" link inside the section.
 *
 * No token and no template interpolation in the emitted client
 * (docs/UI-CONTRACT.md §5.1): it talks to the API through L4E.post and toasts
 * through L4E.toast. poll:false — the view is wish-driven, never state-driven.
 */
import { logicView } from "../logic-view.mjs";

const view = logicView({ prefix: "logic-", host: "tab" });

export const tab = {
  id: "logic",
  title: "Logic",
  order: 40,
  hint: "the progression bar — wish, watch the bar grow, follow the guide",
  poll: false,
  bare: true,
  css() {
    // The neon palette is scoped to the section (UI-CONTRACT §6: the Logic neon
    // palette is the one exception to consuming the shared tokens; --warn/--bad
    // map onto the dashboard's amber/red rather than redefining them).
    return `
#tab-logic{--neon:#46f7b2;--neon-dim:rgba(70,247,178,.28);--warn:var(--amber);--bad:var(--red);padding-top:26px}
#tab-logic .lv-top{display:flex;justify-content:flex-end;margin-bottom:10px}
#tab-logic .lv-full{color:var(--muted);text-decoration:none;border:1px solid var(--border);
  border-radius:6px;padding:3px 10px;font-size:12px}
#tab-logic .lv-full:hover{color:var(--neon);border-color:var(--neon)}
#tab-logic .lv-stage{max-width:760px}
${view.css()}
/* the bar is a fixed overlay in both hosts; inside the dashboard it parks below
   the sticky nav (which paints over it, z-index 5) instead of on the page
   header. AFTER the shared view CSS: the scoped selectors are the same
   specificity, so the cascade decides. */
#tab-logic #logic-bar{z-index:4}
#tab-logic #logic-bar.top{transform:translate(26px,140px)}`;
  },
  markup() {
    return view.markup();
  },
  client() {
    return view.client();
  },
};
