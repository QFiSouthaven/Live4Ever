/**
 * ui/tabs/home.mjs — the cinematic front page (#home, the default tab).
 *
 * A native port of the Figma Make landing design (Documents/code): a neon-depth
 * scene with drifting pointer-reactive embers and a "Begin" control that
 * presses aside to reveal the wish box. The original ships a 6 MB PNG background
 * — CSP default-src 'none' forbids every image, so the scene is re-created with
 * layered CSS gradients (teal core glow + emerald floor + conic light rays +
 * streaks + vignette) and the warm particles come from the ember canvas.
 *
 * The revealed form is the vision diagram's "what do I want to do?" box: it
 * POSTs /api/do with the same payload the overview wish hero uses
 * ({wish, dryRun}); the select maps to dryRun (do it / dry run).
 *
 * Client JS is ES5 house style: var/function/string concat, no backticks, no
 * "${" (docs/UI-CONTRACT.md §5). All CSS is scoped to #tab-home / .home-;
 * keyframes are prefixed home-.
 */
export const tab = {
  id: "home",
  title: "Home",
  order: 5,
  hint: "the front page — Begin opens the wish box (same router as Overview)",
  poll: true,
  bare: false,
  css() {
    return `
/* ---- scene: the neon-depth backdrop, re-created in pure CSS ---- */
#tab-home .home-scene{position:relative;display:grid;place-items:center;overflow:hidden;isolation:isolate;
  min-height:max(460px,calc(100svh - 190px));background:#020609;border:1px solid var(--border);
  border-radius:var(--radius);box-shadow:var(--shadow)}
#tab-home .home-bg{position:absolute;inset:-24px;z-index:0;pointer-events:none;background:
  radial-gradient(120% 90% at 50% 118%,rgba(52,235,132,.72) 0%,rgba(26,175,104,.36) 28%,transparent 58%),
  radial-gradient(90% 70% at 50% 42%,rgba(42,182,205,.38) 0%,rgba(20,90,120,.18) 40%,transparent 70%),
  conic-gradient(from 250deg at 50% 46%,transparent 0deg,rgba(120,220,255,.05) 12deg,transparent 24deg,
    transparent 40deg,rgba(140,255,200,.06) 52deg,transparent 64deg,transparent 90deg,
    rgba(120,200,255,.05) 104deg,transparent 118deg,transparent 150deg,rgba(160,255,210,.05) 168deg,
    transparent 182deg,transparent 220deg,rgba(120,220,255,.06) 236deg,transparent 250deg,
    transparent 300deg,rgba(150,255,200,.05) 318deg,transparent 334deg),
  repeating-linear-gradient(115deg,transparent 0 26px,rgba(80,255,160,.035) 26px 27px,transparent 27px 64px),
  radial-gradient(140% 120% at 50% 50%,transparent 40%,rgba(1,4,7,.55) 100%),
  linear-gradient(180deg,#041018 0%,#020609 60%,#031410 100%)}
#tab-home .home-embers{position:absolute;inset:0;z-index:1;width:100%;height:100%;
  mix-blend-mode:screen;pointer-events:none}
/* ---- stage + Begin control (press-and-shift reveal, ported from the design) ---- */
#tab-home .home-stage{position:relative;z-index:2;display:flex;align-items:center;
  width:min(92%,848px);min-height:58px}
#tab-home .home-primary{position:absolute;z-index:2;left:50%;display:flex;height:54px;min-width:136px;
  align-items:center;justify-content:center;gap:18px;padding:0 20px 0 24px;overflow:hidden;color:#f7f7f4;
  background:linear-gradient(110deg,rgba(255,255,255,.1),transparent 35%),
    linear-gradient(180deg,#303235 0%,#202225 100%);
  border:1px solid rgba(255,255,255,.22);border-radius:15px;
  box-shadow:0 0 0 1px rgba(255,255,255,.04),0 0 22px rgba(255,255,255,.11),
    0 12px 30px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.13);
  font-size:14px;font-weight:540;letter-spacing:.01em;transform:translateX(-50%);cursor:pointer;
  transition:border-color 220ms ease,box-shadow 220ms ease,background 220ms ease}
#tab-home .home-primary[aria-disabled="false"]:hover{border-color:rgba(255,255,255,.34);
  background:linear-gradient(110deg,rgba(255,255,255,.13),transparent 38%),
    linear-gradient(180deg,#36383b 0%,#242629 100%);
  box-shadow:0 0 0 1px rgba(255,255,255,.05),0 0 28px rgba(255,255,255,.15),
    0 14px 32px rgba(0,0,0,.48),inset 0 1px 0 rgba(255,255,255,.15)}
#tab-home .home-primary[aria-disabled="true"]{cursor:default}
#tab-home .home-light{position:absolute;top:-20px;left:18px;width:72px;height:32px;border-radius:50%;
  background:rgba(255,255,255,.14);filter:blur(12px)}
#tab-home .home-arrow{display:grid;width:22px;height:22px;place-items:center;border-radius:7px;
  color:rgba(255,255,255,.72);background:rgba(255,255,255,.08);font-size:12px}
#tab-home .home-scene[data-phase="pressing"] .home-primary{animation:home-press 520ms cubic-bezier(.22,1,.36,1) forwards}
#tab-home .home-scene[data-phase="revealed"] .home-primary{left:0;min-width:112px;transform:translateX(0) scale(.94)}
@keyframes home-press{
  0%{left:50%;transform:translateX(-50%) scale(1)}
  35%{left:50%;transform:translateX(-50%) scale(1.12)}
  100%{left:0;min-width:112px;transform:translateX(0) scale(.94)}}
/* ---- revealed wish box ---- */
#tab-home .home-reveal{display:flex;width:100%;align-items:center;gap:10px;padding-left:126px;
  visibility:hidden;pointer-events:none;transition:visibility 0s linear 440ms}
#tab-home .home-scene[data-phase="revealed"] .home-reveal{visibility:visible;pointer-events:auto;transition-delay:0s}
#tab-home .home-reveal>.home-secondary,#tab-home .home-reveal .home-input,
#tab-home .home-reveal .home-select-wrap,#tab-home .home-reveal .home-submit{
  opacity:0;transform:translateX(-10px)}
#tab-home .home-scene[data-phase="revealed"] .home-secondary{opacity:1;transform:translateX(0);
  transition:color 180ms ease,background 180ms ease,border-color 180ms ease,
    opacity 260ms ease 40ms,transform 360ms cubic-bezier(.22,1,.36,1) 40ms}
#tab-home .home-scene[data-phase="revealed"] .home-input{opacity:1;transform:translateX(0);
  transition:background 180ms ease,border-color 180ms ease,opacity 260ms ease 110ms,
    transform 360ms cubic-bezier(.22,1,.36,1) 110ms}
#tab-home .home-scene[data-phase="revealed"] .home-select-wrap{opacity:1;transform:translateX(0);
  transition:background 180ms ease,border-color 180ms ease,opacity 260ms ease 170ms,
    transform 360ms cubic-bezier(.22,1,.36,1) 170ms}
#tab-home .home-scene[data-phase="revealed"] .home-submit{opacity:1;transform:translateX(0);
  transition:color 180ms ease,background 180ms ease,border-color 180ms ease,
    opacity 240ms ease 230ms,transform 340ms cubic-bezier(.22,1,.36,1) 230ms}
#tab-home .home-secondary,#tab-home .home-submit{height:48px;flex:0 0 auto;border:1px solid rgba(255,255,255,.11);
  border-radius:13px;color:#d7d7d3;background:rgba(255,255,255,.045);font-size:13px;cursor:pointer;
  transition:color 180ms ease,background 180ms ease,border-color 180ms ease}
#tab-home .home-secondary{padding:0 17px}
#tab-home .home-secondary:hover,#tab-home .home-submit:hover{color:#fff;background:rgba(255,255,255,.08);
  border-color:rgba(255,255,255,.18)}
#tab-home .home-form{display:flex;min-width:0;flex:1;align-items:center}
#tab-home .home-input{width:100%;height:48px;min-width:120px;padding:0 18px;border:1px solid rgba(255,255,255,.12);
  border-right:0;border-radius:13px 0 0 13px;color:#f3f3f0;background:rgba(255,255,255,.055);font-size:13px;
  transition:background 180ms ease,border-color 180ms ease}
#tab-home .home-input::placeholder{color:#777a7e}
#tab-home .home-input:focus,#tab-home .home-select:focus{outline:none}
#tab-home .home-form:focus-within .home-input,#tab-home .home-form:focus-within .home-select-wrap{
  border-color:rgba(255,255,255,.28);background:rgba(255,255,255,.075)}
#tab-home .home-select-wrap{position:relative;height:48px;flex:0 0 112px;border:1px solid rgba(255,255,255,.12);
  border-left-color:rgba(255,255,255,.08);border-radius:0 13px 13px 0;background:rgba(255,255,255,.055);
  transition:background 180ms ease,border-color 180ms ease}
#tab-home .home-select{width:100%;height:100%;padding:0 30px 0 14px;appearance:none;color:#b7b8b5;
  background:transparent;font-size:12px;cursor:pointer}
#tab-home .home-select option{color:#e8e8e5;background:#202225}
#tab-home .home-chevron{position:absolute;top:17px;right:13px;width:14px;height:14px;color:#777a7e;
  pointer-events:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round;stroke-width:1.4}
#tab-home .home-submit{min-width:64px;margin-left:10px;padding:0 16px;color:#111;background:#e9e9e5;
  border-color:#e9e9e5;font-weight:560}
#tab-home .home-submit:hover{color:#060606;background:#fff;border-color:#fff}
#tab-home .home-submit:disabled{opacity:.55;cursor:default}
/* ---- helper line + live glance ---- */
#tab-home .home-helper{position:absolute;z-index:2;top:calc(50% + 52px);left:50%;transform:translateX(-50%) translateY(6px);
  color:#5f6265;font-size:11px;letter-spacing:.015em;opacity:0;white-space:nowrap;
  transition:opacity 400ms ease 160ms,transform 400ms ease 160ms}
#tab-home .home-scene[data-phase="revealed"] .home-helper{opacity:1;transform:translateX(-50%) translateY(0)}
#tab-home .home-glance{position:absolute;z-index:2;bottom:14px;left:50%;transform:translateX(-50%);
  color:#64757f;font-size:11.5px;letter-spacing:.02em;white-space:nowrap}
#tab-home .home-sr{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);
  white-space:nowrap;border:0}
@media(max-width:720px){
  #tab-home .home-stage{width:min(90%,420px);min-height:126px;align-items:flex-start}
  #tab-home .home-primary{top:0}
  #tab-home .home-reveal{flex-wrap:wrap;padding-top:68px;padding-left:0}
  #tab-home .home-secondary{position:absolute;top:3px;left:122px}
  #tab-home .home-form{flex-basis:100%}
  #tab-home .home-helper{top:calc(50% + 80px);white-space:normal;width:84%;text-align:center}
}
@media(max-width:440px){
  #tab-home .home-select-wrap{flex-basis:94px}
  #tab-home .home-input{padding:0 14px}
  #tab-home .home-submit{min-width:58px;margin-left:7px;padding:0 12px}
}
`;
  },
  markup() {
    return `<div class="home-scene" id="home-scene" data-phase="idle">
  <div class="home-bg" aria-hidden="true"></div>
  <canvas class="home-embers" id="home-embers" aria-hidden="true"></canvas>
  <div class="home-stage">
    <button class="home-primary" id="home-begin" type="button" data-act="home-begin"
      aria-expanded="false" aria-disabled="false">
      <span class="home-light"></span><span>Begin</span><span class="home-arrow" aria-hidden="true">&#8599;</span>
    </button>
    <div class="home-reveal" id="home-reveal" aria-hidden="true">
      <button class="home-secondary" type="button" data-act="home-reset" tabindex="-1">New task</button>
      <div class="home-form">
        <label class="home-sr" for="home-wish">Describe your wish</label>
        <input id="home-wish" class="home-input" type="text" maxlength="300" tabindex="-1"
          placeholder="what do you want to do? wish for an app — routed to the best tool…">
        <div class="home-select-wrap">
          <label class="home-sr" for="home-mode">Mode</label>
          <select id="home-mode" class="home-select" tabindex="-1">
            <option value="do">do it</option>
            <option value="dry">dry run</option>
          </select>
          <svg class="home-chevron" aria-hidden="true" viewBox="0 0 16 16" fill="none"><path d="m4.5 6.25 3.5 3.5 3.5-3.5"/></svg>
        </div>
        <button class="home-submit" id="home-send" type="button" data-act="home-wish" tabindex="-1">Send</button>
      </div>
    </div>
  </div>
  <p class="home-helper">say it in plain words — the router picks the tool, the belt runs it</p>
  <p class="home-glance" id="home-glance"></p>
</div>`;
  },
  client() {
    return `(function(){
"use strict";
var REDUCE = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
var scene = document.getElementById('home-scene');
var canvas = document.getElementById('home-embers');
var begin = document.getElementById('home-begin');
var reveal = document.getElementById('home-reveal');
var input = document.getElementById('home-wish');
var mode = document.getElementById('home-mode');
var glance = document.getElementById('home-glance');
var phase = 'idle';
var phaseTimer = null;

function setPhase(p){
  phase = p;
  scene.setAttribute('data-phase', p);
  begin.setAttribute('aria-expanded', p === 'revealed' ? 'true' : 'false');
  begin.setAttribute('aria-disabled', p === 'idle' ? 'false' : 'true');
  reveal.setAttribute('aria-hidden', p === 'revealed' ? 'false' : 'true');
  var kids = reveal.querySelectorAll('input,select,button');
  for (var i = 0; i < kids.length; i++) kids[i].tabIndex = (p === 'revealed') ? 0 : -1;
  if (p === 'revealed') { try { input.focus(); } catch(e){} }
}

// ---- ember field: warm particles drifting up-left, pointer-reactive ----
// (ES5 port of the design's canvas layer; sized to the scene, not the window,
// and idle while the tab is hidden. Skipped entirely under reduced motion.)
var ctx = null, sprite = null, embers = [], W = 0, H = 0, prev = 0, started = false;
var pointer = { x: -1000, y: -1000, active: false };
var FRAME = 1000 / 45;
function mkSprite(){
  var c = document.createElement('canvas'); c.width = 32; c.height = 64;
  var g = c.getContext('2d'); if (!g) return c;
  var glow = g.createRadialGradient(16, 42, 1, 16, 38, 18);
  glow.addColorStop(0, 'rgba(255,247,188,1)');
  glow.addColorStop(0.18, 'rgba(255,204,91,.95)');
  glow.addColorStop(0.5, 'rgba(212,139,40,.5)');
  glow.addColorStop(1, 'rgba(129,75,19,0)');
  g.fillStyle = glow; g.fillRect(0, 0, 32, 64);
  var tr = g.createLinearGradient(16, 5, 16, 48);
  tr.addColorStop(0, 'rgba(224,167,69,0)');
  tr.addColorStop(0.48, 'rgba(238,178,66,.28)');
  tr.addColorStop(1, 'rgba(255,230,141,.88)');
  g.beginPath(); g.moveTo(15, 4);
  g.quadraticCurveTo(25, 31, 17, 50); g.quadraticCurveTo(7, 31, 15, 4);
  g.fillStyle = tr; g.fill();
  return c;
}
function mkEmber(rand){
  var fromLeft = Math.random() < 0.38, bright = Math.random() < 0.18;
  return {
    x: rand ? Math.random() * W : (fromLeft ? -30 : Math.random() * W * 0.82),
    y: rand ? Math.random() * H : (fromLeft ? H * (0.28 + Math.random() * 0.72) : H + 30),
    vx: 0.32 + Math.random() * 0.5,
    vy: -(0.22 + Math.random() * 0.4),
    size: 1.1 + Math.random() * 3.1,
    alpha: bright ? 0.58 + Math.random() * 0.24 : 0.08 + Math.random() * 0.3,
    drift: 0.3 + Math.random() * 0.75,
    ph: Math.random() * Math.PI * 2
  };
}
function resize(){
  if (!ctx || !scene) return;
  var r = scene.getBoundingClientRect();
  if (!r.width || !r.height) return;
  var ratio = Math.min(window.devicePixelRatio || 1, 1.5);
  W = r.width; H = r.height;
  canvas.width = Math.round(W * ratio);
  canvas.height = Math.round(H * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  var n = Math.min(52, Math.max(28, Math.round(W / 36)));
  embers = [];
  for (var i = 0; i < n; i++) embers.push(mkEmber(true));
}
function draw(t){
  window.requestAnimationFrame(draw);
  if (!ctx || !scene.offsetParent) return;   // hidden tab: no work
  if (t - prev < FRAME) return;
  var d = Math.min((t - prev) / 16.67 || 1, 2);
  prev = t;
  ctx.clearRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'screen';
  for (var i = 0; i < embers.length; i++) {
    var e = embers[i];
    e.ph += 0.016 * e.drift * d;
    e.vx += Math.sin(e.ph) * 0.002 * d;
    e.vx += (0.52 - e.vx) * 0.004 * d;
    if (pointer.active) {
      var dx = e.x - pointer.x, dy = e.y - pointer.y, dist = Math.hypot(dx, dy);
      if (dist < 150 && dist > 0) {
        var f = (1 - dist / 150) * 0.12 * d;
        e.vx += (dx / dist) * f;
        e.vy += (dy / dist) * f * 0.7;
      }
    }
    e.vx *= 0.997;
    e.vy += (-0.38 - e.vy) * 0.006 * d;
    e.x += e.vx * d;
    e.y += e.vy * d;
    if (e.y < -34 || e.x > W + 34) embers[i] = mkEmber(false);
    var fl = 0.74 + Math.sin(e.ph * 3.2) * 0.26;
    var sw = e.size * 5.2, sh = e.size * (9 + fl * 2);
    ctx.globalAlpha = e.alpha * fl;
    ctx.drawImage(sprite, e.x - sw / 2, e.y - sh, sw, sh);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}
function startEmbers(){
  if (started || REDUCE || !canvas || !scene) return;
  ctx = canvas.getContext('2d');
  if (!ctx) return;
  sprite = mkSprite();
  started = true;
  scene.addEventListener('pointermove', function(ev){
    var r = scene.getBoundingClientRect();
    pointer.x = ev.clientX - r.left;
    pointer.y = ev.clientY - r.top;
    pointer.active = true;
  }, { passive: true });
  scene.addEventListener('pointerleave', function(){ pointer.active = false; });
  window.addEventListener('resize', resize);
  resize();
  window.requestAnimationFrame(draw);
}

// ---- live glance strip: render writes textContent only, never markup ----
function render(s){
  if (!glance) return;
  s = s || {};
  var tools = s.tools || [];
  var up = tools.filter(function(t){ return t.running; }).length;
  var be = s.backends || [];
  var beUp = be.filter(function(b){ return b.up; }).length;
  var ideas = (s.ideas || []).filter(function(i){ return i.status !== 'built'; }).length;
  glance.textContent = up + '/' + tools.length + ' tools running  ·  ' +
    beUp + '/' + be.length + ' llm backends up  ·  ' + ideas + ' open ideas';
}

L4E.registerTab({
  id: 'home',
  render: render,
  badge: function(){ return null; }, // the landing tab never badges
  onShow: function(){ startEmbers(); resize(); },
  onAction: function(act, el){
    if (act === 'home-begin') {
      if (phase !== 'idle') return;
      setPhase('pressing');
      if (phaseTimer) clearTimeout(phaseTimer);
      phaseTimer = setTimeout(function(){ setPhase('revealed'); }, 520);
      return; // local-only
    }
    if (act === 'home-reset') {
      if (phaseTimer) clearTimeout(phaseTimer);
      setPhase('idle');
      input.value = '';
      return; // local-only
    }
    if (act !== 'home-wish') return;
    var wish = (input.value || '').trim();
    if (!wish) { L4E.toast('describe the wish first', false); try { input.focus(); } catch(e){} return; }
    var dry = !!(mode && mode.value === 'dry');
    return L4E.busy(el, L4E.post('/api/do', { wish: wish, dryRun: dry }).then(function(j){
      input.value = '';
      if (j.action === 'idea-build') j.message = 'routed → ' + ((j.routed && j.routed.tool) || 'drive-app-builder') + ' — idea ' + j.ideaId + ' created, hit build';
      else if (j.action === 'manual') j.message = j.hint || ('routed → ' + ((j.routed && j.routed.tool) || 'unknown'));
      else j.message = j.message || 'nothing matched this wish';
      return j;
    }));
  }
});
document.addEventListener('keydown', function(e){
  if (e.key === 'Enter' && e.target && e.target.id === 'home-wish') {
    var btn = document.getElementById('home-send');
    if (btn) btn.click();
  }
});
// The shell ran route() before this script registered, so onShow never fires
// on the FIRST paint of the default tab — kick the field here too. If the
// scene is still hidden (deep link to another tab) resize() no-ops and the
// onShow path covers it later.
startEmbers();
})();`;
  },
};
