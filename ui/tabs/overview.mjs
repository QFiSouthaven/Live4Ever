/**
 * ui/tabs/overview.mjs — wish-first landing tab (#overview).
 * Phase-0 foundation: wish hero (moved from the old Ideas section) + a minimal
 * status strip. The overview work package upgrades this into the full hero +
 * stat strip + quick actions.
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
#tab-overview .ov-hero{margin-bottom:4px}
#tab-overview .ov-hero input{font-size:14.5px;padding:9px 13px}
`;
  },
  markup() {
    return `<div class="ov-hero">
  <div class="note-row">
    <input id="ov-wish" type="text" placeholder="what do you want to do? wish for an app — routed to the best tool…" maxlength="300">
    <button class="btn" data-act="ov-wish">wish it</button>
  </div>
  <div class="hint-block">the wish router picks the tool (LLM-assisted, lexical fallback) — CLI equivalent: belt do "…" [--dry-run]</div>
</div>
<div id="ov-strip" class="strip"></div>`;
  },
  client() {
    return `(function(){
function stat(n, label){ return '<div class="stat"><b>' + esc(n) + '</b><span>' + label + '</span></div>'; }
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function render(s){
  var tools = s.tools || [];
  var running = tools.filter(function(t){ return t.running; }).length;
  var backends = s.backends || [];
  var up = backends.filter(function(b){ return b.up; }).length;
  var doctor = s.doctor || [];
  var docOk = doctor.length ? (doctor.length - doctor.filter(function(t){ return !t.ok; }).length) + '/' + doctor.length : '—';
  var pending = (s.registry || []).filter(function(b){ return b.state === 'pending'; }).length;
  var openIdeas = (s.ideas || []).filter(function(i){ return i.status !== 'built'; }).length;
  var host = document.getElementById('ov-strip');
  if (host) host.innerHTML =
    stat(running + '/' + tools.length, 'tools running') +
    stat(up + '/' + backends.length, 'llm backends up') +
    stat(docOk, 'doctor ok') +
    stat(pending, 'backends pending') +
    stat(openIdeas, 'open ideas');
}
L4E.registerTab({
  id: 'overview',
  render: render,
  onAction: function(act, el){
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
