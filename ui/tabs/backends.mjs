/**
 * ui/tabs/backends.mjs — LLM backends + external registry (#backends).
 * LM Studio/Ollama chips, the halogen registry table (approve / disable /
 * remove, a Source column, dimmed disabled rows) and the read-only LAN scan
 * button, whose label swaps to "scanning…" while the sweep is in flight.
 * Acts: be-scan / be-approve / be-disable / be-remove. Badge = pending registrations.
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
<div class="hint-block">scan LAN only probes the private /24s read-only (GET /v1/models against likely ports) — it starts nothing and never loads or pulls a model. Nothing joins the chat ladder until you approve it here, and remote API keys are redacted server-side before anything reaches this page.</div>
<div id="registry"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
var SCAN_LABEL = 'scan LAN';
var SCANNING = 'scanning…';
function renderChips(list){
  var host = document.getElementById('backends');
  if (host) host.innerHTML = list.map(function(b){
    return '<span class="chip"><span class="dot ' + (b.up ? 'up' : 'down') + '"></span>' +
      esc(b.label) + ' <span class="muted">' + esc(b.detail || '') + '</span></span>';
  }).join('') || '<span class="muted">no backends configured</span>';
}
function sourceOf(b){ return b.source === 'scan' ? 'scan' : 'manual'; }
function renderRegistry(list){
  var host = document.getElementById('registry');
  if (!host) return;
  if (!list.length){ host.innerHTML = '<div class="empty">no external backends — &quot;scan LAN&quot; finds local ones, remote servers register via POST /connect/backend</div>'; return; }
  host.innerHTML = '<table><thead><tr><th>Backend</th><th>State</th><th>URL</th><th>Source</th><th>Models</th><th class="right"></th></tr></thead><tbody>' +
    list.map(function(b){
      var cls = b.state === 'approved' ? 'green' : (b.state === 'pending' ? 'amber' : '');
      var act = b.state === 'pending'
        ? '<button class="btn small" data-act="be-approve" data-id="' + esc(b.id) + '">approve</button>'
        : (b.state === 'approved'
          ? '<button class="btn small" data-act="be-disable" data-id="' + esc(b.id) + '">disable</button>'
          : '<span class="muted">disabled</span>');
      var rm = '<button class="btn small danger" data-act="be-remove" data-id="' + esc(b.id) +
        '" data-name="' + esc(b.name) + '">remove</button>';
      return '<tr' + (b.state === 'disabled' ? ' class="dim"' : '') + '>' +
        '<td>' + esc(b.name) + ' <span class="muted">' + esc(b.id) + '</span></td>' +
        '<td><span class="pill ' + cls + '">' + esc(b.state) + '</span></td>' +
        '<td class="meta">' + esc(b.baseUrl) + '</td>' +
        '<td class="meta">' + esc(sourceOf(b)) + '</td>' +
        '<td>' + ((b.models || []).length) + '</td>' +
        '<td class="right">' + act + ' ' + rm + '</td></tr>';
    }).join('') + '</tbody></table>';
}
/** Like L4E.busy, but the label swaps too — a /24 sweep sits on the button. */
function busyLabel(el, p, label){
  if (el) { el.disabled = true; el.textContent = label; }
  var restore = function(){ if (el) { el.disabled = false; el.textContent = SCAN_LABEL; } };
  return p.then(function(j){ restore(); return j; }, function(e){ restore(); throw e; });
}
L4E.registerTab({
  id: 'backends',
  render: function(s){ renderChips(s.backends || []); renderRegistry(s.registry || []); },
  badge: function(s){ var n = (s.registry || []).filter(function(b){ return b.state === 'pending'; }).length; return n || null; },
  onAction: function(act, el){
    if (act === 'be-scan') {
      // a /24 sweep takes a few seconds of probes — keep the button pinned off
      return busyLabel(el, L4E.post('/api/backends-scan', {}), SCANNING);
    }
    if (act === 'be-approve' || act === 'be-disable') {
      return L4E.busy(el, L4E.post(act === 'be-approve' ? '/api/backends-approve' : '/api/backends-disable', { id: el.getAttribute('data-id') }));
    }
    if (act === 'be-remove') {
      var name = el.getAttribute('data-name') || el.getAttribute('data-id');
      if (!window.confirm('remove ' + name + '? this deletes the stored key')) return;
      return L4E.busy(el, L4E.post('/api/backends-remove', { id: el.getAttribute('data-id') }));
    }
  }
});
})();`;
  },
};
