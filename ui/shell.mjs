/**
 * ui/shell.mjs — the tabbed page's skeleton + client runtime (FROZEN after the
 * Phase-0 foundation; tab workers never edit this file — contract bugs get
 * reported, not patched here).
 *
 * shellHtml({nav, sections}) → the static document body (header, sticky nav,
 * error banner, toast, one <section data-tab> per tab).
 * shellClient({token}) → the single privileged client script: the L4E runtime
 * (post/get with token header + envelope unwrap + central 401 handling, toast,
 * esc/fmtTime, refreshNow, busy, go, hintsOn, registerTab), the hash router,
 * the 5s poll (paused when hidden; badges for every tab, render for the active
 * tab only), one click-delegation listener routing data-act → owning tab, and
 * the localStorage-persisted hints toggle.
 *
 * Client JS is ES5 house style: NO backticks and NO "${" anywhere inside the
 * emitted script (only this module + page.mjs + logic-page.mjs interpolate).
 */

/** Static skeleton: header + nav + banner + toast + tab sections. */
export function shellHtml({ nav, sections }) {
  return `<header>
  <div><h1>Live4Ever Tool Belt</h1><div class="sub">local-first hub — tools, ideas, memory, backends</div></div>
  <div class="head-right">
    <span id="updated" class="muted">connecting…</span>
    <button class="btn small" id="hints-toggle" data-act="hints-toggle" title="show/hide navigation and tool hints">hints</button>
    <button class="btn small" id="start-all" data-act="start-all">start all</button>
    <button class="btn small danger" id="stop-all" data-act="stop-all">stop all</button>
  </div>
</header>
<nav id="nav" aria-label="dashboard tabs">
${nav}
</nav>
<div id="err" class="banner hidden"></div>
<main>
${sections}
</main>
<div id="toast" class="toast"></div>`;
}

