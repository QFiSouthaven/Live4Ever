/**
 * test/logic-ui.test.mjs — Logic-layer UI slice (serve.mjs GET /logic +
 * POST /api/logic-wish) test group (fan-out 2026-12-14). Owned by worker W4.
 * Run: node --test test/logic-ui.test.mjs
 * House rules: spawn serve with PORT + L4E_STORE_DIR seams, x-belt-token header.
 *
 * The page is coded against the FROZEN Logic contract
 * (lib/logic/progression.mjs): {ok, wishId, steps[], transcript[], method,
 * message?}. These tests pin that shape as it crosses the HTTP boundary, so a
 * real progression loop (W3) that changes the shape fails here — not in the UI.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// raw HTTP with custom headers — lib.httpRequest hardcodes its own and cannot
// carry x-belt-token / Host overrides (same helper shape as belt.test.mjs)
function rawHttp(method, url, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const h = { ...(headers || {}) };
    if (body != null && !("content-type" in h)) {
      h["content-type"] = "application/json";
      h["content-length"] = String(Buffer.byteLength(typeof body === "string" ? body : JSON.stringify(body)));
    }
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers: h }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; });
      res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { } resolve({ status: res.statusCode, text, json, headers: res.headers }); });
    });
    req.on("error", reject);
    if (body != null) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}

let serve, dir, storeDir, port, base, token;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-logic-ui-"));
  storeDir = path.join(dir, "store");
  fs.mkdirSync(storeDir);
  fs.writeFileSync(path.join(storeDir, "ideas.json"), JSON.stringify({ ideas: [] }));
  // reserve-then-release a port so serve can't collide with a live dashboard
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  port = probe.address().port;
  await new Promise((r) => probe.close(r));
  serve = spawn(process.execPath, [path.join(HUB, "serve.mjs")], {
    env: { ...process.env, PORT: String(port), L4E_STORE_DIR: storeDir }, stdio: "ignore",
  });
  const open = () => new Promise((res) => {
    const q = http.get({ host: "127.0.0.1", port, path: "/favicon.ico" }, (r) => { r.resume(); res(true); });
    q.on("error", () => res(false));
  });
  for (let i = 0; i < 60 && !(await open()); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(await open(), "serve did not come up on the reserved port");
  base = `http://127.0.0.1:${port}`;
  token = fs.readFileSync(path.join(storeDir, "dashboard.token"), "utf8").trim();
  assert.match(token, /^[0-9a-f]{64}$/, "token must be a CSPRNG hex string");
});

after(() => {
  if (serve) serve.kill();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const authed = (headers) => ({ "x-belt-token": token, ...(headers || {}) });
const postWish = (body, headers) => rawHttp("POST", base + "/api/logic-wish", { body, headers: authed(headers) });

test("GET /logic serves the neon-bar page with the dashboard's page headers", async () => {
  const r = await rawHttp("GET", base + "/logic");
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"] || "", /text\/html/);
  assert.equal(r.headers["cache-control"], "no-store", "the page embeds a per-startup token — never cache it");
  assert.equal(r.headers["x-frame-options"], "DENY", "top-level page only — framed it could be clickjacked");
  // CSP: same per-startup nonce as the dashboard; 'unsafe-inline' for scripts
  // would make the header theater (any injected inline script runs)
  const csp = r.headers["content-security-policy"] || "";
  const nonce = (csp.match(/script-src 'nonce-([^']+)'/) || [])[1];
  assert.ok(nonce, `script-src must carry a nonce, got: ${csp}`);
  assert.ok(!csp.includes("script-src 'unsafe-inline'"), "script-src must not allow unsafe-inline");
  assert.ok(r.text.includes(`<script nonce="${nonce}">`), "the inline script tag must carry the same nonce");
  // the page embeds the startup token exactly like the main dashboard (S1)
  assert.ok(r.text.includes(token), "the page must embed the startup token");
  // the flow's markup hooks: search bar, the wish action, the neon bar, the guide
  assert.match(r.text, /id="wish"/, "search bar input");
  assert.match(r.text, /data-act="wish"/, "wish button");
  assert.match(r.text, /id="bar"/, "the neon bar element");
  assert.match(r.text, /id="guide"/, "the step-guide container");
  assert.match(r.text, /invalidated by replan/, "stale steps must render the replan note");
  // zero dependencies: no external assets to load (CSP default-src 'none' would block them anyway)
  assert.ok(!/<(?:script|link|img)[^>]+(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(r.text),
    "the page must not reference external assets");
});

test("GET /logic is navigable without a token but keeps the Host gate", async () => {
  // a browser navigates to the page, so it is not token-gated (the token gate
  // covers /api/*); the Host allowlist still runs before routing
  const ok = await rawHttp("GET", base + "/logic");
  assert.equal(ok.status, 200, "no token needed to load the page");
  const evil = await rawHttp("GET", base + "/logic", { headers: { Host: `evil.example:${port}` } });
  assert.equal(evil.status, 403, "foreign Host must be 403 (rebinding guard)");
  // the dashboard still works and links to the new page
  const home = await rawHttp("GET", base + "/");
  assert.equal(home.status, 200);
  assert.ok(home.text.includes('href="/logic"'), "the dashboard links to /logic");
});

test("POST /api/logic-wish is behind the S1 token gate", async () => {
  let r = await rawHttp("POST", base + "/api/logic-wish", { body: { wish: "run 4 miles" } });
  assert.equal(r.status, 401, "POST without token must be 401");
  r = await rawHttp("POST", base + "/api/logic-wish", { body: { wish: "run 4 miles" }, headers: { "x-belt-token": "deadbeef" } });
  assert.equal(r.status, 401, "wrong token must be 401");
  r = await rawHttp("POST", base + "/api/logic-wish", { body: { wish: "run 4 miles" }, headers: { "x-belt-token": token, Origin: "http://evil.example" } });
  assert.equal(r.status, 403, "foreign Origin must be 403");
});

test("POST /api/logic-wish returns the frozen progression contract", async () => {
  const r = await postWish({ wish: "run 4 miles, no stopping" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.ok, true, r.text);
  assert.equal(typeof r.json.wishId, "string");
  assert.ok(r.json.wishId.length > 0, "wishId must be a non-empty string");
  assert.equal(typeof r.json.method, "string");
  assert.ok(Array.isArray(r.json.transcript), "transcript must be an array");
  assert.ok(Array.isArray(r.json.steps), "steps must be an array");
  assert.ok(r.json.steps.length >= 1, "the stub contract returns one step (the page's mock path)");
  for (const s of r.json.steps) {
    assert.equal(typeof s.id, "string", "step.id");
    assert.equal(typeof s.title, "string", "step.title");
    assert.ok(s.title.length > 0, "step.title must not be blank");
    assert.ok(["human", "machine"].includes(s.kind), `step.kind must be human|machine, got ${JSON.stringify(s.kind)}`);
    assert.ok(["pending", "done", null].includes(s.status), `step.status must be pending|done|null, got ${JSON.stringify(s.status)}`);
  }
});

test("POST /api/logic-wish validates its body", async () => {
  let r = await postWish({});
  assert.equal(r.status, 400, r.text);
  assert.match(r.text, /missing wish/);
  for (const bad of [{ wish: "" }, { wish: "   " }, { wish: 42 }, { wish: { a: 1 } }, { wish: null }, {}]) {
    r = await postWish(bad);
    assert.equal(r.status, 400, `${JSON.stringify(bad)} must be 400: ${r.text}`);
  }
  // CSRF guard: a hostile page's form-POST cannot set application/json
  r = await rawHttp("POST", base + "/api/logic-wish", { body: '{"wish":"x"}', headers: authed({ "content-type": "text/plain" }) });
  assert.equal(r.status, 415, "POST without application/json must be rejected");
  r = await rawHttp("POST", base + "/api/logic-wish", { headers: authed() });
  assert.equal(r.status, 415, "POST with no body/content-type must be rejected");
  r = await rawHttp("POST", base + "/api/logic-wish", { body: "not json", headers: authed({ "content-type": "application/json" }) });
  assert.equal(r.status, 400, "invalid JSON must be 400");
  // route/method ordering matches the other POST routes
  r = await rawHttp("GET", base + "/api/logic-wish", { headers: authed() });
  assert.equal(r.status, 405, "known POST route on GET is 405");
  r = await rawHttp("GET", base + "/api/logic-typo", { headers: authed() });
  assert.equal(r.status, 404, "unknown route is 404 even on GET");
});

test("POST /api/logic-wish is single-flight (one wish at a time)", async () => {
  // The stub contract resolves synchronously, so the guard window is a single
  // microtask and a burst usually lands as all-200 (HTTP pipelining does not
  // overlap it either — Node dispatches the next pipelined request only after
  // the first response). Test what the guard actually guarantees instead of a
  // race: every concurrent wish is either served or refused with the
  // single-flight message, at least one is served, and the guard always
  // releases (a throwing/finished progression must not wedge it).
  const burst = await Promise.all(Array.from({ length: 6 }, () => postWish({ wish: "concurrent wish" })));
  for (const r of burst) {
    assert.ok(r.status === 200 || r.status === 409, `unexpected status ${r.status}: ${r.text}`);
    if (r.status === 409) assert.match(r.text, /one wish at a time/, "409 must name the single-flight rule");
    else assert.equal(r.json.ok, true, r.text);
  }
  assert.ok(burst.some((r) => r.status === 200), "at least one concurrent wish must get through");
  const after = await postWish({ wish: "after the burst" });
  assert.equal(after.status, 200, `the guard must release after the burst: ${after.text}`);
});
