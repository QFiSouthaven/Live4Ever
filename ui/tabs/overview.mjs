/**
 * ui/tabs/overview.mjs — the wish-first landing tab (#overview): the vision
 * diagram's "what do I want to do?" box, plus a live status strip and quick
 * jumps. The wish hero keeps id `ov-wish` / act `ov-wish` and the exact
 * POST /api/do payload it shipped with at Phase 0.
 *
 * The strip's cards are STATIC markup (each a <button data-act="ov-goto"
 * data-go="<tab>"> so the shell's click delegation picks them up) — render()
 * only writes textContent into the number slots, so nothing from /api/state
 * ever reaches innerHTML here.
 *
 * Client JS is ES5 house style: var/function/string concat, no backticks, no
 * "${" (docs/UI-CONTRACT.md §5).
 */
export const tab = {
  id: "overview",
  title: "Overview",
  order: 10,
  hint: "start here — wish for an app, glance at belt health",
  poll: true,
  bare: true,
  css() {
    return `
#tab-overview .ov-hero{background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);
  padding:18px 20px 16px;box-shadow:var(--shadow)}
#tab-overview .ov-q{margin:0;font-size:22px;font-weight:600;letter-spacing:.01em}
#tab-overview .ov-a{margin:2px 0 12px;color:var(--muted);font-size:13px}
#tab-overview .ov-wish-row input{font-size:16px;padding:12px 15px}
#tab-overview .ov-wish-btn{padding:12px 22px;font-size:14px;border-color:var(--accent);color:var(--accent)}
#tab-overview .ov-strip{margin-top:2px}
#tab-overview .stat{text-align:left;font:inherit;color:var(--text);cursor:pointer;padding:12px 18px}
#tab-overview .stat:hover{border-color:var(--accent)}
#tab-overview .stat b{font-size:22px}
#tab-overview .stat.bad b{color:var(--red)}
#tab-overview .stat.warn b{color:var(--amber)}
#tab-overview .ov-quick{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
#tab-overview .ov-quick-label{font-size:11.5px;text-transform:uppercase;letter-spacing:.08em}
`;
  },
  markup() {
    return `<div class="ov-hero">
  <p class="ov-q">what do you want to do?</p>
  <p class="ov-a">say it in plain words — the router picks the tool, the belt runs it</p>
  <div class="note-row ov-wish-row ring">
    <input id="ov-wish" type="text" placeholder="what do you want to do? wish for an app — routed to the best tool…" maxlength="300" aria-label="wish">
    <button class="btn ov-wish-btn" data-act="ov-wish">wish it</button>
  </div>
  <div class="hint-block">the wish router picks the tool (LLM-assisted, lexical fallback) — CLI equivalent: belt do "…" [--dry-run]</div>
</div>
<div id="ov-strip" class="strip ov-strip">
  <button class="stat" id="ov-card-tools" data-act="ov-goto" data-go="tools" title="jump to the tools tab"><b id="ov-stat-tools">—</b><span>tools running</span></button>
  <button class="stat" id="ov-card-backends" data-act="ov-goto" data-go="backends" title="jump to the backends tab"><b id="ov-stat-backends">—</b><span>llm backends up</span></button>
  <button class="stat" id="ov-card-doctor" data-act="ov-goto" data-go="doctor" title="jump to the doctor tab"><b id="ov-stat-doctor">—</b><span>doctor ok</span></button>
  <button class="stat" id="ov-card-pending" data-act="ov-goto" data-go="backends" title="jump to the backends tab"><b id="ov-stat-pending">—</b><span>backends pending</span></button>
  <button class="stat" id="ov-card-ideas" data-act="ov-goto" data-go="ideas" title="jump to the ideas tab"><b id="ov-stat-ideas">—</b><span>open ideas</span></button>
  <button class="stat" id="ov-card-memory" data-act="ov-goto" data-go="memory" title="jump to the memory tab"><b id="ov-stat-memory">—</b><span>memory entries</span></button>
</div>
<div class="hint-block">the strip is a live glance at the belt (same 5 s refresh as everything else) — click a card to jump to its tab; red doctor means a manifest needs attention, amber pending means a backend waits for your approval</div>
<div class="ov-quick">
  <span class="muted ov-quick-label">quick jumps</span>
  <button class="btn small" data-act="ov-goto" data-go="backends" title="read-only sweep for OpenAI-compatible servers lives on the backends tab">scan LAN</button>
  <a class="btn small" href="/logic">open /logic</a>
  <button class="btn small" data-act="ov-goto" data-go="logic" title="the progression bar is where a wish grows a guide">wish a guide</button>
</div>`;
  },
  client() {
    return `(function(){
var EXAMPLES = [
  'example: build an app that reminds me to water the plants',
  'example: enhance this prompt — summarize my project notes',
  'example: start the memory hub and show recent entries'
];
var MEMORY_TAIL = 15; // /api/state ships memoryTail(15) — a full tail is "15+"
var phIndex = 0;
var REDUCE = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
// count-up: when a stat's leading number CHANGES, tick to the new value
// (400 ms ease-out cubic). First paint ("—" → value) and reduced-motion set
// directly; a per-element sequence token cancels superseded animations.
function countUp(b, text){
  var old = b.textContent || '';
  if (old === text) return;
  var om = old.match(/^\\d+/), nm = text.match(/^(\\d+)/);
  if (REDUCE || !om || !nm) { b.textContent = text; return; }
  var from = parseInt(om[0], 10), to = parseInt(nm[0], 10), suffix = text.slice(nm[0].length);
  if (from === to) { b.textContent = text; return; }
  var seq = (b._seq || 0) + 1; b._seq = seq;
  var t0 = 0;
  function step(ts){
    if (b._seq !== seq) return;
    if (!t0) t0 = ts;
    var p = Math.min(1, (ts - t0) / 400);
    b.textContent = String(Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3)))) + suffix;
    if (p < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}
function setStat(key, text, cls){
  var b = document.getElementById('ov-stat-' + key);
  if (b) countUp(b, text);
  var card = document.getElementById('ov-card-' + key);
  if (!card) return;
  card.classList.remove('bad');
  card.classList.remove('warn');
  if (cls) card.classList.add(cls);
}
function render(s){
  s = s || {};
  var tools = s.tools || [];
  var running = tools.filter(function(t){ return t.running; }).length;
  var backends = s.backends || [];
  var up = backends.filter(function(b){ return b.up; }).length;
  var doctor = s.doctor || [];
  var docOk = doctor.filter(function(t){ return t.ok; }).length;
  var pending = (s.registry || []).filter(function(b){ return b.state === 'pending'; }).length;
  var openIdeas = (s.ideas || []).filter(function(i){ return i.status !== 'built'; }).length;
  var mem = (s.memory || []).length;
  setStat('tools', running + '/' + tools.length, null);
  setStat('backends', up + '/' + backends.length, null);
  setStat('doctor', doctor.length ? docOk + '/' + doctor.length : '—',
    doctor.length && docOk < doctor.length ? 'bad' : null);
  setStat('pending', String(pending), pending ? 'warn' : null);
  setStat('ideas', String(openIdeas), null);
  setStat('memory', mem >= MEMORY_TAIL ? MEMORY_TAIL + '+' : String(mem), null);
}
function rotatePlaceholder(){
  var input = document.getElementById('ov-wish');
  if (!input) return;
  if (document.activeElement === input) return;
  if ((input.value || '').trim()) return; // never talk over something being typed
  phIndex = (phIndex + 1) % EXAMPLES.length;
  input.setAttribute('placeholder', EXAMPLES[phIndex]);
}
setInterval(rotatePlaceholder, 4500);
L4E.registerTab({
  id: 'overview',
  render: render,
  badge: function(){ return null; }, // Overview is the default tab — no badge
  onAction: function(act, el){
    if (act === 'ov-goto') {
      var go = el.getAttribute('data-go');
      if (go) L4E.go('#' + go);
      return; // local-only
    }
    if (act !== 'ov-wish') return;
    var input = document.getElementById('ov-wish');
    var wish = (input.value || '').trim();
    if (!wish) { L4E.toast('describe the wish first', false); return; }
    return L4E.busy(el, L4E.post('/api/do', { wish: wish, dryRun: false }).then(function(j){
      input.value = '';
      if (j.action === 'idea-build') j.message = 'routed → ' + ((j.routed && j.routed.tool) || 'drive-app-builder') + ' — idea ' + j.ideaId + ' created, hit build';
      else if (j.action === 'manual') j.message = j.hint || ('routed → ' + ((j.routed && j.routed.tool) || 'unknown'));
      else j.message = j.message || 'nothing matched this wish';
      return j;
    }));
  }
});
document.addEventListener('keydown', function(e){
  if (e.key === 'Enter' && e.target && e.target.id === 'ov-wish') {
    var btn = document.querySelector('#tab-overview button[data-act="ov-wish"]');
    if (btn) btn.click();
  }
});
})();`;
  },
};
