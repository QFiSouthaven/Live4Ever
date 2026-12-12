/**
 * belt self-test — node --test test/
 * Covers: manifest integrity, idea store round-trip, MCP server handshake,
 * services-toml generator, memory log. Zero dependencies.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as lib from "../lib.mjs";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("every manifest parses and has required fields", () => {
  const tools = lib.loadTools();
  assert.ok(tools.length >= 8, `expected >=8 tools, got ${tools.length}`);
  for (const t of tools) {
    for (const f of ["id", "name", "path", "kind", "summary"])
      assert.ok(t[f], `${t.__file}: missing ${f}`);
    assert.equal(t.id, t.__file.replace(/\.tool\.json$/, ""), `${t.__file}: id must match filename`);
  }
});

test("manifest paths exist on disk", () => {
  for (const t of lib.loadTools())
    assert.ok(fs.existsSync(t.path), `${t.id}: path missing ${t.path}`);
});

test("run.port is numeric when present", () => {
  for (const t of lib.loadTools())
    if (t.run?.port != null) assert.equal(typeof t.run.port, "number", `${t.id}: port must be number`);
});

test("idea store round-trip (cleaned up)", () => {
  const before = lib.loadIdeas().ideas.length;
  const idea = lib.addIdea({ title: "__selftest__", complexity: "low", mvp: "x", eta: "1m" });
  assert.ok(idea.id.startsWith("idea-"));
  lib.linkIdea(idea.id, "selftest-tool", "noop");
  lib.setIdeaStatus(idea.id, "dropped");
  const mid = lib.loadIdeas().ideas;
  const found = mid.find((i) => i.id === idea.id);
  assert.equal(found.status, "dropped");
  assert.equal(found.linkedActions[0].tool, "selftest-tool");
  // cleanup: rewrite without the test idea
  lib.writeJson(lib.IDEAS_FILE, { ideas: mid.filter((i) => i.id !== idea.id) });
  assert.equal(lib.loadIdeas().ideas.length, before);
});

test("ideaNext picks lowest-complexity new idea", () => {
  const store = lib.loadIdeas();
  const snapshot = JSON.stringify(store);
  try {
    lib.writeJson(lib.IDEAS_FILE, { ideas: [
      { id: "a", title: "hard", status: "new", complexity: "high", linkedActions: [] },
      { id: "b", title: "easy", status: "new", complexity: "low", linkedActions: [] },
      { id: "c", title: "done", status: "built", complexity: "low", linkedActions: [] },
    ] });
    const next = lib.ideaNext();
    assert.equal(next?.id, "b", "should pick the low-complexity NEW idea");
  } finally {
    fs.writeFileSync(lib.IDEAS_FILE, snapshot + (snapshot.endsWith("\n") ? "" : "\n"));
  }
});

test("buildIdea dry-run composes prompt without calling builder", async () => {
  const store = lib.loadIdeas();
  const snapshot = JSON.stringify(store);
  try {
    const idea = lib.addIdea({ title: "__selftest__ build target", mvp: "smallest slice", eta: "5m" });
    const r = await lib.buildIdea(idea.id, { dryRun: true });
    assert.ok(r.ok && r.dryRun, "dry run should succeed");
    assert.match(r.prompt, /__selftest__ build target/);
    assert.match(r.prompt, /MVP scope: smallest slice/);
    assert.match(r.target, /\/api\/request$/);
    assert.equal(r.verify, true, "dry-run should report verify-on-by-default");
    // untouched: still "new", no build record
    const after = lib.loadIdeas().ideas.find((i) => i.id === idea.id);
    assert.equal(after.status, "new");
    assert.equal(after.build, undefined);
  } finally {
    fs.writeFileSync(lib.IDEAS_FILE, snapshot + (snapshot.endsWith("\n") ? "" : "\n"));
  }
});

test("doWish dry-run routes an app wish without touching the store", async () => {
  const before = lib.loadIdeas().ideas.length;
  const r = await lib.doWish("build me a habit tracker web app", { useLlm: false, dryRun: true });
  assert.equal(r.routed.tool, "drive-app-builder", "lexical router should pick the builder for an app wish");
  assert.equal(r.action, "idea-build");
  assert.equal(lib.loadIdeas().ideas.length, before, "dry-run must not create ideas");
});

test("memory tool/kind tags filter (cleaned up)", () => {
  lib.remember("__selftest__ tagged note", "belt", { tool: "__selftest__", kind: "learning" });
  try {
    const hits = lib.memoryTail(1000, { tool: "__selftest__" });
    assert.ok(hits.some((e) => e.text === "__selftest__ tagged note" && e.kind === "learning"));
  } finally {
    const lines = fs.readFileSync(lib.MEMORY_FILE, "utf8").split(/\r?\n/).filter((l) => l && !l.includes("__selftest__"));
    fs.writeFileSync(lib.MEMORY_FILE, lines.join("\n") + "\n");
    try {
      const p0 = lib.readJson(lib.P0_MEMORY);
      if (p0?.activityLog) {
        p0.activityLog = p0.activityLog.filter((e) => !String(e.text || "").includes("__selftest__"));
        lib.writeJson(lib.P0_MEMORY, p0);
      }
    } catch { /* E: absent */ }
  }
});

