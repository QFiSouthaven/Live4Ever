/**
 * ui/logic-view.mjs — ONE implementation of the neon-bar progression view
 * (wish → researching bar → step guide), shared by the standalone GET /logic
 * page (ui/logic-page.mjs) and the dashboard's Logic tab (ui/tabs/logic.mjs).
 *
 *   logicView({ prefix, host, post, toast }) → { css, markup, client }
 *
 * - `prefix` drives every DOM id and the wish action name: "" keeps the pinned
 *   standalone originals (wish/bar/guide/go/status/meta/toast/stage,
 *   data-act="wish"); "logic-" produces the tabbed ids (logic-wish/logic-bar/…,
 *   data-act="logic-wish") required by docs/UI-CONTRACT.md §5.4.
 * - `host: "page"` (standalone) wires click/Enter directly and MUST be given the
 *   caller's own `post`/`toast` client source — the per-startup token is
 *   interpolated by ui/logic-page.mjs, which is the only one of these three
 *   modules allowed to see it (UI-CONTRACT §5.1).
 * - `host: "tab"` wires through the shell runtime instead: L4E.registerTab with
 *   onShow (renders the mock guide once, idempotent) + onAction for the wish
 *   act, and the default `post`/`toast` are L4E.post / L4E.toast — no token,
 *   no nonce anywhere in the tab's output.
 * - `css` is scoped: "" for the standalone (page-level CSS) or "#tab-logic " for
 *   the tab, so the neon palette never leaks into the dashboard.
 *
 * Emitted client JS is ES5 house style: `var`/`function`/string concat, and no
 * backticks and no literal "${" survive into the built page (UI-CONTRACT §5.2).
 */

/**
 * Shared view CSS. `scope` prefixes every selector ("" standalone,
 * "#tab-logic " in the tab); `id` maps a bare id name to its prefixed id.
 * Colors come from tokens the host defines: the standalone declares the whole
 * neon palette on :root, the tab scopes --neon/--neon-dim/--warn/--bad onto
 * #tab-logic (UI-CONTRACT §6 — the Logic neon palette is the one exception).
 */
