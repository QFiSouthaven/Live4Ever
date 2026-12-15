/**
 * ui/tabs/logic.mjs — Logic tab (#logic). Phase-0 stub: keeps the dashboard's
 * href="/logic" link (test-pinned) and a neon placeholder. The logic work
 * package replaces this with the shared logicView({prefix}) implementation.
 */
export const tab = {
  id: "logic",
  title: "Logic",
  order: 40,
  hint: "the progression bar — wish, watch the bar grow, follow the guide",
  poll: false,
  bare: true,
  css() {
    return `
#tab-logic .logic-stub{background:#05070b;border:1px solid #17332b;border-radius:12px;
  padding:42px 24px;text-align:center;color:#9fe9cd;font-family:ui-monospace,Consolas,monospace}
#tab-logic .logic-stub b{color:#46f7b2;letter-spacing:.06em}
#tab-logic .logic-stub .btn{margin-top:14px;background:#0b141a;border-color:#1f4a3d;color:#46f7b2}
`;
  },
  markup() {
    return `<div class="logic-stub">
  <b>▁▂▃ LOGIC ▃▂▁</b><br>
  the neon progression view lands here — for now, open the standalone page.
  <br><a class="btn" href="/logic">open /logic</a>
</div>`;
  },
  client() {
    return `(function(){
L4E.registerTab({ id: 'logic', render: function(){} });
})();`;
  },
};
