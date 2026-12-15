/**
 * ui/tabs/ideas.mjs — creative-idea pipeline table (#ideas). Mechanical move
 * of the old renderIdeas + buildProgress + ideaPill (the wish box moved to the
 * Overview tab), upgraded with status filter chips (all/new/building/built) and
 * a linked-actions count per row. Acts: ideas-build / ideas-built / ideas-filter.
 *
 * The build/retry/mark-built semantics and the 45-min stale-build guard encode
 * real belt behavior (see the comments inside buildProgress) — they are pinned
 * by test/ui-ideas.test.mjs and must not drift.
 */
export const tab = {
  id: "ideas",
  title: "Ideas",
  order: 30,
  hint: "belt idea add → link → build; a live build shows its phase here",
  poll: true,
  bare: true,
  css() {
    return `
#tab-ideas .ideas-filters{margin-bottom:2px}
#tab-ideas .ideas-filters .chip{cursor:pointer;font:inherit;color:inherit;padding:5px 13px}
#tab-ideas .ideas-filters .chip:hover{border-color:var(--accent)}
#tab-ideas .ideas-filters .chip.on{border-color:var(--accent);color:var(--accent);background:var(--accent-soft)}
#tab-ideas .ideas-filters .chip .n{color:var(--muted);font-size:12px}
#tab-ideas .ideas-filters .chip.on .n{color:var(--accent)}
#tab-ideas .ideas-links{display:block;color:var(--muted);font-size:11.5px;margin-top:3px}
`;
  },
  markup() {
    return `<div class="chips ideas-filters" id="ideas-filters" role="group" aria-label="filter ideas by status"></div>
<div id="ideas"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
// Status filter: a module var on purpose. The 5s poll re-renders this tab over
// and over, so the pick has to live outside the DOM (and outside localStorage)
// and be re-applied on every render().
var FILTER = 'all';
var FILTERS = [
  { key: 'all', label: 'all' },
  { key: 'new', label: 'new' },
  { key: 'building', label: 'building' },
  { key: 'built', label: 'built' }
];
function ideaPill(s){
  var cls = s === 'built' ? 'green' : (s === 'new' ? 'blue' : (s === 'building' ? 'amber' : ''));
  return '<span class="pill ' + cls + '">' + esc(s) + '</span>';
}
function buildProgress(i){
  // idea.build.phase is a live marker written by buildIdea (generating → verifying).
  // A crashed belt process leaves the marker behind, so anything older than 45 min
  // (10-min build + 20-min verify + slack) is treated as stale and the buttons return.
  var b = i.build;
  if (!b || (b.phase !== 'generating' && b.phase !== 'verifying' && b.phase !== 'executing')) return null;
  var t = Date.parse(b.startedAt || '');
  if (isNaN(t) || Date.now() - t > 45 * 60 * 1000) return null; // missing/garbage startedAt = stale (matches server guard)
  if (b.phase === 'executing') return 'executing linked actions…';
  if (b.phase === 'verifying') {
    var vp = b.verification && b.verification.phase;
    return 'verifying' + (vp ? ' (' + vp + ')' : '') + '…';
  }
  return 'generating code…';
}
// The pill shows "building" for a live marker even while the store still says
// "new"; the chips filter on that same effective status so a row always sits
// under the chip it appears to belong to.
function statusOf(i){
  var prog = buildProgress(i);
  return (prog && i.status !== 'building') ? 'building' : String(i.status || '');
}
function matchesFilter(i, f){
  if (f === 'all') return true;
  var st = statusOf(i);
  if (f === 'built') return st === 'built';
  if (f === 'building') return st === 'building';
  // 'new' = open and not building; 'noted' is a pre-build status too, so it
  // groups here instead of vanishing behind a chip of its own
  return st === 'new' || st === 'noted';
}
function linkedActions(i){ return Array.isArray(i.linkedActions) ? i.linkedActions : []; }
function linksHint(i){
  var acts = linkedActions(i);
  if (!acts.length) return '';
  var tools = acts.map(function(a){ return (a && a.tool) || '?'; }).join(', ');
  return '<span class="ideas-links" title="' + esc(tools) + '">linked actions: ' + acts.length + '</span>';
}
function renderFilters(s){
  var host = document.getElementById('ideas-filters');
  if (!host) return;
  var list = s.ideas || [];
  host.innerHTML = FILTERS.map(function(f){
    var n = list.filter(function(i){ return matchesFilter(i, f.key); }).length;
    var on = FILTER === f.key;
    return '<button class="chip' + (on ? ' on' : '') + '" data-act="ideas-filter" data-filter="' + esc(f.key) +
      '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(f.label) + '<span class="n">' + n + '</span></button>';
  }).join('');
}
function render(s){
  var list = (s && s.ideas) || [];
  var host = document.getElementById('ideas');
  if (!host) return;
  renderFilters(s); // re-applied every render — the remembered filter survives
  if (!list.length){ host.innerHTML = '<div class="empty">no ideas yet — belt idea add &quot;…&quot; or POST /api/idea</div>'; return; }
  var rows = list.slice().sort(function(a, b){
    return ((a.status === 'built') - (b.status === 'built')) ||
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  }).filter(function(i){ return matchesFilter(i, FILTER); });
  if (!rows.length){
    host.innerHTML = '<div class="empty">no ' + esc(FILTER) + ' ideas — <button class="btn small" data-act="ideas-filter" data-filter="all">show all</button></div>';
    return;
  }
  host.innerHTML = '<table><thead><tr><th>Title</th><th>Status</th><th>Complexity</th><th>ETA</th><th class="right"></th></tr></thead><tbody>' +
    rows.map(function(i){
      var act;
      var prog = buildProgress(i);
      if (i.status === 'built') act = '<span class="muted">done</span>';
      else if (prog) act = '<span class="muted">⏳ ' + esc(prog) + '</span>';
      else {
        // "building" with no live marker = a failed/abandoned attempt — offer
        // retry (matches the CLI, where only "built" is final).
        act = ((i.status === 'new' || i.status === 'noted' || i.status === 'building')
          ? '<button class="btn small" data-act="ideas-build" data-id="' + esc(i.id) + '">' + (i.status === 'building' ? 'retry build' : 'build') + '</button>'
          : '') +
          '<button class="btn small" data-act="ideas-built" data-id="' + esc(i.id) + '">mark built</button>';
      }
      return '<tr class="' + (i.status === 'built' ? 'dim' : '') + '" title="' + esc(i.mvp || i.notes || '') + '">' +
        '<td>' + esc(i.title) + linksHint(i) + '</td><td>' + ideaPill(prog && i.status !== 'building' ? 'building' : i.status) + '</td>' +
        '<td>' + esc(i.complexity || '—') + '</td><td>' + esc(i.eta || '—') + '</td>' +
        '<td class="right">' + act + '</td></tr>';
    }).join('') + '</tbody></table>';
}
L4E.registerTab({
  id: 'ideas',
  render: render,
  badge: function(s){ var n = (s.ideas || []).filter(function(i){ return i.status !== 'built'; }).length; return n || null; },
  onAction: function(act, el, state){
    if (act === 'ideas-filter') {
      var f = el.getAttribute('data-filter');
      // local-only act: no request, so the shell toasts/refreshes nothing
      if (f) { FILTER = f; render(state || L4E.state || {}); }
      return;
    }
    var id = el.getAttribute('data-id');
    if (act === 'ideas-build') {
      return L4E.busy(el, L4E.post('/api/idea-build', { id: id }).then(function(j){ j.message = 'build started — this takes minutes'; return j; }));
    }
    if (act === 'ideas-built') {
      return L4E.busy(el, L4E.post('/api/idea-status', { id: id, status: 'built' }));
    }
  }
});
})();`;
  },
};
