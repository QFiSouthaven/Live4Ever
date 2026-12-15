/**
 * ui/tabs/doctor.mjs — belt doctor report (#doctor).
 *
 * state.doctor is one entry per registered tool: { id, ok, issues[], warnings[] }
 * (serve.mjs builds it from doctorAll() and drops the "port already in use"
 * issue only for tools the belt itself is running). The tab shows the whole
 * roster: failures as red cards with their issue list, healthy tools as a muted
 * one-line list with a green dot, so an all-clear run reads quiet instead of
 * empty. Badge = number of tools with failing checks.
 */
export const tab = {
  id: "doctor",
  title: "Doctor",
  order: 80,
  hint: "same checks as belt doctor — manifests, ports, memory audit chain",
  poll: true,
  bare: true,
  css() {
    return `
#tab-doctor .doctor-summary{font-size:13.5px}
#tab-doctor .doctor-summary-ok{color:var(--green)}
#tab-doctor .doctor-summary-bad{color:var(--red);font-weight:600}
#tab-doctor .doctor-bad-card{border-color:var(--red)}
#tab-doctor .doctor-fail-pill{color:var(--red);border-color:var(--red)}
#tab-doctor .doctor-issues,#tab-doctor .doctor-warns{list-style:none;margin:0;padding:0}
#tab-doctor .doctor-warn{color:var(--amber);font-size:12.5px}
#tab-doctor .doctor-ok{list-style:none;margin:0;padding:0;color:var(--muted);font-size:13px}
#tab-doctor .doctor-ok li{display:flex;align-items:baseline;gap:8px;padding:2px 0}
#tab-doctor .doctor-ok .dot{width:8px;height:8px;flex:none;align-self:center}
`;
  },
  markup() {
    return `<div id="doctor-summary" class="doctor-summary muted">doctor: connecting…</div>
<div class="hint-block">same checks as belt doctor — manifests, paths, node_modules, ports, memory audit chain; a port conflict is suppressed only when the belt owns the port</div>
<div id="doctor-bad" class="grid"></div>
<div id="doctor-ok"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function warnNote(n){
  return n ? ' <span class="doctor-warn">· ' + n + ' warning' + (n > 1 ? 's' : '') + '</span>' : '';
}
function badCard(t){
  var issues = (t.issues || []).map(function(i){ return '<li class="doctor-bad">' + esc(i) + '</li>'; }).join('');
  var warns = (t.warnings || []).map(function(w){ return '<li class="doctor-warn">' + esc(w) + '</li>'; }).join('');
  return '<div class="card doctor-bad-card">' +
    '<div class="card-head"><span class="dot down"></span><span class="tname">' + esc(t.id) + '</span>' +
    '<span class="pill doctor-fail-pill">failing</span></div>' +
    (issues ? '<ul class="doctor-issues">' + issues + '</ul>' : '') +
    (warns ? '<ul class="doctor-warns">' + warns + '</ul>' : '') +
    '</div>';
}
function okLine(t){
  return '<li><span class="dot up"></span><span>' + esc(t.id) + '</span>' +
    warnNote((t.warnings || []).length) + '</li>';
}
function render(s){
  var list = s.doctor || [];
  var summary = document.getElementById('doctor-summary');
  var badHost = document.getElementById('doctor-bad');
  var okHost = document.getElementById('doctor-ok');
  if (!summary || !badHost || !okHost) return;
  var bad = list.filter(function(t){ return !t.ok; });
  var good = list.filter(function(t){ return t.ok; });
  if (!list.length){
    summary.className = 'doctor-summary muted';
    summary.textContent = 'doctor: no tools registered';
    badHost.innerHTML = '';
    okHost.innerHTML = '';
    return;
  }
  summary.className = 'doctor-summary ' + (bad.length ? 'doctor-summary-bad' : 'doctor-summary-ok');
  summary.textContent = 'doctor: ' + good.length + '/' + list.length + ' ok';
  badHost.innerHTML = bad.map(badCard).join('');
  okHost.innerHTML = good.length
    ? '<ul class="doctor-ok">' + good.map(okLine).join('') + '</ul>'
    : '';
}
L4E.registerTab({
  id: 'doctor',
  render: render,
  badge: function(s){ var n = (s.doctor || []).filter(function(t){ return !t.ok; }).length; return n || null; }
});
})();`;
  },
};
