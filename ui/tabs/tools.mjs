/**
 * ui/tabs/tools.mjs — tool cards (#tools). Mechanical move of the old
 * renderTools; acts renamed tools-start / tools-stop. The tools work package
 * adds capability/notes hints and optimistic buttons.
 */
export const tab = {
  id: "tools",
  title: "Tools",
  order: 20,
  hint: "start/stop goes through the belt lifecycle — pids tracked, fail-closed kill",
  poll: true,
  bare: true,
  css() {
    return "";
  },
  markup() {
    return `<div id="tools" class="grid"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function render(s){
  var list = s.tools || [];
  var host = document.getElementById('tools');
  if (!host) return;
  if (!list.length){ host.innerHTML = '<div class="empty">no tools registered — drop a manifest in tools/</div>'; return; }
  host.innerHTML = list.map(function(t){
    var btn = t.canRun ? (t.running
      ? '<button class="btn danger" data-act="tools-start" data-id="' + esc(t.id) + '" data-toggle="stop">Stop</button>'
      : '<button class="btn" data-act="tools-start" data-id="' + esc(t.id) + '" data-toggle="start">Start</button>')
      : '<span class="muted">no run command</span>';
    var meta = [esc(t.id), t.port ? ':' + esc(t.port) : null, t.kind ? esc(t.kind) : null].filter(Boolean).join(' · ');
    return '<div class="card">' +
      '<div class="card-head"><span class="dot ' + (t.running ? 'up' : 'off') + '"></span>' +
      '<span class="tname">' + esc(t.name || t.id) + '</span>' +
      '<span class="pill ' + (t.running ? 'green' : '') + '">' + esc(t.running ? 'running' : (t.status || 'unknown')) + '</span></div>' +
      '<div class="meta">' + meta + '</div>' +
      '<p class="summary">' + esc(t.summary || '') + '</p>' +
      (t.detail ? '<div class="meta">' + esc(t.detail) + '</div>' : '') +
      '<div class="actions">' + btn + '</div></div>';
  }).join('');
}
L4E.registerTab({
  id: 'tools',
  render: render,
  badge: function(s){ var n = (s.tools || []).filter(function(t){ return t.running; }).length; return n || null; },
  onAction: function(act, el){
    if (act !== 'tools-start') return;
    var stop = el.getAttribute('data-toggle') === 'stop';
    return L4E.busy(el, L4E.post(stop ? '/api/stop' : '/api/start', { id: el.getAttribute('data-id') }));
  }
});
})();`;
  },
};