function viewCss(scope, id) {
  const WISH = id("wish");
  const BAR = id("bar");
  const STATUS = id("status");
  return `
/* ---- shared neon-bar progression view (ui/logic-view.mjs) ---- */
${scope}.lv-stage{transition:opacity .45s ease}
${scope}.lv-stage.researching{opacity:0}
${scope}.lv-h2{font-size:11px;text-transform:uppercase;letter-spacing:.14em;color:var(--muted);margin:26px 0 10px;font-weight:400}
${scope}.search{display:flex;gap:8px}
${scope}#${WISH}{flex:1;background:var(--panel);border:1px solid var(--border);color:var(--text);border-radius:8px;
  padding:11px 14px;font:inherit;color-scheme:dark}
${scope}#${WISH}:focus{outline:none;border-color:var(--neon);box-shadow:0 0 0 1px var(--neon-dim),0 0 18px var(--neon-dim)}
${scope}#${WISH}:disabled{opacity:.55}
${scope}.btn{background:transparent;color:var(--neon);border:1px solid var(--neon);border-radius:8px;
  padding:10px 18px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}
${scope}.btn:hover{background:rgba(70,247,178,.08);box-shadow:0 0 16px var(--neon-dim);border-color:var(--neon)}
${scope}.btn:disabled{color:var(--muted);border-color:var(--border);background:transparent;box-shadow:none;cursor:default}
${scope}.lv-hint{color:var(--muted);font-size:11.5px;margin:8px 0 20px}
${scope}#${STATUS}{min-height:18px;color:var(--neon);font-size:12px;letter-spacing:.1em;margin:0 0 4px}
${scope}.lv-stage:not(.researching) #${STATUS}{color:var(--muted)}
${scope}.meta{color:var(--muted);font-size:11.5px;margin:0}
${scope}.badge{border:1px solid var(--border);border-radius:4px;padding:0 6px;color:var(--muted)}
/* the neon bar: transform-only positioning so the bottom→top-left glide always interpolates */
${scope}#${BAR}{position:fixed;left:0;top:0;display:flex;gap:5px;align-items:center;pointer-events:none;opacity:0;
  transform:translate(50vw,calc(100vh - 110px)) translateX(-50%);
  transition:transform 1.15s cubic-bezier(.22,.68,.24,1),opacity .45s ease}
${scope}#${BAR}.live{opacity:1}
${scope}#${BAR}.top{transform:translate(26px,30px)}
${scope}#${BAR}.noanim{transition:none}
${scope}.seg{height:7px;width:var(--w,70px);border-radius:999px;background:var(--neon);opacity:.9;
  box-shadow:0 0 6px var(--neon),0 0 20px var(--neon-dim);animation:lv-grow .45s ease both}
${scope}.seg.dim{background:#1f3a33;box-shadow:none;opacity:.7}
${scope}ol.steps{list-style:none;margin:0;padding:0;border:1px solid var(--border);border-radius:10px;background:var(--panel)}
${scope}ol.steps li{display:flex;align-items:flex-start;gap:11px;padding:12px 15px;border-bottom:1px solid var(--border)}
${scope}ol.steps li:last-child{border-bottom:none}
${scope}.num{color:var(--muted);font-size:11px;min-width:22px;padding-top:2px}
${scope}.box{width:16px;height:16px;accent-color:var(--neon);margin:1px 0 0;cursor:pointer;flex:none}
${scope}.box:disabled{cursor:default}
${scope}.ph{width:16px;height:8px;margin-top:4px;flex:none;border:1px solid var(--border);border-radius:2px}
${scope}.step-body{flex:1}
${scope}.title{font-size:14px}
${scope}li.done .title{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--neon-dim)}
${scope}li.stale .title{color:var(--muted);text-decoration:line-through}
${scope}.note{color:var(--muted);font-size:11.5px}
${scope}.note.warn{color:var(--warn)}
${scope}.kind{font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--neon);
  border:1px solid var(--border);border-radius:4px;padding:0 5px;margin-left:6px}
${scope}.empty{color:var(--muted);border:1px dashed var(--border);border-radius:10px;padding:16px;font-size:13px}
${scope}.toast{position:fixed;right:18px;bottom:18px;max-width:360px;background:var(--panel);border:1px solid var(--border);
  border-left:2px solid var(--neon);border-radius:8px;padding:9px 14px;font-size:12.5px;opacity:0;
  transform:translateY(6px);transition:all .25s;pointer-events:none}
${scope}.toast.show{opacity:1;transform:none}
${scope}.toast.bad{border-left-color:var(--bad)}
@keyframes lv-grow{from{width:0;opacity:0}to{width:var(--w,70px);opacity:.9}}
`;
}

/**
 * Shared client: the whole wish → bar → guide flow, host-agnostic except for the
 * `post`/`toast` sources and the final wiring block. ES5, no token, no "${".
 */
