/**
 * ui/tabs/tools.mjs — tool cards (#tools).
 *
 * Card = dot/name/pill + meta line + tag pills + summary + actions, plus a
 * `.hint-block` (hints layer only) carrying the manifest's operator-facing
 * slice from /api/state: capabilities as bullets, the notes gotcha line, and
 * the health URL as plain muted text (CSP default-src 'none' forbids
 * navigating out, so it is never an <a href>). Start/stop stays on the belt
 * lifecycle through L4E.busy and swaps the button label while in flight.
 * Cards sort running-first, then by id, so the live tools sit top-left.
 *
 * Acts: tools-start (data-toggle=start|stop). Badge = running count.
 */
export const tab = {
  id: "tools",
  title: "Tools",
  order: 20,
  hint: "start/stop goes through the belt lifecycle — pids tracked, fail-closed kill",
  poll: true,
  bare: true,
  css() {
    return `/* ---- tools tab: tag pills + the hints-layer card detail ---- */
#tab-tools .tools-tags{display:flex;flex-wrap:wrap;gap:4px;margin:-2px 0 0}
#tab-tools .tools-tag{font-size:10px;line-height:1.5;padding:0 7px;color:var(--accent);
  border-color:var(--border-hi);letter-spacing:.03em}
#tab-tools .hint-block{margin-top:2px}
#tab-tools .tools-caps{margin:0;padding-left:16px;font-size:12px;line-height:1.45}
#tab-tools .tools-caps li{margin:0 0 3px}
#tab-tools .tools-caps li:last-child{margin-bottom:0}
#tab-tools .tools-notes{margin-top:6px;font-size:12px;line-height:1.45}
#tab-tools .tools-health{margin-top:6px;font-size:11.5px;word-break:break-all}
`;
  },
  markup() {
    return `<div id="tools" class="grid"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function filled(list){
  return (list || []).filter(function(x){ return x !== null && x !== undefined && String(x).trim() !== ''; });
}
function tagRow(t){
  var tags = filled(t.tags);
  if (!tags.length) return '';
  return '<div class="tools-tags">' + tags.map(function(g){
    return '<span class="pill tools-tag">' + esc(g) + '</span>';
  }).join('') + '</div>';
}
// operator-facing hints slice: what the tool does, its gotchas, its health URL.
// .hint-block is display:none until body.hints-on (styles.mjs), so this costs
// nothing on the normal view. Health is TEXT, never a link — CSP forbids it.
function hintBlock(t){
  var caps = filled(t.capabilities);
  var bits = [];
  if (caps.length) bits.push('<ul class="tools-caps">' + caps.map(function(c){
    return '<li>' + esc(c) + '</li>';
  }).join('') + '</ul>');
  if (t.notes) bits.push('<div class="tools-notes">' + esc(t.notes) + '</div>');
  if (t.health) bits.push('<div class="meta tools-health">health <span class="muted">' + esc(t.health) + '</span></div>');
  if (!bits.length) return '';
  return '<div class="hint-block">' + bits.join('') + '</div>';
}
function sortCards(list){
  return list.slice().sort(function(a, b){
    var ar = a && a.running ? 1 : 0, br = b && b.running ? 1 : 0;
    if (ar !== br) return br - ar;
    return String(a && a.id || '').localeCompare(String(b && b.id || ''));
  });
}
function render(s){
  var list = sortCards(s.tools || []);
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
      tagRow(t) +
      '<p class="summary">' + esc(t.summary || '') + '</p>' +
      (t.detail ? '<div class="meta">' + esc(t.detail) + '</div>' : '') +
      hintBlock(t) +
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
    var label = el.textContent;
    el.textContent = stop ? 'stopping…' : 'starting…';
    var settle = function(){ el.textContent = label; };
    // busy() pins the button; the label swap covers the wait, and the shell's
    // refresh re-renders the card from live state either way.
    return L4E.busy(el, L4E.post(stop ? '/api/stop' : '/api/start', { id: el.getAttribute('data-id') }))
      .then(function(j){ settle(); return j; }, function(e){ settle(); throw e; });
  }
});
})();`;
  },
};