test("backupHub snapshots core state (cleaned up)", () => {
  const { dest, copied } = lib.backupHub();
  try {
    assert.ok(fs.existsSync(path.join(dest, "tools")), "tools copied");
    assert.ok(fs.existsSync(path.join(dest, "store", "ideas.json")), "ideas.json copied");
    assert.ok(fs.existsSync(path.join(dest, "belt.mjs")), "belt.mjs copied");
    assert.ok(!fs.existsSync(path.join(dest, "store", "logs")), "logs excluded");
    assert.ok(copied.length >= 5, "reasonable include list");
  } finally {
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test("memory log appends and tails", () => {
  const before = lib.memoryTail(1000).length;
  lib.remember("__selftest__ memory entry");
  try {
    const tail = lib.memoryTail(5);
    assert.ok(tail.some((e) => e.text === "__selftest__ memory entry"));
    assert.ok(lib.memoryTail(1000).length === before + 1);
  } finally {
    // leave the store as we found it (local log + P0 mirror)
    const lines = fs.readFileSync(lib.MEMORY_FILE, "utf8").split(/\r?\n/).filter((l) => l && !l.includes("__selftest__"));
    fs.writeFileSync(lib.MEMORY_FILE, lines.join("\n") + "\n");
    try {
      const p0 = lib.readJson(lib.P0_MEMORY);
      if (p0?.activityLog) {
        p0.activityLog = p0.activityLog.filter((e) => !String(e.text || "").includes("__selftest__"));
        lib.writeJson(lib.P0_MEMORY, p0);
      }
    } catch { /* E: absent */ }
  }
});

test("MCP server: initialize + tools/list", async () => {
  const msgs = await mcpSession([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "selftest", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ]);
  const init = msgs.find((m) => m.id === 1);
  assert.equal(init.result.serverInfo.name, "live4ever-belt");
  const list = msgs.find((m) => m.id === 2);
  const names = list.result.tools.map((t) => t.name);
  for (const required of ["belt_list", "belt_start", "belt_status", "idea_add", "remember", "belt_call", "belt_llm", "idea_next"])
    assert.ok(names.includes(required), `missing MCP tool: ${required}`);
  assert.ok(names.length >= 14, `expected >=14 tools, got ${names.length}`);
});

test("MCP server: belt_list returns all tools", async () => {
  const msgs = await mcpSession([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "selftest", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "belt_list", arguments: {} } },
  ]);
  const res = msgs.find((m) => m.id === 2);
  const tools = JSON.parse(res.result.content[0].text);
  assert.ok(Array.isArray(tools) && tools.length >= 8);
});

test("services-toml generator dry-run emits [services]", async () => {
  const out = await runNode([path.join(HUB, "scripts", "services-toml.mjs")]);
  assert.match(out, /\[services\]/);
  assert.match(out, /prompt_enhancer/);
  assert.match(out, /round_robin/);
});

test("serve.mjs and belt.mjs parse", () => {
  for (const f of ["serve.mjs", "belt.mjs", "lib.mjs", "mcp/belt-mcp.mjs"])
    assert.equal(0, spawnSync(process.execPath, ["--check", path.join(HUB, f)], { encoding: "utf8" }).status, `${f} failed node --check`);
});

test("restCall serializes object bodies as JSON (throwaway server)", async () => {
  // Regression: restCall used to String() object bodies → "[object Object]" on the wire.
  const manifestPath = path.join(lib.TOOLS_DIR, "__selftest__.tool.json");
  let lastBody = null;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      lastBody = raw;
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch { /* assert on lastBody below */ }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, received: parsed }));
    });
  });
  try {
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    fs.writeFileSync(manifestPath, JSON.stringify({
      id: "__selftest__",
      name: "Selftest Throwaway",
      path: HUB,
      kind: "service",
      summary: "temporary manifest used only by the belt self-test",
      run: { port },
    }, null, 2) + "\n", "utf8");
    const payload = { hello: "world", n: 42, nested: { list: [1, 2, 3], flag: true } };
    const r = await lib.restCall("__selftest__", "POST", "/echo", payload);
    assert.equal(r.ok, true, `restCall failed: ${r.message ?? JSON.stringify(r)}`);
    assert.equal(r.status, 200);
    assert.equal(r.url, `http://127.0.0.1:${port}/echo`);
    assert.ok(lastBody != null, "server never received a body");
    assert.deepEqual(JSON.parse(lastBody), payload, "server must receive the object as valid JSON");
    assert.deepEqual(r.body.received, payload, "echoed payload must round-trip unchanged");
  } finally {
    await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
    fs.rmSync(manifestPath, { force: true });
  }
});

