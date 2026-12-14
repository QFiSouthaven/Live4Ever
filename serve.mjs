#!/usr/bin/env node
/**
 * serve.mjs — Live4Ever tool belt dashboard (thin layer over lib.mjs).
 *
 *   node serve.mjs        →  http://127.0.0.1:4810   (env PORT overrides)
 *
 * GET  /                  self-contained HTML dashboard (inline CSS/JS, no CDNs)
 * GET  /api/state         everything the page shows, as JSON
 * POST /api/start         {id}
 * POST /api/stop          {id}
 * POST /api/start-all     — start every tool that has a run cmd
 * POST /api/stop-all      — stop everything the belt tracks
 * POST /api/idea          {title, complexity?, mvp?, eta?}
 * POST /api/idea-status   {id, status}
 * POST /api/idea-build    {id, dryRun?, verify?}  fire-and-forget hand-off to drive-app-builder (verify defaults true)
 * POST /api/do            {wish, dryRun?}  wish → route → idea (drive-app-builder picks create an idea; dryRun routes only)
 * POST /api/remember      {text}
 *
 * Binds 127.0.0.1 only. Zero dependencies. See docs/DASHBOARD.md.
 *
 * S1 gate (every /api/* call, GET included): Host allowlist → Origin allowlist
 * → x-belt-token header matching STORE/dashboard.token (per-startup CSPRNG,
 * embedded in the page). 401 = stale tab, reload; 403 = foreign Host/Origin.
 */
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  loadTools, listToolsStatus, statusAll, loadIdeas, memoryTail, listOutputs,
  startTool, stopTool, startAll, stopAll, doctorAll, addIdea, setIdeaStatus, remember, buildIdea, doWish, nowIso, findTool,
  runtime, pidAlive, STORE,
  IDEA_STATUSES, isIdeaStatus, isIdeaComplexity, asBool, notFalse, nonEmptyStr, asText,
} from "./lib.mjs";

const HOST = "127.0.0.1";
// a non-integer/out-of-range PORT made listen() throw synchronously (raw
// stack at startup, bypassing the EADDRINUSE handler) — validate instead
const rawPort = Number(process.env.PORT);
const PORT = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 4810;
const MAX_BODY = 64 * 1024; // JSON bodies are capped at 64 KB

// S1: loopback is NOT an authorization boundary — any local process can reach
// :4810, and idea→build reaches npm install. Per-startup CSPRNG token, written
// to the store and interpolated into the page, gates every /api/* call (GET
// too: /api/state used to hand the whole store to any local process). Host +
// Origin allowlists close DNS rebinding (a rebinding attack arrives with the
// hostile hostname in Host). Same-user malware reading this file is a
// documented accepted residual — the token closes the other-user/process gap.
const TOKEN_FILE = path.join(STORE, "dashboard.token");
const TOKEN = crypto.randomBytes(32).toString("hex");
try {
  fs.mkdirSync(STORE, { recursive: true });
  fs.writeFileSync(TOKEN_FILE, TOKEN + "\n");
} catch (e) {
  // no token = no gated API; starting anyway would either wedge every call
  // or tempt a fail-open fallback — die loudly instead
  console.error(`serve.mjs: cannot write ${TOKEN_FILE} — refusing to start without its API token: ${e.message}`);
  process.exit(1);
}
// built from the EFFECTIVE port (env PORT override included) — a stale
// allowlist would 403 the dashboard on any non-default port
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, "127.0.0.1", "localhost"]);
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
// Phase 3 CSP: per-startup nonce for the page's inline script — 'unsafe-inline'
// for scripts would make the CSP header theater (any injected inline script
// runs); inline styles stay allowed (accepted), the page has no external assets
const CSP_NONCE = crypto.randomBytes(16).toString("base64");
const CSP = `default-src 'none'; script-src 'nonce-${CSP_NONCE}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'`;

// ---------------------------------------------------------------- state

