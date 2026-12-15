/**
 * ui/styles.mjs — the dashboard's design tokens + base component CSS (frozen
 * after the fan-out foundation; cross-tab polish happens HERE, never in tabs).
 *
 * Dark by default, light via prefers-color-scheme — pure token swap, no JS.
 * Tabs may add scoped CSS (selectors prefixed #tab-<id> or .<id>-) but must
 * not redefine these tokens. System font stack only: CSP default-src 'none'
 * forbids external fonts.
 */
export const CSS = `
:root{
  --bg:#0b0f16; --panel:#151b26; --panel2:#1d2534; --border:#27303f; --border-hi:#3a4761;
  --text:#e9edf4; --muted:#8b98ad; --accent:#7aa2f7; --accent-soft:rgba(122,162,247,.14);
  --green:#3fb950; --red:#f47067; --amber:#d2a44a;
  --radius:12px; --radius-sm:8px;
  --shadow:0 1px 2px rgba(0,0,0,.3),0 4px 16px rgba(0,0,0,.18);
  --ease-out:cubic-bezier(.22,1,.36,1); --ease-in:cubic-bezier(.55,0,1,.45);
  --dur-fast:140ms; --dur-med:260ms;
}
@media (prefers-color-scheme: light){ :root{
  --bg:#f2f5f9; --panel:#ffffff; --panel2:#eaeef5; --border:#d6dde8; --border-hi:#aab8cf;
  --text:#1c2430; --muted:#5a6779; --accent:#2f5fd0; --accent-soft:rgba(47,95,208,.10);
  --green:#1a7f37; --red:#c0453e; --amber:#9a6b15;
  --shadow:0 1px 2px rgba(16,24,40,.06),0 4px 14px rgba(16,24,40,.08);
} }
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;
  padding:18px 24px 12px}
h1{margin:0;font-size:19px;letter-spacing:.01em}
.sub{color:var(--muted);font-size:13px}
.head-right{font-size:12.5px;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
/* ---- nav: sticky tab bar, horizontal scroll on small screens ---- */
nav{display:flex;gap:2px;align-items:stretch;overflow-x:auto;border-bottom:1px solid var(--border);
  background:var(--panel);padding:0 16px;position:sticky;top:0;z-index:5;box-shadow:var(--shadow)}
nav a{padding:10px 14px;font-size:13px;color:var(--muted);text-decoration:none;position:relative;
  border-bottom:2px solid transparent;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;
  transition:color var(--dur-fast) var(--ease-out)}
nav a:hover{color:var(--text)}
nav a.active{color:var(--text)}
nav a.active::after{content:"";position:absolute;left:12px;right:12px;bottom:-1px;height:2px;
  background:var(--accent);border-radius:2px;view-transition-name:nav-pill}
.nbadge{font-size:10.5px;line-height:1;padding:2px 6px;border-radius:999px;background:var(--accent-soft);
  color:var(--accent);border:1px solid var(--accent)}
nav .nav-tools{margin-left:auto;display:flex;gap:6px;align-items:center;padding:6px 0}
/* ---- hints layer: hidden unless body.hints-on (localStorage-persisted) ---- */
.hint{display:none;color:var(--muted);font-size:12px;font-weight:400;text-transform:none;letter-spacing:0;margin:2px 0 0}
body.hints-on .hint{display:block}
.hint-block{display:none;background:var(--panel2);border:1px dashed var(--border);border-radius:var(--radius-sm);
  padding:8px 10px;font-size:12.5px;color:var(--muted);margin-top:8px}
body.hints-on .hint-block{display:block}
#hints-toggle.on{border-color:var(--accent);color:var(--accent)}
main{max-width:1180px;margin:0 auto;padding:20px 24px 56px;display:flex;flex-direction:column;gap:22px}
main > section{display:flex;flex-direction:column;gap:12px}
section h2{font-size:12px;text-transform:uppercase;letter-spacing:.12em;color:var(--muted);margin:0;
  display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
section h2 .hint{font-size:11.5px}
/* ---- shared components (tabs reuse these; scoped additions live in the tab) ---- */
.chips{display:flex;gap:10px;flex-wrap:wrap}
.chip{display:inline-flex;align-items:center;gap:8px;background:var(--panel);border:1px solid var(--border);
  border-radius:999px;padding:6px 14px;font-size:13.5px;box-shadow:var(--shadow)}
.dot{width:9px;height:9px;border-radius:50%;display:inline-block;flex:none}
.dot.up{background:var(--green);box-shadow:0 0 6px var(--green)}
.dot.down{background:var(--red)}
.dot.off{background:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:12px}
.card{background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;
  display:flex;flex-direction:column;gap:6px;box-shadow:var(--shadow)}
.card-head{display:flex;align-items:center;gap:8px}
.tname{font-weight:600}
.meta{color:var(--muted);font-size:12.5px}
.summary{margin:0;font-size:13.5px}
.actions{margin-top:auto;padding-top:8px}
.btn{background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:var(--radius-sm);
  padding:5px 14px;font-size:13px;cursor:pointer;text-decoration:none;display:inline-block;
  transition:transform var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out)}
.btn:hover:not(:disabled){border-color:var(--accent);transform:translateY(-1px)}
.btn:active:not(:disabled){transform:scale(.97)}
.btn:disabled{opacity:.5;cursor:default}
.btn.danger{color:var(--red)}
.btn.small{padding:3px 10px;font-size:12px}
.btn.small + .btn.small{margin-left:6px}
.pill{font-size:11px;padding:2px 9px;border-radius:999px;border:1px solid var(--border);color:var(--muted);white-space:nowrap}
.pill.green{color:var(--green);border-color:var(--green)}
.pill.blue{color:var(--accent);border-color:var(--accent)}
.pill.amber{color:var(--amber);border-color:var(--amber)}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--border);
  border-radius:var(--radius);overflow:hidden}
th{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);text-align:left;
  padding:9px 12px;border-bottom:1px solid var(--border)}
td{padding:9px 12px;border-bottom:1px solid var(--border);font-size:13.5px;vertical-align:top}
tr:last-child td{border-bottom:none}
tr.dim td{opacity:.55}
td.right,th.right{text-align:right}
.cols{display:grid;grid-template-columns:3fr 2fr;gap:24px}
@media(max-width:860px){.cols{grid-template-columns:1fr}}
.log{list-style:none;margin:0;padding:0;max-height:380px;overflow:auto}
.log li{padding:6px 0;border-bottom:1px dashed var(--border);font-size:13px}
.log li:last-child{border-bottom:none}
.tag{font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--accent);
  border:1px solid var(--border);border-radius:4px;padding:0 5px}
.files{list-style:none;margin:0;padding:0;font-size:13.5px}
.files li{padding:6px 0;border-bottom:1px dashed var(--border)}
.empty{color:var(--muted);font-size:13px;background:var(--panel);border:1px dashed var(--border);
  border-radius:var(--radius);padding:16px}
.note-row{display:flex;gap:8px}
.note-row input{flex:1;background:var(--panel);border:1px solid var(--border);color:var(--text);
  border-radius:var(--radius-sm);padding:7px 11px;font-size:13px}
.note-row input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.banner{margin:12px 24px 0;background:rgba(244,112,103,.12);border:1px solid var(--red);
  color:var(--red);border-radius:var(--radius-sm);padding:8px 14px;font-size:13px}
.hidden{display:none}
.muted{color:var(--muted)}
.doctor-bad{color:var(--red);font-size:13px;padding:1px 0}
/* status strip (overview stat chips) */
.strip{display:flex;gap:10px;flex-wrap:wrap}
.stat{background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);
  padding:10px 16px;min-width:120px;box-shadow:var(--shadow)}
.stat b{display:block;font-size:20px;line-height:1.2}
.stat span{color:var(--muted);font-size:11.5px;text-transform:uppercase;letter-spacing:.08em}
.toast{position:fixed;right:18px;bottom:18px;max-width:380px;background:var(--panel);
  border:1px solid var(--border);border-radius:var(--radius-sm);padding:10px 16px;font-size:13px;
  box-shadow:var(--shadow);opacity:0;transform:translateY(6px);transition:all .25s;pointer-events:none}
.toast.show{opacity:1;transform:none}
.toast.ok{border-color:var(--green)}
.toast.bad{border-color:var(--red)}
/* ---- motion layer (eye-candy pass): micro-interactions, focus ring, data type ---- */
.card,.stat{transition:transform var(--dur-fast) var(--ease-out),border-color var(--dur-fast) var(--ease-out),box-shadow var(--dur-fast) var(--ease-out)}
.card:hover,.stat:hover{transform:translateY(-2px);border-color:var(--border-hi)}
a:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
::selection{background:color-mix(in oklab,var(--accent) 35%,transparent)}
input,textarea{caret-color:var(--accent)}
table,.stat b{font-variant-numeric:tabular-nums}
/* ---- View Transitions: tab crossfade + sliding nav pill (shell feature-detects) ---- */
main{view-transition-name:main-content}
@media (prefers-reduced-motion: no-preference){
  ::view-transition-group(nav-pill){animation-duration:var(--dur-med);animation-timing-function:var(--ease-out)}
  ::view-transition-old(nav-pill){display:none}
  ::view-transition-new(nav-pill){animation:none;mix-blend-mode:normal}
  ::view-transition-old(main-content){animation:vt-out var(--dur-fast) ease both}
  ::view-transition-new(main-content){animation:vt-in var(--dur-med) var(--ease-out) both}
}
@keyframes vt-out{from{opacity:1}to{opacity:0;transform:translateY(-4px)}}
@keyframes vt-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){
  *,*::before,*::after{animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important}
  nav a.active::after{view-transition-name:none}
}
`;
