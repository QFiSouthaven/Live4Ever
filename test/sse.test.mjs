/**
 * test/sse.test.mjs — the SSE push channel (sse.mjs + serve.mjs /api/events +
 * the shell's stream client).
 *
 * Two layers, both grounded: the hub is unit-tested against fake responses
 * (frame format, client bookkeeping, the ping seam, the client cap), and the
 * live path is tested against a spawned serve.mjs on a temp store — 401
 * without the token, 405 for non-GET, the SSE headers, the hello frame, a
 * "changed" frame within 2 s of POST /api/remember, and a clean close. Raw
 * http.request throughout: no fetch, no EventSource, no deps.
 *
 * The shell's frame parser is exercised too — extracted from the emitted client
 * source and run against the exact bytes the server writes, so a template
 * escaping slip (\\n vs \n) fails here instead of in a browser.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { addClient, broadcast, removeClient, sseCount, closeAll } from "../sse.mjs";
import { shellClient } from "../ui/shell.mjs";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// ---------------------------------------------------------------- hub (unit)

/** Minimal stand-in for a ServerResponse: records frames, emits close/error. */
class FakeRes extends EventEmitter {
  constructor() {
    super();
    this.chunks = [];
    this.headers = null;
    this.ended = false;
  }
  writeHead(status, headers) { this.status = status; this.headers = headers; }
  write(s) { this.chunks.push(String(s)); return true; }
  end() { this.ended = true; }
  get text() { return this.chunks.join(""); }
}

