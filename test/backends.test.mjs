/**
 * test/backends.test.mjs — external LLM backend registry (lib/backends.mjs,
 * the halogen connection point). Hermetic: L4E_STORE_DIR seam child pattern
 * (same as orchestrate/belt tests) + fake OpenAI-shaped node:http servers —
 * no real remote server is ever contacted, and LLM seams point at dead ports.
 * Run: node --test test/backends.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIB = JSON.stringify(pathToFileURL(path.join(HUB, "lib.mjs")).href);

// Child-side prelude: lib + fs/path/http pre-imported; runInStore-style bodies
// must print exactly one JSON line as their last stdout line.
const PRELUDE = `
const lib = await import(${LIB});
const fs = await import("node:fs");
const path = await import("node:path");
const http = await import("node:http");
// fake halogen server: OpenAI-shaped /v1/models + /v1/chat/completions
const fake = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "fake-m" }, { id: "other-m" }] }));
  if (req.url === "/v1/chat/completions") {
    let b = ""; req.on("data", (c) => b += c); req.on("end", () => {
      const j = JSON.parse(b || "{}");
      if (j.model === "boom") return res.end(JSON.stringify({ choices: [{ message: { content: "" } }] }));
      res.end(JSON.stringify({ choices: [{ message: { content: "hello from fake (" + j.model + ")" } }] }));
    });
    return;
  }
  res.statusCode = 404; res.end("{}");
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
const FAKE = "http://127.0.0.1:" + fake.address().port;
`;
const OUTRO = "fake.close();";

function libRun(label, body, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `l4e-be-${label}-`));
  try {
    const r = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", PRELUDE + body + "\n" + OUTRO],
      {
        encoding: "utf8",
        env: {
          ...process.env, L4E_STORE_DIR: dir, L4E_P0_MEMORY: path.join(dir, "p0-absent.json"),
          L4E_LMSTUDIO_BASE: "http://127.0.0.1:1", L4E_OLLAMA_BASE: "http://127.0.0.1:1", // dead: ladder must not touch real backends
          NODE_TEST_CONTEXT: "1", ...extraEnv,
        },
        timeout: 60000,
      });
    assert.equal(r.status, 0, `child crashed: ${r.stderr}`);
    return JSON.parse(r.stdout.trim().split("\n").pop());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("registration key: auto-generated, stable, timing-safe check", () => {
  const out = libRun("key", `
    const k1 = lib.registrationKey();
    const k2 = lib.registrationKey();
    console.log(JSON.stringify({
      hex: /^[a-f0-9]{48}$/.test(k1), stable: k1 === k2,
      good: lib.checkRegistrationKey(k1), bad: lib.checkRegistrationKey("0".repeat(48)),
      empty: lib.checkRegistrationKey(""), nul: lib.checkRegistrationKey(null),
    }));
  `);
  assert.deepEqual(out, { hex: true, stable: true, good: true, bad: false, empty: false, nul: false });
});

test("validateBackendUrl rejects non-http, credentials, query, metadata IPs", () => {
  const out = libRun("url", `
    const cases = ["file:///etc/passwd", "http://user:pw@x.example", "https://x.example/v1?k=1",
      "http://169.254.169.254/latest", "not a url", "", "ftp://x.example", "http://fe80::1/"];
    console.log(JSON.stringify(cases.map((c) => lib.validateBackendUrl(c).ok)));
  `);
  assert.deepEqual(out, [false, false, false, false, false, false, false, false]);
  const ok = libRun("url2", `
    console.log(JSON.stringify([
      lib.validateBackendUrl("http://127.0.0.1:1234").url,
      lib.validateBackendUrl("https://halogen.example.com/llm/").url,
    ]));
  `);
  assert.deepEqual(ok, ["http://127.0.0.1:1234", "https://halogen.example.com/llm"]);
});

test("register: probe-gated, lands pending, dedupes baseUrl, redacts key", () => {
  const out = libRun("reg", `
    const good = await lib.registerBackend({ name: "halo", baseUrl: FAKE, key: "secret-remote-key" });
    const dup = await lib.registerBackend({ name: "halo2", baseUrl: FAKE + "/" });
    const dead = await lib.registerBackend({ name: "dead", baseUrl: "http://127.0.0.1:1" });
    const noName = await lib.registerBackend({ baseUrl: FAKE });
    const listed = lib.loadBackends().backends.map(lib.redactBackend);
    console.log(JSON.stringify({
      goodOk: good.ok, state: good.backend.state, models: good.backend.models,
      noKeyInReturn: !("key" in good.backend), id: good.backend.id.startsWith("halogen-"),
      dupOk: dup.ok, deadOk: dead.ok, deadMsg: /probe failed/.test(dead.message),
      noNameOk: noName.ok, listedCount: listed.length, noKeyInList: listed.every((b) => !("key" in b)),
    }));
  `);
  assert.deepEqual(out, {
    goodOk: true, state: "pending", models: ["fake-m", "other-m"], noKeyInReturn: true, id: true,
    dupOk: false, deadOk: false, deadMsg: true, noNameOk: false, listedCount: 1, noKeyInList: true,
  });
});

test("ladder: pending is ignored, approved answers, model guard + disable skip", () => {
  const out = libRun("ladder", `
    const reg = await lib.registerBackend({ name: "halo", baseUrl: FAKE });
    const id = reg.backend.id;
    const pending = await lib.llmChat("hi", {}); // LM Studio + Ollama are dead ports
    lib.approveBackend(id);
    const approved = await lib.llmChat("hi", {});
    const guarded = await lib.llmChat("hi", { model: "not-probed" }); // model guard: skip
    lib.disableBackend(id);
    const disabled = await lib.llmChat("hi", {});
    console.log(JSON.stringify({
      pendingOk: pending.ok, approvedOk: approved.ok, approvedBackend: approved.backend === id,
      approvedText: approved.text, guardedOk: guarded.ok, disabledOk: disabled.ok,
    }));
  `);
  assert.equal(out.pendingOk, false);
  assert.equal(out.approvedOk, true);
  assert.equal(out.approvedBackend, true);
  assert.match(out.approvedText, /hello from fake \(fake-m\)/);
  assert.equal(out.guardedOk, false);
  assert.equal(out.disabledOk, false);
});

test("approve/disable/remove mutate state; probe refreshes model list", () => {
  const out = libRun("mut", `
    const reg = await lib.registerBackend({ name: "halo", baseUrl: FAKE });
    const id = reg.backend.id;
    const a = lib.approveBackend(id);
    const d = lib.disableBackend("nope");
    const p = await lib.probeBackendById(id);
    const r = lib.removeBackend(id);
    console.log(JSON.stringify({
      aState: a.state, aNoKey: !("key" in a), dNull: d === null, pOk: p.ok, pModels: p.models,
      rId: r.id, empty: lib.loadBackends().backends.length === 0,
    }));
  `);
  assert.deepEqual(out, { aState: "approved", aNoKey: true, dNull: true, pOk: true, pModels: ["fake-m", "other-m"], rId: out.rId, empty: true });
  assert.match(out.rId, /^halogen-/);
});

test("isPrivateHost: RFC1918 + loopback + Tailscale CGNAT only", () => {
  const out = libRun("priv", `
    const t = ["127.0.0.1","10.1.2.3","192.168.4.9","172.16.0.1","172.31.255.1","100.64.0.7","100.127.9.9","localhost"];
    const f = ["8.8.8.8","172.15.0.1","172.32.0.1","100.63.0.1","100.128.0.1","169.254.1.1","halogen.lan",""];
    console.log(JSON.stringify({ t: t.every(lib.isPrivateHost), f: f.every((x) => !lib.isPrivateHost(x)) }));
  `);
  assert.deepEqual(out, { t: true, f: true });
});

test("scan: finds fake server on loopback, pending by default, approved with approve:true", () => {
  const plain = libRun("scan1", `
    const r = await lib.scanNetwork({ subnets: ["127.0.0.1"], ports: [fake.address().port] });
    console.log(JSON.stringify({
      ok: r.ok, scanned: r.scanned, n: r.results.length,
      state: r.results[0].state, source: r.results[0].source, url: r.results[0].baseUrl,
      stored: lib.loadBackends().backends[0].state,
    }));
  `);
  assert.equal(plain.ok, true);
  assert.equal(plain.scanned, 1);
  assert.equal(plain.n, 1);
  assert.equal(plain.state, "pending");
  assert.equal(plain.source, "scan");
  assert.equal(plain.stored, "pending");
  const auto = libRun("scan2", `
    const r = await lib.scanNetwork({ subnets: ["127.0.0.1"], ports: [fake.address().port], approve: true });
    console.log(JSON.stringify({ state: r.results[0].state, hasApprovedAt: !!r.results[0].approvedAt }));
  `);
  assert.deepEqual(auto, { state: "approved", hasApprovedAt: true });
});

test("scan refuses public targets and oversized sweeps", () => {
  const out = libRun("scan3", `
    const pub = await lib.scanNetwork({ subnets: ["8.8.8.0/24"] });
    const pubIp = await lib.scanNetwork({ subnets: ["1.2.3.4"] });
    const big = lib.expandTargets(["10.0.0.0/24", "10.0.1.0/24", "10.0.2.0/24", "10.0.3.0/24", "10.0.4.0/24"]);
    const one = lib.expandTargets(["10.5.5.7"]);
    console.log(JSON.stringify({
      pubOk: pub.ok, pubMsg: /private/.test(pub.message),
      pubIpOk: pubIp.ok, bigErr: /too large/.test(big.error || ""), oneHosts: one.hosts,
    }));
  `);
  assert.deepEqual(out, { pubOk: false, pubMsg: true, pubIpOk: false, bigErr: true, oneHosts: ["10.5.5.7"] });
});

// ---- serve.mjs connection point (child serve + in-parent fake halogen) ----

function fakeHalogen() {
  const srv = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "srv-m" }] }));
    res.statusCode = 404; res.end("{}");
  });
  return srv;
}

test("serve: /connect/backend key gate, pending registration, token-gated list", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-be-serve-"));
  const fake = fakeHalogen();
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const port = 4800 + Math.floor(Math.random() * 150);
  const child = spawn(process.execPath, [path.join(HUB, "serve.mjs")], {
    env: { ...process.env, PORT: String(port), L4E_STORE_DIR: dir, L4E_P0_MEMORY: path.join(dir, "p0-absent.json"), NODE_TEST_CONTEXT: "1" },
    stdio: "ignore",
  });
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try { await fetch(`http://127.0.0.1:${port}/favicon.ico`); up = true; } catch { /* not yet */ }
    }
    assert.ok(up, "serve child never came up");
    const url = `http://127.0.0.1:${port}`;
    const post = (p, body, headers = {}) => fetch(url + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

    // wrong key → 401 (this call also generates the reg key file)
    let r = await post("/connect/backend", { name: "x", baseUrl: `http://127.0.0.1:${fake.address().port}` }, { "x-belt-register": "wrong" });
    assert.equal(r.status, 401);
    // no key at all → 401
    r = await post("/connect/backend", { name: "x", baseUrl: `http://127.0.0.1:${fake.address().port}` });
    assert.equal(r.status, 401);
    // GET on the connection point → 405
    r = await fetch(url + "/connect/backend");
    assert.equal(r.status, 405);

    const key = fs.readFileSync(path.join(dir, "backend-reg.key"), "utf8").trim();
    // right key → 201 pending, key redacted in response
    r = await post("/connect/backend", { name: "halo", baseUrl: `http://127.0.0.1:${fake.address().port}` }, { "x-belt-register": key });
    assert.equal(r.status, 201);
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.backend.state, "pending");
    assert.ok(!("key" in j.backend));
    // form-POST (no application/json) → 415 even with the key
    r = await fetch(url + "/connect/backend", { method: "POST", headers: { "content-type": "text/plain", "x-belt-register": key }, body: "{}" });
    assert.equal(r.status, 415);
    // /api/backends is dashboard-token-gated like every /api/*
    r = await fetch(url + "/api/backends");
    assert.equal(r.status, 401);
    const token = fs.readFileSync(path.join(dir, "dashboard.token"), "utf8").trim();
    r = await fetch(url + "/api/backends", { headers: { "x-belt-token": token } });
    const list = await r.json();
    assert.equal(r.status, 200);
    assert.equal(list.backends.length, 1);
    assert.equal(list.backends[0].state, "pending");
    // operator approve via token-gated API, then remove
    r = await post("/api/backends-approve", { id: j.backend.id }, { "x-belt-token": token });
    assert.equal((await r.json()).backend.state, "approved");
    r = await post("/api/backends-remove", { id: j.backend.id }, { "x-belt-token": token });
    assert.equal(r.status, 200);
    r = await post("/api/backends-approve", { id: "ghost" }, { "x-belt-token": token });
    assert.equal(r.status, 404);
  } finally {
    child.kill();
    fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt backends CLI: list/key/approve/remove round-trip", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-be-cli-"));
  const env = { ...process.env, L4E_STORE_DIR: dir, L4E_P0_MEMORY: path.join(dir, "p0-absent.json"), NODE_TEST_CONTEXT: "1" };
  const belt = (...args) => spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), ...args], { encoding: "utf8", env, timeout: 60000 });
  try {
    const empty = belt("backends", "list");
    assert.equal(empty.status, 0);
    assert.match(empty.stdout, /no registered backends/);
    const key = belt("backends", "key");
    assert.match(key.stdout.trim(), /^[a-f0-9]{48}$/);
    // register against a dead URL fails the probe (exit 1) — no fake server needed
    const bad = belt("backends", "register", "dead", "http://127.0.0.1:1");
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /refused/);
    const badSub = belt("backends", "frobnicate");
    assert.equal(badSub.status, 1);
    const noId = belt("backends", "approve", "ghost");
    assert.equal(noId.status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
