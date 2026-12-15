/**
 * ui/tabs/backends.mjs — LLM backends + external registry (#backends).
 * Mechanical move of the old top section: LM Studio/Ollama chips, the halogen
 * registry table (approve/disable), and the read-only LAN scan button.
 * Acts: be-scan / be-approve / be-disable. Badge = pending registrations.
 */
export const tab = {
  id: "backends",
  title: "Backends",
  order: 70,
  hint: "LM Studio + Ollama are the ladder; remote servers register via POST /connect/backend and need approval",
  poll: true,
  bare: false,
  css() {
    return "";
  },
  markup() {
    return `<h2><span>Backends</span><button class="btn small" data-act="be-scan" title="read-only sweep of the local network for OpenAI-compatible servers">scan LAN</button><span class="hint">read-only probes only — never loads or pulls models</span></h2>
<div id="backends" class="chips"></div>
<div id="registry"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function renderChips(list){
  var host = document.getElementById('backends');
  if (host) host.innerHTML = list.map(function(b){
    return '<span class="chip"><span class="dot ' + (b.up ? 'up' : 'down') + '"></span>' +
      esc(b.label) + ' <span class="muted">' + esc(b.detail || '') + '</span></span>';
  }).join('') || '<span class="muted">no backends configured</span>';
}
function renderRegistry(list){
  var host = document.getElementById('registry');
  if (!host) return;
  if (!list.length){ host.innerHTML = '<div class="empty">no external backends — &quot;scan LAN&quot; finds local ones, remote servers register via POST /connect/backend</div>'; return; }
  host.innerHTML = '<table><thead><tr><th>Backend</th><th>State</th><th>URL</th><th>Models</th><th class="right"></th></tr></thead><tbody>' +
    list.map(function(b){
      var cls = b.state === 'approved' ? 'green' : (b.state === 'pending' ? 'amber' : '');
      var act = b.state === 'pending'
        ? '<button class="btn small" data-act="be-approve" data-id="' + esc(b.id) + '">approve</button>'
        : (b.state === 'approved'
          ? '<button class="btn small" data-act="be-disable" data-id="' + esc(b.id) + '">disable</button>'
          : '<span class="muted">disabled</span>');
      return '<tr><td>' + esc(b.name) + ' <span class="muted">' + esc(b.id) + '</span></td>' +
        '<td><span class="pill ' + cls + '">' + esc(b.state) + '</span></td>' +
        '<td class="meta">' + esc(b.baseUrl) + '</td>' +
        '<td>' + ((b.models || []).length) + '</td>' +
        '<td class="right">' + act + '</td></tr>';
    }).join('') + '</tbody></table>';
}
L4E.registerTab({
  id: 'backends',
  render: function(s){ renderChips(s.backends || []); renderRegistry(s.registry || []); },
  badge: function(s){ var n = (s.registry || []).filter(function(b){ return b.state === 'pending'; }).length; return n || null; },
  onAction: function(act, el){
    if (act === 'be-scan') {
      // a /24 sweep takes a few seconds of probes — keep the button pinned off
      return L4E.busy(el, L4E.post('/api/backends-scan', {}));
    }
    if (act === 'be-approve' || act === 'be-disable') {
      return L4E.busy(el, L4E.post(act === 'be-approve' ? '/api/backends-approve' : '/api/backends-disable', { id: el.getAttribute('data-id') }));
    }
  }
});
})();`;
  },
};