test("sse hub: hello on connect, changed frames, headers, removal on close", () => {
  closeAll();
  const res = new FakeRes();
  assert.equal(addClient(res), true, "first client is admitted");
  assert.equal(res.status, 200);
  assert.equal(res.headers["Content-Type"], "text/event-stream");
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers["X-Accel-Buffering"], "no");
  assert.equal(sseCount(), 1);
  assert.match(res.text, /^event: hello\ndata: \{.*\}\n\n$/, "hello frame is the first thing on the wire");
  assert.equal(broadcast("remember", { id: "x" }), 1, "broadcast reports how many clients got it");
  assert.match(res.text, /\n\nevent: changed\ndata: \{"what":"remember","at":"[^"]+","payload":\{"id":"x"\}\}\n\n$/);
  assert.equal(broadcast("stop"), 1, "still one client listening");
  assert.match(res.text, /\n\nevent: changed\ndata: \{"what":"stop","at":"[^"]+"\}\n\n$/, "no payload key when payload is undefined");
  res.emit("close");
  assert.equal(sseCount(), 0, "close removes the client");
  assert.equal(broadcast("start"), 0, "broadcast with nobody listening is a no-op");
  closeAll();
});

test("sse hub: a client that cannot be written to is dropped, the rest keep receiving", () => {
  closeAll(); // hermetic: no clients (and no ping timer) left over from the last test
  const good = new FakeRes();
  const good2 = new FakeRes();
  const broken = new FakeRes();
  const ended = new FakeRes();
  broken.write = () => { throw new Error("broken pipe"); };
  ended.writableEnded = true;
  addClient(good); addClient(broken); addClient(ended); addClient(good2);
  // broken/ended are pruned by their own failed hello write, not left to rot
  assert.equal(sseCount(), 2, "unwritable clients are gone immediately");
  assert.equal(broadcast("idea"), 2, "the healthy clients still get it");
  assert.match(good.text, /"what":"idea"/);
  assert.match(good2.text, /"what":"idea"/);
  assert.equal(broken.text, "", "the broken client never got a frame");
  removeClient(good); removeClient(good2);
  assert.equal(sseCount(), 0);
});

test("sse hub: the ping comment frame fires while a client is live and stops after", async () => {
  closeAll();
  process.env.L4E_SSE_PING_MS = "60"; // test seam; the shipped default is 25 s
  try {
    const res = new FakeRes();
    addClient(res);
    await new Promise((r) => setTimeout(r, 220));
    assert.ok((res.text.match(/: ping\n\n/g) || []).length >= 2, `expected pings, got: ${JSON.stringify(res.text)}`);
    res.emit("close");
    removeClient(res);
    const frames = res.chunks.length;
    await new Promise((r) => setTimeout(r, 160));
    assert.equal(res.chunks.length, frames, "no pings once the last client has left");
    assert.equal(sseCount(), 0);
  } finally {
    delete process.env.L4E_SSE_PING_MS;
  }
});

test("sse hub: the client table is capped (503 path in serve)", () => {
  closeAll();
  const many = [];
  for (let i = 0; i < 40; i++) { const r = new FakeRes(); many.push(r); addClient(r); }
  assert.equal(sseCount(), 32, "MAX_CLIENTS");
  assert.equal(broadcast("start"), 32);
  const admitted = many.slice(0, 32);
  closeAll();
  assert.equal(sseCount(), 0);
  for (const r of admitted) assert.equal(r.ended, true, "closeAll ends every live stream");
  assert.equal(many[39].ended, false, "the refused clients were never touched");
});

// ---------------------------------------------------------------- wire format

/** Split a raw SSE body into complete frames (the trailing partial is dropped). */
function parseFrames(text) {
  const parts = text.split("\n\n");
  return parts.slice(0, -1).map((f) => {
    const lines = f.split("\n");
    const ev = lines.find((l) => l.startsWith("event:"));
    const data = lines.filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
    let parsed = null;
    try { parsed = data ? JSON.parse(data) : null; } catch { parsed = null; }
    return { event: ev ? ev.slice(6).trim() : (f.startsWith(":") ? "comment" : "message"), data: parsed };
  });
}

test("shell client: emitted script compiles and carries the stream wiring", () => {
  const js = shellClient({ token: "t".repeat(64) });
  assert.doesNotThrow(() => new Function(js), "emitted client is syntactically valid");
  assert.ok(js.includes("function startStream"), "startStream is in the client");
  assert.ok(js.includes("fetch('/api/events'"), "the stream is a fetch (EventSource cannot send x-belt-token)");
  assert.ok(!js.includes("new EventSource"), "no EventSource — it cannot carry x-belt-token");
  assert.ok(js.includes("getReader()"), "the response body is read as a stream");
  assert.ok(js.includes("REFRESH_MS = 5000") && js.includes("POLL_CONNECTED_MS = 30000"), "5s poll / 30s while connected");
  assert.ok(js.includes("STREAM_MIN_MS = 1000") && js.includes("STREAM_MAX_MS = 30000"), "backoff 1s → 30s");
  assert.ok(!js.includes("${"), "no literal dollar-brace in client source");
});

test("shell client: the shipped parser splits the exact bytes the server writes", () => {
  const js = shellClient({ token: "t" });
  const src = js.slice(js.indexOf("function streamEvent"), js.indexOf("function streamFail"));
  assert.ok(src.includes("function streamFeed") && src.length > 400, "extracted the frame parser");
  const seen = [];
  const feed = new Function("L4E", "document", src + "\nreturn streamFeed;")(
    { refreshNow: () => seen.push("refresh") }, { hidden: false });
  const hello = 'event: hello\ndata: {"at":"now"}\n\n';
  const changed = 'event: changed\ndata: {"what":"remember"}\n\n';
  let rest = feed(hello + changed.slice(0, 20));
  assert.deepEqual(seen, [], "a half frame does not fire; hello is not a change");
  rest = feed(rest + changed.slice(20) + ": ping\n\n");
  assert.deepEqual(seen, ["refresh"], "the completed changed frame fired, the ping did not");
  assert.equal(rest, "", "the buffer drains once frames are complete");
  rest = feed(": ping\n\n");
  assert.equal(rest, "", "a lone comment frame parses and stays silent");
  assert.deepEqual(seen, ["refresh"]);
});

// ---------------------------------------------------------------- live serve

function httpReq(port, { method = "GET", path: p = "/", token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({
      host: "127.0.0.1", port, method, path: p,
      headers: { ...(token ? { "x-belt-token": token } : {}), ...headers },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
      res.on("error", reject);
    });
    r.on("error", reject);
    r.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
  });
}