// Deduped so the page's 5s refresh can never pile up concurrent probes.
let inflight = null;
function buildState() {
  if (inflight) return inflight;
  inflight = (async () => {
    const [status, tools, doctor] = await Promise.all([statusAll(), listToolsStatus(), doctorAll()]);
    const detail = new Map(status.tools.map((t) => [t.id, t]));
    const canRun = new Map(loadTools().map((t) => [t.id, Boolean(t.run && (t.run.argv || t.run.cmd))]));
    for (const t of tools) {
      const d = detail.get(t.id);
      t.running = d ? d.running : t.status === "running";
      t.detail = d ? d.detail : null;
      t.canRun = canRun.get(t.id) === true;
    }
    // "port already in use" is only benign when the BELT owns the port (live
    // tracked pid). A foreign squatter on a tool's port must stay visible even
    // though portOpen also makes the tool look "running" — filtering on that
    // would hide every port conflict, since the issue only fires when the port
    // is open.
    const rt = runtime().running || {};
    const beltOwned = new Set(Object.entries(rt).filter(([, r]) => r?.pid && pidAlive(r.pid)).map(([id]) => id));
    const doctorView = doctor.map((d) => {
      if (!beltOwned.has(d.id)) return d;
      const issues = d.issues.filter((i) => !/already in use/.test(i));
      return { ...d, issues, ok: issues.length === 0 };
    });
    return {
      generatedAt: nowIso(),
      backends: status.backends,
      tools,
      doctor: doctorView,
      // build.response holds every generated file's full content (megabytes
      // after a few builds); the page only reads build.phase/startedAt/
      // verification.phase — strip the payload so the 5s refresh stays small.
      // savedTo/verification.folder are absolute paths the page never renders;
      // any local process can GET /api/state, so keep them off the wire.
      ideas: loadIdeas().ideas.map((i) => (i.build
        ? {
            ...i,
            build: {
              ...i.build, response: undefined, savedTo: undefined,
              verification: i.build.verification ? { ...i.build.verification, folder: undefined } : i.build.verification,
            },
          }
        : i)),
      memory: memoryTail(15),
      outputs: listOutputs(),
    };
  })().finally(() => { inflight = null; });
  return inflight;
}

// ---------------------------------------------------------------- API

const bad = (message) => ({ status: 400, body: { ok: false, message } });
// Phase 3: /api/do single-flight (see case below)
let doInflight = false;
const POST_ROUTES = new Set(["/api/start", "/api/stop", "/api/start-all", "/api/stop-all",
  "/api/idea", "/api/idea-status", "/api/idea-build", "/api/do", "/api/remember"]);
// newlines in user strings would forge extra console lines (log injection)
const log = (...a) => console.log(new Date().toISOString(), "-", ...a.map((x) => String(x).replace(/[\r\n]+/g, " ")));

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("body too large (max 64 KB)"), { status: 413 }));
        req.resume(); // drain the rest — don't leave the socket stalled on an unread body
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(v && typeof v === "object" ? v : {}); // null/scalars behave like an empty body
      }
      catch { reject(Object.assign(new Error("invalid JSON body"), { status: 400 })); }
    });
    req.on("error", reject);
  });
}

