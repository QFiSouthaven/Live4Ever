/**
 * belt self-test — run with: node --test test/belt.test.mjs
 * (the bare `node --test test/` dir arg fails on this setup — use the file path)
 * Covers: manifest integrity, idea store round-trip, MCP server handshake,
 * services-toml generator, memory log, hardening regressions. Zero dependencies.
 * RULE: don't run while an idea-build is in flight (dashboard or CLI) — its
 * merge-writes to ideas.json land after snapshot/restore tests clean up.
 * New tests should prefer the L4E_TOOLS_DIR/L4E_STORE_DIR seams (child
 * processes against temp dirs) over snapshot/restore of the real stores.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as lib from "../lib.mjs";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIB_URL = pathToFileURL(path.join(HUB, "lib.mjs")).href;

// Run a lib script in a child process against an isolated store dir
// (L4E_STORE_DIR seam) — the real store/ is never touched, so these tests
// can't collide with a live idea-build. seed(dir) may pre-populate files;
// the script must print its result as JSON on the last stdout line.
function inStore(label, seed, script, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `l4e-${label}-`));
  try {
    if (seed) seed(dir);
    const extra = typeof env === "function" ? env(dir) : env;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script(dir)], {
      encoding: "utf8", env: {
        ...process.env, L4E_STORE_DIR: dir,
        // remember() mirrors to E:\P0 — default the mirror seam at a
        // nonexistent temp path so children NEVER touch the real hub
        // (tests that want to exercise the mirror override via env)
        L4E_P0_MEMORY: path.join(dir, "p0-absent.json"),
        NODE_TEST_CONTEXT: "1", // suppress the import-time seam warning
        ...extra,
      }, timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split("\n").pop());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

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
  // sibling repos and E: may be absent on other machines (CLAUDE.md etiquette
  // #6) — skip a path when its two-segment root (drive, or UNC host\share) is
  // missing entirely; a present root with a missing path is still a hard fail.
  // Caveat: for a single-directory root like E:\P0 the root IS the path, so a
  // missing P0 on a mounted E: also skips — accepted E:-degradation trade-off
  const rootOf = (p) => {
    if (/^[A-Za-z]:[\\/]/.test(p)) return p.split(/[\\/]/).slice(0, 2).join("\\");
    if (p.startsWith("\\\\")) return "\\\\" + p.split(/[\\/]/).filter(Boolean).slice(0, 2).join("\\");
    return null; // relative — always checkable
  };
  for (const t of lib.loadTools()) {
    const root = rootOf(t.path);
    if (root && !fs.existsSync(root)) continue;
    assert.ok(fs.existsSync(t.path), `${t.id}: path missing ${t.path}`);
  }
});

test("run.port is numeric when present", () => {
  for (const t of lib.loadTools())
    if (t.run?.port != null) assert.equal(typeof t.run.port, "number", `${t.id}: port must be number`);
});

test("idea store round-trip (isolated store)", () => {
  const out = inStore("rt", null, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    const idea = lib.addIdea({ title: "__selftest__", complexity: "low", mvp: "x", eta: "1m" });
    lib.linkIdea(idea.id, "selftest-tool", "noop");
    lib.setIdeaStatus(idea.id, "dropped");
    const found = lib.loadIdeas().ideas.find((i) => i.id === idea.id);
    console.log(JSON.stringify({ id: idea.id, status: found.status, tool: found.linkedActions[0].tool }));
  `);
  assert.ok(out.id.startsWith("idea-"));
  assert.equal(out.status, "dropped");
  assert.equal(out.tool, "selftest-tool");
});

test("ideaNext picks lowest-complexity new idea (isolated store)", () => {
  const out = inStore("next", (dir) => fs.writeFileSync(path.join(dir, "ideas.json"), JSON.stringify({ ideas: [
    { id: "a", title: "hard", status: "new", complexity: "high", linkedActions: [] },
    { id: "b", title: "easy", status: "new", complexity: "low", linkedActions: [] },
    { id: "c", title: "done", status: "built", complexity: "low", linkedActions: [] },
  ] })), () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    console.log(JSON.stringify({ next: lib.ideaNext()?.id ?? null }));
  `);
  assert.equal(out.next, "b", "should pick the low-complexity NEW idea");
});

test("buildIdea dry-run composes prompt without calling builder (isolated store)", () => {
  const out = inStore("dry", null, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    const idea = lib.addIdea({ title: "__selftest__ build target", mvp: "smallest slice", eta: "5m" });
    const r = await lib.buildIdea(idea.id, { dryRun: true });
    const after = lib.loadIdeas().ideas.find((i) => i.id === idea.id);
    console.log(JSON.stringify({ ok: r.ok, dryRun: r.dryRun, prompt: r.prompt, target: r.target, verify: r.verify, status: after.status, build: after.build ?? null }));
  `);
  assert.ok(out.ok && out.dryRun, "dry run should succeed");
  assert.match(out.prompt, /__selftest__ build target/);
  assert.match(out.prompt, /MVP scope: smallest slice/);
  assert.match(out.target, /\/api\/request$/);
  assert.equal(out.verify, true, "dry-run should report verify-on-by-default");
  // untouched: still "new", no build record
  assert.equal(out.status, "new");
  assert.equal(out.build, null);
});

test("doWish dry-run routes an app wish without touching the store", async () => {
  const before = lib.loadIdeas().ideas.length;
  // fixture catalog (same reasoning as the sibling test below): manifest
  // wording is content the belt edits freely; this tests routing behavior
  const tools = [
    { id: "round-robin", name: "Round Robin", summary: "two-LLM dialogue", capabilities: ["two-model chat"] },
    { id: "aether-shunt", name: "Aether Shunt", summary: "Chat UI, local-first SPA", capabilities: ["weaving"] },
    { id: "drive-app-builder", name: "App Builder", summary: "app factory: spec -> build -> repair -> export", capabilities: ["codegen", "build apps"] },
  ];
  const r = await lib.doWish("build me a habit tracker web app", { useLlm: false, dryRun: true, tools });
  assert.equal(r.routed.tool, "drive-app-builder", "lexical router should pick the builder for an app wish");
  assert.equal(r.action, "idea-build");
  assert.equal(lib.loadIdeas().ideas.length, before, "dry-run must not create ideas");
});

test("memory tool/kind tags filter (isolated store)", () => {
  const hits = inStore("memtag", null, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    lib.remember("__selftest__ tagged note", "belt", { tool: "__selftest__", kind: "learning" });
    console.log(JSON.stringify(lib.memoryTail(1000, { tool: "__selftest__" })));
  `);
  assert.ok(hits.some((e) => e.text === "__selftest__ tagged note" && e.kind === "learning"));
});

test("backupHub snapshots core state (cleaned up)", () => {
  // L4E_BACKUP_DIR keeps the snapshot out of the REAL hub's backups/ —
  // pre-seam this test wrote (and raced) into the operator's backup dir
  const bak = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-bakroot-"));
  process.env.L4E_BACKUP_DIR = bak;
  const { dest, copied } = lib.backupHub();
  try {
    assert.ok(dest.startsWith(bak), "snapshot must land under L4E_BACKUP_DIR");
    assert.ok(fs.existsSync(path.join(dest, "tools")), "tools copied");
    assert.ok(fs.existsSync(path.join(dest, "store", "ideas.json")), "ideas.json copied");
    assert.ok(fs.existsSync(path.join(dest, "belt.mjs")), "belt.mjs copied");
    assert.ok(fs.existsSync(path.join(dest, "lib", "validate.mjs")), "lib/ copied (Phase 1 split — a backup of only the façade stub is no backup)");
    assert.ok(!fs.existsSync(path.join(dest, "store", "logs")), "logs excluded");
    assert.ok(copied.length >= 5, "reasonable include list");
  } finally {
    delete process.env.L4E_BACKUP_DIR;
    try { fs.rmSync(bak, { recursive: true, force: true }); }
    catch { /* AV/indexer EBUSY — leftover temp dir is harmless */ }
  }
});

