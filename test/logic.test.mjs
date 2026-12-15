/**
 * test/logic.test.mjs — Logic layer (lib/logic/*) test group (fan-out 2026-12-14).
 * Owned by worker W3. Run: node --test test/logic.test.mjs
 * House rules: temp-store seams (L4E_STORE_DIR etc.), never the real store/.
 * The LLM is faked through the L4E_LMSTUDIO_BASE seam against an in-process
 * http server (the routeWish fake-backend pattern) — the real LM Studio at
 * :1234 is never contacted, and L4E_OLLAMA_BASE is pinned to a closed port so
 * a live Ollama can't answer a fake-backend test by accident.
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
const DEAD_BACKEND = "http://127.0.0.1:9"; // discard port: connection refused, fast

// Run a lib script in a child process against an isolated store dir
// (L4E_STORE_DIR seam) — the real store/ is never touched. seed(dir) may
// pre-populate files; the script must print its result as JSON on the last
// stdout line (the belt.test.mjs helper, copied so the two files stay independent).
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
        L4E_P0_MEMORY: path.join(dir, "p0-absent.json"),
        NODE_TEST_CONTEXT: "1", // suppress the import-time seam warning
        ...extra,
      }, timeout: 60000,
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split("\n").pop());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Async twin (the fake-LLM tests need an awaitable child + a live server)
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
    const t = setTimeout(() => { child.kill(); reject(new Error("runNodeAsync timeout: " + stderr.slice(0, 300))); }, 60000);
    child.on("close", (status) => { clearTimeout(t); resolve({ status, stdout, stderr }); });
  });
}

/**
 * Fake LM Studio on an ephemeral loopback port: /v1/models lists one model,
 * /v1/chat/completions answers with reply(system, user). `seen` records every
 * POST so a test can prove the LLM was (never) consulted. Ollama is pinned to
 * a closed port by the caller — the ladder must not reach the real :11434.
 */
function fakeLlm(reply) {
  const seen = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ data: [{ id: "fake-m" }] }));
    }
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(b); } catch { }
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const system = msgs.find((m) => m.role === "system")?.content || "";
      const user = msgs.filter((m) => m.role === "user").pop()?.content || "";
      seen.push({ system, user });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: reply(system, user) }, finish_reason: "stop" }] }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () =>
    resolve({ port: server.address().port, seen, close: () => new Promise((r) => server.close(r)) })));
}

const PLAN_JSON = JSON.stringify({ steps: [
  { title: "Gather every photo folder into one place", kind: "human", notes: "before anything else" },
  { title: "Sharpen the dedupe prompt", kind: "machine", tool: "prompt-enhancer", action: "POST /api/enhance" },
] });
const MENDED_JSON = JSON.stringify({ steps: [
  { title: "Copy the year folders onto the archive drive", kind: "human" },
  { title: "Sharpen the dedupe prompt", kind: "machine", tool: "prompt-enhancer", action: "POST /api/enhance" },
  { title: "Delete nothing until the archive copy is verified", kind: "human", notes: "the counter pass added this" },
] });
// stage-dispatching fake reply: each progression stage marks its own request
const scripted = (sys, user) =>
  user.includes("CATALOG") ? '{"tool":"none","why":"fake router has no catalog"}'
    : user.includes("ENVISION REQUEST") ? "You want one tidy photo archive; the hard part is deciding what to delete."
      : user.includes("STEP-PLAN REQUEST") ? `Here is the plan:\n${PLAN_JSON}\nDone.` // prose wrapper: the scrape must find the {...}
        : user.includes("REVIEW REQUEST") ? "Step 2 names a tool without saying what to do if it is down."
          : user.includes("COUNTER REQUEST") ? "The enhancer will be down the day you finally get to it."
            : user.includes("MENDING REQUEST") ? MENDED_JSON
              : `unexpected ${sys.slice(0, 40)}`;