async function handleApi(method, pathname, req) {
  if (method === "GET" && pathname === "/api/state")
    return { status: 200, body: await buildState() };
  // route first, then method: GET /api/typo is a 404, not a misleading 405
  if (!POST_ROUTES.has(pathname))
    return { status: 404, body: { ok: false, message: "unknown endpoint" } };
  if (method !== "POST")
    return { status: 405, body: { ok: false, message: "method not allowed" } };
  // CSRF: loopback alone does NOT protect — a hostile page can form-POST with
  // a "simple" Content-Type (text/plain…) and no preflight, driving start/stop/
  // build/remember cross-origin. Requiring application/json forces a CORS
  // preflight that a foreign origin cannot forge; the dashboard's own fetch
  // already sends this header.
  if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    req.resume(); // don't leave an unread body stalling the socket
    return { status: 415, body: { ok: false, message: "POSTs must use Content-Type: application/json" } };
  }

  const b = await readJsonBody(req);
  switch (pathname) {
    case "/api/start": {
      const id = nonEmptyStr(b.id);
      if (!id) return bad("missing id");
      const r = await startTool(id);
      log(`POST /api/start ${id} -> ${r.message}`);
      return { status: r.ok ? 200 : 400, body: r };
    }
    case "/api/stop": {
      const id = nonEmptyStr(b.id);
      if (!id) return bad("missing id");
      const r = await stopTool(id);
      log(`POST /api/stop ${id} -> ${r.message}`);
      return { status: r.ok ? 200 : 400, body: r };
    }
    case "/api/start-all": {
      const results = await startAll();
      log(`POST /api/start-all -> ${results.length} result(s)`);
      return { status: 200, body: { ok: true, results } };
    }
    case "/api/stop-all": {
      const results = await stopAll();
      log(`POST /api/stop-all -> ${results.length} result(s)`);
      return { status: 200, body: { ok: true, results } };
    }
    case "/api/idea": {
      const title = nonEmptyStr(b.title);
      if (!title) return bad("missing title");
      const idea = addIdea({
        title,
        // coerce types: a JSON body could carry objects/arrays where strings
        // belong, and they would persist into ideas.json forever — objects
        // stringify to "[object Object]", so drop non-primitives outright
        complexity: isIdeaComplexity(b.complexity) ? b.complexity : undefined,
        mvp: asText(b.mvp),
        eta: asText(b.eta),
      });
      log(`POST /api/idea -> ${idea.id}: ${idea.title}`);
      return { status: 201, body: { ok: true, idea } };
    }
    case "/api/idea-status": {
      const id = nonEmptyStr(b.id);
      if (!id || !nonEmptyStr(b.status)) return bad("missing id or status");
      if (!isIdeaStatus(b.status)) return bad(`status must be one of: ${IDEA_STATUSES.join(", ")}`);
      const idea = setIdeaStatus(id, b.status);
      if (!idea) return { status: 404, body: { ok: false, message: `no idea with id "${b.id}"` } };
      log(`POST /api/idea-status ${b.id} -> ${idea.status}`);
      return { status: 200, body: { ok: true, idea } };
    }
    case "/api/idea-build": {
      const id = nonEmptyStr(b.id);
      if (!id) return bad("missing id");
      const idea = loadIdeas().ideas.find((x) => x.id === id);
      if (!idea) return bad(`no idea with id "${id}"`);
      if (idea.status === "built") return bad(`${id} is already built`);
      // "building" only persists after a failed/incomplete attempt (buildIdea
      // writes status post-POST), so it means "retry me", not "in flight" —
      // allow rebuilds from it (matches CLI semantics; only "built" is final).
      // same asBool()/notFalse() semantics the MCP server uses (lib/validate) —
      // string "true"/"false" must not silently mean the opposite on one entry point
      const dryRun = asBool(b.dryRun);
      const verify = notFalse(b.verify); // compile-verify by default (opt out: verify:false or "false")
      // A fresh live marker means a build is genuinely in flight (buildIdea
      // writes it synchronously at start) — don't stack a duplicate build on it.
      const bp = idea.build;
      const live = !dryRun && bp && (bp.phase === "generating" || bp.phase === "verifying" || bp.phase === "executing")
        && Date.now() - Date.parse(bp.startedAt || 0) < 45 * 60 * 1000;
      if (live) return { status: 409, body: { ok: false, message: `build already in flight (${bp.phase}) — watch: belt idea show ${id}` } };
      // buildIdea fails synchronously when the builder isn't registered — don't
      // answer started:true and toast "build started" for a build that never runs
      // mirror buildIdea: linkedActions ideas never touch the builder, and
      // dryRun only reports — a missing builder must not 400 either case
      const hasActions = Array.isArray(idea.linkedActions) && idea.linkedActions.some((a) => a?.tool);
      if (!dryRun && !hasActions && !findTool("drive-app-builder")?.run?.port)
        return { status: 400, body: { ok: false, message: "drive-app-builder is not registered with a port — nothing was started" } };
      // Fire-and-forget: a real build takes minutes (builder auto-start + long
      // POST + optional verify job). The page learns the outcome via the 5s
      // /api/state refresh.
      Promise.resolve(buildIdea(id, { dryRun, verify }))
        .then((r) => log(`build ${id}${dryRun ? " (dry-run)" : ""} -> ${r.ok ? "ok" : "FAILED: " + r.message}`))
        .catch((e) => log(`build ${id} threw: ${e.message || e}`));
      log(`POST /api/idea-build ${id}${dryRun ? " (dry-run)" : ""} -> started`);
      return { status: 200, body: { ok: true, started: true, ...(dryRun ? { dryRun: true } : {}) } };
    }
    case "/api/do": {
      const wish = nonEmptyStr(b.wish);
      if (!wish) return bad("missing wish");
      // Phase 3 single-flight: a wish can take ~10s+ (LLM routing) and each one
      // spawns LLM calls — concurrent wishes pile up. Process-local guard (CLI
      // and MCP bypass it — documented residual).
      if (doInflight) return { status: 409, body: { ok: false, message: "a /api/do is already running — one wish at a time" } };
      const dryRun = asBool(b.dryRun); // same string form as /api/idea-build
      doInflight = true;
      try {
        // Routing takes ~10s when the local LLM answers (routeWish falls back to
        // lexical scoring when it doesn't); the page disables its button while
        // waiting. autoBuild stays false — the page builds via /api/idea-build.
        const r = await doWish(wish, { useLlm: true, autoBuild: false, dryRun });
        log(`POST /api/do "${wish.slice(0, 80)}"${dryRun ? " (dry-run)" : ""} -> ${r.action} via ${r.routed.tool || "none"}`);
        return { status: 200, body: r };
      } finally {
        doInflight = false; // finally-clear: a throwing doWish must not wedge the guard
      }
    }
    case "/api/remember": {
      const text = nonEmptyStr(b.text);
      if (!text) return bad("missing text");
      const r = remember(text, "dashboard", { actor: "dashboard" });
      log(`POST /api/remember -> ${text.slice(0, 80)}`);
      return { status: 200, body: { ok: true, ...r } };
    }
    default:
      return { status: 404, body: { ok: false, message: "unknown endpoint" } };
  }
}