test("memory log appends, tails and mirrors to P0 (isolated store + P0 seam)", () => {
  // the L4E_P0_MEMORY seam makes the mirror path testable without E: —
  // previously the mirror was never exercised by the suite at all
  const out = inStore("mem",
    (dir) => fs.writeFileSync(path.join(dir, "p0.json"), JSON.stringify({ activityLog: [] })),
    () => `
      import * as lib from ${JSON.stringify(LIB_URL)};
      const r = lib.remember("__selftest__ memory entry");
      const p0 = lib.readJson(lib.P0_MEMORY);
      console.log(JSON.stringify({
        mirrored: r.mirrored,
        inTail: lib.memoryTail(5).some((e) => e.text === "__selftest__ memory entry"),
        count: lib.memoryTail(1000).length,
        p0Text: p0?.activityLog?.[0]?.text ?? null,
      }));
    `,
    (dir) => ({ L4E_P0_MEMORY: path.join(dir, "p0.json") }));
  assert.equal(out.inTail, true, "entry must appear in the tail");
  assert.equal(out.count, 1, "isolated store holds exactly the test entry");
  assert.equal(out.mirrored, true, "P0 mirror must report success when the hub file exists");
  assert.equal(out.p0Text, "__selftest__ memory entry", "mirror must carry the entry");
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
  const core = ["serve.mjs", "belt.mjs", "lib.mjs", "mcp/belt-mcp.mjs",
    // the split core (Phase 1 refactor) — a broken lib/ module must fail here
    ...fs.readdirSync(path.join(HUB, "lib")).filter((f) => f.endsWith(".mjs")).map((f) => `lib/${f}`)];
  for (const f of core)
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

test("memoryTail tool filter runs before slice (isolated store)", () => {
  const hits = inStore("memslice", null, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    lib.remember("__selftest__ tagged target", "belt", { tool: "__selftest__", kind: "learning" });
    lib.remember("__selftest__ newer untagged filler 1");
    lib.remember("__selftest__ newer untagged filler 2");
    console.log(JSON.stringify(lib.memoryTail(1, { tool: "__selftest__" })));
  `);
  // n=1 would slice away the tagged entry if filtering happened after the slice.
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "__selftest__ tagged target");
  assert.equal(hits[0].tool, "__selftest__");
  assert.equal(hits[0].kind, "learning");
});

// ---- hardening regressions (2026-12-11 rounds 1+2) ----

test("httpRequest rejects non-token methods before touching the network", async () => {
  // a path typed where METHOD was expected (MSYS mangling) must not reach
  // http.request (which throws synchronously) — never-throws contract
  for (const m of ["GET /x", "GET;rm", "", "g3t", "POST /a b"]) {
    const r = await lib.httpRequest(m, "http://127.0.0.1:1/");
    assert.equal(r.status, 0, `method ${JSON.stringify(m)} must be rejected`);
    assert.match(String(r.error), /^bad method/);
  }
  const bad = await lib.httpRequest("nope", "not a url");
  assert.match(String(bad.error), /^bad url/, "url is validated first");
});

test("httpRequest survives a server that dies mid-body", async () => {
  // headers arrive, then the socket resets: the response stream's 'error'
  // must resolve {status:0} — unhandled it would crash the MCP server
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-length": "1000" });
    res.write("partial");
    res.socket.destroy();
  });
  try {
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const r = await lib.httpRequest("GET", `http://127.0.0.1:${server.address().port}/`);
    assert.equal(r.status, 0, `expected transport error, got status ${r.status}`);
    assert.ok(r.error, "error field must explain the reset");
  } finally {
    await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
  }
});

test("writeJson is atomic tmp+rename; readJson warns on corrupt store", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-selftest-"));
  try {
    const p = path.join(dir, "a", "b.json");
    lib.writeJson(p, { hello: "world" });
    assert.deepEqual(lib.readJson(p, null), { hello: "world" });
    assert.ok(fs.readFileSync(p, "utf8").endsWith("\n"));
    assert.deepEqual(fs.readdirSync(path.dirname(p)), ["b.json"], "no tmp residue");
    fs.writeFileSync(p, "{corrupt");
    const errs = [];
    const realErr = console.error;
    console.error = (...a) => errs.push(a.join(" "));
    try {
      assert.deepEqual(lib.readJson(p, { fb: true }), { fb: true });
      assert.ok(errs.some((e) => e.includes("b.json") && e.includes("not readable JSON")), "corrupt store must warn with its path");
      errs.length = 0;
      assert.deepEqual(lib.readJson(path.join(dir, "missing.json"), { fb: 1 }), { fb: 1 });
      assert.equal(errs.length, 0, "missing file must not warn");
    } finally { console.error = realErr; }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("saveOutput blocks traversal and reserved names, allows nested dirs (cleaned up)", () => {
  try {
    assert.ok(fs.existsSync(lib.saveOutput("__selftest__/deep/note.txt", "x")), "nested mkdir");
    assert.ok(fs.existsSync(lib.saveOutput("__selftest__/a/../ok.txt", "y")), "in-store .. allowed");
    for (const badName of ["../evil-__selftest__", "..\\..\\evil", "/", ".", "..", "NUL", "com1", "con.txt"])
      assert.throws(() => lib.saveOutput(badName, "x"), /escapes the store|reserved device/, `must block ${JSON.stringify(badName)}`);
    assert.ok(!fs.existsSync(path.join(lib.OUTPUTS_DIR, "..", "evil-__selftest__")), "nothing written outside the store");
  } finally {
    fs.rmSync(path.join(lib.OUTPUTS_DIR, "__selftest__"), { recursive: true, force: true });
    fs.rmSync(path.join(lib.OUTPUTS_DIR, "..", "evil-__selftest__"), { recursive: true, force: true }); // guard-regression residue
  }
});

test("addIdea suffixes ids on same-millisecond collision (isolated store)", () => {
  // Date.now is stubbed in a CHILD process — stubbing it in-process would
  // corrupt every concurrent timer/timeout in the test runner
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-selftest-"));
  const storeDir = path.join(dir, "store");
  fs.mkdirSync(storeDir);
  fs.writeFileSync(path.join(storeDir, "ideas.json"), JSON.stringify({ ideas: [] }));
  const script = `
    import { addIdea } from ${JSON.stringify(pathToFileURL(path.join(HUB, "lib.mjs")).href)};
    const FIXED = 1234567890000;
    Date.now = () => FIXED;
    console.log(JSON.stringify([
      addIdea({ title: "a" }).id, addIdea({ title: "b" }).id, addIdea({ title: "c" }).id,
    ]));
  `;
  try {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8", env: { ...process.env, L4E_STORE_DIR: storeDir }, timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr);
    const base = "idea-" + (1234567890000).toString(36);
    assert.deepEqual(JSON.parse(r.stdout.trim()), [base, base + "-2", base + "-3"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("setIdeaStatus to new/noted retires a stale live build marker (isolated store)", () => {
  // documented crash-recovery path: without this the dashboard 409s rebuilds
  // for the full 45-min marker window even though nothing is running
  const out = inStore("marker", null, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    const idea = lib.addIdea({ title: "__selftest__ marker" });
    lib.writeJson(lib.IDEAS_FILE, { ideas: lib.loadIdeas().ideas.map((i) => i.id === idea.id
      ? { ...i, status: "building", build: { startedAt: lib.nowIso(), phase: "generating" } } : i) });
    const r = lib.setIdeaStatus(idea.id, "new");
    console.log(JSON.stringify({ status: r.status, phase: r.build?.phase ?? null }));
  `);
  assert.equal(out.status, "new");
  assert.equal(out.phase, null, "manual reset must clear the live phase");
});

test("startTool/stopTool pid-identity guard: live-but-recycled pids are never trusted or killed", async () => {
  // pidAlive can't tell a booting tool from an unrelated process that recycled
  // its pid — the CIM command-line probe must gate both the double-spawn guard
  // and the taskkill in stopTool. Uses real child procs; costs a few CIM probes.
  const manifestPath = path.join(lib.TOOLS_DIR, "__selftest__-spawn.tool.json");
  // runtime.json is gitignored — may not exist on a fresh clone; restore must
  // delete rather than write an "undefined" file in that case
  const rtExisted = fs.existsSync(lib.RUNTIME_FILE);
  const rtSnapshot = rtExisted ? fs.readFileSync(lib.RUNTIME_FILE, "utf8") : null;
  const seed = (rec) => { const rt = lib.runtime(); rt.running = rt.running || {}; rt.running["__selftest__-spawn"] = { startedAt: lib.nowIso(), cwd: HUB, logPath: "x", ...rec }; lib.saveRuntime(rt); };
  const sleeper = spawn("node", ["-e", "setTimeout(()=>{},60000)"], { stdio: "ignore", windowsHide: true });
  const waitDead = async (pid, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end && lib.pidAlive(pid)) await new Promise((r) => setTimeout(r, 200)); return !lib.pidAlive(pid); };
  let spawnedPid = null;
  try {
    fs.writeFileSync(manifestPath, JSON.stringify({
      id: "__selftest__-spawn", name: "Selftest Spawn", path: HUB, kind: "service",
      summary: "selftest only", run: { argv: ["node", "-e", "setTimeout(()=>{},30000)"] },
    }));
    // 1. live pid whose cmdline matches the record → genuine boot, refuse to double-spawn
    seed({ pid: sleeper.pid, cmd: "setTimeout" });
    const r1 = await lib.startTool("__selftest__-spawn");
    assert.match(r1.message, /already starting\/running \(pid/);
    assert.equal(lib.runtime().running["__selftest__-spawn"].pid, sleeper.pid, "matching record untouched");
    // 2. live pid, unrelated cmdline (recycled) → stale record dropped, fresh spawn
    seed({ pid: process.pid, cmd: "__no_such_cmd_in_any_cmdline__" });
    const r2 = await lib.startTool("__selftest__-spawn");
    assert.match(r2.message, /launched/, `recycled pid must not wedge startTool: ${r2.message}`);
    spawnedPid = r2.pid;
    assert.equal(lib.runtime().running["__selftest__-spawn"].pid, r2.pid, "stale record replaced");
    // 3. stopTool on the freshly spawned (cmdline-matching) pid → really kills it
    const r3 = await lib.stopTool("__selftest__-spawn");
    assert.equal(r3.ok, true, r3.message);
    assert.ok(await waitDead(spawnedPid), "taskkill should have killed the spawned tree");
    spawnedPid = null;
    assert.equal(lib.runtime().running["__selftest__-spawn"], undefined, "record cleared after stop");
    // 4. stopTool on a live pid that runs a DIFFERENT program → refuse to kill, clear record
    seed({ pid: process.pid, cmd: "__no_such_cmd_in_any_cmdline__" });
    const r4 = await lib.stopTool("__selftest__-spawn");
    assert.equal(r4.ok, false, "must refuse to taskkill a recycled pid");
    assert.match(r4.message, /NOT killed/);
    assert.equal(lib.runtime().running["__selftest__-spawn"], undefined, "stale record cleared");
    // 5. ensureUp trusts only identity-matching records (portless fixture:
    //    a recycled pid must NOT make it claim the tool is already up)
    seed({ pid: sleeper.pid, cmd: "setTimeout" });
    const e1 = await lib.ensureUp("__selftest__-spawn");
    assert.equal(e1.ok && e1.wasRunning, true, `matching record must count as up: ${JSON.stringify(e1)}`);
    assert.equal(lib.runtime().running["__selftest__-spawn"].pid, sleeper.pid, "no respawn for a live matching record");
    seed({ pid: process.pid, cmd: "__no_such_cmd_in_any_cmdline__" });
    const e2 = await lib.ensureUp("__selftest__-spawn");
    assert.equal(e2.ok && e2.wasRunning === false, true, `recycled pid must not be trusted as up: ${JSON.stringify(e2)}`);
    assert.ok(e2.startedAs?.ok, e2.message);
    spawnedPid = e2.startedAs.pid; // fresh spawn — finally reaps it
    // 6. stopTool on an already-dead pid → ok, record cleaned
    seed({ pid: sleeper.pid, cmd: "setTimeout" });
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(sleeper.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(sleeper.pid, "SIGKILL");
    assert.ok(await waitDead(sleeper.pid), "sleeper should be dead");
    const r5 = await lib.stopTool("__selftest__-spawn");
    assert.equal(r5.ok, true, r5.message);
    assert.match(r5.message, /already gone/);
    assert.equal(lib.runtime().running["__selftest__-spawn"], undefined);
  } finally {
    if (spawnedPid && lib.pidAlive(spawnedPid)) { try { process.kill(spawnedPid); } catch { } }
    if (lib.pidAlive(sleeper.pid)) { try { process.kill(sleeper.pid); } catch { } }
    fs.rmSync(manifestPath, { force: true });
    if (rtSnapshot === null) fs.rmSync(lib.RUNTIME_FILE, { force: true });
    else fs.writeFileSync(lib.RUNTIME_FILE, rtSnapshot);
  }
});

test("pid probe fails OPEN when powershell is unresolvable (win32)", () => {
  // procCmdline resolves powershell via PATH (it lives in a System32 subdir,
  // not the implicit search path) — strip PATH and the probe must return null
  // and pidMatchesRecord must treat the pid as a match, so a CIM outage can
  // never wedge startTool into refusing a legitimate restart
  if (process.platform !== "win32") return;
  const script = `
    import * as lib from ${JSON.stringify(LIB_URL)};
    const probe = lib.procCmdline(process.pid);
    const matches = lib.pidMatchesRecord({ pid: process.pid, cmd: "__no_such_cmd_in_any_cmdline__" });
    console.log(JSON.stringify({ probe, matches }));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8", timeout: 30000,
    env: { ...process.env, PATH: path.dirname(process.execPath) },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.equal(out.probe, null, "probe must report null when powershell is unresolvable");
  assert.equal(out.matches, true, "unprobeable pid must fail open (treated as a match)");
});

test("stopTool refuses to kill an unprobeable pid unless --force (win32)", async () => {
  // S4: the fail-open identity guard protects STARTS, but the KILL path fails
  // closed — when the CIM probe is unavailable, stopTool must refuse rather
  // than taskkill a pid it cannot verify, and only --force overrides.
  if (process.platform !== "win32") return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-blind-"));
  const toolsDir = path.join(dir, "tools");
  const storeDir = path.join(dir, "store");
  fs.mkdirSync(toolsDir); fs.mkdirSync(storeDir);
  fs.writeFileSync(path.join(toolsDir, "__selftest__-blind.tool.json"), JSON.stringify({
    id: "__selftest__-blind", name: "Blind", path: HUB, kind: "service", summary: "selftest only",
    run: { argv: ["node", "-e", "setTimeout(()=>{},60000)"] },
  }));
  const sleeper = spawn("node", ["-e", "setTimeout(()=>{},60000)"], { stdio: "ignore", windowsHide: true });
  try {
    // PATH = System32 + node's dir → powershell unresolvable (it lives in the
    // WindowsPowerShell subdir, not System32) so the probe is unprobeable,
    // while taskkill (System32) still resolves for the forced kill
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      const rt = lib.runtime(); rt.running = { ...(rt.running || {}), "__selftest__-blind":
        { startedAt: lib.nowIso(), cwd: process.cwd(), logPath: "x", pid: Number(process.argv[1]), cmd: "node -e setTimeout", argv: ["node", "-e", "setTimeout(()=>{},60000)"] } };
      lib.saveRuntime(rt);
      const r1 = await lib.stopTool("__selftest__-blind");
      const kept = !!lib.runtime().running["__selftest__-blind"];
      const r2 = await lib.stopTool("__selftest__-blind", { force: true });
      console.log(JSON.stringify({ r1ok: r1.ok, r1: r1.message, kept, r2ok: r2.ok, gone: !lib.runtime().running["__selftest__-blind"] }));
    `, String(sleeper.pid)], {
      encoding: "utf8", timeout: 60000,
      env: { ...process.env, L4E_TOOLS_DIR: toolsDir, L4E_STORE_DIR: storeDir, NODE_TEST_CONTEXT: "1", PATH: `${process.env.SystemRoot}\\System32;${path.dirname(process.execPath)}` },
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
    assert.equal(out.r1ok, false, "unprobeable pid must NOT be killed");
    assert.match(out.r1, /refusing to kill blind/);
    assert.ok(out.kept, "refusal must leave the record in place for the operator to check");
    assert.equal(out.r2ok, true, "--force must override the refusal");
    assert.ok(out.gone, "forced kill must clear the record");
    await new Promise((res) => setTimeout(res, 500));
    assert.ok(!lib.pidAlive(sleeper.pid), "forced kill must actually reap the pid");
  } finally {
    if (lib.pidAlive(sleeper.pid)) { try { process.kill(sleeper.pid); } catch { } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor warns on shell-opt-in and bare run.cmd manifests (isolated registry)", () => {
  // S2: shell opt-ins are legal but loud — warnings, never issues (quarantine
  // would brick working tools and make "doctor 0 issues" unpassable)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-docwarn-"));
  try {
    fs.writeFileSync(path.join(dir, "shelly.tool.json"), JSON.stringify({
      id: "shelly", name: "S", path: HUB, kind: "service", summary: "selftest only", run: { cmd: "node -e 0", shell: true },
    }));
    fs.writeFileSync(path.join(dir, "bare.tool.json"), JSON.stringify({
      id: "bare", name: "B", path: HUB, kind: "service", summary: "selftest only", run: { cmd: "node -e 0" },
    }));
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { doctorAll } from ${JSON.stringify(LIB_URL)};
      console.log(JSON.stringify((await doctorAll()).map((x) => ({ id: x.id, ok: x.ok, warnings: x.warnings }))));
    `], { encoding: "utf8", timeout: 60000, env: { ...process.env, L4E_TOOLS_DIR: dir, NODE_TEST_CONTEXT: "1" } });
    assert.equal(r.status, 0, r.stderr);
    const rs = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
    const shelly = rs.find((x) => x.id === "shelly");
    const bare = rs.find((x) => x.id === "bare");
    assert.ok(shelly.ok && shelly.warnings.some((w) => /shell=true.*cmd\.exe/.test(w)), `shell opt-in must warn: ${JSON.stringify(shelly)}`);
    assert.ok(bare.warnings.some((w) => /without run\.argv/.test(w)), `bare run.cmd must warn: ${JSON.stringify(bare)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runtime() quarantines a corrupt runtime.json instead of silently emptying it (isolated store)", () => {
  // the silent-empty fallback was data loss: the next start rewrote the file
  // from the empty base and orphaned every other tracked pid
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-rtq-"));
  try {
    fs.writeFileSync(path.join(dir, "runtime.json"), '{ "running": { "x": { "pid": 4 } }'); // truncated
    const script = `
      import fs from "node:fs";
      import * as lib from ${JSON.stringify(pathToFileURL(path.join(HUB, "lib.mjs")).href)};
      const a = lib.runtime();
      const quarantined = fs.readdirSync(lib.STORE).filter((f) => f.startsWith("runtime.json.corrupt-")).length;
      fs.writeFileSync(lib.RUNTIME_FILE, "{}"); // valid JSON, missing .running
      const c = lib.runtime();
      const variants = {};
      for (const [name, content] of [["array", "[1,2]"], ["string", '"str"'], ["null", "null"],
        ["runningArray", '{"running":[1]}'], ["runningString", '{"running":"x"}']]) {
        fs.writeFileSync(lib.RUNTIME_FILE, content);
        const rt = lib.runtime();
        variants[name] = { runningIsObj: rt.running && typeof rt.running === "object" && !Array.isArray(rt.running), fileKept: fs.existsSync(lib.RUNTIME_FILE) };
      }
      console.log(JSON.stringify({ aRunning: a.running, quarantined, cRunning: c.running, variants }));
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8", env: { ...process.env, L4E_STORE_DIR: dir }, timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /not readable JSON/, "corruption must be reported loudly");
    const out = JSON.parse(r.stdout.trim());
    assert.deepEqual(out.aRunning, {});
    assert.equal(out.quarantined, 1, "corrupt file must be moved aside, not left to be overwritten");
    assert.deepEqual(out.cRunning, {}, "valid JSON missing .running is coerced, not crashed on");
    // wrong top-level type = corruption (quarantine); wrong .running type = coercion (keep file)
    for (const name of ["array", "string", "null"])
      assert.deepEqual(out.variants[name], { runningIsObj: true, fileKept: false }, `${name}: must quarantine`);
    for (const name of ["runningArray", "runningString"])
      assert.deepEqual(out.variants[name], { runningIsObj: true, fileKept: true }, `${name}: must coerce .running, keep file`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("backupHub copies the seam dirs, not the hub defaults (isolated)", () => {
  // round-4b fix: with L4E_*_DIR active the backup must capture the ACTIVE
  // registry/store — a backup of the untouched hub defaults is a silent lie
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-bak-"));
  let dest = null;
  try {
    fs.mkdirSync(path.join(dir, "tools"));
    fs.writeFileSync(path.join(dir, "tools", "marker.tool.json"), '{"id":"marker"}');
    fs.mkdirSync(path.join(dir, "store", "logs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "store", "ideas.json"), '{"ideas":["SEAMMARKER"]}');
    fs.writeFileSync(path.join(dir, "store", "logs", "noise.log"), "x");
    const out = inStore("bak", null, () => `
      import * as lib from ${JSON.stringify(LIB_URL)};
      console.log(JSON.stringify(lib.backupHub()));
    `, { L4E_TOOLS_DIR: path.join(dir, "tools"), L4E_STORE_DIR: path.join(dir, "store"), L4E_BACKUP_DIR: path.join(dir, "backups") });
    dest = out.dest;
    assert.ok(fs.existsSync(path.join(dest, "tools", "marker.tool.json")), "tools/ must come from the seam dir");
    assert.match(fs.readFileSync(path.join(dest, "store", "ideas.json"), "utf8"), /SEAMMARKER/, "store data must come from the seam dir");
    assert.ok(!fs.existsSync(path.join(dest, "store", "logs")), "logs still excluded");
  } finally {
    if (dest) { try { fs.rmSync(dest, { recursive: true, force: true }); } catch { } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pruneRuntime drops dead-pid records and keeps live ones", () => {
  const rtExisted = fs.existsSync(lib.RUNTIME_FILE);
  const rtSnapshot = rtExisted ? fs.readFileSync(lib.RUNTIME_FILE, "utf8") : null;
  try {
    const rt = lib.runtime();
    rt.running = rt.running || {};
    rt.running["__selftest__-dead"] = { pid: 2147483647, cmd: "x" }; // unallocatable pid
    rt.running["__selftest__-live"] = { pid: process.pid, cmd: "x" };
    lib.saveRuntime(rt);
    assert.ok(lib.pruneRuntime() >= 1, "reports what it reaped");
    const after = lib.runtime().running;
    assert.equal(after["__selftest__-dead"], undefined, "dead record reaped");
    assert.equal(after["__selftest__-live"].pid, process.pid, "live record kept");
  } finally {
    if (rtSnapshot === null) fs.rmSync(lib.RUNTIME_FILE, { force: true });
    else fs.writeFileSync(lib.RUNTIME_FILE, rtSnapshot);
  }
});

test("belt accepts --flag=value form (isolated store)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-fv-"));
  try {
    const r = spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), "idea", "add", "flagtest",
      "--complexity=low", "--mvp=smallest=thing", "--eta=5m"], {
      encoding: "utf8", env: { ...process.env, L4E_STORE_DIR: dir }, timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr);
    const idea = lib.readJson(path.join(dir, "ideas.json"), { ideas: [] }).ideas[0];
    assert.equal(idea.complexity, "low");
    assert.equal(idea.mvp, "smallest=thing", "value keeps everything after the first =");
    assert.equal(idea.eta, "5m");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildIdea linkedActions: live marker, merge-only writes, retired on finish (cleaned up)", async () => {
  // pretty-printed to match writeJson's format — restoring a minified snapshot
  // would reformat the real store on every suite run (noise in git diffs)
  const snapshot = JSON.stringify(lib.loadIdeas(), null, 2) + "\n";
  const manifestPath = path.join(lib.TOOLS_DIR, "__selftest__-la.tool.json");
  let p = null; // buildIdea promise — declared outside try so finally can drain it
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ echo: true }));
    });
  });
  try {
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    fs.writeFileSync(manifestPath, JSON.stringify({
      id: "__selftest__-la", name: "Selftest LA", path: HUB, kind: "service",
      summary: "selftest only", run: { port },
    }));
    const idea = lib.addIdea({ title: "__selftest__ la build" });
    lib.linkIdea(idea.id, "__selftest__-la", "/echo");
    p = lib.buildIdea(idea.id);
    p.catch(() => {}); // if a sync assert below throws, the rejection isn't unhandled
    // the executing marker must be in the store before the first await resolves
    const mid = lib.loadIdeas().ideas.find((i) => i.id === idea.id);
    assert.equal(mid.build?.phase, "executing", "live marker must exist before first await");
    const other = lib.addIdea({ title: "__selftest__ concurrent" });
    const r = await p;
    assert.equal(r.ok, true, r.message);
    const after = lib.loadIdeas().ideas.find((i) => i.id === idea.id);
    assert.equal(after.status, "built");
    assert.equal(after.build.phase, undefined, "marker retired on completion");
    assert.equal(after.build.results.length, 1);
    assert.ok(after.build.results[0].ok && after.build.results[0].executed);
    assert.ok(lib.loadIdeas().ideas.some((i) => i.id === other.id), "concurrent addIdea must survive merge-only writes");
  } finally {
    if (p) { try { await p; } catch { /* assertions already failed — drain so its saveIdea lands before restore */ } }
    await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
    fs.rmSync(manifestPath, { force: true });
    fs.writeFileSync(lib.IDEAS_FILE, snapshot + (snapshot.endsWith("\n") ? "" : "\n"));
    // chain-aware cleanup: dropping a line mid-file would break the next
    // survivor's prev link, so re-anchor each chained survivor on the previous
    // survivor (first survivor loses prev → becomes the new genesis; legacy
    // unchained lines stay verbatim — they're only legal as a prefix anyway)
    const kept = [];
    for (const line of fs.readFileSync(lib.MEMORY_FILE, "utf8").split(/\r?\n/).filter(Boolean)) {
      if (line.includes("__selftest__")) continue;
      let e = null; try { e = JSON.parse(line); } catch { }
      if (e && typeof e.prev === "string") {
        if (kept.length) e.prev = lib.sha256(kept[kept.length - 1]);
        else delete e.prev;
        kept.push(JSON.stringify(e));
      } else kept.push(line);
    }
    fs.writeFileSync(lib.MEMORY_FILE, kept.length ? kept.join("\n") + "\n" : "");
    try {
      const p0 = lib.readJson(lib.P0_MEMORY);
      if (p0?.activityLog) {
        p0.activityLog = p0.activityLog.filter((e) => !String(e.text || "").includes("__selftest__"));
        lib.writeJson(lib.P0_MEMORY, p0);
      }
    } catch { /* E: absent */ }
  }
});

test("belt idea build refuses while a live build marker is fresh (isolated store)", () => {
  // isolated store also removes the old fragility: no snapshot of the real
  // runtime.json (which may not exist on a fresh clone) and no risk of the
  // regression path touching real state — the child can only touch the temp dir
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-guard-"));
  try {
    fs.writeFileSync(path.join(dir, "ideas.json"), JSON.stringify({ ideas: [
      { id: "g1", title: "guard", status: "building", build: { startedAt: new Date().toISOString(), phase: "generating" }, linkedActions: [] },
    ] }));
    const r = spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), "idea", "build", "g1"], {
      encoding: "utf8", timeout: 30000, env: { ...process.env, L4E_STORE_DIR: dir },
    });
    assert.equal(r.status, 1, `expected refusal, got exit ${r.status}: ${r.stdout}`);
    assert.match(r.stderr, /already in flight/);
    assert.match(r.stderr, /belt idea status .+ new/, "must say how to recover");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt dispatches only own commands (prototype keys print usage)", () => {
  for (const cmd of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    const r = spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), cmd], { encoding: "utf8" });
    assert.doesNotMatch(r.stderr, /TypeError|is not a function/, `${cmd} crashed: ${r.stderr}`);
    assert.match(r.stdout + r.stderr, /belt/, `${cmd} should reach usage output`);
    assert.equal(r.status, 1, `${cmd} must exit 1 (usage is an error, not success)`);
  }
});

test("belt idea import validates entries and dedupes within the file (isolated store)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-selftest-"));
  const tmp = path.join(dir, "imp.json");
  try {
    fs.writeFileSync(tmp, JSON.stringify({ ideas: [
      { id: "__selftest__-imp1", title: "ok" },
      { title: "no id" },
      { id: 42, title: "num id" },
      { id: "__selftest__-imp1", title: "in-file dupe" },
      { id: "__selftest__-imp2", title: 123 },
    ] }));
    const r = spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), "idea", "import", tmp], {
      encoding: "utf8", env: { ...process.env, L4E_STORE_DIR: dir },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /imported 2 new/);
    assert.match(r.stdout, /2 skipped/);
    const ids = lib.readJson(path.join(dir, "ideas.json"), { ideas: [] }).ideas
      .filter((i) => String(i.id).startsWith("__selftest__-imp"));
    assert.equal(ids.length, 2, "in-file duplicate must not create a second entry");
    assert.equal(ids.find((i) => i.id === "__selftest__-imp1").title, "ok");
    assert.equal(ids.find((i) => i.id === "__selftest__-imp2").title, "");
    assert.equal(ids.find((i) => i.id === "__selftest__-imp2").status, "new");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP framing: non-object/array lines error; id-carrying notification errors; notifications ignored", async () => {
  const raw = [
    JSON.stringify("just a string"),
    JSON.stringify(123),
    JSON.stringify([{ jsonrpc: "2.0", id: 9, method: "ping" }]), // batch → answered per element
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "selftest", version: "1" } } }),
    JSON.stringify({ jsonrpc: "2.0", id: 7, method: "notifications/initialized" }), // must not hang
    JSON.stringify({ jsonrpc: "2.0", method: "tools/call", params: { name: "belt_list", arguments: {} } }), // notification: no response
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
  ];
  const msgs = await mcpRawSession(raw, [1, 2, 7]);
  assert.equal(msgs.find((m) => m.id === 1).result.serverInfo.name, "live4ever-belt");
  const ping = msgs.find((m) => m.id === 2);
  assert.ok(ping && ping.result && ping.error === undefined, "ping must succeed with a result and no error");
  const n7 = msgs.find((m) => m.id === 7);
  assert.equal(n7.error.code, -32600, "notification method with an id must error, not hang");
  assert.ok(msgs.find((m) => m.id === 9 && !m.error), "batch element answered individually, not swallowed");
  assert.equal(msgs.filter((m) => m.id === null && m.error?.code === -32600).length, 2, "string/number each get one -32600");
  assert.ok(!msgs.some((m) => m.result?.content), "tools/call notification must not execute-and-respond");
});