// ---- frozen contract smoke (scaffold) ----
test("logic façade exposes the frozen contract surface", () => {
  for (const fn of ["loadLogic", "saveLogic", "addWishProgression", "setStepStatus", "listSteps", "runWishProgression"])
    assert.equal(typeof lib[fn], "function", `${fn} missing from lib façade`);
});

test("addWishProgression round-trips through logic.json (isolated store)", () => {
  const out = inStore("logicrt", null, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs"; import path from "node:path";
    const rec = lib.addWishProgression({
      wish: "__selftest__ tidy the photo archive",
      stages: [{ name: "envision", method: "llm", note: "framed it" }],
      steps: [
        { title: "List the folders", kind: "human" },
        { title: "Run the enhancer", kind: "machine", tool: "prompt-enhancer", action: "POST /api/enhance" },
        { title: "junk kind lands human", kind: "telepathic", status: "done" },
        { title: "duplicate id gets suffixed", id: "s1" },
      ],
      transcript: [{ stage: "envision", prompt: "p", response: "r" }],
    });
    const again = lib.addWishProgression({ wish: "__selftest__ second wish" });
    const raw = JSON.parse(fs.readFileSync(path.join(process.env.L4E_STORE_DIR, "logic.json"), "utf8"));
    console.log(JSON.stringify({
      id: rec.id, count: raw.wishes.length, againId: again.id,
      steps: lib.listSteps(rec.id), stages: raw.wishes[0].stages,
      transcript: raw.wishes[0].transcript, empty: lib.listSteps(again.id),
      unknown: lib.listSteps("wish-nope"),
      createdAt: raw.wishes[0].createdAt === raw.wishes[0].updatedAt,
    }));
  `);
  assert.ok(out.id.startsWith("wish-"), `wish id shape: ${out.id}`);
  assert.notEqual(out.againId, out.id, "same-millisecond adds must not collide");
  assert.equal(out.count, 2, "both wishes persisted");
  assert.equal(out.empty.length, 0, "a wish added with no steps lists none");
  assert.deepEqual(out.unknown, [], "unknown wish → []");
  assert.equal(out.steps.length, 4);
  assert.deepEqual(out.steps.map((s) => s.id), ["s1", "s2", "s3", "s1-2"], "ids assigned, duplicates suffixed");
  assert.deepEqual(out.steps.map((s) => s.status), ["pending", "pending", "done", "pending"], "status kept when valid, defaulted otherwise");
  assert.deepEqual(out.steps.map((s) => s.kind), ["human", "machine", "human", "human"], "unknown kind normalizes to human");
  assert.equal(out.steps[1].tool, "prompt-enhancer", "machine hints survive the round-trip");
  assert.equal(out.stages[0].name, "envision");
  assert.equal(out.transcript[0].response, "r", "transcript persisted");
  assert.equal(out.createdAt, true, "fresh record stamped createdAt === updatedAt");
});

test("setStepStatus: pending→done, →null (stale marker), unknown ids and bad enums", () => {
  const out = inStore("logicstatus", null, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    const rec = lib.addWishProgression({ wish: "__selftest__ status flips", steps: [{ title: "one" }, { title: "two" }] });
    const done = lib.setStepStatus(rec.id, "s1", "done");
    const stale = lib.setStepStatus(rec.id, "s2", null);
    const back = lib.setStepStatus(rec.id, "s1", "pending");
    console.log(JSON.stringify({
      done: done?.status, stale: stale?.status, back: back?.status,
      badEnum: lib.setStepStatus(rec.id, "s1", "wat"),
      undefinedStatus: lib.setStepStatus(rec.id, "s1", undefined),
      unknownStep: lib.setStepStatus(rec.id, "s99", "done"),
      unknownWish: lib.setStepStatus("wish-nope", "s1", "done"),
      stored: lib.listSteps(rec.id).map((s) => [s.id, s.status]),
      updatedAtMoved: lib.loadLogic().wishes[0].updatedAt >= rec.createdAt,
    }));
  `);
  assert.equal(out.done, "done", "pending→done");
  assert.equal(out.stale, null, "null is the invalidated-by-replan marker and must persist as null");
  assert.equal(out.back, "pending", "done→pending (replan)");
  assert.deepEqual([out.badEnum, out.undefinedStatus, out.unknownStep, out.unknownWish], [null, null, null, null],
    "unknown wish/step and a status outside pending|done|null all return null");
  assert.deepEqual(out.stored, [["s1", "pending"], ["s2", null]], "writes landed, null survived JSON round-trip");
  assert.equal(out.updatedAtMoved, true);
});