/** The privileged shell client. Only ${token} is interpolated here. */
export function shellClient({ token }) {
  return `
(function(){
"use strict";
var TOKEN = '${token}';
var REFRESH_MS = 5000;
var tabs = {};
var activeId = null;
var pollTimer = null;
var stale = false;
var debounceTimer = null;
var toastTimer = null;
var els = {
  updated: document.getElementById('updated'),
  err: document.getElementById('err'),
  toast: document.getElementById('toast'),
  startAll: document.getElementById('start-all'),
  stopAll: document.getElementById('stop-all'),
  hints: document.getElementById('hints-toggle')
};
function esc(s){ return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function fmtTime(iso){ try { return new Date(iso).toLocaleTimeString(); } catch(e){ return String(iso || ''); } }
function toast(msg, ok){
  var t = els.toast; if (!t) return;
  t.textContent = String(msg || '');
  t.className = 'toast show ' + (ok ? 'ok' : 'bad');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function(){ t.className = 'toast'; }, 4200);
}
function markStale(msg){ if (els.err) { els.err.textContent = msg; els.err.classList.remove('hidden'); } }
function unwrap(r){
  return r.json().catch(function(){ return {}; }).then(function(j){
    if (r.status === 401) {
      stale = true;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      markStale('dashboard restarted — this tab holds a stale token. Reload the page (F5).');
      throw new Error('stale-token');
    }
    if (!r.ok) throw new Error((j && j.message) || ('HTTP ' + r.status));
    return j;
  });
}
function post(path, body){
  return fetch(path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-belt-token': TOKEN },
    body: JSON.stringify(body || {}) }).then(unwrap);
}
function get(path){
  return fetch(path, { cache: 'no-store', headers: { 'x-belt-token': TOKEN } }).then(unwrap);
}
function busy(el, p){
  if (el) el.disabled = true;
  return p.then(function(j){ if (el) el.disabled = false; return j; },
                function(e){ if (el) el.disabled = false; throw e; });
}
var L4E = {
  esc: esc, fmtTime: fmtTime, toast: toast, post: post, get: get, busy: busy,
  state: null,
  hintsOn: function(){ return document.body.classList.contains('hints-on'); },
  go: function(hash){ location.hash = hash; },
  refreshNow: function(){
    if (debounceTimer) return;
    debounceTimer = setTimeout(function(){ debounceTimer = null; refresh(); }, 250);
  },
  registerTab: function(reg){ if (reg && reg.id) tabs[reg.id] = reg; }
};
window.L4E = L4E;
function renderActive(){
  var t = tabs[activeId];
  if (!t || !L4E.state) return;
  if (t.poll !== false && t.render) t.render(L4E.state);
}
function setBadges(s){
  Object.keys(tabs).forEach(function(id){
    var t = tabs[id];
    var el = document.getElementById('nbadge-' + id);
    if (!el || !t.badge) return;
    var v = t.badge(s);
    if (v === null || v === undefined || v === '') { el.textContent = ''; el.classList.add('hidden'); }
    else { el.textContent = String(v); el.classList.remove('hidden'); }
  });
}
function activate(id){
  if (!document.getElementById('tab-' + id)) id = 'overview';
  var secs = document.querySelectorAll('main > section[data-tab]');
  for (var i = 0; i < secs.length; i++) {
    secs[i].classList.toggle('hidden', secs[i].getAttribute('data-tab') !== id);
  }
  var links = document.querySelectorAll('nav a[data-nav]');
  for (i = 0; i < links.length; i++) {
    var on = links[i].getAttribute('data-nav') === id;
    links[i].classList.toggle('active', on);
  }
  var changed = activeId !== id;
  activeId = id;
  var t = tabs[id];
  if (L4E.state && t) {
    if (t.poll !== false && t.render) t.render(L4E.state);
    if (changed && t.onShow) t.onShow(L4E.state);
  }
}
function route(){
  var h = String(location.hash || '').replace(/^#/, '');
  activate(h || 'overview');
}
window.addEventListener('hashchange', route);
function refresh(){
  if (stale) return;
  get('/api/state').then(function(s){
    L4E.state = s;
    if (els.updated) els.updated.textContent = 'updated ' + fmtTime(s.generatedAt);
    if (els.err) els.err.classList.add('hidden');
    setBadges(s);
    renderActive();
  }).catch(function(e){
    if (String(e && e.message) === 'stale-token') return;
    markStale('lost contact with serve.mjs — retrying…');
  });
}
function allToggle(act){
  var pair = [els.startAll, els.stopAll];
  pair.forEach(function(x){ if (x) x.disabled = true; });
  var re = function(){ pair.forEach(function(x){ if (x) x.disabled = false; }); };
  post(act === 'stop-all' ? '/api/stop-all' : '/api/start-all', {}).then(function(j){
    var r = (j && j.results) || [];
    var okN = r.filter(function(x){ return x.ok; }).length;
    var rest = r.length - okN;
    j.message = act === 'stop-all'
      ? 'stopped ' + okN + (rest ? ', failed ' + rest : '')
      : 'started ' + okN + ', skipped ' + rest;
    re();
    toast(j.message, true);
    L4E.refreshNow();
  }, function(e){ re(); toast(e.message, false); });
}
function syncHintsBtn(){ if (els.hints) els.hints.classList.toggle('on', document.body.classList.contains('hints-on')); }
function applyHints(){
  try { if (localStorage.getItem('l4e.hints') === '1') document.body.classList.add('hints-on'); } catch(e){}
  syncHintsBtn();
}
function toggleHints(){
  var on = document.body.classList.toggle('hints-on');
  try { localStorage.setItem('l4e.hints', on ? '1' : '0'); } catch(e){}
  syncHintsBtn();
}
document.addEventListener('click', function(ev){
  var b = ev.target && ev.target.closest ? ev.target.closest('button[data-act]') : null;
  if (!b) return;
  var act = b.getAttribute('data-act');
  if (act === 'start-all' || act === 'stop-all') { allToggle(act); return; }
  if (act === 'hints-toggle') { toggleHints(); return; }
  var sec = b.closest('section[data-tab]');
  var tab = sec && tabs[sec.getAttribute('data-tab')];
  if (!tab || !tab.onAction) return;
  var r = tab.onAction(act, b, L4E.state);
  if (r && r.then) r.then(function(j){
    toast((j && j.message) || (j && j.idea ? 'idea → ' + j.idea.status : 'ok'), true);
    L4E.refreshNow();
  }, function(e){ toast(e.message, false); });
});
applyHints();
route();
refresh();
pollTimer = setInterval(function(){ if (!document.hidden) refresh(); }, REFRESH_MS);
})();`;
}