// raw HTTP with custom headers — lib.httpRequest hardcodes its own and cannot
// carry x-belt-token / Host / Origin overrides, which the serve auth matrix needs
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

test("serve /api/idea-build guards + route/method ordering (isolated store)", async () => {
  // serve runs against a temp store via L4E_STORE_DIR — no snapshot/restore
  // of the real ideas.json, so a live dashboard can't race us either way
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-selftest-"));
  const storeDir = path.join(dir, "store");
  fs.mkdirSync(storeDir);
  const seed = (id, status, build) => ({ id, title: `__selftest__ ${id}`, status, linkedActions: [], ...(build ? { build } : {}) });
  fs.writeFileSync(path.join(storeDir, "ideas.json"), JSON.stringify({ ideas: [
    seed("t-built", "built"),
    seed("t-gen", "building", { startedAt: lib.nowIso(), phase: "generating" }),
    seed("t-exec", "building", { startedAt: lib.nowIso(), phase: "executing" }),
  ] }));
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const serve = spawn(process.execPath, [path.join(HUB, "serve.mjs")], {
    env: { ...process.env, PORT: String(port), L4E_STORE_DIR: storeDir }, stdio: "ignore",
  });
  try {
    for (let i = 0; i < 50 && !(await lib.portOpen(port)); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(await lib.portOpen(port), "serve did not come up on the reserved port");
    const base = `http://127.0.0.1:${port}`;
    // S1: the API is token-gated — read the per-startup token from the seam store
    const token = fs.readFileSync(path.join(storeDir, "dashboard.token"), "utf8").trim();
    assert.match(token, /^[0-9a-f]{64}$/, "token must be a CSPRNG hex string");
    const post = (p, body) => rawHttp("POST", base + p, { body, headers: { "x-belt-token": token } });
    const get = (p) => rawHttp("GET", base + p, { headers: { "x-belt-token": token } });
    let r = await post("/api/idea-build", { id: "t-built" });
    assert.equal(r.status, 400, r.text);
    assert.match(r.text, /already built/);
    r = await post("/api/idea-build", { id: "t-gen" });
    assert.equal(r.status, 409, r.text);
    assert.match(r.text, /in flight \(generating\)/);
    r = await post("/api/idea-build", { id: "t-exec" });
    assert.equal(r.status, 409, r.text);
    assert.match(r.text, /in flight \(executing\)/);
    const seeded = JSON.parse(fs.readFileSync(path.join(storeDir, "ideas.json"), "utf8"));
    assert.equal(seeded.ideas.length, 3, "guards must return before any build starts");
    r = await post("/api/idea-build", { id: "t-nope" });
    assert.equal(r.status, 404, "unknown idea id is 404 (consistent with idea-status/backends)");
    r = await post("/api/idea-build", { id: "t-gen", dryRun: true });
    assert.equal(r.status, 200, `dryRun must bypass the live guard: ${r.text}`);
    assert.equal(r.json.started, true);
    r = await post("/api/idea-status", { id: "t-gen", status: "banana" });
    assert.equal(r.status, 400);
    assert.match(r.text, /status must be one of/);
    r = await get("/api/typo");
    assert.equal(r.status, 404, "unknown route is 404 even on GET");
    r = await get("/api/start");
    assert.equal(r.status, 405, "known POST route on GET is 405");
    assert.equal(r.headers.allow, "POST", "405 carries an Allow header");
    // CSRF guard: a cross-origin form POST cannot set application/json —
    // a tokened POST without a body sends no content-type, like a bare form
    r = await rawHttp("POST", base + "/api/remember", { headers: { "x-belt-token": token } });
    assert.equal(r.status, 415, "POST without application/json must be rejected");
    r = await post("/api/idea", { title: "__selftest__ types", complexity: { a: 1 }, mvp: [1, 2] });
    assert.equal(r.status, 201, r.text);
    const ideaTypes = JSON.parse(fs.readFileSync(path.join(storeDir, "ideas.json"), "utf8"))
      .ideas.find((i) => i.title === "__selftest__ types");
    assert.ok(ideaTypes.complexity === null || typeof ideaTypes.complexity === "string", "object complexity must not persist");
    assert.ok(typeof ideaTypes.mvp === "string" || ideaTypes.mvp == null, "array mvp must be coerced or dropped");
  } finally {
    serve.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("serve auth gate: token, Host and Origin matrix (isolated store)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-selftest-"));
  const storeDir = path.join(dir, "store");
  fs.mkdirSync(storeDir);
  fs.writeFileSync(path.join(storeDir, "ideas.json"), JSON.stringify({ ideas: [] }));
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const serve = spawn(process.execPath, [path.join(HUB, "serve.mjs")], {
    env: { ...process.env, PORT: String(port), L4E_STORE_DIR: storeDir }, stdio: "ignore",
  });
  try {
    for (let i = 0; i < 50 && !(await lib.portOpen(port)); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(await lib.portOpen(port), "serve did not come up on the reserved port");
    const base = `http://127.0.0.1:${port}`;
    const token = fs.readFileSync(path.join(storeDir, "dashboard.token"), "utf8").trim();
    // no token → 401 on GET too (the /api/state any-local-process leak is closed)
    let r = await rawHttp("GET", base + "/api/state");
    assert.equal(r.status, 401, "GET /api/state without token must be 401");
    r = await rawHttp("POST", base + "/api/remember", { body: { text: "x" } });
    assert.equal(r.status, 401, "POST without token must be 401");
    r = await rawHttp("GET", base + "/api/state", { headers: { "x-belt-token": "deadbeef" } });
    assert.equal(r.status, 401, "wrong token must be 401");
    r = await rawHttp("GET", base + "/api/state", { headers: { "x-belt-token": token } });
    assert.equal(r.status, 200, "tokened GET /api/state is 200");
    // DNS-rebinding shape: hostile Host → 403 even with a valid token
    r = await rawHttp("GET", base + "/api/state", { headers: { "x-belt-token": token, Host: `evil.example:${port}` } });
    assert.equal(r.status, 403, "foreign Host must be 403 (rebinding guard)");
    // hostile page POSTing from another origin → 403 even with a valid token
    r = await rawHttp("POST", base + "/api/remember", { body: { text: "x" }, headers: { "x-belt-token": token, Origin: "http://evil.example" } });
    assert.equal(r.status, 403, "foreign Origin must be 403");
    // own-origin Host/Origin pass (allowlist built from the EFFECTIVE port)
    r = await rawHttp("GET", base + "/api/state", { headers: { "x-belt-token": token, Host: `localhost:${port}`, Origin: `http://localhost:${port}` } });
    assert.equal(r.status, 200, "localhost Host/Origin must pass");
    // the page itself is not token-gated (the browser navigates to it) and embeds the token
    r = await rawHttp("GET", base + "/");
    assert.equal(r.status, 200);
    assert.ok(r.text.includes(token), "page must embed the startup token");
    // CSP: a per-startup nonce guards the inline script — 'unsafe-inline' for
    // scripts would make the whole header theater (any injected inline script runs)
    const csp = r.headers["content-security-policy"] || "";
    const nonce = (csp.match(/script-src 'nonce-([^']+)'/) || [])[1];
    assert.ok(nonce, `script-src must carry a nonce, got: ${csp}`);
    assert.ok(!csp.includes("script-src 'unsafe-inline'"), "script-src must not allow unsafe-inline");
    assert.ok(r.text.includes(`<script nonce="${nonce}">`), "the inline script tag must carry the same nonce");
  } finally {
    serve.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("memory audit chain: genesis, tamper detection, concurrent appends (isolated store)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-chain-"));
  const env = { ...process.env, L4E_STORE_DIR: dir, L4E_P0_MEMORY: path.join(dir, "p0-absent.json"), NODE_TEST_CONTEXT: "1" };
  const mem = path.join(dir, "memory.jsonl");
  const LIB = pathToFileURL(path.join(HUB, "lib.mjs")).href;
  try {
    // legacy prefix: pre-chain lines are legal only before the first anchored line
    const legacy = [
      JSON.stringify({ at: "2020-01-01T00:00:00.000Z", by: "legacy", text: "old one" }),
      JSON.stringify({ at: "2020-01-02T00:00:00.000Z", by: "legacy", text: "old two" }),
    ];
    fs.writeFileSync(mem, legacy.join("\n") + "\n");
    const run = (extra) => spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { remember, verifyMemoryChain } from ${JSON.stringify(LIB)};
      ${extra || ""}
      console.log(JSON.stringify(verifyMemoryChain()));
    `], { encoding: "utf8", env, timeout: 60000 });
    const parse = (r) => { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split(/\r?\n/).pop()); };

    // genesis: the first post-upgrade entry anchors on the legacy tail, the
    // chain verifies from that first anchored line, the legacy prefix stays legal
    let v = parse(run(`for (let i = 0; i < 5; i++) remember("chain entry " + i, "selftest", { mirror: false });`));
    assert.deepEqual({ ok: v.ok, entries: v.entries, anchored: v.anchored }, { ok: true, entries: 7, anchored: 5 });

    // tamper: rewriting a chained line breaks the NEXT line's prev link
    const lines = fs.readFileSync(mem, "utf8").split(/\r?\n/).filter(Boolean);
    const pristine = lines.slice();
    lines[3] = lines[3].replace("chain entry", "CHANGED entry");
    fs.writeFileSync(mem, lines.join("\n") + "\n");
    v = parse(run());
    assert.equal(v.ok, false, "tampered line must break the chain");
    assert.equal(v.brokenAt, 5, "break reported at the line whose prev no longer matches the tampered one");

    // restore → ok again (the detector must not be always-fail)
    fs.writeFileSync(mem, pristine.join("\n") + "\n");
    assert.equal(parse(run()).ok, true);

    // concurrent appends: two processes racing remember() must not fork the
    // chain — the memory lock serializes prev-computation + append
    await Promise.all([0, 1].map((k) => new Promise((resolve, reject) => {
      const kid = spawn(process.execPath, ["--input-type=module", "-e", `
        import { remember } from ${JSON.stringify(LIB)};
        for (let i = 0; i < 5; i++) remember("kid ${k} entry " + i, "selftest", { mirror: false });
      `], { env, stdio: "ignore" });
      kid.on("error", reject);
      kid.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`kid ${k} exited ${code}`))));
    })));
    v = parse(run());
    assert.deepEqual({ ok: v.ok, entries: v.entries, anchored: v.anchored }, { ok: true, entries: 17, anchored: 15 },
      "interleaved concurrent appends must stay chained");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt doctor verifies the memory chain (isolated store)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-doctor-"));
  try {
    const env = { ...process.env, L4E_STORE_DIR: dir, NODE_TEST_CONTEXT: "1" };
    const l1 = JSON.stringify({ at: "2020-01-01T00:00:00.000Z", by: "legacy", text: "old" });
    const good = JSON.stringify({ at: "2020-01-02T00:00:00.000Z", by: "belt", text: "chained", prev: lib.sha256(l1) });
    fs.writeFileSync(path.join(dir, "memory.jsonl"), l1 + "\n" + good + "\n");
    // doctor counts live ports as issues, so assert on the chain field, not exit code
    const doc = () => JSON.parse(spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), "doctor", "--json"],
      { encoding: "utf8", env, timeout: 120000 }).stdout);
    let j = doc();
    assert.deepEqual({ ok: j.chain.ok, entries: j.chain.entries, anchored: j.chain.anchored }, { ok: true, entries: 2, anchored: 1 });
    const bad = JSON.stringify({ at: "2020-01-02T00:00:00.000Z", by: "belt", text: "chained", prev: "0".repeat(64) });
    fs.writeFileSync(path.join(dir, "memory.jsonl"), l1 + "\n" + bad + "\n");
    j = doc();
    assert.equal(j.chain.ok, false);
    assert.equal(j.chain.brokenAt, 2);
    assert.ok(j.problems >= 1, "a broken chain must count as a problem");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("restCall confines @file bodies to the hub (isolated registry)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-atfile-"));
  // restCall probes the port before parsing the body, so the fixture tool
  // needs a live listener — the containment refusal must land before any request
  const echo = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); });
  });
  await new Promise((r) => echo.listen(0, "127.0.0.1", r));
  try {
    const toolsDir = path.join(dir, "tools");
    fs.mkdirSync(toolsDir);
    fs.writeFileSync(path.join(toolsDir, "fake.tool.json"), JSON.stringify({
      id: "fake", name: "Fake", path: dir, kind: "service", summary: "selftest only", run: { port: echo.address().port },
    }));
    const outside = path.join(dir, "outside.json");
    fs.writeFileSync(outside, JSON.stringify({ secret: true }));
    // async spawn, not spawnSync: the echo server lives in THIS process, and a
    // synchronous spawn would block the event loop so it could never answer
    const r = await new Promise((resolve, reject) => {
      const kid = spawn(process.execPath, ["--input-type=module", "-e", `
        import { restCall } from ${JSON.stringify(pathToFileURL(path.join(HUB, "lib.mjs")).href)};
        const out = [];
        out.push(await restCall("fake", "POST", "/x", ${JSON.stringify("@" + outside)}));
        out.push(await restCall("fake", "POST", "/x", "@tools/prompt-enhancer.tool.json"));
        out.push(await restCall("fake", "POST", "/x", ${JSON.stringify("@" + outside)}, { allowAnyFile: true }));
        console.log(JSON.stringify(out.map((x) => (x.ok ? "sent" : x.message))));
      `], {
        cwd: HUB, env: { ...process.env, L4E_TOOLS_DIR: toolsDir, L4E_STORE_DIR: dir, NODE_TEST_CONTEXT: "1" },
      });
      let out = "", err = "";
      kid.stdout.setEncoding("utf8"); kid.stderr.setEncoding("utf8");
      kid.stdout.on("data", (d) => { out += d; });
      kid.stderr.on("data", (d) => { err += d; });
      kid.on("error", reject);
      kid.on("exit", (code) => resolve({ status: code, stdout: out, stderr: err }));
    });
    assert.equal(r.status, 0, r.stderr);
    const [refused, inside, waived] = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
    assert.match(refused, /outside the hub/, "@file outside the hub must be refused");
    assert.equal(inside, "sent", "hub-relative @file must pass containment");
    assert.equal(waived, "sent", "allowAnyFile must waive containment");
  } finally {
    await new Promise((r) => { echo.close(r); echo.closeAllConnections?.(); });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildIdea default path retires the marker when the builder cannot start (isolated stores)", () => {
  // first test on the L4E_TOOLS_DIR/L4E_STORE_DIR seams: a fixture registry
  // with a builder on a closed port and no run cmd — ensureUp fails cleanly,
  // nothing spawns, and the real store is never touched
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-selftest-"));
  const toolsDir = path.join(dir, "tools");
  const storeDir = path.join(dir, "store");
  fs.mkdirSync(toolsDir);
  fs.mkdirSync(storeDir);
  fs.writeFileSync(path.join(toolsDir, "drive-app-builder.tool.json"), JSON.stringify({
    id: "drive-app-builder", name: "Fake Builder", path: HUB, kind: "service",
    summary: "selftest only", run: { port: 1 }, // closed port, no run.cmd
  }));
  fs.writeFileSync(path.join(storeDir, "ideas.json"), JSON.stringify({
    ideas: [{ id: "t1", title: "__selftest__ isolated", status: "new", linkedActions: [], createdAt: lib.nowIso() }],
  }));
  const script = `
    import { buildIdea, loadIdeas } from ${JSON.stringify(pathToFileURL(path.join(HUB, "lib.mjs")).href)};
    const r = await buildIdea("t1");
    const idea = loadIdeas().ideas.find((i) => i.id === "t1");
    console.log(JSON.stringify({ ok: r.ok, message: r.message, status: idea.status, build: idea.build }));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8", env: { ...process.env, L4E_TOOLS_DIR: toolsDir, L4E_STORE_DIR: storeDir }, timeout: 60000,
  });
  try {
    assert.equal(r.status, 0, `child failed: ${r.stderr}`);
    const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
    assert.equal(out.ok, false);
    assert.match(out.message, /builder could not start/);
    assert.equal(out.build.phase, "failed", "failBuild must retire the live marker");
    assert.ok(out.build.startedAt, "generating marker must have existed before ensureUp (merged, not replaced)");
    assert.equal(out.status, "new", "failed build stays retryable");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("services-toml --check flags unparsable [services] lines (exit 1)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-selftest-"));
  const out = path.join(dir, "services.toml");
  try {
    await runNode([path.join(HUB, "scripts", "services-toml.mjs"), "--write", "--out", out]);
    assert.ok(fs.existsSync(out), "--write --out must create the file");
    let chk = await runNode([path.join(HUB, "scripts", "services-toml.mjs"), "--check", "--out", out]);
    assert.match(chk, /IN SYNC/);
    // must land INSIDE the [services] section — lines after [models] belong
    // to the preserved models block and are not parsed
    const text = fs.readFileSync(out, "utf8");
    fs.writeFileSync(out, text.replace("[services]\n", "[services]\nbroken line here\n"), "utf8");
    chk = await runNode([path.join(HUB, "scripts", "services-toml.mjs"), "--check", "--out", out]);
    assert.match(chk, /unparsable/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt call --save sanitizes Windows-invalid chars in the output name (cleaned up)", async () => {
  const manifestPath = path.join(lib.TOOLS_DIR, "__selftest__-save.tool.json");
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ saved: true })); });
  });
  const rawName = 'bad<>:"|?*name';
  const cleanName = rawName.replace(/[<>:"|?*\\/]/g, "-");
  const dest = path.join(lib.OUTPUTS_DIR, cleanName);
  try {
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    fs.writeFileSync(manifestPath, JSON.stringify({
      id: "__selftest__-save", name: "Selftest Save", path: HUB, kind: "service",
      summary: "selftest only", run: { port: server.address().port },
    }));
    // async spawn, NOT spawnSync: the echo server lives in this process and
    // a synchronous spawn would block the event loop that answers it
    const out = await runNode([path.join(HUB, "belt.mjs"), "call", "__selftest__-save", "GET", "/x", "--save", rawName]);
    assert.match(out, new RegExp(`saved -> .*${cleanName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.ok(fs.existsSync(dest), "sanitized file must exist in store/outputs");
    assert.match(fs.readFileSync(dest, "utf8"), /"saved": true/);
    // --save=name (=form) must behave identically
    const out2 = await runNode([path.join(HUB, "belt.mjs"), "call", "__selftest__-save", "GET", "/x", "--save=eq-form-name"]);
    assert.match(out2, /saved -> .*eq-form-name/);
    const dest2 = path.join(lib.OUTPUTS_DIR, "eq-form-name");
    assert.ok(fs.existsSync(dest2), "--save=name must write the file");
  } finally {
    await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
    fs.rmSync(manifestPath, { force: true });
    fs.rmSync(dest, { force: true });
    fs.rmSync(path.join(lib.OUTPUTS_DIR, "eq-form-name"), { force: true });
  }
});

function mcpRawSession(lines, expectIds) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(HUB, "mcp", "belt-mcp.mjs")], { stdio: ["pipe", "pipe", "pipe"] });
    let buf = "";
    const responses = [];
    const done = setTimeout(() => { child.kill(); reject(new Error("MCP raw session timeout: " + buf.slice(0, 300))); }, 20000);
    child.stdout.on("data", (c) => {
      buf += c.toString();
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) { try { responses.push(JSON.parse(line)); } catch { /* ignore noise */ } }
      }
      if (expectIds.every((id) => responses.some((r) => r.id === id))) {
        clearTimeout(done);
        child.stdin.end();
        child.on("close", () => { clearTimeout(done); resolve(responses); });
      }
    });
    child.stderr.on("data", (c) => process.stderr.write(c));
    child.on("error", reject);
    for (const l of lines) child.stdin.write(l + "\n");
  });
}

function mcpSession(messages, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(HUB, "mcp", "belt-mcp.mjs")], {
      stdio: ["pipe", "pipe", "pipe"], env: env ? { ...process.env, ...env } : process.env,
    });
    let buf = "";
    const responses = [];
    const done = setTimeout(() => { child.kill(); reject(new Error("MCP session timeout: " + buf.slice(0, 300))); }, 20000);
    child.stdout.on("data", (c) => {
      buf += c.toString();
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) { try { responses.push(JSON.parse(line)); } catch { /* ignore non-JSON noise */ } }
      }
      const need = messages.filter((m) => m.id != null).map((m) => m.id);
      if (need.every((id) => responses.some((r) => r.id === id))) {
        clearTimeout(done);
        child.stdin.end();
        child.on("close", () => { clearTimeout(done); resolve(responses); });
      }
    });
    child.stderr.on("data", (c) => process.stderr.write(c));
    child.on("error", reject);
    for (const m of messages) child.stdin.write(JSON.stringify(m) + "\n");
  });
}

// async child: in-process fake HTTP servers can never answer while spawnSync
// blocks the event loop — anything whose child talks to a test-process server
// must spawn asynchronously
function runNodeAsync(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      env: { ...process.env, NODE_TEST_CONTEXT: "1", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", reject);
    const t = setTimeout(() => { child.kill(); reject(new Error("runNodeAsync timeout: " + stderr.slice(0, 200))); }, 30000);
    child.on("close", (status) => { clearTimeout(t); resolve({ status, stdout, stderr }); });
  });
}

function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 || code === 1 ? resolve(out) : reject(new Error(`exit ${code}: ${out}\n${err}`))));
  });
}

// ---- round-6 additions: MCP error-shape contract, lib in-flight guard, micro-guards ----

test("MCP handler validation: thrown need() vs returned {error} shapes", async () => {
  // pins both dispatch error shapes: thrown → isError:true "error: …";
  // returned {error} → no isError, JSON text. All reject before any store/
  // network side effect — belt_llm proves it (LM Studio may be live; a
  // regression would hang this session instead of failing fast).
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "selftest", version: "1" } } };
  const notif = { jsonrpc: "2.0", method: "notifications/initialized" };
  const call = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  const msgs = await mcpSession([
    init, notif,
    call(2, "belt_call", { id: "x", path: "/x" }),
    call(3, "idea_add", { title: "t", complexity: "banana" }),
    call(4, "belt_llm", { prompt: "" }),
    call(5, "remember", { text: "   " }),
    call(6, "idea_link", { id: "x" }),
    call(7, "constructor", {}), // prototype lookup must NOT resolve to Object()
  ]);
  const r2 = msgs.find((m) => m.id === 2).result;
  assert.equal(r2.isError, true);
  assert.match(r2.content[0].text, /method is required/);
  const r3 = msgs.find((m) => m.id === 3).result;
  assert.ok(!r3.isError, "returned {error} must not be flagged isError");
  assert.match(JSON.parse(r3.content[0].text).error, /complexity must be low\|med\|high/);
  for (const [id, re] of [[4, /prompt is required/], [5, /text is required/], [6, /tool is required/]]) {
    const r = msgs.find((m) => m.id === id).result;
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, re);
  }
  const r7 = msgs.find((m) => m.id === 7);
  assert.equal(r7.error?.code, -32602, "prototype-name tool must be 'unknown tool', not a bogus Object() success");
});

test("MCP idea_build hits the lib in-flight guard; string-'false' flags stay false (isolated)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-mcpguard-"));
  try {
    fs.mkdirSync(path.join(dir, "tools"));
    fs.writeFileSync(path.join(dir, "tools", "drive-app-builder.tool.json"), JSON.stringify({
      id: "drive-app-builder", name: "Fake Builder", path: dir, kind: "service",
      summary: "selftest only", run: { port: 1 }, // closed port, no run.cmd
    }));
    const now = new Date().toISOString();
    fs.writeFileSync(path.join(dir, "ideas.json"), JSON.stringify({ ideas: [
      { id: "g1", title: "fresh", status: "building", linkedActions: [], createdAt: now, build: { phase: "generating", startedAt: now } },
      { id: "g2", title: "new", status: "new", linkedActions: [], createdAt: now },
    ] }));
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "selftest", version: "1" } } };
    const notif = { jsonrpc: "2.0", method: "notifications/initialized" };
    const msgs = await mcpSession([
      init, notif,
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "idea_build", arguments: { id: "g1" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "idea_build", arguments: { id: "g2", dryRun: "false" } } },
    ], {
      L4E_TOOLS_DIR: path.join(dir, "tools"), L4E_STORE_DIR: dir,
      L4E_P0_MEMORY: path.join(dir, "p0-absent.json"), NODE_TEST_CONTEXT: "1",
    });
    // the 5c MCP-bypass regression: MCP idea_build must hit the lib guard
    assert.match(msgs.find((m) => m.id === 2).result.content[0].text, /already in flight/);
    // pre-5c: !!"false" → truthy → dryRun → ok:true prompt. Now: real attempt, builder unreachable.
    assert.match(msgs.find((m) => m.id === 3).result.content[0].text, /builder could not start/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("lib buildIdea in-flight guard: fresh refuses, dryRun bypasses, stale expires (isolated)", () => {
  const out = inStore("infl", (dir) => {
    fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
    fs.writeFileSync(path.join(dir, "tools", "drive-app-builder.tool.json"), JSON.stringify({
      id: "drive-app-builder", name: "Fake Builder", path: dir, kind: "service",
      summary: "selftest only", run: { port: 1 },
    }));
    const now = new Date().toISOString();
    const stale = new Date(Date.now() - 46 * 60 * 1000).toISOString();
    fs.writeFileSync(path.join(dir, "ideas.json"), JSON.stringify({ ideas: [
      { id: "g1", title: "fresh", status: "building", linkedActions: [], createdAt: now, build: { phase: "generating", startedAt: now } },
      { id: "g2", title: "stale", status: "building", linkedActions: [], createdAt: stale, build: { phase: "generating", startedAt: stale } },
    ] }));
  }, () => `
    import { buildIdea, loadIdeas } from ${JSON.stringify(LIB_URL)};
    const fresh = await buildIdea("g1");
    const g1 = () => loadIdeas().ideas.find((i) => i.id === "g1");
    const dry = await buildIdea("g1", { dryRun: true });
    const stale = await buildIdea("g2");
    console.log(JSON.stringify({
      freshOk: fresh.ok, freshMsg: fresh.message,
      g1phase: g1().build.phase,
      dryOk: dry.ok, dryDryRun: dry.dryRun,
      staleOk: stale.ok, staleMsg: stale.message,
      g2phase: loadIdeas().ideas.find((i) => i.id === "g2").build.phase,
    }));
  `, (dir) => ({ L4E_TOOLS_DIR: path.join(dir, "tools") }));
  assert.equal(out.freshOk, false);
  assert.match(out.freshMsg, /already in flight/);
  assert.equal(out.g1phase, "generating", "refusal must not touch the live marker");
  assert.equal(out.dryOk, true);
  assert.equal(out.dryDryRun, true, "dryRun must bypass the guard (probe, not a build)");
  assert.equal(out.staleOk, false);
  assert.match(out.staleMsg, /builder could not start/, "45-min-old marker must expire and allow a retry");
  assert.equal(out.g2phase, "failed", "stale marker retired by the failed retry");
});

test("round-5c micro-guards: log-path traversal, remember empty, memoryTail bounds", () => {
  assert.equal(lib.toolLogPath("../../evil"), path.join(lib.LOGS_DIR, "evil.log"));
  const out = inStore("micro", (dir) => {
    fs.writeFileSync(path.join(dir, "memory.jsonl"),
      [1, 2, 3].map((i) => JSON.stringify({ at: "t", by: "t", text: `e${i}` })).join("\n") + "\n");
  }, () => `
    import fs from "node:fs";
    import path from "node:path";
    import { remember, memoryTail } from ${JSON.stringify(LIB_URL)};
    const e1 = remember("", "t");
    const e2 = remember("   ", "t");
    const lines = fs.readFileSync(path.join(process.env.L4E_STORE_DIR, "memory.jsonl"), "utf8").trim().split("\\n").length;
    console.log(JSON.stringify({
      e1: e1.ok, e2: e2.ok, lines,
      neg: memoryTail(-3).map((e) => e.text),
      str: memoryTail("2").map((e) => e.text),
    }));
  `);
  assert.equal(out.e1, false, "remember('') must refuse");
  assert.equal(out.e2, false, "remember('   ') must refuse");
  assert.equal(out.lines, 3, "refusals must not append");
  assert.deepEqual(out.neg, ["e3"], "memoryTail(-3) clamps to the last 1 (pre-5c: slice(3) → none)");
  assert.deepEqual(out.str, ["e2", "e3"], "memoryTail('2') coerces the string");
});

test("ensureUp coerces string timeoutMs (isolated fixture)", () => {
  // pre-5c: Date.now() + "1000" was string concat → deadline in the epoch
  // ∞ → infinite poll until the 30s spawn kill. Fixture needs BOTH a closed
  // port and a live run.cmd — the poll loop is only reached after startTool.
  const out = inStore("timeout", (dir) => {
    fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
    fs.writeFileSync(path.join(dir, "tools", "slowtool.tool.json"), JSON.stringify({
      id: "slowtool", name: "Slow", path: HUB, kind: "service", summary: "selftest only",
      run: { port: 1, argv: ["node", "-e", "setTimeout(()=>{},4000)"] }, // closed port; sleeper self-expires (cwd=HUB so the temp dir stays deletable)
    }));
  }, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    const t0 = Date.now();
    const r = await lib.ensureUp("slowtool", { timeoutMs: "1000" });
    console.log(JSON.stringify({ ok: r.ok, message: r.message, ms: Date.now() - t0 }));
  `, (dir) => ({ L4E_TOOLS_DIR: path.join(dir, "tools") }));
  assert.equal(out.ok, false);
  assert.match(out.message, /did not come up within 1s/, "string timeoutMs must coerce to a number");
  assert.ok(out.ms < 10000, `poll loop must not run away (took ${out.ms}ms)`);
});

// ---- round-7: round-6 CLI guards + services-toml honest --check + belt-add ----

function seamEnv(dir, extra) {
  return {
    ...process.env, L4E_STORE_DIR: dir,
    L4E_P0_MEMORY: path.join(dir, "p0-absent.json"), NODE_TEST_CONTEXT: "1", ...extra,
  };
}

test("belt CLI usage errors exit 1 (unknown cmd, idea/output subs, llm flag-first)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-usage-"));
  const belt = (...args) => spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), ...args],
    { encoding: "utf8", env: seamEnv(dir), timeout: 30000 });
  try {
    let r = belt("bogus-command");
    assert.equal(r.status, 1, "unknown command must exit 1 (pre-round-6: 0)");
    assert.match(r.stdout, /usage:/);
    r = belt("idea", "bogus-sub");
    assert.equal(r.status, 1); assert.match(r.stderr, /^usage: belt idea/);
    r = belt("idea");
    assert.equal(r.status, 1); assert.match(r.stderr, /^usage: belt idea/);
    r = belt("output", "bogus-sub");
    assert.equal(r.status, 1); assert.match(r.stderr, /^usage: belt output/);
    // pre-fix: "--model" became the prompt → real LM Studio round-trip; the
    // guard fires pre-network, so this case doubles as a no-network guarantee
    r = belt("llm", "--model", "foo");
    assert.equal(r.status, 1); assert.match(r.stderr, /prompt comes first/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt idea status without state is refused and does not mutate the store", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-istat-"));
  try {
    fs.writeFileSync(path.join(dir, "ideas.json"), JSON.stringify({
      ideas: [{ id: "s1", title: "t", status: "new", linkedActions: [] }],
    }));
    const r = spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), "idea", "status", "s1"],
      { encoding: "utf8", env: seamEnv(dir), timeout: 30000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /usage: belt idea status <idea-id> <new-status>/);
    const ideas = lib.readJson(path.join(dir, "ideas.json"), { ideas: [] }).ideas;
    assert.equal(ideas[0].status, "new", "pre-fix: silently flipped to 'noted' and exited 0");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt idea build with flags in the id slot is refused (no detached self-dispatch)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-ibuild-"));
  const belt = (...args) => spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), ...args],
    { encoding: "utf8", env: seamEnv(dir), timeout: 30000 });
  try {
    for (const args of [["idea", "build", "--async"], ["idea", "build"], ["idea", "build", "--dry-run"]]) {
      const r = belt(...args);
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stderr, /usage: belt idea build <idea-id>/, args.join(" "));
    }
    // the guard must fire BEFORE dispatchBuild's mkdirSync — pre-fix,
    // `idea build --async` (no id) re-dispatched itself detached forever
    assert.ok(!fs.existsSync(path.join(dir, "logs")), "no store/logs may be created");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt idea export rejects flag-shaped dest (no ./--out pollution)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-iexp-"));
  try {
    const r = spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), "idea", "export", "--out", "foo"],
      { encoding: "utf8", env: seamEnv(dir), cwd: dir, timeout: 30000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /usage: belt idea export/);
    assert.ok(!fs.existsSync(path.join(dir, "--out")), "pre-fix: wrote a literal ./--out file");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt top-level catch-all prints one clean line, no stack (EISDIR export dest)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-catch-"));
  try {
    const destDir = path.join(dir, "adir");
    fs.mkdirSync(destDir);
    const r = spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), "idea", "export", destDir],
      { encoding: "utf8", env: seamEnv(dir), cwd: dir, timeout: 30000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^belt idea: EISDIR/m);
    assert.doesNotMatch(r.stderr, /^\s+at /m, "no stack dump — one clean error line");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt remember/memory accept --flag=value form (isolated store)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-feq-"));
  const belt = (...args) => spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), ...args],
    { encoding: "utf8", env: seamEnv(dir), timeout: 30000 });
  try {
    const r1 = belt("remember", "hi there", "--tool=shunt", "--kind=note");
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /remembered \[tool:shunt\] \[kind:note\]/);
    const lines = fs.readFileSync(path.join(dir, "memory.jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
    const last = lines[lines.length - 1];
    assert.equal(last.text, "hi there", "pre-fix: text was 'hi there --tool=shunt --kind=note'");
    assert.equal(last.tool, "shunt");
    assert.equal(last.kind, "note");
    const r2 = belt("memory", "--tool=shunt", "--grep=there");
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /\[shunt\].*hi there/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt idea import quarantines linkedActions unless --trust (seam fixtures)", () => {
  // S3: linkedActions are executable routes — an imported file is untrusted,
  // so actions are stripped (loudly, with a count) unless --trust, and even
  // --trust drops actions whose tool isn't in the registry
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-imp-"));
  try {
    const toolsDir = path.join(dir, "tools");
    fs.mkdirSync(toolsDir);
    fs.writeFileSync(path.join(toolsDir, "known.tool.json"), JSON.stringify({
      id: "known", name: "K", path: HUB, kind: "service", summary: "s", run: { port: 1 },
    }));
    const env = seamEnv(dir, { L4E_TOOLS_DIR: toolsDir });
    const belt = (...args) => spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), ...args], { encoding: "utf8", env, timeout: 60000 });
    const mk = (file, id) => fs.writeFileSync(path.join(dir, file), JSON.stringify({
      ideas: [{ id, title: "t", linkedActions: [{ tool: "known", action: "/a" }, { tool: "ghost", action: "/b" }] }],
    }));
    mk("plain.json", "i1");
    let r = belt("idea", "import", path.join(dir, "plain.json"));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /2 linkedActions stripped/, `strip count must be printed: ${r.stdout}`);
    assert.equal(lib.readJson(path.join(dir, "ideas.json"), { ideas: [] }).ideas.find((i) => i.id === "i1").linkedActions.length, 0);
    mk("trust.json", "i2");
    r = belt("idea", "import", path.join(dir, "trust.json"), "--trust");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /1 linkedActions dropped: unknown tool/, `unknown tool must be dropped: ${r.stdout}`);
    const kept = lib.readJson(path.join(dir, "ideas.json"), { ideas: [] }).ideas.find((i) => i.id === "i2").linkedActions;
    assert.equal(kept.length, 1);
    assert.equal(kept[0].tool, "known");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt start --all / stop --all exit 1 on failures (seam fixtures, no real tools)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-all-"));
  const toolsDir = path.join(dir, "tools");
  let sleeper = null;
  try {
    fs.mkdirSync(toolsDir);
    fs.writeFileSync(path.join(toolsDir, "ghost.tool.json"), JSON.stringify({
      id: "ghost", name: "Ghost", path: path.join(dir, "no-such-dir"), kind: "service",
      summary: "selftest only", run: { argv: ["node", "-e", "0"] }, // fails at the cwd check, before any spawn
    }));
    const env = seamEnv(dir, { L4E_TOOLS_DIR: toolsDir });
    const belt = (...args) => spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), ...args],
      { encoding: "utf8", env, timeout: 60000 });
    const r1 = belt("start", "--all");
    assert.equal(r1.status, 1, "all-failed start --all must exit 1 (pre-fix: 0)");
    assert.match(r1.stdout, /ghost: path missing/);
    // stop --all: live pid whose cmdline can't match the record → identity
    // gate refuses the kill. Sleeper pid (NOT process.pid): if the CIM probe
    // ever fails open, taskkill hits the throwaway sleeper, never the runner.
    sleeper = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { windowsHide: true, stdio: "ignore" });
    fs.writeFileSync(path.join(dir, "runtime.json"), JSON.stringify({
      running: { ghost: { pid: sleeper.pid, cmd: "__no_such_cmd__", startedAt: lib.nowIso() } },
    }));
    const r2 = belt("stop", "--all");
    assert.equal(r2.status, 1, "refused stop must exit 1 (pre-fix: 0)");
    assert.match(r2.stdout, /NOT killed/);
    const rt = lib.readJson(path.join(dir, "runtime.json"), { running: {} });
    assert.ok(!rt.running.ghost, "refused record must be cleared");
  } finally {
    if (sleeper) sleeper.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("services-toml --check flags hand-written content --write would drop", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-stoml-"));
  const out = path.join(dir, "services.toml");
  const script = path.join(HUB, "scripts", "services-toml.mjs");
  try {
    await runNode([script, "--write", "--out", out]);
    assert.match(await runNode([script, "--check", "--out", out]), /IN SYNC/);
    const base = fs.readFileSync(out, "utf8");
    const mutate = async (text) => {
      fs.writeFileSync(out, text);
      const chk = await runNode([script, "--check", "--out", out]);
      return chk;
    };
    // (a) comment inside [services] — parseServices skips it, only droppableContent catches it
    let chk = await mutate(base.replace("[services]\n", "[services]\n# LAN override: 192.168.1.5\n"));
    assert.match(chk, /would be dropped by --write: # LAN override/);
    // (b) preamble differing from the generated header
    chk = await mutate(base.replace("# services.toml — APL inter-product service discovery", "# hand-tweaked"));
    assert.match(chk, /would be dropped by --write: # hand-tweaked/);
    // (c) foreign table
    chk = await mutate(base + '[peers]\nlan = "http://x"\n');
    assert.match(chk, /would be dropped by --write: \[peers\] lan = "http:\/\/x"/);
    // (d) negative: a note contiguous with the [models] doc block is PRESERVED
    chk = await mutate(base.replace(
      "# Uncomment a key to pin; leave it commented to let discovery decide.",
      "# Uncomment a key to pin; leave it commented to let discovery decide.\n# my model note"));
    assert.match(chk, /IN SYNC/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("services-toml --write is idempotent; backups pid-suffixed; models doc survives", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-stid-"));
  const out = path.join(dir, "services.toml");
  const script = path.join(HUB, "scripts", "services-toml.mjs");
  try {
    await runNode([script, "--write", "--out", out]);
    const first = fs.readFileSync(out, "utf8");
    assert.match(await runNode([script, "--check", "--out", out]), /IN SYNC/);
    await runNode([script, "--write", "--out", out]);
    assert.match(await runNode([script, "--check", "--out", out]), /IN SYNC/, "re-write must stay in sync");
    const files = fs.readdirSync(dir);
    const baks = files.filter((f) => /^services\.toml\.bak-\d{14}-\d+$/.test(f));
    assert.equal(baks.length, 1, `exactly one pid-suffixed backup, got: ${baks}`);
    assert.equal(fs.readFileSync(path.join(dir, baks[0]), "utf8"), first, "backup holds the previous file");
    assert.ok(!files.some((f) => f.includes(".tmp")), "no tmp residue");
    const final = fs.readFileSync(out, "utf8");
    assert.equal((final.match(/# ---- Fleet model-defaults table/g) || []).length, 1,
      "banner must not stack across re-writes (pre-fix: separator + preserved block duplicated)");
    // a custom note inside the preserved doc block survives a re-write
    fs.writeFileSync(out, final.replace(
      "# Uncomment a key to pin; leave it commented to let discovery decide.",
      "# Uncomment a key to pin; leave it commented to let discovery decide.\n# custom note"));
    await runNode([script, "--write", "--out", out]);
    assert.match(fs.readFileSync(out, "utf8"), /# custom note/);
    assert.match(await runNode([script, "--check", "--out", out]), /IN SYNC/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("services-toml readExisting: unreadable target is not 'absent' (exit 2)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-sterr-"));
  const script = path.join(HUB, "scripts", "services-toml.mjs");
  try {
    const asDir = path.join(dir, "target.toml"); // directory where a file is expected → EISDIR, not ENOENT
    fs.mkdirSync(asDir);
    let r = spawnSync(process.execPath, [script, "--check", "--out", asDir], { encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /cannot read .*refusing to proceed/);
    r = spawnSync(process.execPath, [script, "--write", "--out", asDir], { encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.deepEqual(fs.readdirSync(asDir), [], "no backup/tmp may be created");
    r = spawnSync(process.execPath, [script, "--check", "--out", path.join(dir, "missing.toml")], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /DRIFT: target file does not exist/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- round 8: header-comment tolerance, empty foreign table, expectedPid guard ----

test("services-toml: trailing comments on table headers don't hide the table", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-sthdr-"));
  const out = path.join(dir, "services.toml");
  const script = path.join(HUB, "scripts", "services-toml.mjs");
  try {
    await runNode([script, "--write", "--out", out]);
    const base = fs.readFileSync(out, "utf8");
    // a pin under a commented [models] header is exactly the non-derivable data
    // --write promises to preserve (pre-fix: header regex missed it, pin silently replaced)
    fs.writeFileSync(out, base.replace("[models]\n", '[models] # operator pins\ndevelopment = "my-pinned-model"\n'));
    assert.match(await runNode([script, "--check", "--out", out]), /IN SYNC/);
    await runNode([script, "--write", "--out", out]);
    assert.match(fs.readFileSync(out, "utf8"), /development = "my-pinned-model"/, "--write must preserve the pin");
    // commented [services] header must still parse (pre-fix: false DRIFT on every key)
    fs.writeFileSync(out, base.replace("[services]\n", "[services] # generated\n"));
    assert.match(await runNode([script, "--check", "--out", out]), /IN SYNC/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("services-toml: [models]#nospace preserved; [models] inside multiline string ignored", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-stns-"));
  const out = path.join(dir, "services.toml");
  const script = path.join(HUB, "scripts", "services-toml.mjs");
  try {
    await runNode([script, "--write", "--out", out]);
    const base = fs.readFileSync(out, "utf8");
    // zero space before # is valid TOML — the pin must survive --write
    fs.writeFileSync(out, base.replace("[models]\n", '[models]#operator pin\ndevelopment = "my-pinned-model"\n'));
    assert.match(await runNode([script, "--check", "--out", out]), /IN SYNC/);
    await runNode([script, "--write", "--out", out]);
    assert.match(fs.readFileSync(out, "utf8"), /development = "my-pinned-model"/);
    // a bare [models] line inside a multi-line string is NOT the section header
    fs.writeFileSync(out, [
      'note = """', "[models]", 'evil = "y"', '"""',
      "[services]", 'development = "http://127.0.0.1:8767"',
      "[models]", 'development = "real-pin"', "",
    ].join("\n"));
    await runNode([script, "--write", "--out", out]);
    const after = fs.readFileSync(out, "utf8");
    assert.match(after, /development = "real-pin"/, "real [models] section preserved");
    assert.ok(!after.includes('evil = "y"'), "fake header inside multiline string must not be treated as [models]");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("services-toml --check flags an empty foreign table", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-stempty-"));
  const out = path.join(dir, "services.toml");
  const script = path.join(HUB, "scripts", "services-toml.mjs");
  try {
    await runNode([script, "--write", "--out", out]);
    fs.writeFileSync(out, fs.readFileSync(out, "utf8") + "\n[empty]\n");
    assert.match(await runNode([script, "--check", "--out", out]), /would be dropped by --write: \[empty\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("dropRuntimeRecord(id, expectedPid) spares a record replaced mid-kill", () => {
  const out = inStore("droprtpid", (dir) => fs.writeFileSync(path.join(dir, "runtime.json"),
    JSON.stringify({ running: { t: { pid: 424242, cmd: "x" } } })), () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs";
    import path from "node:path";
    const rt = () => JSON.parse(fs.readFileSync(path.join(process.env.L4E_STORE_DIR, "runtime.json"), "utf8"));
    lib.dropRuntimeRecord("t", 999999); // stale snapshot pid — record was replaced, keep it
    const kept = rt().running?.t?.pid ?? null;
    lib.dropRuntimeRecord("t", 424242); // matching pid — deletes
    console.log(JSON.stringify({ kept, gone: rt().running?.t === undefined }));
  `);
  assert.equal(out.kept, 424242, "wrong expectedPid must not delete the record");
  assert.ok(out.gone, "matching expectedPid deletes");
});

// ---- round 9: MCP framing, LLM model guard, store-shape quarantine, tails ----

test("MCP: JSON-RPC batch answered per element; null-id request rejected", async () => {
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "ping" },
    [{ jsonrpc: "2.0", id: 3, method: "ping" }, { jsonrpc: "2.0", id: 4, method: "ping" }, { jsonrpc: "2.0", id: null, method: "ping" }],
    { jsonrpc: "2.0", id: null, method: "ping" },
  ];
  const got = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(HUB, "mcp", "belt-mcp.mjs")], { stdio: ["pipe", "pipe", "pipe"] });
    const responses = [];
    const t = setTimeout(() => { child.kill(); reject(new Error("MCP batch timeout: " + JSON.stringify(responses))); }, 15000);
    let buf = "";
    child.stdout.on("data", (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) { try { responses.push(JSON.parse(l)); } catch { /* noise */ } } }
      if ([1, 3, 4].every((id) => responses.some((r) => r.id === id)) && responses.filter((r) => r.id === null).length >= 2) {
        clearTimeout(t); child.stdin.end(); child.on("close", () => resolve(responses));
      }
    });
    child.on("error", reject);
    for (const m of lines) child.stdin.write(JSON.stringify(m) + "\n");
  });
  assert.ok(got.find((r) => r.id === 1 && !r.error), "ping 1 answered");
  assert.ok(got.find((r) => r.id === 3 && !r.error), "batch element 3 answered individually");
  assert.ok(got.find((r) => r.id === 4 && !r.error), "batch element 4 answered individually");
  const nulls = got.filter((r) => r.id === null);
  assert.equal(nulls.length, 2, "null-id answered standalone AND inside a batch (pre-fix: batch element silently swallowed → client hang)");
  assert.ok(nulls.every((r) => r.error.code === -32600), "both null-id rejections are -32600");
});

test("MCP belt_call rejects the CLI-only @file body form", async () => {
  const rs = await mcpSession([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "belt_call", arguments: { id: "nope", method: "POST", path: "/x", body: "@C:\\Windows\\win.ini" } } },
  ]);
  const r = rs.find((x) => x.id === 1);
  assert.match(r.result.content[0].text, /must be a JSON object/, "@file must not read server files over MCP");
});

test("llmChat refuses models the backend does not have (fake backends via seam)", async () => {
  const lm = http.createServer((req, res) => {
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "m-a" }, { id: "empty-m" }] }));
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const model = JSON.parse(b).model;
      res.end(JSON.stringify({ choices: [{ message: { content: model === "empty-m" ? "" : "lm-answer" }, finish_reason: "stop" }] }));
    });
  });
  const oll = http.createServer((req, res) => {
    if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "ollama-only" }] }));
    req.on("data", () => {});
    req.on("end", () => res.end(JSON.stringify({ message: { content: "oll-answer" } })));
  });
  await new Promise((r) => lm.listen(0, "127.0.0.1", r));
  await new Promise((r) => oll.listen(0, "127.0.0.1", r));
  try {
    const r = await runNodeAsync(["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      const r1 = await lib.llmChat("hi", { model: "not-loaded-anywhere" });
      const r2 = await lib.llmChat("hi");
      const r3 = await lib.llmChat("hi", { model: "ollama-only" });
      const r4 = await lib.llmChat("hi", { model: "empty-m" });
      console.log(JSON.stringify({
        r1: { ok: r1.ok, msg: r1.message || "" }, r2: { ok: r2.ok, backend: r2.backend, text: r2.text },
        r3: { ok: r3.ok, backend: r3.backend }, r4: { ok: r4.ok, msg: r4.message || "" } }));
    `], {
      L4E_LMSTUDIO_BASE: `http://127.0.0.1:${lm.address().port}`,
      L4E_OLLAMA_BASE: `http://127.0.0.1:${oll.address().port}`,
      // hermetic: empty store = no approved halogen rungs joining this ladder
      L4E_STORE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "l4e-llmempty-")),
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.equal(out.r1.ok, false, "unknown model must not be POSTed anywhere (Ollama would auto-pull)");
    assert.match(out.r1.msg, /not loaded/);
    assert.deepEqual([out.r2.ok, out.r2.backend, out.r2.text], [true, "lmstudio", "lm-answer"]);
    assert.deepEqual([out.r3.ok, out.r3.backend], [true, "ollama"], "model Ollama has is served by Ollama");
    assert.equal(out.r4.ok, false, "empty answer is not success");
    assert.match(out.r4.msg, /empty/);
  } finally {
    lm.close(); oll.close();
  }
});

test("loadIdeas quarantines a mis-shaped ideas.json instead of wedging consumers", () => {
  const out = inStore("ideasshape", (dir) => fs.writeFileSync(path.join(dir, "ideas.json"), "{}"), () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs";
    const store = lib.loadIdeas();
    const quarantined = fs.readdirSync(process.env.L4E_STORE_DIR).filter((f) => f.startsWith("ideas.json.corrupt-"));
    const idea = lib.addIdea({ title: "__selftest__ recovery", mvp: "x", eta: "1m" });
    console.log(JSON.stringify({ ideas: store.ideas.length, quarantined: quarantined.length, added: idea.id.startsWith("idea-") }));
  `);
  assert.equal(out.ideas, 0);
  assert.equal(out.quarantined, 1, "mis-shaped file moved aside, not silently ignored");
  assert.ok(out.added, "idea pipeline usable after quarantine");
});

test("belt idea import sanitizes status and strips build markers", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-imp-"));
  const belt = (...args) => spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), ...args], { encoding: "utf8", env: seamEnv(dir), timeout: 30000 });
  try {
    const file = path.join(dir, "in.json");
    fs.writeFileSync(file, JSON.stringify({ ideas: [
      { id: "h1", title: "t", status: 77 },
      { id: "h2", title: "u", status: "new", build: { phase: "generating", startedAt: "2100-01-01T00:00:00Z" } },
      { id: "h3", title: "v", status: "building", linkedActions: "oops" },
    ] }));
    const r = belt("idea", "import", file);
    assert.equal(r.status, 0, r.stderr);
    const store = JSON.parse(fs.readFileSync(path.join(dir, "ideas.json"), "utf8"));
    assert.equal(store.ideas.find((i) => i.id === "h1").status, "new", "non-string status coerced");
    assert.equal(store.ideas.find((i) => i.id === "h2").build, undefined, "imported build marker stripped (future startedAt would wedge the guard)");
    const h3 = store.ideas.find((i) => i.id === "h3");
    assert.deepEqual(h3.linkedActions, [], "non-array linkedActions coerced on import");
    assert.equal(h3.status, "new", "building coerced — the build marker is stripped, nothing is actually building");
    const list = belt("idea", "list");
    assert.equal(list.status, 0, "list must not crash on imported entries");
    // a hand-edited store can still carry a non-array — linkIdea must survive it
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "ideas.json"), "utf8"));
    raw.ideas.find((i) => i.id === "h3").linkedActions = "oops";
    fs.writeFileSync(path.join(dir, "ideas.json"), JSON.stringify(raw));
    const link = belt("idea", "link", "h3", "demo", "/x");
    assert.equal(link.status, 0, `linkIdea must coerce a non-array linkedActions, not crash: ${link.stderr}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("tailLog reads only the tail of a large log", () => {
  const out = inStore("tailbig", (dir) => {
    fs.mkdirSync(path.join(dir, "logs"));
    const lines = [];
    for (let i = 0; i < 20000; i++) lines.push(`line-${i} ${"x".repeat(50)}`);
    fs.writeFileSync(path.join(dir, "logs", "bigtool.log"), lines.join("\n"));
  }, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    const t = await lib.tailLog("bigtool", 3);
    const lines = t.split("\\n");
    console.log(JSON.stringify({ last: lines[lines.length - 1], count: lines.length }));
  `);
  assert.equal(out.count, 3);
  assert.match(out.last, /^line-19999/);
});

test("restCall treats 3xx as not-ok", async () => {
  const srv = http.createServer((req, res) => { res.statusCode = 302; res.setHeader("location", "/elsewhere"); res.end(""); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-3xx-"));
  try {
    fs.writeFileSync(path.join(dir, "redir.tool.json"), JSON.stringify({ id: "redir", name: "R", path: HUB, kind: "service", summary: "s", run: { port: srv.address().port } }));
    const r = await runNodeAsync(["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      const r = await lib.restCall("redir", "GET", "/");
      console.log(JSON.stringify({ ok: r.ok, status: r.status }));
    `], { L4E_TOOLS_DIR: dir });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.equal(out.status, 302);
    assert.equal(out.ok, false, "3xx must not report success with an empty body");
  } finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("writeJson: rename blocked by a held-open target fails after retries, leaves no tmp", () => {
  const out = inStore("wjperm", null, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs"; import path from "node:path";
    const p = path.join(process.env.L4E_STORE_DIR, "locked.json");
    lib.writeJson(p, { v: 1 });
    const fd = fs.openSync(p, "r"); // Windows: rename over an open handle fails EPERM
    let threw = null;
    try { lib.writeJson(p, { v: 2 }); } catch (e) { threw = e.code; }
    const residue = fs.readdirSync(process.env.L4E_STORE_DIR).filter((f) => f.includes(".tmp-"));
    const content = JSON.parse(fs.readFileSync(p, "utf8")).v;
    fs.closeSync(fd);
    lib.writeJson(p, { v: 3 });
    console.log(JSON.stringify({ threw, residue, content, after: JSON.parse(fs.readFileSync(p, "utf8")).v }));
  `);
  assert.equal(out.threw, "EPERM", "all retry attempts burn while the handle is held");
  assert.deepEqual(out.residue, [], "tmp cleaned up on final failure");
  assert.equal(out.content, 1, "original store intact");
  assert.equal(out.after, 3, "write succeeds once the lock is released");
});

test("p0-synthesize: pushes verdict, dedupes issues, any-2xx log counts ok (fake hub)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-p0syn-"));
  const canon = path.join(dir, "canon");
  fs.mkdirSync(path.join(canon, "src", "synthesis"), { recursive: true });
  fs.writeFileSync(path.join(canon, "src", "synthesis", "agent.js"),
    `require("fs").writeFileSync("synthesis-result.json", JSON.stringify({ verdict: "ok", issues: [{ type: "t", severity: "s", message: "m1" }] })); console.log("VERDICT ok");`);
  const seen = { issues: [], logs: 0 };
  const hub = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/health") return res.end("{}");
      if (req.url === "/memory") return res.end(JSON.stringify({ projects: { proj: { memoryPath: canon } } }));
      if (req.url === "/memory/proj" && req.method === "GET") return res.end(JSON.stringify({ issues: seen.issues }));
      if (req.url === "/memory/proj/log" && req.method === "POST") { seen.logs++; res.statusCode = 200; return res.end("{}"); } // 200, not 201 — pins any-2xx acceptance
      if (req.url === "/memory/proj/issues" && req.method === "POST") { seen.issues.push(JSON.parse(b).issue); res.statusCode = 201; return res.end("{}"); }
      res.statusCode = 404; res.end("{}");
    });
  });
  await new Promise((r) => hub.listen(0, "127.0.0.1", r));
  try {
    const run = () => runNodeAsync([path.join(HUB, "scripts", "p0-synthesize.mjs"), canon],
      { P0_CANON: canon, P0_API: `http://127.0.0.1:${hub.address().port}` });
    const r1 = await run();
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /log=ok new-issues=1/);
    const r2 = await run();
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /new-issues=0/);
    assert.match(r2.stdout, /dupes skipped: 1/);
    assert.equal(seen.logs, 2);
  } finally {
    hub.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("belt-add: decimal-only --port and port-collision warning (seam tools dir)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-badd-"));
  try {
    const proj = path.join(dir, "proj");
    fs.mkdirSync(proj);
    fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "t", scripts: { dev: "node i.js" } }));
    const toolsDir = path.join(dir, "tools");
    fs.mkdirSync(toolsDir);
    fs.writeFileSync(path.join(toolsDir, "fixturetool.tool.json"), JSON.stringify({
      id: "fixturetool", name: "Fixture", path: HUB, kind: "service", summary: "selftest", run: { port: 4242 },
    }));
    const env = seamEnv(dir, { L4E_TOOLS_DIR: toolsDir });
    const add = (...a) => spawnSync(process.execPath, [path.join(HUB, "scripts", "belt-add.mjs"), proj, ...a],
      { encoding: "utf8", env, timeout: 30000 });
    let r = add("--port", "0x1a");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /decimal integer 1-65535, got "0x1a"/, "pre-fix: Number('0x1a')===26 accepted");
    r = add("--port", " 42 ");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"port": 42/, "surrounding spaces trim fine");
    r = add("--port", "4242");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /warn — port 4242 is already used by "fixturetool"/);
    assert.ok(!fs.readdirSync(toolsDir).some((f) => f.startsWith("proj")), "dry run writes nothing");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent addIdea from separate processes all survive (ideas lock)", async () => {
  // cross-process RMW lost updates (round-9): N children read-modify-write
  // ideas.json at once — pre-fix a stale snapshot clobbered rivals (15/16 lost).
  // A verify-retry does NOT fix this (the clobberer's write contains its own id,
  // so its verify passes) — the barrier here proves the lock actually serializes.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-race-"));
  try {
    const N = 6;
    const script = `
      import * as lib from ${JSON.stringify(LIB_URL)};
      import fs from "node:fs"; import path from "node:path";
      const ready = path.join(process.env.L4E_STORE_DIR, "ready");
      fs.mkdirSync(ready, { recursive: true });
      fs.writeFileSync(path.join(ready, process.env.RACE_N), "1");
      const t0 = Date.now(); // barrier: fire addIdea only when all children are up
      while (fs.readdirSync(ready).length < ${N} && Date.now() - t0 < 5000)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      lib.addIdea({ title: "race-" + process.env.RACE_N });
    `;
    // L4E_LOCK_STALE_MS raises the waiter budget (window == budget by design):
    // under a saturated machine (parallel agents, AV scans) node startup alone
    // can approach the 10s default, and a timed-out waiter proceeds unlocked
    // (loudly) — that degraded mode is not what this test is testing
    const outs = await Promise.all(Array.from({ length: N }, (_, i) =>
      runNodeAsync(["--input-type=module", "-e", script], { L4E_STORE_DIR: dir, RACE_N: String(i), L4E_LOCK_STALE_MS: "30000" })));
    for (const o of outs) assert.equal(o.status, 0, o.stderr.slice(0, 300));
    const ideas = JSON.parse(fs.readFileSync(path.join(dir, "ideas.json"), "utf8")).ideas;
    assert.equal(ideas.length, N, `all ${N} concurrent adds must survive (got ${ideas.length})`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("tailLog keeps a complete first line and survives a shrinking log", () => {
  const out = inStore("tailedge", (dir) => {
    fs.mkdirSync(path.join(dir, "logs"));
    // the 65536-byte window starts EXACTLY at the T line — pre-fix the
    // unconditional partial-line drop returned "" for this non-empty log
    fs.writeFileSync(path.join(dir, "logs", "tidy.log"), "A".repeat(1000) + "\n" + "T".repeat(65535) + "\n");
    fs.writeFileSync(path.join(dir, "logs", "shrink.log"), "hello\nworld\n");
  }, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs";
    const tidy = await lib.tailLog("tidy", 1);
    const real = fs.statSync;
    fs.statSync = (p, ...rest) => {
      const s = real(p, ...rest);
      return String(p).includes("shrink") ? { size: s.size + 50 } : s; // pretend the log shrank after stat
    };
    const shrink = await lib.tailLog("shrink", 5);
    console.log(JSON.stringify({ tidyOk: tidy === "T".repeat(65535), shrinkClean: !shrink.includes("\\u0000") && shrink.includes("hello") }));
  `);
  assert.equal(out.tidyOk, true, "window starting at a line start must keep the complete line");
  assert.equal(out.shrinkClean, true, "a log that shrank between stat and read must not come back as NUL garbage");
});

test("services-toml: \"\"\" inside a comment doesn't flip parity and hide [models]", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-stq-"));
  const out = path.join(dir, "services.toml");
  const script = path.join(HUB, "scripts", "services-toml.mjs");
  try {
    await runNode([script, "--write", "--out", out]);
    const base = fs.readFileSync(out, "utf8");
    // a """ in a comment is inert TOML — pre-fix it toggled the multi-line
    // parity, hid the real [models] header, and --write silently dropped pins
    fs.writeFileSync(out, base.replace("[models]\n", '[models] # """ tricky\ndevelopment = "my-pinned-model"\n'));
    assert.match(await runNode([script, "--check", "--out", out]), /IN SYNC/);
    await runNode([script, "--write", "--out", out]);
    assert.match(fs.readFileSync(out, "utf8"), /development = "my-pinned-model"/, "--write must preserve the pin");
    // a """ in a comment line ABOVE the header must not hide it either
    fs.writeFileSync(out, base.replace("[models]\n", '# closing """ note\n[models]\ndevelopment = "pin2"\n'));
    await runNode([script, "--write", "--out", out]);
    assert.match(fs.readFileSync(out, "utf8"), /development = "pin2"/, "pin under a header preceded by a quoted comment survives");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("buildIdea dry-run does not require the builder registered", () => {
  // serve's /api/idea-build pre-check mirrors this: dry-run only reports what
  // *would* run — pre-fix it failed (or the serve toast lied) without a builder
  const out = inStore("drynob", (d) => {
    fs.mkdirSync(path.join(d, "tools"));
    fs.writeFileSync(path.join(d, "ideas.json"), JSON.stringify({
      ideas: [{ id: "x1", title: "t", linkedActions: [], status: "new", createdAt: "2026-01-01T00:00:00Z" }],
    }));
  }, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    const r = await lib.buildIdea("x1", { dryRun: true });
    console.log(JSON.stringify({ ok: r.ok, target: r.target }));
  `, (d) => ({ L4E_TOOLS_DIR: path.join(d, "tools") }));
  assert.equal(out.ok, true, "dry-run must not fail just because drive-app-builder is unregistered");
  assert.equal(out.target, null, "no POST target when the builder is unregistered");
});

test("portOpen/httpCheck survive invalid manifest values", async () => {
  // a manifest typo (port 70000 / schemeless health) used to throw RangeError /
  // ERR_INVALID_URL and brick status/list/doctor/report/serve for every tool
  assert.equal(await lib.portOpen(70000, "127.0.0.1", 50), false, "out-of-range port is closed, not a RangeError");
  assert.equal(await lib.portOpen("8765", "127.0.0.1", 50), false, "non-integer port is closed, not a throw");
  const r = await lib.httpCheck("example.com/health", 200);
  assert.equal(r.ok, false, "schemeless health url fails the check, never throws");
  assert.match(r.detail, /invalid health url/);
});

test("llmChat/ollamaChat survive garbage /v1/models payloads", async () => {
  let postedModel = "NO-POST";
  const lm = http.createServer((req, res) => {
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: "oops" })); // truthy .length, no .map
    req.on("data", (c) => { try { postedModel = JSON.parse(c).model; } catch { } });
    req.on("end", () => res.end(JSON.stringify({ choices: [{ message: { content: "x" } }] })));
  });
  const oll = http.createServer((req, res) => {
    if (req.url === "/api/tags") return res.end(JSON.stringify({ models: "oops" }));
    req.on("data", () => {});
    req.on("end", () => res.end("{}"));
  });
  await new Promise((r) => lm.listen(0, "127.0.0.1", r));
  await new Promise((r) => oll.listen(0, "127.0.0.1", r));
  try {
    const r = await runNodeAsync(["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      const a = await lib.llmChat("hi");
      console.log(JSON.stringify({ ok: a.ok, msg: (a.message || "").slice(0, 80) }));
    `], {
      L4E_LMSTUDIO_BASE: `http://127.0.0.1:${lm.address().port}`,
      L4E_OLLAMA_BASE: `http://127.0.0.1:${oll.address().port}`,
      // hermetic: an EMPTY store means the approved halogen registry cannot join
      // the ladder — this test is about the garbage LM Studio/Ollama rungs only.
      // (Without the seam, a live approved backend would answer and "ok" would
      // be true for entirely the wrong reason.)
      L4E_STORE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "l4e-llmempty-")),
    });
    assert.equal(r.status, 0, `llmChat must resolve, not throw: ${r.stderr.slice(0, 300)}`);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.equal(out.ok, false, "garbage payloads resolve to a clean failure");
    assert.equal(postedModel, "NO-POST", "no chat POST may come from a garbage model list");
  } finally { lm.close(); oll.close(); }
});

test("withIdeasLock: a timed-out waiter never deletes the holder's lock", () => {
  // F5: the timed-out path runs degraded-but-unlocked — it must NOT rmSync a
  // lock it never acquired (that let a third writer in beside the real holder).
  // L4E_LOCK_STALE_MS shrinks the window+budget pair to 1s for the test run.
  const out = inStore("lockhold", (dir) => {
    const lock = path.join(dir, "ideas.json.lock");
    fs.mkdirSync(lock);
    // future mtime keeps the lock "fresh" for the waiter's whole budget —
    // a same-age lock would be legitimately STOLEN at the end of the spin
    // (that path has its own test); here we isolate the timed-out path
    const future = new Date(Date.now() + 60000);
    fs.utimesSync(lock, future, future);
  }, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs"; import path from "node:path";
    const t0 = Date.now();
    const idea = lib.addIdea({ title: "locked-out" });
    console.log(JSON.stringify({
      waited: Date.now() - t0,
      lockKept: fs.existsSync(path.join(process.env.L4E_STORE_DIR, "ideas.json.lock")),
      wrote: lib.loadIdeas().ideas.some((i) => i.id === idea.id),
    }));
  `, { L4E_LOCK_STALE_MS: "1000" });
  assert.ok(out.waited >= 900, `waiter should burn its ~1s (seamed) budget (waited ${out.waited}ms)`);
  assert.equal(out.lockKept, true, "timed-out waiter must NOT rmSync the holder's lock");
  assert.equal(out.wrote, true, "degraded (unlocked) write still lands");
});

test("withIdeasLock: a stale lock (past the seam window) is stolen fast and cleaned up", () => {
  const out = inStore("lockstale", (dir) => {
    const lock = path.join(dir, "ideas.json.lock");
    fs.mkdirSync(lock);
    const old = new Date(Date.now() - 6000);
    fs.utimesSync(lock, old, old);
  }, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs"; import path from "node:path";
    const t0 = Date.now();
    lib.addIdea({ title: "after-stale" });
    console.log(JSON.stringify({ ms: Date.now() - t0, gone: !fs.existsSync(path.join(process.env.L4E_STORE_DIR, "ideas.json.lock")) }));
  `, { L4E_LOCK_STALE_MS: "1000" });
  assert.ok(out.ms < 2000, `stale lock must be stolen fast (${out.ms}ms)`);
  assert.equal(out.gone, true, "lock cleaned up after the steal");
});

test("withRuntimeLock: a timed-out waiter never deletes the holder's lock", () => {
  // same contract as the ideas lock: the timed-out path runs
  // degraded-but-unlocked and must NOT rmSync a lock it never acquired
  const out = inStore("rtlockhold", (dir) => {
    const lock = path.join(dir, "runtime.json.lock");
    fs.mkdirSync(lock);
    const future = new Date(Date.now() + 60000);
    fs.utimesSync(lock, future, future); // keep the lock "fresh" for the whole budget
  }, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs"; import path from "node:path";
    const t0 = Date.now();
    lib.withRuntimeLock(() => lib.saveRuntime({ running: { held: { pid: process.pid } } }));
    console.log(JSON.stringify({
      waited: Date.now() - t0,
      lockKept: fs.existsSync(path.join(process.env.L4E_STORE_DIR, "runtime.json.lock")),
      wrote: lib.runtime().running?.held?.pid === process.pid,
    }));
  `, { L4E_LOCK_STALE_MS: "1000" });
  assert.ok(out.waited >= 900, `waiter should burn its ~1s (seamed) budget (waited ${out.waited}ms)`);
  assert.equal(out.lockKept, true, "timed-out waiter must NOT rmSync the holder's lock");
  assert.equal(out.wrote, true, "degraded (unlocked) write still lands");
});

test("withRuntimeLock: a stale lock (past the seam window) is stolen fast and cleaned up", () => {
  const out = inStore("rtlockstale", (dir) => {
    const lock = path.join(dir, "runtime.json.lock");
    fs.mkdirSync(lock);
    const old = new Date(Date.now() - 6000);
    fs.utimesSync(lock, old, old);
  }, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs"; import path from "node:path";
    const t0 = Date.now();
    lib.withRuntimeLock(() => lib.saveRuntime({ running: {} }));
    console.log(JSON.stringify({ ms: Date.now() - t0, gone: !fs.existsSync(path.join(process.env.L4E_STORE_DIR, "runtime.json.lock")) }));
  `, { L4E_LOCK_STALE_MS: "1000" });
  assert.ok(out.ms < 2000, `stale lock must be stolen fast (${out.ms}ms)`);
  assert.equal(out.gone, true, "lock cleaned up after the steal");
});

test("backupHub nudges to prune past 10 snapshots", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-baknudge-"));
  try {
    // backup root must be OUTSIDE the tools/store roots — a snapshot inside
    // its own copy source is ERR_FS_CP_EINVAL
    const bak = path.join(dir, "backups");
    fs.mkdirSync(path.join(dir, "tools"));
    fs.mkdirSync(path.join(dir, "store"));
    for (let i = 0; i < 11; i++) fs.mkdirSync(path.join(bak, `belt-2026-01-0${(i % 9) + 1}T00-00-0${i}-000Z`), { recursive: true });
    const r = await runNodeAsync(["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      lib.backupHub();
    `], { L4E_BACKUP_DIR: bak, L4E_TOOLS_DIR: path.join(dir, "tools"), L4E_STORE_DIR: path.join(dir, "store"), L4E_P0_MEMORY: path.join(dir, "p0-absent.json") });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /holds 12 snapshots/, "nudge fires past 10 (11 seeded + this one)");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("loadTools drops non-object manifests; statusAll survives a path-less one", async () => {
  // a half-written/hand-broken .tool.json used to inject null/array entries into
  // loadTools (crashing every consumer) and path.resolve(HUB, undefined) bricked
  // start/doctor for ALL tools, not just the broken one
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-badman-"));
  try {
    fs.mkdirSync(path.join(dir, "tools"));
    fs.writeFileSync(path.join(dir, "tools", "good.tool.json"), JSON.stringify({ id: "good", name: "g", kind: "service", path: "." }));
    fs.writeFileSync(path.join(dir, "tools", "arr.tool.json"), "[1,2]");
    fs.writeFileSync(path.join(dir, "tools", "str.tool.json"), '"just a string"');
    fs.writeFileSync(path.join(dir, "tools", "nopath.tool.json"), JSON.stringify({ id: "nopath", name: "n", kind: "service", run: { port: 9 } }));
    const r = await runNodeAsync(["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      const tools = lib.loadTools();
      const s = await lib.statusAll();
      console.log(JSON.stringify({ ids: tools.map((t) => t.id).sort(), listed: s.tools.some((t) => t.id === "nopath") }));
    `], {
      L4E_TOOLS_DIR: path.join(dir, "tools"),
      L4E_STORE_DIR: dir,
      L4E_P0_MEMORY: path.join(dir, "p0-absent.json"),
      L4E_LMSTUDIO_BASE: "http://127.0.0.1:9",
      L4E_OLLAMA_BASE: "http://127.0.0.1:9",
      NODE_TEST_CONTEXT: "1",
    });
    assert.equal(r.status, 0, `statusAll must not crash on junk manifests: ${r.stderr.slice(0, 300)}`);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.deepEqual(out.ids, ["good", "nopath"], "non-object manifests dropped, path-less kept");
    assert.equal(out.listed, true, "path-less manifest still appears in statusAll");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("loadIdeas quarantines an unparseable ideas.json instead of overwriting it", () => {
  // the readJson fallback used to pass the shape check untouched, so the next
  // addIdea silently clobbered a recoverable hand-corrupted file
  const out = inStore("ideasgarbage", (dir) => {
    fs.writeFileSync(path.join(dir, "ideas.json"), "{ this is (not json");
  }, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs"; import path from "node:path";
    const store = lib.loadIdeas();
    const q = fs.readdirSync(process.env.L4E_STORE_DIR).filter((f) => f.startsWith("ideas.json.corrupt-"));
    console.log(JSON.stringify({ n: store.ideas.length, quarantined: q.length }));
  `);
  assert.equal(out.n, 0, "unparseable store reads as empty");
  assert.equal(out.quarantined, 1, "broken file moved aside, not silently overwritten");
});

test("services-toml: '#' inside a quoted value doesn't hide [models] or drop pins", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-stq-"));
  const out = path.join(dir, "services.toml");
  const script = path.join(HUB, "scripts", "services-toml.mjs");
  try {
    await runNode([script, "--write", "--out", out]);
    const base = fs.readFileSync(out, "utf8");
    // '#' inside a triple-quoted value is data — the naive indexOf strip cut
    // there, flipped """ parity, hid the real header, and dropped the pin
    fs.writeFileSync(out, base.replace("[models]\n", 'note = """has # hash inside"""\n[models]\ndevelopment = "my-pinned-model"\n'));
    await runNode([script, "--write", "--out", out]);
    assert.match(fs.readFileSync(out, "utf8"), /development = "my-pinned-model"/, "pin survives a # inside a quoted value");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("loadTools warns once per process on duplicate tool ids", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-dup-"));
  try {
    fs.mkdirSync(path.join(dir, "tools"));
    for (const f of ["a.tool.json", "b.tool.json"])
      fs.writeFileSync(path.join(dir, "tools", f), JSON.stringify({ id: "dup", name: f, kind: "service" }));
    const r = await runNodeAsync(["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      lib.loadTools(); lib.loadTools();
      console.log("ok");
    `], { L4E_TOOLS_DIR: path.join(dir, "tools") });
    assert.equal(r.status, 0, r.stderr);
    const warns = (r.stderr.match(/duplicate tool id "dup"/g) || []).length;
    assert.equal(warns, 1, `warned exactly once per process (got ${warns}): ${r.stderr}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
