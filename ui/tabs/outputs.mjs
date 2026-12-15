/**
 * ui/tabs/outputs.mjs — saved artifacts (#outputs). Mechanical move of the old
 * Outputs column (belt output save lands files here).
 */
export const tab = {
  id: "outputs",
  title: "Outputs",
  order: 60,
  hint: "belt output save &lt;name&gt; drops artifacts into store/outputs",
  poll: true,
  bare: true,
  css() {
    return "";
  },
  markup() {
    return `<div id="outputs"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function render(s){
  var list = s.outputs || [];
  var host = document.getElementById('outputs');
  if (!host) return;
  if (!list.length){ host.innerHTML = '<div class="empty">nothing saved yet — belt output save &lt;name&gt;</div>'; return; }
  host.innerHTML = '<ul class="files">' + list.map(function(f){ return '<li>' + esc(f) + '</li>'; }).join('') + '</ul>';
}
L4E.registerTab({ id: 'outputs', render: render });
})();`;
  },
};
