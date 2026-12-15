/**
 * ui/logic-page.mjs — buildLogicPage({token, nonce}): the standalone GET /logic
 * page, moved verbatim out of serve.mjs (Phase-0 extraction — the logic work
 * package factors the neon-bar view into ui/logic-view.mjs shared with the
 * Logic tab). Pinned hooks (test/logic-ui.test.mjs): id="wish", data-act="wish",
 * id="bar", id="guide", "invalidated by replan", token embed, <script nonce>,
 * no external assets. Dark bg, one neon accent, monospace, no frameworks, no
 * external assets (CSP: default-src 'none').
 */
export function buildLogicPage({ token, nonce }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Live4Ever — Progression</title>
<style>
:root{
  --bg:#05070b; --black:#000; --panel:#0b0f16; --border:#1c2432;
  --text:#dfe7f0; --muted:#6e7f96; --neon:#46f7b2; --neon-dim:rgba(70,247,178,.28);
  --warn:#e0a94a; --bad:#f47067;
}
*{box-sizing:border-box}
html,body{min-height:100%}
body{margin:0;background:var(--bg);color:var(--text);transition:background .5s ease;
  font:14px/1.55 ui-monospace,"Cascadia Mono",Consolas,"Courier New",monospace}
body.researching{background:var(--black)}
#stage{max-width:760px;margin:0 auto;padding:64px 22px 60px;transition:opacity .45s ease}
body.researching #stage{opacity:0}
header{display:flex;justify-content:space-between;align-items:baseline;gap:16px;margin-bottom:24px}
h1{margin:0;font-size:15px;letter-spacing:.16em;text-transform:uppercase;color:var(--neon);
  text-shadow:0 0 12px var(--neon-dim)}
h2{font-size:11px;text-transform:uppercase;letter-spacing:.14em;color:var(--muted);margin:26px 0 10px;font-weight:400}
.sub{color:var(--muted);font-size:12px;margin-top:4px}
.home{color:var(--muted);text-decoration:none;border:1px solid var(--border);border-radius:6px;padding:3px 10px;font-size:12px}
.home:hover{color:var(--neon);border-color:var(--neon)}
.search{display:flex;gap:8px}
#wish{flex:1;background:var(--panel);border:1px solid var(--border);color:var(--text);border-radius:8px;
  padding:11px 14px;font:inherit;color-scheme:dark}
#wish:focus{outline:none;border-color:var(--neon);box-shadow:0 0 0 1px var(--neon-dim),0 0 18px var(--neon-dim)}
#wish:disabled{opacity:.55}
.btn{background:transparent;color:var(--neon);border:1px solid var(--neon);border-radius:8px;
  padding:10px 18px;font:inherit;cursor:pointer}
.btn:hover{background:rgba(70,247,178,.08);box-shadow:0 0 16px var(--neon-dim)}
.btn:disabled{color:var(--muted);border-color:var(--border);background:transparent;box-shadow:none;cursor:default}
.hint{color:var(--muted);font-size:11.5px;margin:8px 0 20px}
#status{min-height:18px;color:var(--neon);font-size:12px;letter-spacing:.1em;margin:0 0 4px}
body:not(.researching) #status{color:var(--muted)}
.meta{color:var(--muted);font-size:11.5px;margin:0}
.badge{border:1px solid var(--border);border-radius:4px;padding:0 6px;color:var(--muted)}
/* the neon bar: transform-only positioning so the bottom→top-left glide always interpolates */
#bar{position:fixed;left:0;top:0;display:flex;gap:5px;align-items:center;pointer-events:none;opacity:0;
  transform:translate(50vw,calc(100vh - 110px)) translateX(-50%);
  transition:transform 1.15s cubic-bezier(.22,.68,.24,1),opacity .45s ease}
#bar.live{opacity:1}
#bar.top{transform:translate(26px,30px)}
#bar.noanim{transition:none}
.seg{height:7px;width:var(--w,70px);border-radius:999px;background:var(--neon);opacity:.9;
  box-shadow:0 0 6px var(--neon),0 0 20px var(--neon-dim);animation:grow .45s ease both}
.seg.dim{background:#1f3a33;box-shadow:none;opacity:.7}
@keyframes grow{from{width:0;opacity:0}to{width:var(--w,70px);opacity:.9}}
ol.steps{list-style:none;margin:0;padding:0;border:1px solid var(--border);border-radius:10px;background:var(--panel)}
ol.steps li{display:flex;align-items:flex-start;gap:11px;padding:12px 15px;border-bottom:1px solid var(--border)}
ol.steps li:last-child{border-bottom:none}
.num{color:var(--muted);font-size:11px;min-width:22px;padding-top:2px}
.box{width:16px;height:16px;accent-color:var(--neon);margin:1px 0 0;cursor:pointer;flex:none}
.box:disabled{cursor:default}
.ph{width:16px;height:8px;margin-top:4px;flex:none;border:1px solid var(--border);border-radius:2px}
.step-body{flex:1}
.title{font-size:14px}
li.done .title{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--neon-dim)}
li.stale .title{color:var(--muted);text-decoration:line-through}
.note{color:var(--muted);font-size:11.5px}
.note.warn{color:var(--warn)}
.kind{font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--neon);
  border:1px solid var(--border);border-radius:4px;padding:0 5px;margin-left:6px}
