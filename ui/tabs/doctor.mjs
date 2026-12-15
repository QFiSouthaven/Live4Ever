/**
 * ui/tabs/doctor.mjs — belt doctor summary (#doctor). Mechanical move of the
 * old Doctor section. Badge = number of tools with failing checks.
 */
export const tab = {
  id: "doctor",
  title: "Doctor",
  order: 80,
  hint: "same checks as belt doctor — manifests, ports, memory audit chain",
  poll: true,
  bare: true,
  css() {
    return "";
  },
  markup() {
    return `<div id="doctor"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function render(s){
  var list = s.doctor || [];
  var host = document.getElementById('doctor');
  if (!host) return;
  if (!list.length){ host.innerHTML = '<span class="muted">doctor: no tools registered</span>'; return; }
  var bad = list.filter(function(t){ return !t.ok; });
  var html = '<div class="meta">doctor: ' + (list.length - bad.length) + '/' + list.length + ' ok</div>';
  html += bad.map(function(t){
    return '<div class="doctor-bad">' + esc(t.id) + ': ' + (t.issues || []).map(esc).join('; ') + '</div>';
  }).join('');
  host.innerHTML = html;
}
L4E.registerTab({
  id: 'doctor',
  render: render,
  badge: function(s){ var n = (s.doctor || []).filter(function(t){ return !t.ok; }).length; return n || null; }
});
})();`;
  },
};