test("verifyBuilderBuild guards empty file list without any network call", async () => {
  const r = await lib.verifyBuilderBuild("x", []);
  assert.equal(r.ok, false);
  assert.equal(r.status, "error");
  assert.match(String(r.message), /files/);
});

test("doWish routes a non-builder wish to a manual belt-call hint (fixture catalog)", async () => {
  const before = lib.loadIdeas().ideas.length;
  // Fixture catalog, not the live manifests: manifest wording is content the
  // belt edits freely, and this test is about routing behavior, not wording.
  const tools = [
    { id: "round-robin", name: "Round Robin", summary: "two-LLM dialogue", capabilities: ["two-model chat", "localhost:1234"] },
    { id: "aether-shunt", name: "Aether Shunt", summary: "Chat UI, local-first SPA", capabilities: ["weaving"] },
    { id: "drive-app-builder", name: "App Builder", summary: "app factory", capabilities: ["codegen"] },
  ];
  const r = await lib.doWish("chat with two local models about X", { useLlm: false, tools });
  assert.equal(r.routed.method, "lexical");
  assert.equal(r.routed.tool, "round-robin", "lexical router should pick round-robin for a two-model chat wish");
  assert.equal(r.action, "manual");
  assert.match(r.hint, /belt call round-robin/, "hint must name the routed tool");
  assert.equal(lib.loadIdeas().ideas.length, before, "manual path must not create ideas");
});

test("memoryTail tool filter runs before slice (cleaned up)", () => {
  lib.remember("__selftest__ tagged target", "belt", { tool: "__selftest__", kind: "learning" });
  lib.remember("__selftest__ newer untagged filler 1");
  lib.remember("__selftest__ newer untagged filler 2");
  try {
    // n=1 would slice away the tagged entry if filtering happened after the slice.
    const hits = lib.memoryTail(1, { tool: "__selftest__" });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].text, "__selftest__ tagged target");
    assert.equal(hits[0].tool, "__selftest__");
    assert.equal(hits[0].kind, "learning");
  } finally {
    const lines = fs.readFileSync(lib.MEMORY_FILE, "utf8").split(/\r?\n/).filter((l) => l && !l.includes("__selftest__"));
    fs.writeFileSync(lib.MEMORY_FILE, lines.join("\n") + "\n");
    try {
      const p0 = lib.readJson(lib.P0_MEMORY);
      if (p0?.activityLog) {
        p0.activityLog = p0.activityLog.filter((e) => !String(e.text || "").includes("__selftest__"));
        lib.writeJson(lib.P0_MEMORY, p0);
      }
    } catch { /* E: absent */ }
  }
});

// ---- helpers ----

function mcpSession(messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(HUB, "mcp", "belt-mcp.mjs")], { stdio: ["pipe", "pipe", "pipe"] });
    let buf = "";
    const responses = [];
    const done = setTimeout(() => { child.kill(); reject(new Error("MCP session timeout: " + buf.slice(0, 300))); }, 20000);
    child.stdout.on("data", (c) => {
      buf += c.toString();
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) responses.push(JSON.parse(line));
      }
      const need = messages.filter((m) => m.id != null).map((m) => m.id);
      if (need.every((id) => responses.some((r) => r.id === id))) {
        clearTimeout(done);
        child.stdin.end();
        child.on("close", () => resolve(responses));
      }
    });
    child.stderr.on("data", (c) => process.stderr.write(c));
    child.on("error", reject);
    for (const m of messages) child.stdin.write(JSON.stringify(m) + "\n");
  });
}

function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 || code === 1 ? resolve(out) : reject(new Error(`exit ${code}: ${out}`))));
  });
}