// ---------------------------------------------------------------- HTTP

const sendJson = (res, status, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
};

const server = http.createServer(async (req, res) => {
  let pathname = "/";
  try { pathname = new URL(req.url, "http://127.0.0.1").pathname; } catch { /* keep "/" */ }
  try {
    // S1 gate order: Host (kills DNS rebinding) → Origin (browsers send it on
    // POST and CORS'd requests) → token on every /api/* → content-type (in
    // handleApi). 401 tells a stale tab to reload; it gets a fresh token there.
    const host = String(req.headers.host || "").toLowerCase();
    if (!ALLOWED_HOSTS.has(host)) return sendJson(res, 403, { ok: false, message: "Host not allowed" });
    const origin = req.headers.origin ? String(req.headers.origin).toLowerCase() : "";
    if (origin && !ALLOWED_ORIGINS.has(origin)) return sendJson(res, 403, { ok: false, message: "Origin not allowed" });
    if (pathname.startsWith("/api/") && req.headers["x-belt-token"] !== TOKEN)
      return sendJson(res, 401, { ok: false, message: "missing or stale dashboard token — reload the page" });
    if (req.method === "GET" && pathname === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        // dashboard is a top-level page only — framed it could be clickjacked
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": CSP,
      });
      return res.end(PAGE);
    }
    if (pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
    if (pathname.startsWith("/api/")) {
      const r = await handleApi(req.method, pathname, req);
      return sendJson(res, r.status, r.body);
    }
    sendJson(res, 404, { ok: false, message: "not found" });
  } catch (e) {
    // Phase 3: 4xx messages are deliberate validation feedback and stay;
    // unexpected 5xx go generic — internals (paths, stack fragments) only in
    // the server log, never on the wire
    if (e.status && e.status < 500) return sendJson(res, e.status, { ok: false, message: e.message || "bad request" });
    log(`ERROR ${req.method} ${pathname}: ${e.stack || e.message || e}`);
    sendJson(res, 500, { ok: false, message: "internal error — see the serve console" });
  }
});

// a stalled client (half-sent bodies, slow-loris) would otherwise pin sockets
// open forever on this single-threaded dashboard; Node's 300 s default is lax
server.requestTimeout = 30000;

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`serve.mjs: port ${PORT} is already in use — is the dashboard already running? (env PORT overrides)`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, HOST, () =>
  console.log(`Live4Ever belt dashboard → http://${HOST}:${PORT}  (Ctrl+C to stop)`));

// ---------------------------------------------------------------- page

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Live4Ever Belt</title>
<style>
:root{
  --bg:#0e1116; --panel:#161b23; --panel2:#1c232e; --border:#2a3342;
  --text:#e6e9ef; --muted:#94a0b4; --accent:#7aa2f7;
  --green:#3fb950; --red:#f47067; --amber:#d2a44a;
}
@media (prefers-color-scheme: light){ :root{
  --bg:#f4f6f9; --panel:#ffffff; --panel2:#eef1f6; --border:#d7dde6;
  --text:#1f2630; --muted:#5b6675; --accent:#3564d5;
  --green:#1a7f37; --red:#c0453e; --amber:#9a6b15;
} }
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;
  padding:20px 24px 14px;border-bottom:1px solid var(--border)}