test("concurrent addWishProgression from separate processes all survive (logic lock)", async () => {
  // the same cross-process RMW race that lost 15/16 idea adds before
  // withIdeasLock: N children read-modify-write logic.json at once behind a
  // start barrier, so the writes really overlap.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-logicrace-"));
  try {
    const N = 4;
    const script = `
      import * as lib from ${JSON.stringify(LIB_URL)};
      import fs from "node:fs"; import path from "node:path";
      const ready = path.join(process.env.L4E_STORE_DIR, "ready");
      fs.mkdirSync(ready, { recursive: true });
      fs.writeFileSync(path.join(ready, process.env.RACE_N), "1");
      const t0 = Date.now(); // barrier: fire only when every child is up
      while (fs.readdirSync(ready).length < ${N} && Date.now() - t0 < 5000)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      lib.addWishProgression({ wish: "race-" + process.env.RACE_N, steps: [{ title: "step " + process.env.RACE_N }] });
    `;
    // L4E_LOCK_STALE_MS raises the waiter budget (window == budget by design):
    // a timed-out waiter proceeds unlocked (loudly) and that degraded mode is
    // not what this test is testing
    const outs = await Promise.all(Array.from({ length: N }, (_, i) =>
      runNodeAsync(["--input-type=module", "-e", script], { L4E_STORE_DIR: dir, RACE_N: String(i), L4E_LOCK_STALE_MS: "30000" })));
    for (const o of outs) assert.equal(o.status, 0, o.stderr.slice(0, 300));
    const wishes = JSON.parse(fs.readFileSync(path.join(dir, "logic.json"), "utf8")).wishes;
    assert.equal(wishes.length, N, `all ${N} concurrent adds must survive (got ${wishes.length})`);
    assert.deepEqual(wishes.map((w) => w.wish).sort(), ["race-0", "race-1", "race-2", "race-3"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("loadLogic quarantines a corrupt logic.json instead of wedging consumers", () => {
  const out = inStore("logicshape", (dir) => fs.writeFileSync(path.join(dir, "logic.json"), "{}"), () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs";
    const store = lib.loadLogic();
    const quarantined = fs.readdirSync(process.env.L4E_STORE_DIR).filter((f) => f.startsWith("logic.json.corrupt-"));
    const rec = lib.addWishProgression({ wish: "__selftest__ after quarantine" });
    let threw = null;
    try { lib.saveLogic({ notWishes: [] }); } catch (e) { threw = e.message; }
    console.log(JSON.stringify({ wishes: store.wishes.length, quarantined: quarantined.length,
      added: rec.id.startsWith("wish-"), threw, stillOk: lib.loadLogic().wishes.length }));
  `);
  assert.equal(out.wishes, 0, "mis-shaped store reads back empty instead of throwing");
  assert.equal(out.quarantined, 1, "the recoverable file was moved aside, not overwritten");
  assert.equal(out.added, true, "the store is usable again immediately");
  assert.match(out.threw, /expected a \{wishes:\[\.\.\.\]\}/, "saveLogic refuses a shape that would poison the file");
  assert.equal(out.stillOk, 1, "the rejected saveLogic wrote nothing");
});

test("runWishProgression falls back deterministically with no backend (never throws)", () => {
  const out = inStore("logicfallback", null, () => `
    import * as lib from ${JSON.stringify(LIB_URL)};
    import fs from "node:fs"; import path from "node:path";
    const r = await lib.runWishProgression("__selftest__ tidy the photo archive");
    const stored = lib.loadLogic().wishes.find((w) => w.id === r.wishId);
    const mem = fs.readFileSync(path.join(process.env.L4E_STORE_DIR, "memory.jsonl"), "utf8").trim().split(/\\r?\\n/).map((l) => JSON.parse(l));
    console.log(JSON.stringify({ ok: r.ok, method: r.method, message: r.message, steps: r.steps,
      stages: r.stages.map((s) => s.name + ":" + s.method), transcript: r.transcript.map((t) => t.stage),
      storedSteps: stored.steps.length, storedTranscript: stored.transcript.length,
      memKind: mem.map((m) => m.kind), memText: mem[0].text }));
  `, { L4E_LMSTUDIO_BASE: DEAD_BACKEND, L4E_OLLAMA_BASE: DEAD_BACKEND });
  assert.equal(out.ok, true, "a dead backend is a fallback, not a failure");
  assert.equal(out.method, "fallback");
  assert.match(out.message, /deterministic fallback persisted/);
  assert.equal(out.steps.length, 1, "the fallback plan is the single manual step");
  assert.match(out.steps[0].title, /belt do .* manually \/ operator proceeds by hand/);
  assert.equal(out.steps[0].kind, "human");
  assert.deepEqual(out.stages, ["envision:fallback", "route:lexical", "step-plan:fallback"],
    "one dead backend short-circuits the rest of the LLM stages (no five 90s ladders)");
  assert.deepEqual(out.transcript, ["envision", "route"], "the refusal is in the transcript");
  assert.deepEqual([out.storedSteps, out.storedTranscript], [1, 2], "the fallback progression is persisted");
  assert.deepEqual(out.memKind, ["logic-outcome"], "one audit line per run");
  assert.match(out.memText, /__selftest__ tidy the photo archive/);
});

test("runWishProgression runs the full loop against a fake LLM (isolated store)", async () => {
  const lm = await fakeLlm(scripted);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-logicllm-"));
  try {
    const r = await runNodeAsync(["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      import fs from "node:fs"; import path from "node:path";
      const r = await lib.runWishProgression("__selftest__ tidy the photo archive", { dryRun: true });
      const stored = lib.loadLogic().wishes.find((w) => w.id === r.wishId);
      console.log(JSON.stringify({ ok: r.ok, wishId: r.wishId, method: r.method, dryRun: r.dryRun,
        steps: r.steps, stages: r.stages.map((s) => s.name + ":" + s.method),
        transcript: r.transcript.map((t) => t.stage),
        stored: stored && { wish: stored.wish, steps: stored.steps.length, stages: stored.stages.length,
          transcript: stored.transcript.map((t) => t.stage), firstPrompt: stored.transcript[0].prompt.slice(0, 20) } }));
    `], { L4E_STORE_DIR: dir, L4E_P0_MEMORY: path.join(dir, "p0-absent.json"),
      L4E_LMSTUDIO_BASE: `http://127.0.0.1:${lm.port}`, L4E_OLLAMA_BASE: DEAD_BACKEND });
    assert.equal(r.status, 0, r.stderr.slice(0, 400));
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.equal(lm.seen.length, 6, `envision+route+step-plan+review+counter+mending (saw ${lm.seen.length})`);
    assert.equal(out.ok, true);
    assert.equal(out.method, "llm");
    assert.equal(out.dryRun, true, "dryRun is echoed; the progression is still persisted");
    assert.deepEqual(out.stages, ["envision:llm", "route:llm-none", "step-plan:llm", "review:llm", "counter:llm", "mending:llm"]);
    assert.deepEqual(out.transcript, ["envision", "route", "step-plan", "review", "counter", "mending"]);
    assert.equal(out.steps.length, 3, "the MENDED plan wins over the original");
    assert.deepEqual(out.steps.map((s) => s.id), ["s1", "s2", "s3"]);
    assert.deepEqual(out.steps.map((s) => s.status), ["pending", "pending", "pending"]);
    assert.equal(out.steps[1].kind, "machine");
    assert.equal(out.steps[1].tool, "prompt-enhancer", "machine step carries its tool hint");
    assert.equal(out.steps[1].action, "POST /api/enhance", "…and the belt-call-shaped action hint");
    assert.equal(out.steps[2].notes, "the counter pass added this", "mending findings reached the plan");
    assert.equal(out.stored.wish, "__selftest__ tidy the photo archive");
    assert.deepEqual([out.stored.steps, out.stored.stages], [3, 6], "dryRun persisted the whole progression");
    assert.deepEqual(out.stored.transcript, out.transcript, "transcript on disk matches the returned one");
    assert.match(out.stored.firstPrompt, /ENVISION REQUEST/);
  } finally { await lm.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("runWishProgression useLlm:false never contacts a backend", async () => {
  const lm = await fakeLlm(scripted);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-logicnollm-"));
  try {
    const r = await runNodeAsync(["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      const r = await lib.runWishProgression("__selftest__ enhance this prompt text", { useLlm: false });
      console.log(JSON.stringify({ method: r.method, stages: r.stages.map((s) => s.name + ":" + s.method),
        steps: r.steps, transcript: r.transcript.map((t) => t.stage) }));
    `], { L4E_STORE_DIR: dir, L4E_P0_MEMORY: path.join(dir, "p0-absent.json"),
      L4E_LMSTUDIO_BASE: `http://127.0.0.1:${lm.port}`, L4E_OLLAMA_BASE: DEAD_BACKEND });
    assert.equal(r.status, 0, r.stderr.slice(0, 400));
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.equal(lm.seen.length, 0, "--no-llm must not open a single LLM connection");
    assert.equal(out.method, "no-llm");
    assert.deepEqual(out.transcript, ["route"], "no LLM exchange to transcribe — only the route verdict is recorded");
    assert.deepEqual(out.stages.map((s) => s.split(":")[1]), ["no-llm", "lexical", "no-llm"]);
    assert.ok(out.steps.length >= 2, "the deterministic scaffold still yields a usable plan");
    assert.ok(out.steps.every((s) => ["human", "machine"].includes(s.kind) && s.status === "pending"));
  } finally { await lm.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("runWishProgression falls back when the LLM answers without JSON steps", async () => {
  const chatty = () => "I'd rather talk about philosophy than produce steps.";
  const lm = await fakeLlm(chatty);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-logicjunk-"));
  try {
    const r = await runNodeAsync(["--input-type=module", "-e", `
      import * as lib from ${JSON.stringify(LIB_URL)};
      const r = await lib.runWishProgression("__selftest__ tidy the photo archive");
      console.log(JSON.stringify({ ok: r.ok, method: r.method, message: r.message, steps: r.steps,
        stages: r.stages.map((s) => s.name), empty: (await lib.runWishProgression("   ")) }));
    `], { L4E_STORE_DIR: dir, L4E_P0_MEMORY: path.join(dir, "p0-absent.json"),
      L4E_LMSTUDIO_BASE: `http://127.0.0.1:${lm.port}`, L4E_OLLAMA_BASE: DEAD_BACKEND });
    assert.equal(r.status, 0, r.stderr.slice(0, 400));
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.equal(out.ok, true, "an unparseable plan is a fallback, not a crash");
    assert.equal(out.method, "fallback");
    assert.match(out.message, /no usable steps/);
    assert.equal(out.steps.length, 1);
    assert.match(out.steps[0].title, /belt do/);
    assert.deepEqual(out.stages, ["envision", "route", "step-plan"],
      "review/counter/mending are skipped once there is no LLM plan to mend");
    assert.equal(out.empty.ok, false, "a blank wish is a clean {ok:false}, not a throw");
    assert.equal(out.empty.wishId, "", "nothing persisted for a blank wish");
  } finally { await lm.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
