/**
 * ui/tabs/ideas.mjs — creative-idea pipeline table (#ideas). Mechanical move
 * of the old renderIdeas + buildProgress + ideaPill (the wish box moved to the
 * Overview tab). Acts: ideas-build / ideas-built.
 */
export const tab = {
  id: "ideas",
  title: "Ideas",
  order: 30,
  hint: "belt idea add → link → build; a live build shows its phase here",
  poll: true,
  bare: true,
  css() {
    return "";
  },
  markup() {
    return `<div id="ideas"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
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
function render(s){
  var list = s.ideas || [];
  var host = document.getElementById('ideas');
  if (!host) return;
  var rows = list.slice().sort(function(a, b){
    return ((a.status === 'built') - (b.status === 'built')) ||
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
  if (!rows.length){ host.innerHTML = '<div class="empty">no ideas yet — belt idea add &quot;…&quot; or POST /api/idea</div>'; return; }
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
        '<td>' + esc(i.title) + '</td><td>' + ideaPill(prog && i.status !== 'building' ? 'building' : i.status) + '</td>' +
        '<td>' + esc(i.complexity || '—') + '</td><td>' + esc(i.eta || '—') + '</td>' +
        '<td class="right">' + act + '</td></tr>';
    }).join('') + '</tbody></table>';
}
L4E.registerTab({
  id: 'ideas',
  render: render,
  badge: function(s){ var n = (s.ideas || []).filter(function(i){ return i.status !== 'built'; }).length; return n || null; },
  onAction: function(act, el){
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