h1{margin:0;font-size:20px}
.sub{color:var(--muted);font-size:13px}
.head-right{font-size:12.5px;display:flex;gap:6px;align-items:center}
.head-right .btn.small + .btn.small{margin-left:0}
main{max-width:1180px;margin:0 auto;padding:18px 24px 48px;display:flex;flex-direction:column;gap:26px}
section h2{font-size:12px;text-transform:uppercase;letter-spacing:.12em;color:var(--muted);margin:0 0 10px}
.chips{display:flex;gap:10px;flex-wrap:wrap}
.chip{display:inline-flex;align-items:center;gap:8px;background:var(--panel);border:1px solid var(--border);
  border-radius:999px;padding:6px 14px;font-size:13.5px}
.dot{width:9px;height:9px;border-radius:50%;display:inline-block;flex:none}
.dot.up{background:var(--green);box-shadow:0 0 6px var(--green)}
.dot.down{background:var(--red)}
.dot.off{background:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:12px}
.card{background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:14px 16px;
  display:flex;flex-direction:column;gap:6px}
.card-head{display:flex;align-items:center;gap:8px}
.tname{font-weight:600}
.meta{color:var(--muted);font-size:12.5px}
.summary{margin:0;font-size:13.5px}
.actions{margin-top:auto;padding-top:8px}
.btn{background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:7px;
  padding:5px 14px;font-size:13px;cursor:pointer}
.btn:hover{border-color:var(--accent)}
.btn:disabled{opacity:.5;cursor:default}
.btn.danger{color:var(--red)}
.btn.small{padding:3px 10px;font-size:12px}
.pill{font-size:11px;padding:2px 9px;border-radius:999px;border:1px solid var(--border);color:var(--muted);white-space:nowrap}
.pill.green{color:var(--green);border-color:var(--green)}
.pill.blue{color:var(--accent);border-color:var(--accent)}
.pill.amber{color:var(--amber);border-color:var(--amber)}
.btn.small + .btn.small{margin-left:6px}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--border);
  border-radius:10px;overflow:hidden}
th{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);text-align:left;
  padding:9px 12px;border-bottom:1px solid var(--border)}
td{padding:9px 12px;border-bottom:1px solid var(--border);font-size:13.5px;vertical-align:top}
tr:last-child td{border-bottom:none}
tr.dim td{opacity:.55}
td.right,th.right{text-align:right}
.cols{display:grid;grid-template-columns:3fr 2fr;gap:24px}
@media(max-width:860px){.cols{grid-template-columns:1fr}}
.log{list-style:none;margin:0;padding:0;max-height:340px;overflow:auto}
.log li{padding:6px 0;border-bottom:1px dashed var(--border);font-size:13px}
.log li:last-child{border-bottom:none}
.tag{font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--accent);
  border:1px solid var(--border);border-radius:4px;padding:0 5px}
.files{list-style:none;margin:0;padding:0;font-size:13.5px}
.files li{padding:6px 0;border-bottom:1px dashed var(--border)}
.empty{color:var(--muted);font-size:13px;background:var(--panel);border:1px dashed var(--border);
  border-radius:10px;padding:16px}
.note-row{display:flex;gap:8px;margin-bottom:10px}
.note-row input{flex:1;background:var(--panel);border:1px solid var(--border);color:var(--text);
  border-radius:7px;padding:6px 10px;font-size:13px}
.note-row input:focus{outline:none;border-color:var(--accent)}
.banner{margin:12px 24px 0;background:rgba(244,112,103,.12);border:1px solid var(--red);
  color:var(--red);border-radius:8px;padding:8px 14px;font-size:13px}
.hidden{display:none}
.muted{color:var(--muted)}
.doctor-bad{color:var(--red);font-size:13px;padding:1px 0}
.toast{position:fixed;right:18px;bottom:18px;max-width:380px;background:var(--panel);
  border:1px solid var(--border);border-radius:9px;padding:10px 16px;font-size:13px;
  opacity:0;transform:translateY(6px);transition:all .25s;pointer-events:none}
