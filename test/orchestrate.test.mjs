/**
 * test/orchestrate.test.mjs — orchestrator pool (scripts/orchestrate.mjs).
 * Hermetic: L4E_STORE_DIR seam (run state lands in a temp store — same child-
 * process pattern as test/belt.test.mjs's inStore) and workerCmd stubs
 * (`node -e` exiting 0/1) — a real claude is NEVER spawned here.
 * Run: node --test test/orchestrate.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ORCH = path.join(HUB, "scripts", "orchestrate.mjs");

// Child-side prelude: `orch(...)` runs scripts/orchestrate.mjs with argv and
// returns {code,out,err}; fs/path are pre-imported for the script bodies.
const RUNNER = `
const { spawnSync } = await import("node:child_process");
const fs = await import("node:fs");
const path = await import("node:path");
const orch = (...args) => {
  const r = spawnSync(process.execPath, [${JSON.stringify(ORCH)}, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
`;

// Run a child script against an isolated store dir (L4E_STORE_DIR seam).
// seed(dir) populates the dir in-process; body(dir) is the child's source,
// which must print exactly one JSON line as its last stdout line.
function orchRun(label, seed, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `l4e-orch-${label}-`));
  try {
    if (seed) seed(dir);
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", body(dir)], {
      encoding: "utf8",
      env: { ...process.env, L4E_STORE_DIR: dir, L4E_P0_MEMORY: path.join(dir, "p0-absent.json"), NODE_TEST_CONTEXT: "1" },
      timeout: 60000,
    });
    assert.equal(r.status, 0, `child crashed: ${r.stderr}`);
    return JSON.parse(r.stdout.trim().split("\n").pop());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const stub = (code) => ["node", "-e", `process.exit(${code})`];
const task = (name, extra = {}) => ({ name, brief: "brief.md", branch: `fanout/${name}`, cwd: ".", ...extra });
const seedBrief = (dir) => fs.writeFileSync(path.join(dir, "brief.md"), "# worker brief\n");
const writeQueue = (dir, obj) => fs.writeFileSync(path.join(dir, "q.json"), JSON.stringify(obj));
// extract the runId from `run`'s first line ("run <id> — …")
const RUN_ID = String.raw`(r.out.match(/^run (\S+)/m) || [])[1]`;

test("plan rejects invalid queues (empty, dup names, bad budget, missing cwd/brief)", () => {
  const res = orchRun("bad", (dir) => {
    seedBrief(dir);
    fs.writeFileSync(path.join(dir, "empty.json"), JSON.stringify({ tasks: [] }));
    fs.writeFileSync(path.join(dir, "dup.json"), JSON.stringify({ tasks: [task("a"), task("a")] }));
    fs.writeFileSync(path.join(dir, "budget.json"), JSON.stringify({ tasks: [task("a", { budgetUsd: "lots" })] }));
    fs.writeFileSync(path.join(dir, "missing.json"), JSON.stringify({ tasks: [task("a", { cwd: "nope", brief: "nope.md" })] }));
    fs.writeFileSync(path.join(dir, "broken.json"), "{not json");
    fs.writeFileSync(path.join(dir, "ok.json"), JSON.stringify({ tasks: [task("a")] }));
  }, (dir) => `${RUNNER}
    const out = {};
    for (const f of ["empty", "dup", "budget", "missing", "broken", "ok"])
      out[f] = orch("plan", "--queue", path.join(${JSON.stringify(dir)}, f + ".json"));
    console.log(JSON.stringify(out));`);
  assert.match(res.empty.err, /tasks/);
  assert.match(res.dup.err, /duplicate/i);
  assert.match(res.budget.err, /budgetUsd/);
  assert.match(res.missing.err, /cwd/);
  assert.match(res.missing.err, /brief/);
  assert.match(res.broken.err, /not valid JSON/);
  for (const f of ["empty", "dup", "budget", "missing", "broken"])
    assert.equal(res[f].code, 1, `${f} must be rejected`);
  assert.equal(res.ok.code, 0, `valid queue must pass: ${res.ok.err}`);
});

test("plan prints the resolved argv and spawns nothing", () => {
  const res = orchRun("plan", (dir) => {
    seedBrief(dir);
    writeQueue(dir, {
      id: "demo", workerCmd: ["node", "-e", "process.exit(0)"],
      defaults: { model: "sonnet", budgetUsd: 5 },
      tasks: [task("alpha"), task("beta", { model: "opus", budgetUsd: 2 })],
    });
  }, (dir) => `${RUNNER}
    const r = orch("plan", "--queue", path.join(${JSON.stringify(dir)}, "q.json"));
    console.log(JSON.stringify({ ...r, orchDir: fs.existsSync(path.join(process.env.L4E_STORE_DIR, "orchestrate")) }));`);
  assert.equal(res.code, 0, res.err);
  assert.match(res.out, /\[alpha\]/);
  assert.match(res.out, /--model",\s*"opus/); // per-task override
  assert.match(res.out, /--max-budget-usd",\s*"2/);
  assert.match(res.out, /--max-budget-usd",\s*"5/); // alpha falls back to defaults
  assert.equal(res.orchDir, false, "plan must not create the orchestrate state dir");
});

test("run drives stub workers queued→done/failed and records state", () => {
  const res = orchRun("life", (dir) => {
    seedBrief(dir);
    // one stub script, two outcomes: exits 1 iff its prompt names worker w_bad.
    // Stubs are script FILES, not `node -e`: the pool appends the claude flags
    // (-p, --model, …) after workerCmd, and node's own option parser would
    // eat them in -e mode ("node: bad option: --strict-mcp-config").
    fs.writeFileSync(path.join(dir, "stub.mjs"),
      "process.exit(process.argv.slice(2).join(' ').includes('w_bad') ? 1 : 0);\n");
    writeQueue(dir, {
      workerCmd: ["node", path.join(dir, "stub.mjs")],
      tasks: [task("w_ok"), task("w_bad")],
    });
  }, (dir) => `${RUNNER}
    const r = orch("run", "--queue", path.join(${JSON.stringify(dir)}, "q.json"));
    const runId = ${RUN_ID};
    const rd = path.join(process.env.L4E_STORE_DIR, "orchestrate", runId);
    console.log(JSON.stringify({
      code: r.code, runId,
      st: JSON.parse(fs.readFileSync(path.join(rd, "status.json"), "utf8")),
      run: JSON.parse(fs.readFileSync(path.join(rd, "run.json"), "utf8")),
      files: fs.readdirSync(rd).sort(),
    }));`);
  assert.equal(res.code, 1, "a failed worker must make the run exit 1");
  assert.equal(res.st.w_ok.state, "done");
  assert.equal(res.st.w_ok.exit, 0);
  assert.equal(res.st.w_bad.state, "failed");
  assert.equal(res.st.w_bad.exit, 1);
  assert.ok(res.st.w_ok.startedAt && res.st.w_ok.endedAt, "transitions must be timestamped");
  assert.ok(res.st.w_ok.pid > 0, "pid recorded while running");
  assert.ok(res.files.includes("w_ok.out") && res.files.includes("w_bad.err"), "per-task .out/.err captured");
  assert.equal(res.run.tasks.length, 2);
  assert.match(res.run.tasks[0].argv.join(" "), /--strict-mcp-config/);
});

test("worker argv carries the pinned headless-dispatch flags (stub echo)", () => {
  const res = orchRun("echo", (dir) => {
    seedBrief(dir);
    fs.writeFileSync(path.join(dir, "stub-echo.mjs"),
      'import fs from "node:fs";\nfs.writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)));\n');
    writeQueue(dir, {
      workerCmd: ["node", path.join(dir, "stub-echo.mjs"), path.join(dir, "echo.json")],
      defaults: { model: "sonnet-x", budgetUsd: 7 },
      tasks: [task("echo-1", { extraArgs: ["--extra-flag"] })],
    });
  }, (dir) => `${RUNNER}
    const r = orch("run", "--queue", path.join(${JSON.stringify(dir)}, "q.json"));
    console.log(JSON.stringify({ code: r.code, argv: JSON.parse(fs.readFileSync(path.join(${JSON.stringify(dir)}, "echo.json"), "utf8")) }));`);
  assert.equal(res.code, 0);
  const a = res.argv;
  assert.ok(a.includes("-p"), "prompt flag present");
  const prompt = a[a.indexOf("-p") + 1];
  assert.match(prompt, /brief\.md/);
  assert.match(prompt, /You are worker echo-1/);
  assert.equal(a[a.indexOf("--model") + 1], "sonnet-x");
  assert.equal(a[a.indexOf("--max-budget-usd") + 1], "7");
  for (const f of ["--strict-mcp-config", "--output-format", "json"])
    assert.ok(a.includes(f), `missing ${f}`);
  assert.ok(a.includes("--extra-flag"), "extraArgs must pass through");
});

test("run --dry-run spawns nothing", () => {
  const res = orchRun("dry", (dir) => {
    seedBrief(dir);
    writeQueue(dir, { workerCmd: stub(0), tasks: [task("a")] });
  }, (dir) => `${RUNNER}
    const r = orch("run", "--queue", path.join(${JSON.stringify(dir)}, "q.json"), "--dry-run");
    console.log(JSON.stringify({ ...r, orchDir: fs.existsSync(path.join(process.env.L4E_STORE_DIR, "orchestrate")) }));`);
  assert.equal(res.code, 0, res.err);
  assert.match(res.out, /dry run/);
  assert.equal(res.orchDir, false, "--dry-run must not create a run dir");
});

test("collect gathers state, exit codes and diff notes", () => {
  const res = orchRun("collect", (dir) => {
    seedBrief(dir);
    fs.writeFileSync(path.join(dir, "stub.mjs"),
      "console.log('report line');\nprocess.exit(process.argv.slice(2).join(' ').includes('w_bad') ? 1 : 0);\n");
    writeQueue(dir, {
      workerCmd: ["node", path.join(dir, "stub.mjs")],
      tasks: [task("w_ok"), task("w_bad")],
    });
  }, (dir) => `${RUNNER}
    const r = orch("run", "--queue", path.join(${JSON.stringify(dir)}, "q.json"));
    const runId = ${RUN_ID};
    const c = orch("collect", "--run", runId);
    console.log(JSON.stringify({ code: c.code, out: c.out }));`);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /=== w_ok — done exit 0/);
  assert.match(res.out, /=== w_bad — failed exit 1/);
  assert.match(res.out, /report line/); // stdout tail included
  assert.match(res.out, /git diff/); // temp cwd is not a repo → a note, never a crash
});

test("timeoutMs kills a stuck worker (state timeout)", () => {
  const res = orchRun("tmo", (dir) => {
    seedBrief(dir);
    fs.writeFileSync(path.join(dir, "stub-sleep.mjs"), "setTimeout(() => {}, 30000);\n");
    writeQueue(dir, { workerCmd: ["node", path.join(dir, "stub-sleep.mjs")], tasks: [task("slow", { timeoutMs: 400 })] });
  }, (dir) => `${RUNNER}
    const r = orch("run", "--queue", path.join(${JSON.stringify(dir)}, "q.json"));
    const runId = ${RUN_ID};
    const st = JSON.parse(fs.readFileSync(path.join(process.env.L4E_STORE_DIR, "orchestrate", runId, "status.json"), "utf8"));
    console.log(JSON.stringify({ code: r.code, state: st.slow.state }));`);
  assert.equal(res.state, "timeout");
  assert.equal(res.code, 1);
});

test("status rejects no-runs, unknown runs and unsafe run ids", () => {
  const res = orchRun("runs", null, () => `${RUNNER}
    console.log(JSON.stringify({
      none: orch("status"),
      nope: orch("status", "--run", "nope-123"),
      trav: orch("status", "--run", "../evil"),
    }));`);
  assert.equal(res.none.code, 1, "no runs yet is an error exit");
  assert.equal(res.nope.code, 1, "unknown run id is an error exit");
  assert.equal(res.trav.code, 1, "path separators must be rejected (no ORCH_DIR escape)");
});

test("run rejects bad --jobs", () => {
  const res = orchRun("jobs", (dir) => {
    seedBrief(dir);
    writeQueue(dir, { workerCmd: stub(0), tasks: [task("a")] });
  }, (dir) => `${RUNNER}
    const q = path.join(${JSON.stringify(dir)}, "q.json");
    console.log(JSON.stringify({ zero: orch("run", "--queue", q, "--jobs", "0"), nan: orch("run", "--queue", q, "--jobs", "abc") }));`);
  assert.equal(res.zero.code, 1);
  assert.equal(res.nan.code, 1);
});

test("belt orchestrate passthrough reaches the pool", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-orch-belt-"));
  try {
    fs.writeFileSync(path.join(dir, "brief.md"), "# b\n");
    fs.writeFileSync(path.join(dir, "q.json"), JSON.stringify({ workerCmd: stub(0), tasks: [task("t")] }));
    const r = spawnSync(process.execPath, [path.join(HUB, "belt.mjs"), "orchestrate", "plan", "--queue", path.join(dir, "q.json")], {
      encoding: "utf8",
      env: { ...process.env, L4E_STORE_DIR: dir, NODE_TEST_CONTEXT: "1" },
      timeout: 60000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\[t\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
