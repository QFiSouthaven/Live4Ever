/**
 * ui/shell.mjs — the tabbed page's skeleton + client runtime (FROZEN after the
 * Phase-0 foundation; tab workers never edit this file — contract bugs get
 * reported, not patched here).
 *
 * shellHtml({nav, sections}) → the static document body (header, sticky nav,
 * error banner, toast, one <section data-tab> per tab).
 * shellClient({token}) → the single privileged client script: the L4E runtime
 * (post/get with token header + envelope unwrap + central 401 handling, toast,
 * esc/fmtTime, refreshNow, busy, go, hintsOn, registerTab), the hash router, the
 * poll (5s, 30s while the SSE stream is up; paused when hidden), badges for every
 * tab + render for the active one, click delegation, the hints toggle, and the
 * GET /api/events stream (fetch: EventSource cannot send the token header).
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
var POLL_CONNECTED_MS = 30000;
var STREAM_MIN_MS = 1000;
var STREAM_MAX_MS = 30000;
var tabs = {};
var activeId = null;
var pollTimer = null;
var stale = false;
var debounceTimer = null;
var toastTimer = null;
var streamOpen = false;
var streamUp = false;
var streamRetry = null;
var streamAbort = null;
var backoffMs = STREAM_MIN_MS;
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
function goStale(){
  // serve restarted → the token rotated. Nothing in this page can recover from
  // that, so stop BOTH the poll and the stream and say it once.
  stale = true;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (streamRetry) { clearTimeout(streamRetry); streamRetry = null; }
  if (streamAbort && streamAbort.abort) { try { streamAbort.abort(); } catch(e){} }
  streamOpen = false; streamUp = false;
  markStale('dashboard restarted — this tab holds a stale token. Reload the page (F5).');
}
function unwrap(r){
  return r.json().catch(function(){ return {}; }).then(function(j){
    if (r.status === 401) { goStale(); throw new Error('stale-token'); }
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
function reducedMotion(){
  return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
}
function route(){
  var h = String(location.hash || '').replace(/^#/, '');
  var id = h || 'overview';
  // Same-document View Transitions wrap the tab swap (crossfade + sliding nav
  // pill, styled in styles.mjs). Feature-detected; skipped on first paint and
  // under reduced-motion — plain activate() is always the fallback.
  if (activeId !== null && id !== activeId && !reducedMotion() && document.startViewTransition) {
    document.startViewTransition(function(){ activate(id); });
  } else {
    activate(id);
  }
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
function setPoll(ms){
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(function(){ if (!document.hidden) refresh(); }, ms);
}
// SSE push channel. EventSource cannot carry the x-belt-token header, so the
// stream is a fetch whose body we read as a stream; everything else is the
// plain SSE wire format (event:/data: lines, frames split by a blank line,
// ':' lines are comments/pings). The stream is an OPTIMIZATION: while it is up
// the poll slows to 30 s as a safety net, and the moment it drops the poll goes
// back to 5 s — a dashboard with SSE dead stays exactly as live as before.
function streamEvent(name){
  if (name !== 'changed') return;          // hello + pings carry nothing to do
  if (document.hidden) return;             // hidden tabs stay on the paused-poll rules
  L4E.refreshNow();                        // payload is advisory; a state refresh is always right
}
function streamFeed(buf){
  var parts = buf.split('\\n\\n');
  var rest = parts.pop();                  // trailing partial frame stays in the buffer
  for (var i = 0; i < parts.length; i++) {
    var lines = parts[i].split('\\n');
    var name = 'message';
    for (var j = 0; j < lines.length; j++) {
      var line = lines[j];
      if (line.length && line.charAt(line.length - 1) === '\\r') line = line.slice(0, -1);
      if (!line || line.charAt(0) === ':') continue;
      if (line.indexOf('event:') === 0) name = line.slice(6).replace(/^ +/, '');
    }
    streamEvent(name);
  }
  return rest;
}
function streamUpOn(){
  streamUp = true;
  backoffMs = STREAM_MIN_MS;
  setPoll(POLL_CONNECTED_MS);
  refresh();                               // catch up on whatever changed while we were down
}
function streamFail(){
  if (!streamOpen) return;                 // already torn down (stale token, or this path ran once)
  streamOpen = false;
  if (streamUp) { streamUp = false; setPoll(REFRESH_MS); }
  if (streamRetry || stale) return;
  streamRetry = setTimeout(function(){ streamRetry = null; startStream(); }, backoffMs);
  backoffMs = Math.min(backoffMs * 2, STREAM_MAX_MS);
}
function startStream(){
  if (stale || streamOpen) return;
  if (typeof TextDecoder === 'undefined') return;  // no stream reading here: the poll is the whole story
  streamOpen = true;
  var opts = { cache: 'no-store', headers: { 'x-belt-token': TOKEN } };
  if (window.AbortController) { streamAbort = new AbortController(); opts.signal = streamAbort.signal; }
  fetch('/api/events', opts).then(function(r){
    if (r.status === 401) { goStale(); return; }   // rotated token: stop everything, reload is the fix
    if (!r.ok || !r.body || !r.body.getReader) { streamFail(); return; }
    streamUpOn();
    var reader = r.body.getReader();
    var decoder = new TextDecoder();
    var buf = '';
    var pump = function(){
      return reader.read().then(function(chunk){
        if (!chunk || chunk.done) return streamFail();
        buf += decoder.decode(chunk.value, { stream: true });
        buf = streamFeed(buf);
        return pump();
      }, function(){ return streamFail(); });
    };
    return pump();
  }, function(){ streamFail(); });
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
document.addEventListener('visibilitychange', function(){ if (!document.hidden) refresh(); });
startStream();
})();`;
}
