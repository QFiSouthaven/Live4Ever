/**
 * ui/logic-page.mjs — the standalone GET /logic page: buildLogicPage assembles
 * the shared neon-bar view (ui/logic-view.mjs, prefix "" → the original
 * unprefixed ids) inside this page's own chrome. This is one of the three
 * modules allowed to interpolate the startup token/nonce (docs/UI-CONTRACT.md
 * §5.1); ui/logic-view.mjs never sees either, so the token-carrying post() and
 * the page's own toast() are handed to it as client source. Dark bg, one neon
 * accent, monospace, no frameworks, no external assets (CSP default-src 'none').
 */
import { logicView } from "./logic-view.mjs";
export function buildLogicPage({ token, nonce }) {
  const view = logicView({
    prefix: "",
    host: "page",
    // The standalone keeps its own post(): the per-startup token is interpolated
    // HERE (S1), never inside ui/logic-view.mjs.
    post: `function post(path, body){
  // the token is interpolated by ui/logic-page.mjs at page build time (per-startup token, S1)
  return fetch(path, { method:'POST', headers:{ 'Content-Type':'application/json', 'x-belt-token': '${token}' }, body: JSON.stringify(body) })
    .then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (!r.ok) throw new Error(j.message || ('HTTP ' + r.status));
        return j;
      });
    });
}`,
    toast: `var toastTimer = null;
function toast(msg, ok){
  var t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.className = 'toast show' + (ok ? '' : ' bad');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function(){ t.className = 'toast'; }, 4000);
}`,
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Live4Ever — Progression</title>
<style>
${PAGE_CSS}${view.css()}</style>
</head>
<body>
${view.markup()}
<script nonce="${nonce}">
${view.client()}
</script>
</body>
</html>
`;
}

/**
 * Page chrome only — the shared view CSS comes from ui/logic-view.mjs. Declared
 * below the builder on purpose: docs/e2e/core-internals.md cites
 * ui/logic-page.mjs:10 for buildLogicPage (scripts/check-doc-refs.mjs), so the
 * export stays on line 10.
 */
const PAGE_CSS = `
:root{
  --bg:#05070b; --black:#000; --panel:#0b0f16; --border:#1c2432;
  --text:#dfe7f0; --muted:#6e7f96; --neon:#46f7b2; --neon-dim:rgba(70,247,178,.28);
  --warn:#e0a94a; --bad:#f47067;
}
*{box-sizing:border-box}
html,body{min-height:100%}
body{margin:0;background:var(--bg);color:var(--text);transition:background .5s ease;
  font:14px/1.55 ui-monospace,"Cascadia Mono",Consolas,"Courier New",monospace}
/* the view fades its own stage; the page answers by going black (one client,
   two hosts — :has() keeps the researching class off document.body) */
body:has(.lv-stage.researching){background:var(--black)}
#stage{max-width:760px;margin:0 auto;padding:64px 22px 60px}
header{display:flex;justify-content:space-between;align-items:baseline;gap:16px;margin-bottom:24px}
h1{margin:0;font-size:15px;letter-spacing:.16em;text-transform:uppercase;color:var(--neon);
  text-shadow:0 0 12px var(--neon-dim)}
.sub{color:var(--muted);font-size:12px;margin-top:4px}
.home{color:var(--muted);text-decoration:none;border:1px solid var(--border);border-radius:6px;padding:3px 10px;font-size:12px}
.home:hover{color:var(--neon);border-color:var(--neon)}
`;