.empty{color:var(--muted);border:1px dashed var(--border);border-radius:10px;padding:16px;font-size:13px}
.toast{position:fixed;right:18px;bottom:18px;max-width:360px;background:var(--panel);border:1px solid var(--border);
  border-left:2px solid var(--neon);border-radius:8px;padding:9px 14px;font-size:12.5px;opacity:0;
  transform:translateY(6px);transition:all .25s;pointer-events:none}
.toast.show{opacity:1;transform:none}
.toast.bad{border-left-color:var(--bad)}
</style>
</head>
<body>
<div id="bar" class="top live" aria-hidden="true"></div>
<div id="stage">
  <header>
    <div>
      <h1>Law of Progression</h1>
      <div class="sub">wish → requirements → a step-guide the human executes</div>
    </div>
    <a class="home" href="/">belt</a>
  </header>
  <div class="search">
    <input id="wish" type="text" placeholder="wish for a step-guide…" maxlength="300" autocomplete="off">
    <button class="btn" id="go" data-act="wish">wish</button>
  </div>
  <p class="hint">one wish at a time · steps unlock in order · machine steps are one kind</p>
  <p id="status"></p>
  <p id="meta" class="meta"></p>
  <h2>Step guide</h2>
  <div id="guide"></div>
</div>
<div id="toast" class="toast"></div>
<script nonce="${nonce}">
(function(){
"use strict";
// Mock path: with no progression on record the page renders this, which mirrors
// the FROZEN stub contract (lib/logic/progression.mjs) field for field.
var MOCK = { ok: true, wishId: 'mock', wish: 'no progression on record — stub contract demo',
  steps: [{ id: 's1', title: 'stub step', kind: 'human', status: 'pending' }], transcript: [], method: 'stub' };
var SEG_W = [88, 54, 120, 40, 70, 96, 64, 110];
var MAX_SEGS = 6;
// The API answers in one shot (no streaming yet), so the bar's growth is
// cosmetic pacing on a timer; MIN_MS keeps an instant stub reply from flashing.
var MIN_RESEARCH_MS = 1500;
var els = {
  bar: document.getElementById('bar'), stage: document.getElementById('stage'),
  wish: document.getElementById('wish'), go: document.getElementById('go'),
  status: document.getElementById('status'), meta: document.getElementById('meta'),
  guide: document.getElementById('guide'), toast: document.getElementById('toast')
};
var steps = [], current = MOCK, busy = false, growTimer = null, toastTimer = null;

function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;','>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function wait(ms){ return new Promise(function(r){ setTimeout(r, Math.max(0, ms || 0)); }); }
function toast(msg, ok){
  els.toast.textContent = msg;
  els.toast.className = 'toast show' + (ok ? '' : ' bad');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function(){ els.toast.className = 'toast'; }, 4000);
}
function post(path, body){
  // ${token} is interpolated by ui/logic-page.mjs at page build time (per-startup token, S1)
  return fetch(path, { method:'POST', headers:{ 'Content-Type':'application/json', 'x-belt-token': '${token}' }, body: JSON.stringify(body) })
    .then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (!r.ok) throw new Error(j.message || ('HTTP ' + r.status));
        return j;
      });
    });
}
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
// back to the mock — the page is never blank.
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
function submit(){
  if (busy) { toast('one wish at a time', false); return; }
  var wish = (els.wish.value || '').trim();
  if (!wish) { toast('describe the wish first', false); return; }
  busy = true; els.go.disabled = true; els.wish.disabled = true;
  document.body.classList.add('researching');
  els.status.textContent = 'researching…';
  beginBar();
  var started = Date.now();
  post('/api/logic-wish', { wish: wish })
    .then(function(j){ return wait(MIN_RESEARCH_MS - (Date.now() - started)).then(function(){ return j; }); })
    .then(function(j){
      if (j && j.ok === false) throw new Error(j.message || 'the progression failed');
      apply(j);
      renderAll();
      els.status.textContent = 'guide ready — ' + steps.length + ' step' + (steps.length === 1 ? '' : 's');
    }, function(e){
      els.status.textContent = '';
      apply(null);
      renderAll();
      toast(e.message || 'request failed', false);
    })
    .then(function(){ stopGrow(); document.body.classList.remove('researching'); els.wish.value = ''; busy = false; els.go.disabled = false; els.wish.disabled = false; });
}
els.go.addEventListener('click', submit);
els.wish.addEventListener('keydown', function(e){ if (e.key === 'Enter') submit(); });
document.addEventListener('change', function(ev){
  var t = ev.target;
  if (!t || !t.classList || !t.classList.contains('box')) return;
  var i = Number(t.getAttribute('data-i'));
  if (!(i >= 0) || !steps[i]) return;
  steps[i].status = 'done'; // client-side ticking: no step-status route in the frozen contract yet
  renderAll();
});
apply(null);
renderAll();
})();
</script>
</body>
</html>
`;
}
