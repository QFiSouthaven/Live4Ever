/**
 * ui/tabs/memory.mjs — shared memory log (#memory). Mechanical move of the old
 * Memory column: remember box + last-15 feed. Act: mem-add.
 */
export const tab = {
  id: "memory",
  title: "Memory",
  order: 50,
  hint: "the audit-chained log — belt remember mirrors it to the P0 hub",
  poll: true,
  bare: true,
  css() {
    return "";
  },
  markup() {
    return `<div class="note-row">
  <input id="mem-note" type="text" placeholder="remember something…" maxlength="500">
  <button class="btn small" data-act="mem-add">add</button>
</div>
<div id="memory"></div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function fmtTime(iso){ var d = new Date(iso); return isNaN(d) ? (iso || '') : d.toLocaleTimeString(); }
function render(s){
  var list = s.memory || [];
  var host = document.getElementById('memory');
  if (!host) return;
  if (!list.length){ host.innerHTML = '<div class="empty">memory log is empty</div>'; return; }
  host.innerHTML = '<ul class="log">' + list.slice().reverse().map(function(e){
    return '<li><span class="meta">' + esc(fmtTime(e.at)) + '</span> <span class="tag">' +
      esc(e.by || 'belt') + '</span> ' + esc(e.text) + '</li>';
  }).join('') + '</ul>';
}
L4E.registerTab({
  id: 'memory',
  render: render,
  onAction: function(act, el){
    if (act !== 'mem-add') return;
    var input = document.getElementById('mem-note');
    var text = (input.value || '').trim();
    if (!text) { L4E.toast('type something first', false); return; }
    // button stays disabled until the POST lands — held Enter / double-click
    // would duplicate entries (the audit chain makes dupes visible).
    return L4E.busy(el, L4E.post('/api/remember', { text: text }).then(function(j){ input.value = ''; return j; }));
  }
});
document.addEventListener('keydown', function(e){
  if (e.key === 'Enter' && e.target && e.target.id === 'mem-note') {
    var btn = document.querySelector('#tab-memory button[data-act="mem-add"]');
    if (btn) btn.click();
  }
});
})();`;
  },
};