.toast.show{opacity:1;transform:none}
.toast.ok{border-color:var(--green)}
.toast.bad{border-color:var(--red)}
</style>
</head>
<body>
<header>
  <div>
    <h1>Live4Ever Tool Belt</h1>
    <div class="sub">local-first dashboard — backends, tools, ideas, memory</div>
  </div>
  <div class="head-right"><span id="updated" class="muted">updated —</span><span class="muted">· auto-refresh 5s</span>
    <button class="btn small" id="start-all" data-act="start-all">start all</button>
    <button class="btn small" id="stop-all" data-act="stop-all">stop all</button></div>
</header>
<div id="err" class="banner hidden">lost contact with serve.mjs — retrying…</div>
<main>
  <section><h2>LLM backends</h2><div id="backends" class="chips"></div></section>
  <section><h2>Tools</h2><div id="tools" class="grid"></div></section>
  <section><h2>Doctor</h2><div id="doctor"></div></section>
  <section>
    <h2>Ideas</h2>
    <div class="note-row">
      <input id="wish" type="text" placeholder="wish for an app — routed to the best tool…" maxlength="300">
      <button class="btn small" data-act="wish">wish it</button>
    </div>
    <div id="ideas"></div>
  </section>
  <div class="cols">
    <section>
      <h2>Memory <span class="muted">(last 15)</span></h2>
      <div class="note-row">
        <input id="note" type="text" placeholder="remember something…" maxlength="500">
        <button class="btn small" data-act="remember">add</button>
      </div>
      <div id="memory"></div>
    </section>
    <section><h2>Outputs</h2><div id="outputs"></div></section>
  </div>
