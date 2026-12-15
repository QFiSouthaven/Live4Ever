#!/usr/bin/env node
/**
 * serve.mjs — Live4Ever tool belt dashboard (thin layer over lib.mjs).
 *
 *   node serve.mjs        →  http://127.0.0.1:4810   (env PORT overrides)
 * GET  /  |  /logic       self-contained HTML pages (inline CSS/JS, no CDNs), assembled by ui/ at
 *                         startup — / is the tabbed dashboard, /logic the neon-bar Logic-layer face
 * GET  /api/state         everything the page shows, as JSON
 * GET  /api/events        SSE push channel (token-gated, raw event stream — not the JSON envelope)
 * POST /api/start         {id}
 * POST /api/stop          {id}
 * POST /api/start-all     — start every tool that has a run cmd
 * POST /api/stop-all      — stop everything the belt tracks
 * POST /api/idea          {title, complexity?, mvp?, eta?}
 * POST /api/idea-status   {id, status}
 * POST /api/idea-build    {id, dryRun?, verify?}  fire-and-forget hand-off to drive-app-builder (verify defaults true)
 * POST /api/do            {wish, dryRun?}  wish → route → idea (drive-app-builder picks create an idea; dryRun routes only)
 * POST /api/logic-wish    {wish}  wish → step-guide progression (Logic layer; single-flight, see LOGIC_PAGE)
 * POST /api/remember      {text}
 * GET  /api/backends      registry listing (remote keys redacted)
 * POST /api/backends-approve|backends-disable|backends-remove  {id}
 * POST /api/backends-scan {approve?}  LAN auto-config sweep (single-flight)
 * POST /connect/backend   halogen registration — pre-gate, x-belt-register key (see docs)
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
  startTool, stopTool, startAll, stopAll, doctorAll, addIdea, setIdeaStatus, remember, buildIdea, doWish, nowIso, findTool, runWishProgression,
  runtime, pidAlive, STORE,
  IDEA_STATUSES, isIdeaStatus, isIdeaComplexity, asBool, notFalse, nonEmptyStr, asText,
  loadBackends, redactBackend, registerBackend, approveBackend, disableBackend, removeBackend, checkRegistrationKey, scanNetwork,
} from "./lib.mjs";
import { buildPage } from "./ui/page.mjs";
import { buildLogicPage } from "./ui/logic-page.mjs";
import { addClient, broadcast } from "./sse.mjs";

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
    const manifests = new Map(loadTools().map((t) => [t.id, t]));
    for (const t of tools) {
      const d = detail.get(t.id);
      const m = manifests.get(t.id) || {};
      t.running = d ? d.running : t.status === "running";
      t.detail = d ? d.detail : null;
      t.canRun = Boolean(m.run && (m.run.argv || m.run.cmd));
      // hints-layer slice (UI-CONTRACT §4): what a tool does + operator gotchas,
      // straight from the manifest. health stays a string URL (foundry-player's
      // object form carries .url); nothing else from the manifest crosses.
      t.capabilities = Array.isArray(m.capabilities) ? m.capabilities : [];
      t.notes = typeof m.notes === "string" ? m.notes : "";
      t.tags = Array.isArray(m.tags) ? m.tags : [];
      t.health = typeof m.health === "string" ? m.health
        : (m.health && typeof m.health.url === "string" ? m.health.url : null);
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
      registry: loadBackends().backends.map(redactBackend),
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

// One envelope for every endpoint: success {ok:true,...}, failure
// {ok:false,message}. Status codes: 400 validation, 404 unknown route/id,
// 405 wrong method (with Allow header), 409 single-flight, 415 wrong
// content-type, 413 oversized body, 500 unexpected (generic message —
// internals stay in the console). Handlers stay short: validate with needStr
// (throws httpError, mapped by the server-level catch), do the work, return
// ok(...). raw() is the escape hatch for routes whose body IS the resource
// (/api/state, the doWish result, the progression contract) — no envelope.
const ok = (body = {}) => ({ status: 200, body: { ok: true, ...body } });
const raw = (status, body, headers) => ({ status, body, ...(headers ? { headers } : {}) });
const err = (status, message, headers) => raw(status, { ok: false, message }, headers);
const bad = (message) => err(400, message);
const notFound = (message) => err(404, message);
const conflict = (message) => err(409, message);
const httpError = (status, message) => Object.assign(new Error(message), { status });
const needStr = (v, name) => {
  const s = nonEmptyStr(v);
  if (!s) throw httpError(400, `missing ${name}`);
  return s;
};
// Phase 3 single-flight guards — one wish at a time each; separate keys
// because they are different work that must not block each other (two
// progressions would interleave writes to one step graph). The .finally clear
// means a throwing handler can't wedge the guard. Process-local — CLI/MCP
// bypass them (documented residual). "scan" = the LAN sweep (a few seconds of
// probes — one at a time).
const flights = new Set();
function flight(key, busyMessage, fn) {
  if (flights.has(key)) return Promise.resolve(conflict(busyMessage));
  flights.add(key);
  return Promise.resolve().then(fn).finally(() => flights.delete(key));
}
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

// The whole API surface in one table: method + run(body, {pathname}) + an
// optional `push` tag. A route with a push tag broadcasts `event: changed`
// (that tag) to every live SSE client AFTER its own response bytes are handed
// off — see the request handler — so a page reacting to the push can never
// refresh state before its own POST has landed. A Map, not an object —
// "/api/constructor" must not resolve to Object.prototype.
const API = new Map([
  ["/api/state", { method: "GET", run: async () => raw(200, await buildState()) }],
  ["/api/backends", { method: "GET", run: () => ok({ backends: loadBackends().backends.map(redactBackend) }) }],
  ["/api/start", { method: "POST", push: "start", run: async (b) => {
    const id = needStr(b.id, "id");
    const r = await startTool(id);
    log(`POST /api/start ${id} -> ${r.message}`);
    return raw(r.ok ? 200 : 400, r);
  } }],
  ["/api/stop", { method: "POST", push: "stop", run: async (b) => {
    const id = needStr(b.id, "id");
    const r = await stopTool(id);
    log(`POST /api/stop ${id} -> ${r.message}`);
    return raw(r.ok ? 200 : 400, r);
  } }],
  ["/api/start-all", { method: "POST", push: "start-all", run: async () => {
    const results = await startAll();
    log(`POST /api/start-all -> ${results.length} result(s)`);
    return ok({ results });
  } }],
  ["/api/stop-all", { method: "POST", push: "stop-all", run: async () => {
    const results = await stopAll();
    log(`POST /api/stop-all -> ${results.length} result(s)`);
    return ok({ results });
  } }],
  ["/api/idea", { method: "POST", push: "idea", run: (b) => {
    const title = needStr(b.title, "title");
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
    return raw(201, { ok: true, idea });
  } }],
  ["/api/idea-status", { method: "POST", push: "idea-status", run: (b) => {
    const id = nonEmptyStr(b.id), status = nonEmptyStr(b.status);
    if (!id || !status) return bad("missing id or status");
    if (!isIdeaStatus(status)) return bad(`status must be one of: ${IDEA_STATUSES.join(", ")}`);
    const idea = setIdeaStatus(id, status);
    if (!idea) return notFound(`no idea with id "${id}"`);
    log(`POST /api/idea-status ${id} -> ${idea.status}`);
    return ok({ idea });
  } }],
  ["/api/idea-build", { method: "POST", push: "idea-build", run: (b) => {
    const id = needStr(b.id, "id");
    const idea = loadIdeas().ideas.find((x) => x.id === id);
    if (!idea) return notFound(`no idea with id "${id}"`); // 404, consistent with idea-status/backends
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
    if (live) return conflict(`build already in flight (${bp.phase}) — watch: belt idea show ${id}`);
    // buildIdea fails synchronously when the builder isn't registered — don't
    // answer started:true and toast "build started" for a build that never runs
    // mirror buildIdea: linkedActions ideas never touch the builder, and
    // dryRun only reports — a missing builder must not 400 either case
    const hasActions = Array.isArray(idea.linkedActions) && idea.linkedActions.some((a) => a?.tool);
    if (!dryRun && !hasActions && !findTool("drive-app-builder")?.run?.port)
      return bad("drive-app-builder is not registered with a port — nothing was started");
    // Fire-and-forget: a real build takes minutes (builder auto-start + long
    // POST + optional verify job). The page learns the outcome via the 5s
    // /api/state refresh.
    // The terminal phase lands here (buildIdea owns the intermediate phase
    // writes in lib/ideas, which this file doesn't touch) — push it so the page
    // learns "built"/"failed" without waiting for a poll.
    Promise.resolve(buildIdea(id, { dryRun, verify }))
      .then((r) => { log(`build ${id}${dryRun ? " (dry-run)" : ""} -> ${r.ok ? "ok" : "FAILED: " + r.message}`); broadcast("idea-build", { id }); })
      .catch((e) => { log(`build ${id} threw: ${e.message || e}`); broadcast("idea-build", { id }); });
    log(`POST /api/idea-build ${id}${dryRun ? " (dry-run)" : ""} -> started`);
    return ok({ started: true, ...(dryRun ? { dryRun: true } : {}) });
  } }],
  ["/api/do", { method: "POST", run: (b) => {
    const wish = needStr(b.wish, "wish");
    const dryRun = asBool(b.dryRun); // same string form as /api/idea-build
    // Routing takes ~10s when the local LLM answers (routeWish falls back to
    // lexical scoring when it doesn't); the page disables its button while
    // waiting. autoBuild stays false — the page builds via /api/idea-build.
    return flight("do", "a /api/do is already running — one wish at a time", async () => {
      const r = await doWish(wish, { useLlm: true, autoBuild: false, dryRun });
      log(`POST /api/do "${wish.slice(0, 80)}"${dryRun ? " (dry-run)" : ""} -> ${r.action} via ${r.routed.tool || "none"}`);
      return raw(200, r); // doWish result passes through verbatim
    });
  } }],
  ["/api/backends-scan", { method: "POST", push: "backends-scan", run: (b) => flight("scan", "a scan is already running", async () => {
    const approve = asBool(b.approve);
    const r = await scanNetwork({ approve });
    if (!r.ok) return bad(r.message);
    log(`POST /api/backends-scan -> scanned ${r.scanned}, found ${r.results.length}${approve ? " (auto-approve private)" : ""}`);
    return ok({ scanned: r.scanned, found: r.results.length, results: r.results, message: `scanned ${r.scanned} endpoints, found ${r.results.length}` });
  }) }],
  ["/api/backends-approve", { method: "POST", push: "backends-approve", run: (b, { pathname }) => backendMutation(pathname, b) }],
  ["/api/backends-disable", { method: "POST", push: "backends-disable", run: (b, { pathname }) => backendMutation(pathname, b) }],
  ["/api/backends-remove", { method: "POST", push: "backends-remove", run: (b, { pathname }) => backendMutation(pathname, b) }],
  ["/api/remember", { method: "POST", push: "remember", run: (b) => {
    const text = needStr(b.text, "text");
    const r = remember(text, "dashboard", { actor: "dashboard" });
    log(`POST /api/remember -> ${text.slice(0, 80)}`);
    return ok(r);
  } }],
  ["/api/logic-wish", { method: "POST", push: "logic-wish", run: (b) => {
    const wish = needStr(b.wish, "wish");
    // Same single-flight shape as /api/do: one progression at a time (the loop
    // is LLM-heavy and its passes write one shared step graph).
    return flight("logic-wish", "a /api/logic-wish is already running — one wish at a time", async () => {
      // FROZEN CONTRACT (lib/logic/progression.mjs): {ok, wishId, steps[],
      // transcript[], method, message?}. Passed through verbatim.
      const r = await runWishProgression(wish, { useLlm: true });
      log(`POST /api/logic-wish "${wish.slice(0, 80)}" -> ${r && r.ok ? "ok" : "FAILED"} ${r && r.wishId || "?"} method=${r && r.method || "?"} steps=${r && Array.isArray(r.steps) ? r.steps.length : 0}`);
      return raw(200, r);
    });
  } }],
]);

function backendMutation(pathname, b) {
  const id = needStr(b.id, "id");
  const fn = pathname.endsWith("approve") ? approveBackend : pathname.endsWith("disable") ? disableBackend : removeBackend;
  const r = fn(id);
  if (!r) return notFound(`no backend with id "${id}"`);
  log(`POST ${pathname} ${id} -> ok`);
  return ok({ backend: r });
}

// route first, then method: GET /api/typo is a 404, not a misleading 405
async function handleApi(method, pathname, req) {
  const route = API.get(pathname);
  if (!route) return notFound("unknown endpoint");
  if (method !== route.method) return err(405, "method not allowed", { Allow: route.method });
  let b = {};
  if (route.method === "POST") {
    // CSRF: loopback alone does NOT protect — a hostile page can form-POST with
    // a "simple" Content-Type (text/plain…) and no preflight, driving start/stop/
    // build/remember cross-origin. Requiring application/json forces a CORS
    // preflight that a foreign origin cannot forge; the dashboard's own fetch
    // already sends this header.
    if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
      req.resume(); // don't leave an unread body stalling the socket
      return err(415, "POSTs must use Content-Type: application/json");
    }
    b = await readJsonBody(req);
  }
  const r = await route.run(b, { pathname, req });
  // Carry the route's SSE tag out to the request handler, which broadcasts once
  // the response bytes have been handed off (never before — see the /api/ block).
  return route.push ? { ...r, push: route.push } : r;
}

// ---------------------------------------------------------------- HTTP

// HTML pages share one header set: no-store (the token/nonce are per-startup),
// DENY framing (a top-level page only — framed it could be clickjacked) and the
// nonce CSP. Both pages' inline <script> tags carry CSP_NONCE.
const HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": CSP,
};

const sendJson = (res, status, obj, extra) => {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...(extra || {}),
  });
  res.end(body);
};

const server = http.createServer(async (req, res) => {
  let pathname = "/";
  try { pathname = new URL(req.url, "http://127.0.0.1").pathname; } catch { /* keep "/" */ }
  try {
    // Halogen connection point: remote LLM servers register here, so this route
    // lives BEFORE the S1 gate (remote callers arrive with their own Host and
    // can't hold the per-startup dashboard token). Its own auth: the shared
    // registration key (x-belt-register, timing-safe) + application-json (a
    // foreign page's form-POST can't set that content-type without a CORS
    // preflight this server never answers). Registration only yields state
    // "pending" — the operator approves before the backend ever sees a prompt.
    if (pathname === "/connect/backend") {
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, message: "use POST /connect/backend" }, { Allow: "POST" });
      const cOrigin = req.headers.origin ? String(req.headers.origin).toLowerCase() : "";
      if (cOrigin && !ALLOWED_ORIGINS.has(cOrigin)) return sendJson(res, 403, { ok: false, message: "Origin not allowed" });
      if (!checkRegistrationKey(req.headers["x-belt-register"]))
        return sendJson(res, 401, { ok: false, message: "missing or wrong x-belt-register key (operator issues it: belt backends key)" });
      if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json"))
        return sendJson(res, 415, { ok: false, message: "registrations must use Content-Type: application/json" });
      const cb = await readJsonBody(req);
      const r = await registerBackend({ name: cb.name, baseUrl: cb.baseUrl, key: cb.key });
      log(`POST /connect/backend ${String(cb.name || "?").slice(0, 60)} ${String(cb.baseUrl || "?").slice(0, 100)} -> ${r.ok ? r.backend.id + " pending" : "REFUSED: " + r.message}`);
      return sendJson(res, r.ok ? 201 : 400, r);
    }
    // S1 gate order: Host (kills DNS rebinding) → Origin (browsers send it on
    // POST and CORS'd requests) → token on every /api/* → content-type (in
    // handleApi). 401 tells a stale tab to reload; it gets a fresh token there.
    const host = String(req.headers.host || "").toLowerCase();
    if (!ALLOWED_HOSTS.has(host)) return sendJson(res, 403, { ok: false, message: "Host not allowed" });
    const origin = req.headers.origin ? String(req.headers.origin).toLowerCase() : "";
    if (origin && !ALLOWED_ORIGINS.has(origin)) return sendJson(res, 403, { ok: false, message: "Origin not allowed" });
    if (pathname.startsWith("/api/") && req.headers["x-belt-token"] !== TOKEN)
      return sendJson(res, 401, { ok: false, message: "missing or stale dashboard token — reload the page" });
    // the two pages are not token-gated (a browser navigates to them); the
    // inline scripts embed the token themselves and every /api/* call re-checks
    if (req.method === "GET" && (pathname === "/" || pathname === "/logic")) {
      res.writeHead(200, HTML_HEADERS);
      return res.end(pathname === "/logic" ? LOGIC_PAGE : PAGE);
    }
    if (pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
    // SSE push channel: gated like every other /api/* path (the token check ran
    // above), but NOT part of the API Map — the response is a raw event stream,
    // not the JSON envelope. Client table, frames and the 25 s ping live in
    // sse.mjs; the page treats the stream as an optimization, never a dependency.
    if (pathname === "/api/events") {
      if (req.method !== "GET") return sendJson(res, 405, { ok: false, message: "use GET /api/events" }, { Allow: "GET" });
      if (!addClient(res)) return sendJson(res, 503, { ok: false, message: "too many dashboard streams are already open" });
      return;
    }
    if (pathname.startsWith("/api/")) {
      const r = await handleApi(req.method, pathname, req);
      sendJson(res, r.status, r.body, r.headers);
      // Push AFTER the response is on its way: a dashboard reacting to
      // "changed" can then never fetch fresh state before its own POST landed.
      if (r.push) broadcast(r.push);
      return;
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

// ---------------------------------------------------------------- pages
/*
 * Both HTML pages are built at startup by the ui/ modules (Phase-0 extraction):
 * ui/page.mjs assembles the tabbed dashboard (frozen shell + tab descriptors,
 * contract in docs/UI-CONTRACT.md), ui/logic-page.mjs holds the standalone
 * /logic page (neon-bar Logic layer; its pinned hooks live in
 * test/logic-ui.test.mjs). serve.mjs keeps the gate, the API, and the
 * per-startup token/nonce — the page builders receive those two values only.
 */
const PAGE = buildPage({ token: TOKEN, nonce: CSP_NONCE });
const LOGIC_PAGE = buildLogicPage({ token: TOKEN, nonce: CSP_NONCE });