function viewClient({ id, postSrc, toastSrc, host }) {
  const els = `var els = {
  bar: document.getElementById('${id("bar")}'), stage: document.getElementById('${id("stage")}'),
  wish: document.getElementById('${id("wish")}'), go: document.getElementById('${id("go")}'),
  status: document.getElementById('${id("status")}'), meta: document.getElementById('${id("meta")}'),
  guide: document.getElementById('${id("guide")}')
};`;
  const body = `// Mock path: with no progression on record the view renders this, which mirrors
// the FROZEN stub contract (lib/logic/progression.mjs) field for field.
var MOCK = { ok: true, wishId: 'mock', wish: 'no progression on record — stub contract demo',
  steps: [{ id: 's1', title: 'stub step', kind: 'human', status: 'pending' }], transcript: [], method: 'stub' };
var SEG_W = [88, 54, 120, 40, 70, 96, 64, 110];
var MAX_SEGS = 6;
// The API answers in one shot (no streaming yet), so the bar's growth is
// cosmetic pacing on a timer; MIN_MS keeps an instant stub reply from flashing.
var MIN_RESEARCH_MS = 1500;
${els}
var steps = [], current = MOCK, busy = false, growTimer = null;

function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function wait(ms){ return new Promise(function(r){ setTimeout(r, Math.max(0, ms || 0)); }); }
${toastSrc}
${postSrc}
// The only step a human may tick: the first one that is neither done nor
// invalidated. Everything after it is locked — steps are not skippable.
function actionable(){
  for (var i = 0; i < steps.length; i++) {
    var s = steps[i];
    if (s.status === null || s.status === 'done') continue;
    return i;
  }
  return -1;
}
function addSeg(){
  var s = document.createElement('i');
  s.className = 'seg';
  s.style.setProperty('--w', SEG_W[els.bar.children.length % SEG_W.length] + 'px');
  els.bar.appendChild(s);
}
function renderBar(){
  var n = Math.max(steps.length, 1), cur = actionable();
  while (els.bar.children.length < n) addSeg();
  while (els.bar.children.length > n) els.bar.removeChild(els.bar.lastChild);
  for (var i = 0; i < n; i++) {
    var st = steps[i] ? steps[i].status : null;
    els.bar.children[i].className = 'seg' + (st === 'done' || i === cur ? '' : ' dim');
  }
}
function renderMeta(){
  var stages = [];
  (current.transcript || []).forEach(function(t){ if (t && t.stage && stages.indexOf(t.stage) < 0) stages.push(t.stage); });
  els.meta.innerHTML = (current === MOCK ? '<span class="badge">mock</span> ' : '') +
    esc(current.wish || '') + ' <span class="badge">' + esc(current.method || '?') + '</span>' +
    ' <span class="badge">' + esc(current.wishId || '?') + '</span>' +
    (stages.length ? ' <span class="badge">stages: ' + esc(stages.join(' → ')) + '</span>' : '');
}
function renderGuide(){
  if (!steps.length){ els.guide.innerHTML = '<div class="empty">this progression has no steps</div>'; return; }
  var cur = actionable();
  els.guide.innerHTML = '<ol class="steps">' + steps.map(function(s, i){
    var stale = s.status === null, done = s.status === 'done', open = !stale && !done;
    var box = stale ? '<span class="ph" title="invalidated"></span>'
      : done ? '<input class="box" type="checkbox" checked disabled title="done — progression is forward-only">'
      : i === cur ? '<input class="box" type="checkbox" data-i="' + i + '" title="mark done">'
      : '<span class="ph" title="locked"></span>';
    var note = stale ? '<div class="note warn">invalidated by replan</div>'
      : (open && i !== cur ? '<div class="note">locked — finish step ' + (cur + 1) + ' first</div>' : '');
    return '<li class="' + (done ? 'done' : '') + (stale ? ' stale' : '') + '">' +
      '<span class="num">' + (i + 1) + '</span>' + box +
      '<span class="step-body"><span class="title">' + esc(s.title) + '</span>' +
      (s.kind ? '<span class="kind">' + esc(s.kind) + '</span>' : '') + note + '</span></li>';
  }).join('') + '</ol>';
}
function renderAll(){ renderBar(); renderMeta(); renderGuide(); }
// Contract shape in, view state out. No steps (or a failed progression) falls
// back to the mock — the view is never blank.
function apply(p){
  var list = p && Array.isArray(p.steps) ? p.steps : [];
  if (list.length){
    current = p;
    steps = list.map(function(s){
      return { id: s && s.id, title: (s && s.title) || '(untitled step)',
        kind: (s && s.kind) || '', status: s && s.status === undefined ? 'pending' : s.status };
    });
  } else {
    current = MOCK;
    steps = MOCK.steps.map(function(s){ return { id: s.id, title: s.title, kind: s.kind, status: s.status }; });
  }
}
function beginBar(){
  els.bar.classList.add('noanim');
  els.bar.classList.remove('top', 'live');
  while (els.bar.children.length) els.bar.removeChild(els.bar.lastChild);
  addSeg();
  void els.bar.offsetWidth; // flush: the glide must start from the bottom, not mid-slide
  els.bar.classList.remove('noanim');
  els.bar.classList.add('live');
  setTimeout(function(){ els.bar.classList.add('top'); }, 300);
  growTimer = setInterval(function(){ if (els.bar.children.length < MAX_SEGS) addSeg(); }, 420);
}
function stopGrow(){ if (growTimer) { clearInterval(growTimer); growTimer = null; } }
function finish(){
  stopGrow();
  els.stage.classList.remove('researching');
  els.wish.value = ''; busy = false; els.go.disabled = false; els.wish.disabled = false;
}
// One wish at a time. Resolves to { message } so the shell can toast it in the
// tab; rejects after the local error UI so the standalone can toast its own.
function submit(){
  if (busy) return Promise.reject(new Error('one wish at a time'));
  var wish = (els.wish.value || '').trim();
  if (!wish) return Promise.reject(new Error('describe the wish first'));
  busy = true; els.go.disabled = true; els.wish.disabled = true;
  els.stage.classList.add('researching');
  els.status.textContent = 'researching…';
  beginBar();
  var started = Date.now();
  return post('/api/logic-wish', { wish: wish })
    .then(function(j){ return wait(MIN_RESEARCH_MS - (Date.now() - started)).then(function(){ return j; }); })
    .then(function(j){
      if (j && j.ok === false) throw new Error(j.message || 'the progression failed');
      apply(j);
      renderAll();
      var msg = 'guide ready — ' + steps.length + ' step' + (steps.length === 1 ? '' : 's');
      els.status.textContent = msg;
      return { message: msg };
    }, function(e){
      els.status.textContent = '';
      apply(null);
      renderAll();
      throw e;
    })
    .then(function(j){ finish(); return j; }, function(e){ finish(); throw e; });
}
// Forward-only ticking: the guide's one live checkbox marks its step done
// client-side (no step-status route in the frozen contract yet).
document.addEventListener('change', function(ev){
  var t = ev.target;
  if (!t || !t.classList || !t.classList.contains('box')) return;
  var i = Number(t.getAttribute('data-i'));
  if (!(i >= 0) || !steps[i]) return;
  steps[i].status = 'done';
  renderAll();
});`;
  const wiring = host === "tab"
    ? `var booted = false;
function boot(){ if (booted) return; booted = true; apply(null); renderAll(); }
boot(); // the shell only calls onShow once /api/state has landed — paint now anyway
L4E.registerTab({
  id: 'logic',
  onShow: boot,
  onAction: function(act){ return act === '${id("wish")}' ? submit() : undefined; }
});
document.addEventListener('keydown', function(e){
  if (e.key === 'Enter' && e.target && e.target.id === '${id("wish")}') submit().then(null, function(){});
});`
    : `function run(){ submit().then(null, function(e){ toast(e.message || 'request failed', false); }); }
els.go.addEventListener('click', run);
els.wish.addEventListener('keydown', function(e){ if (e.key === 'Enter') run(); });
apply(null);
renderAll();`;
  return `(function(){
"use strict";
${body}
${wiring}
})();`;
}

