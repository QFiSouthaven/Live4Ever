/**
 * ui/tabs/outputs.mjs — saved artifacts (#outputs). state.outputs is the plain
 * `readdirSync(store/outputs)` name list (files and dirs mixed, no metadata),
 * so the tab renders names only and never invents fields. Act: out-copy
 * (clipboard copy of the file name; local-only, no server round trip).
 */
export const tab = {
  id: "outputs",
  title: "Outputs",
  order: 60,
  hint: "belt output save &lt;name&gt; drops artifacts into store/outputs",
  poll: true,
  bare: true,
  css() {
    return `
#tab-outputs .out-count{font-size:12.5px;color:var(--muted);letter-spacing:.02em}
#tab-outputs .out-row{display:flex;align-items:center;justify-content:space-between;gap:12px}
#tab-outputs .out-name{font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",Menlo,monospace;
  font-size:13px;color:var(--text);word-break:break-all}
#tab-outputs .out-row .btn.small{flex:none}
`;
  },
  markup() {
    return `<div id="out-count" class="out-count" aria-live="polite"></div>
<div id="outputs"></div>
<div class="hint-block">belt output save &lt;name&gt; [file] writes here; belt output list shows the same</div>`;
  },
  client() {
    return `(function(){
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function copyName(name, el){
  // navigator.clipboard is absent outside a secure context and writeText may
  // reject (permissions) or throw outright — every path ends in a toast.
  var cb = window.navigator && window.navigator.clipboard;
  if (!cb || typeof cb.writeText !== 'function') {
    L4E.toast('clipboard unavailable — copy the name by hand', false);
    return;
  }
  var p;
  try { p = cb.writeText(name); } catch (e) {
    L4E.toast('clipboard refused the write — copy the name by hand', false);
    return;
  }
  // local-only act: toast here and return nothing, so the shell skips its
  // post-action state refresh (nothing on the server changed).
  L4E.busy(el, Promise.resolve(p).then(function(){
    L4E.toast('copied ' + name, true);
  }, function(){
    L4E.toast('clipboard blocked — copy the name by hand', false);
  }));
}
function render(s){
  var list = (s.outputs || []).slice();
  var host = document.getElementById('outputs');
  var count = document.getElementById('out-count');
  if (count) count.textContent = list.length + ' saved';
  if (!host) return;
  if (!list.length){
    host.innerHTML = '<div class="empty">nothing saved yet — belt output save &lt;name&gt; [file]</div>';
    return;
  }
  list.sort(); // readdirSync order is not contractual — keep the list stable
  host.innerHTML = '<ul class="files">' + list.map(function(f){
    var name = String(f == null ? '' : f);
    return '<li class="out-row"><code class="out-name">' + esc(name) + '</code>' +
      '<button class="btn small" data-act="out-copy" data-name="' + esc(name) +
      '" title="copy this file name to the clipboard">copy name</button></li>';
  }).join('') + '</ul>';
}
L4E.registerTab({
  id: 'outputs',
  render: render,
  onAction: function(act, el){
    if (act !== 'out-copy') return;
    var name = el.getAttribute('data-name') || '';
    if (!name) { L4E.toast('nothing to copy', false); return; }
    copyName(name, el);
  }
});
})();`;
  },
};