/** Open GET /api/events with raw http and keep collecting frames. */
function openStream(port, token) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1", port, method: "GET", path: "/api/events",
      headers: { "x-belt-token": token },
    }, (res) => {
      const s = {
        status: res.statusCode, headers: res.headers, raw: "",
        frames: () => parseFrames(s.raw),
        async until(pred, ms = 2000) {
          const t0 = Date.now();
          for (;;) {
            const hit = s.frames().find(pred);
            if (hit) return hit;
            if (Date.now() - t0 > ms) throw new Error(`no matching frame within ${ms}ms — saw ${JSON.stringify(s.raw)}`);
            await new Promise((r) => setTimeout(r, 25));
          }
        },
        close() { req.destroy(); res.destroy(); },
      };
      res.setEncoding("utf8");
      res.on("data", (c) => { s.raw += c; });
      resolve(s);
    });
    req.on("error", reject);
    req.end();
  });
}

test("serve: /api/events is gated, greets, pushes 'changed' after a mutation, closes clean", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-sse-"));
  const storeDir = path.join(dir, "store");
  fs.mkdirSync(storeDir);
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const serve = spawn(process.execPath, [path.join(HUB, "serve.mjs")], {
    env: { ...process.env, PORT: String(port), L4E_STORE_DIR: storeDir }, stdio: "ignore",
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try {
        await new Promise((res, rej) => { const s = net.connect(port, "127.0.0.1", () => { s.end(); res(); }); s.on("error", rej); });
        up = true;
      } catch { await sleep(100); }
    }
    assert.ok(up, "serve did not come up on the reserved port");
    const token = fs.readFileSync(path.join(storeDir, "dashboard.token"), "utf8").trim();
    const json = { "content-type": "application/json" };

    // the S1 gate runs before the SSE route
    const noTok = await httpReq(port, { path: "/api/events" });
    assert.equal(noTok.status, 401, "no token → 401");
    assert.match(noTok.text, /token/);
    const wrongMethod = await httpReq(port, { method: "POST", path: "/api/events", token, headers: json, body: "{}" });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.allow, "GET");

    // connect: raw SSE headers + hello frame
    const s = await openStream(port, token);
    assert.equal(s.status, 200);
    assert.match(s.headers["content-type"], /^text\/event-stream/);
    assert.equal(s.headers["cache-control"], "no-store");
    assert.equal(s.headers["x-accel-buffering"], "no");
    const hello = await s.until((f) => f.event === "hello", 3000);
    assert.ok(hello.data && hello.data.at, "hello frame carries a timestamp");

    // a mutation pushes within 2 s
    const t0 = Date.now();
    const rem = await httpReq(port, { method: "POST", path: "/api/remember", token, headers: json, body: { text: "sse smoke test" } });
    assert.equal(rem.status, 200, `remember failed: ${rem.text}`);
    const changed = await s.until((f) => f.event === "changed" && f.data && f.data.what === "remember");
    assert.ok(Date.now() - t0 < 2000, `changed frame took ${Date.now() - t0}ms`);
    assert.ok(changed.data.at);

    // a read-only route must not push
    const st = await httpReq(port, { path: "/api/state", token });
    assert.equal(st.status, 200);
    await sleep(200);
    assert.equal(s.frames().filter((f) => f.event === "changed").length, 1, "GET /api/state pushed nothing");

    // close cleanly; the server stays healthy and a fresh stream still works
    s.close();
    await sleep(200);
    const s2 = await openStream(port, token);
    await s2.until((f) => f.event === "hello", 3000);
    const idea = await httpReq(port, { method: "POST", path: "/api/idea", token, headers: json, body: { title: "sse idea" } });
    assert.equal(idea.status, 201, `idea failed: ${idea.text}`);
    await s2.until((f) => f.event === "changed" && f.data.what === "idea");
    s2.close();
  } finally {
    serve.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