/**
 * Build the shared view. Returns `{ css, markup, client }` — all functions, so
 * the tab descriptor can hand them straight to the shell.
 */
export function logicView({ prefix = "", host = "tab", post = null, toast = null } = {}) {
  if (host !== "page" && host !== "tab") throw new Error(`logicView: unknown host ${JSON.stringify(host)}`);
  // The token never crosses into this module: the standalone host must bring its
  // own post()/toast() source (ui/logic-page.mjs interpolates the token there).
  if (host === "page" && (!post || !toast)) {
    throw new Error("logicView: host 'page' must supply its own post() and toast() source — this module never sees the token");
  }
  const id = (n) => prefix + n;
  const scope = host === "tab" ? "#tab-logic " : "";
  const postSrc = post || "function post(path, body){ return L4E.post(path, body); }";
  const toastSrc = toast || "function toast(msg, ok){ L4E.toast(msg, ok); }";
  return {
    css: () => viewCss(scope, id),
    markup: () => `<div id="${id("bar")}" class="top live" aria-hidden="true"></div>
<div id="${id("stage")}" class="lv-stage">
${host === "tab" ? `  <div class="lv-top"><a class="lv-full" href="/logic">full-screen view</a></div>\n` : ""}  <div class="search">
    <input id="${id("wish")}" type="text" placeholder="wish for a step-guide…" maxlength="300" autocomplete="off">
    <button class="btn" id="${id("go")}" data-act="${id("wish")}">wish</button>
  </div>
  <p class="lv-hint">one wish at a time · steps unlock in order · machine steps are one kind</p>
  <p id="${id("status")}"></p>
  <p id="${id("meta")}" class="meta"></p>
  <h2 class="lv-h2">Step guide</h2>
  <div id="${id("guide")}"></div>
</div>${host === "tab" ? "" : `\n<div id="${id("toast")}" class="toast"></div>`}`,
    client: () => viewClient({ id, postSrc, toastSrc, host }),
  };
}