</main>
<div id="toast" class="toast"></div>
<script nonce="${CSP_NONCE}">
(function(){
"use strict";
var REFRESH_MS = 5000;
var els = {
  backends: document.getElementById('backends'),
  tools: document.getElementById('tools'),
  doctor: document.getElementById('doctor'),
  ideas: document.getElementById('ideas'),
  memory: document.getElementById('memory'),
  outputs: document.getElementById('outputs'),
  updated: document.getElementById('updated'),
  startAll: document.getElementById('start-all'),
  stopAll: document.getElementById('stop-all'),
  err: document.getElementById('err'),
  toast: document.getElementById('toast')
};
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); }
function fmtTime(iso){ var d = new Date(iso); return isNaN(d) ? (iso || '') : d.toLocaleTimeString(); }
var toastTimer = null;
function toast(msg, ok){
  els.toast.textContent = msg;
  els.toast.className = 'toast show ' + (ok ? 'ok' : 'bad');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function(){ els.toast.className = 'toast'; }, 3500);
}
function post(path, body){
  // ${TOKEN} is interpolated by serve.mjs at page build time (per-startup token, S1)
  return fetch(path, { method:'POST', headers:{ 'Content-Type':'application/json', 'x-belt-token': '${TOKEN}' }, body: JSON.stringify(body) })
    .then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (!r.ok) throw new Error(j.message || ('HTTP ' + r.status));
        return j;
      });
    });
}
function renderBackends(list){
  els.backends.innerHTML = list.map(function(b){
    return '<span class="chip"><span class="dot ' + (b.up ? 'up' : 'down') + '"></span>' +
      esc(b.label) + ' <span class="muted">' + esc(b.detail || '') + '</span></span>';
  }).join('') || '<span class="muted">no backends configured</span>';
}
function renderTools(list){
  if (!list.length){ els.tools.innerHTML = '<div class="empty">no tools registered — drop a manifest in tools/</div>'; return; }
  els.tools.innerHTML = list.map(function(t){
    var btn = t.canRun ? (t.running
      ? '<button class="btn danger" data-act="stop" data-id="' + esc(t.id) + '">Stop</button>'
      : '<button class="btn" data-act="start" data-id="' + esc(t.id) + '">Start</button>')
      : '<span class="muted">no run command</span>';
    var meta = [esc(t.id), t.port ? ':' + esc(t.port) : null, t.kind ? esc(t.kind) : null].filter(Boolean).join(' · ');
    return '<div class="card">' +
      '<div class="card-head"><span class="dot ' + (t.running ? 'up' : 'off') + '"></span>' +
      '<span class="tname">' + esc(t.name || t.id) + '</span>' +
      '<span class="pill ' + (t.running ? 'green' : '') + '">' + esc(t.running ? 'running' : (t.status || 'unknown')) + '</span></div>' +
      '<div class="meta">' + meta + '</div>' +
      '<p class="summary">' + esc(t.summary || '') + '</p>' +
      (t.detail ? '<div class="meta">' + esc(t.detail) + '</div>' : '') +
      '<div class="actions">' + btn + '</div></div>';
  }).join('');
}
function renderDoctor(list){
  if (!list.length){ els.doctor.innerHTML = '<span class="muted">doctor: no tools registered</span>'; return; }
  var bad = list.filter(function(t){ return !t.ok; });
  var html = '<div class="meta">doctor: ' + (list.length - bad.length) + '/' + list.length + ' ok</div>';
  html += bad.map(function(t){
    return '<div class="doctor-bad">' + esc(t.id) + ': ' + (t.issues || []).map(esc).join('; ') + '</div>';
  }).join('');
  els.doctor.innerHTML = html;
}
function ideaPill(s){
  var cls = s === 'built' ? 'green' : (s === 'new' ? 'blue' : (s === 'building' ? 'amber' : ''));
  return '<span class="pill ' + cls + '">' + esc(s) + '</span>';
}
function buildProgress(i){
  // idea.build.phase is a live marker written by buildIdea (generating → verifying).
  // A crashed belt process leaves the marker behind, so anything older than 45 min
  // (10-min build + 20-min verify + slack) is treated as stale and the buttons return.
  var b = i.build;
  if (!b || (b.phase !== 'generating' && b.phase !== 'verifying' && b.phase !== 'executing')) return null;
  var t = Date.parse(b.startedAt || '');
  if (isNaN(t) || Date.now() - t > 45 * 60 * 1000) return null; // missing/garbage startedAt = stale (matches server guard)
  if (b.phase === 'executing') return 'executing linked actions…';
  if (b.phase === 'verifying') {
    var vp = b.verification && b.verification.phase;
    return 'verifying' + (vp ? ' (' + vp + ')' : '') + '…';
  }
  return 'generating code…';
}
function renderIdeas(list){
  var rows = list.slice().sort(function(a, b){
    return ((a.status === 'built') - (b.status === 'built')) ||
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
  if (!rows.length){ els.ideas.innerHTML = '<div class="empty">no ideas yet — belt idea add &quot;…&quot; or POST /api/idea</div>'; return; }
  els.ideas.innerHTML = '<table><thead><tr><th>Title</th><th>Status</th><th>Complexity</th><th>ETA</th><th class="right"></th></tr></thead><tbody>' +
    rows.map(function(i){
      var act;
      var prog = buildProgress(i);
      if (i.status === 'built') act = '<span class="muted">done</span>';
      else if (prog) act = '<span class="muted">⏳ ' + esc(prog) + '</span>';
      else {
        // "building" with no live marker = a failed/abandoned attempt — offer
        // retry (matches the CLI, where only "built" is final).
        act = ((i.status === 'new' || i.status === 'noted' || i.status === 'building')
          ? '<button class="btn small" data-act="build" data-id="' + esc(i.id) + '">' + (i.status === 'building' ? 'retry build' : 'build') + '</button>'
          : '') +
          '<button class="btn small" data-act="built" data-id="' + esc(i.id) + '">mark built</button>';
      }
      return '<tr class="' + (i.status === 'built' ? 'dim' : '') + '" title="' + esc(i.mvp || i.notes || '') + '">' +
        '<td>' + esc(i.title) + '</td><td>' + ideaPill(prog && i.status !== 'building' ? 'building' : i.status) + '</td>' +
        '<td>' + esc(i.complexity || '—') + '</td><td>' + esc(i.eta || '—') + '</td>' +
        '<td class="right">' + act + '</td></tr>';
    }).join('') + '</tbody></table>';
}
function renderMemory(list){
  if (!list.length){ els.memory.innerHTML = '<div class="empty">memory log is empty</div>'; return; }
  els.memory.innerHTML = '<ul class="log">' + list.slice().reverse().map(function(e){
    return '<li><span class="meta">' + esc(fmtTime(e.at)) + '</span> <span class="tag">' +
      esc(e.by || 'belt') + '</span> ' + esc(e.text) + '</li>';
  }).join('') + '</ul>';
}
function renderOutputs(list){
  if (!list.length){ els.outputs.innerHTML = '<div class="empty">nothing saved yet — belt output save &lt;name&gt;</div>'; return; }
  els.outputs.innerHTML = '<ul class="files">' + list.map(function(f){ return '<li>' + esc(f) + '</li>'; }).join('') + '</ul>';
}
function render(s){
  renderBackends(s.backends || []);
  renderTools(s.tools || []);
  renderDoctor(s.doctor || []);
  renderIdeas(s.ideas || []);
  renderMemory(s.memory || []);
  renderOutputs(s.outputs || []);
  els.updated.textContent = 'updated ' + fmtTime(s.generatedAt);
}
function refresh(){
  fetch('/api/state', { cache: 'no-store', headers:{ 'x-belt-token': '${TOKEN}' } })
    .then(function(r){
      // 401 = serve restarted since this tab loaded (tokens are per-startup)
      if (r.status === 401) { els.err.textContent = 'dashboard restarted — this tab holds a stale token. Reload the page (F5).'; els.err.classList.remove('hidden'); throw new Error('stale-token'); }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function(s){ render(s); els.err.classList.add('hidden'); })
    .catch(function(e){
      if (String(e && e.message) === 'stale-token') return;
      els.err.textContent = 'lost contact with serve.mjs — retrying…';
      els.err.classList.remove('hidden');
    });
}
document.addEventListener('click', function(ev){
  var b = ev.target && ev.target.closest ? ev.target.closest('button[data-act]') : null;
  if (!b) return;
  var act = b.getAttribute('data-act');
  var id = b.getAttribute('data-id');
  var p;
  if (act === 'start') { b.disabled = true; p = post('/api/start', { id: id }); }
  else if (act === 'stop') { b.disabled = true; p = post('/api/stop', { id: id }); }
  else if (act === 'build') {
    b.disabled = true;
    p = post('/api/idea-build', { id: id }).then(function(j){ j.message = 'build started — this takes minutes'; return j; });
  }
  else if (act === 'built') { b.disabled = true; p = post('/api/idea-status', { id: id, status: 'built' }); }
  else if (act === 'remember') {
    var input = document.getElementById('note');
    var text = (input.value || '').trim();
    if (!text) { toast('type something first', false); return; }
    b.disabled = true; // held-Enter key repeat / double-click would duplicate entries
    p = post('/api/remember', { text: text }).then(function(j){ input.value = ''; b.disabled = false; return j; });
  }
  else if (act === 'wish') {
    var winput = document.getElementById('wish');
    var wish = (winput.value || '').trim();
    if (!wish) { toast('describe the wish first', false); return; }
    b.disabled = true; // routing can take ~10s when the local LLM answers
    p = post('/api/do', { wish: wish, dryRun: false }).then(function(j){
      b.disabled = false;
      winput.value = '';
      if (j.action === 'idea-build') j.message = 'routed → ' + ((j.routed && j.routed.tool) || 'drive-app-builder') + ' — idea ' + j.ideaId + ' created, hit build';
      else if (j.action === 'manual') j.message = j.hint || ('routed → ' + ((j.routed && j.routed.tool) || 'unknown'));
      else j.message = j.message || 'nothing matched this wish';
      return j;
    });
  }
  else if (act === 'start-all' || act === 'stop-all') {
    var pair = [els.startAll, els.stopAll];
    var reenable = function(){ pair.forEach(function(x){ x.disabled = false; }); };
    pair.forEach(function(x){ x.disabled = true; });
    p = post(act === 'start-all' ? '/api/start-all' : '/api/stop-all', {}).then(function(j){
      var r = j.results || [];
      var okN = r.filter(function(x){ return x.ok; }).length;
      var rest = r.length - okN;
      j.message = act === 'stop-all'
        ? 'stopped ' + okN + (rest ? ', failed ' + rest : '')
        : 'started ' + okN + ', skipped ' + rest;
      reenable();
      return j;
    }, function(e){ reenable(); throw e; });
  } else return;
  p.then(function(j){ toast(j.message || (j.idea ? 'idea → ' + j.idea.status : 'ok'), true); return refresh(); })
   .catch(function(e){ toast(e.message, false); b.disabled = false; });
});
document.getElementById('note').addEventListener('keydown', function(e){
  if (e.key === 'Enter') { var btn = document.querySelector('button[data-act="remember"]'); if (btn) btn.click(); }
});
document.getElementById('wish').addEventListener('keydown', function(e){
  if (e.key === 'Enter') { var btn = document.querySelector('button[data-act="wish"]'); if (btn) btn.click(); }
});
refresh();
setInterval(function(){ if (!document.hidden) refresh(); }, REFRESH_MS);
})();
</script>
</body>
</html>
`;
