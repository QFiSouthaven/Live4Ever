/**
 * ui/tabs/memory.mjs — shared memory log (#memory). Remember box + the
 * last-15 feed of the audit-chained log, with client-side filter chips (one per
 * `by` actor seen in the feed), a "showing N of M" count line, and a kind pill
 * on entries that carry one. Acts: mem-add, mem-filter.
 */
export const tab = {
  id: "memory",
  title: "Memory",
  order: 50,
  hint: "the audit-chained log — belt remember mirrors it to the P0 hub",
  poll: true,
  bare: true,
  css() {
    return `#tab-memory .mem-filters{gap:6px}
#tab-memory .mem-chip{cursor:pointer;font-size:12px;padding:3px 11px;color:var(--muted);background:var(--panel);box-shadow:none}
#tab-memory .mem-chip:hover{border-color:var(--accent);color:var(--text)}
#tab-memory .mem-chip.on{border-color:var(--accent);color:var(--accent);background:var(--accent-soft)}
#tab-memory .mem-count{margin:-2px 0 0}
#tab-memory .mem-kind{font-size:10.5px;padding:1px 8px}`;
  },
  markup() {
    return `<div class="note-row">
  <input id="mem-note" type="text" placeholder="remember something…" maxlength="500">
  <button class="btn small" data-act="mem-add">add</button>
</div>
<div class="hint-block">belt remember mirrors to the P0 hub when E: is present; never hand-edit store/memory.jsonl (SHA-256 chain)</div>
<div id="mem-filters" class="chips mem-filters"></div>
<div id="mem-count" class="meta mem-count"></div>
<div id="memory"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function fmtTime(iso){ var d = new Date(iso); return isNaN(d) ? (iso || '') : d.toLocaleTimeString(); }
// client-side filter over the loaded feed: 'all' or one of the 'by' actors in it
var FILTER = 'all';
function actorOf(e){ var a = e && e.by; return String((a === null || a === undefined || a === '') ? 'belt' : a); }
function chipHtml(label, value){
  return '<button class="chip mem-chip' + (FILTER === value ? ' on' : '') + '" data-act="mem-filter"' +
    ' data-actor="' + esc(value) + '">' + esc(label) + '</button>';
}
function render(s){
  s = s || {};
  var list = (s.memory || []).slice().reverse(); // newest first
  var host = document.getElementById('memory');
  if (!host) return;
  var actors = [];
  list.forEach(function(e){ var a = actorOf(e); if (actors.indexOf(a) < 0) actors.push(a); });
  actors.sort(function(a, b){ a = a.toLowerCase(); b = b.toLowerCase(); return a < b ? -1 : (a > b ? 1 : 0); });
  // the selected actor may have aged out of the last 15 — fall back to all
  if (FILTER !== 'all' && actors.indexOf(FILTER) < 0) FILTER = 'all';
  var chips = document.getElementById('mem-filters');
  if (chips) {
    chips.innerHTML = [chipHtml('all', 'all')].concat(
      actors.map(function(a){ return chipHtml(a, a); })).join('');
  }
  var rows = FILTER === 'all' ? list : list.filter(function(e){ return actorOf(e) === FILTER; });
  var count = document.getElementById('mem-count');
  if (count) {
    count.textContent = 'showing ' + rows.length + ' of ' + list.length +
      (FILTER === 'all' ? '' : ' by ' + FILTER);
  }
  if (!list.length){ host.innerHTML = '<div class="empty">memory log is empty</div>'; return; }
  if (!rows.length){
    host.innerHTML = '<div class="empty">no entries by ' + esc(FILTER) + ' in the last ' + list.length + '</div>';
    return;
  }
  host.innerHTML = '<ul class="log">' + rows.map(function(e){
    // render only the fields the entry actually carries (by/kind are optional)
    var pills = '<span class="tag">' + esc(actorOf(e)) + '</span>';
    if (e.kind) pills += ' <span class="pill mem-kind">' + esc(e.kind) + '</span>';
    return '<li><span class="meta">' + esc(fmtTime(e.at)) + '</span> ' + pills + ' ' + esc(e.text) + '</li>';
  }).join('') + '</ul>';
}
L4E.registerTab({
  id: 'memory',
  render: render,
  onAction: function(act, el, state){
    if (act === 'mem-filter') { // local-only: re-filter the loaded feed, no round-trip
      FILTER = el.getAttribute('data-actor') || 'all';
      render(state || L4E.state || {});
      return;
    }
    if (act !== 'mem-add') return;
    var input = document.getElementById('mem-note');
    var text = (input.value || '').trim();
    if (!text) { L4E.toast('type something first', false); return; }
    // button stays disabled until the POST lands — held Enter / double-click
    // would duplicate entries (the audit chain makes dupes visible).
    return L4E.busy(el, L4E.post('/api/remember', { text: text }).then(function(j){ input.value = ''; return j; }));
  }
});
document.addEventListener('keydown', function(e){
  if (e.key === 'Enter' && e.target && e.target.id === 'mem-note') {
    var btn = document.querySelector('#tab-memory button[data-act="mem-add"]');
    if (btn) btn.click();
  }
});
})();`;
  },
};
