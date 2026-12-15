#!/usr/bin/env node
/**
 * orchestrate.mjs — the belt-ified orchestrator pool (idea-mxnnznwz).
 *
 * The pattern that built this belt, made re-runnable: a queue file lists N
 * worker tasks (brief + branch + cwd), `run` spawns them as headless
 * `claude -p` workers (argv spawn, shell:false — house rule), up to --jobs
 * concurrent, and records per-task state under store/orchestrate/<runId>/ so
 * `status` can watch and `collect` can mechanically gather the verification
 * inputs (state, exit, report tail, git diff --stat) afterwards.
 *
 * Usage:
 *   node scripts/orchestrate.mjs plan    --queue <f>
 *   node scripts/orchestrate.mjs run     --queue <f> [--jobs N] [--dry-run] [--run-id id]
 *   node scripts/orchestrate.mjs status  [--run <id>]
 *   node scripts/orchestrate.mjs collect [--run <id>]
 *
 * workerCmd is the test seam: default ["claude"], tests inject ["node","-e",…]
 * stubs — a real claude is NEVER spawned by the suite. Stub workers must
 * tolerate the appended claude flags: a `node -e` stub needs a trailing "--"
 * in workerCmd or node's own option parser eats -p/--model before the script
 * runs (script-file stubs are immune — parsing ends at the script path).
 * On Windows a bare .cmd
 * shim (like `claude`) can't be spawned directly (EINVAL since the
 * CVE-2024-27980 fix), so the pool retries once through `cmd.exe /c` — the
 * same wrap belt manifests use for npm/npx shims.
 *
 * Zero dependencies. State writes are plain writeJson: one supervisor process
 * owns a run dir (single writer), so no cross-process lock is needed.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { ORCH_DIR, writeJson, readJson, nowIso } from "../lib.mjs";

const USAGE = `usage: node scripts/orchestrate.mjs plan --queue <f>
       node scripts/orchestrate.mjs run --queue <f> [--jobs N] [--dry-run] [--run-id id]
       node scripts/orchestrate.mjs status [--run <id>]
       node scripts/orchestrate.mjs collect [--run <id>]`;

const fail = (msg) => { console.error(msg); process.exit(1); };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "run";
// file-safe task name — same Windows-invalid escape as `call --save`
const safeName = (s) => String(s).replace(/[<>:"|?*\\/]/g, "-");
// a run id must never carry separators — it is joined onto ORCH_DIR
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--queue") opts.queue = argv[++i];
    else if (a === "--jobs") opts.jobs = argv[++i];
    else if (a === "--run") opts.run = argv[++i];
    else if (a === "--run-id") opts.runId = argv[++i];
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--help" || a === "-h") { console.log(USAGE); process.exit(0); }
    else fail(`unknown flag: ${a}\n${USAGE}`);
  }
  if (opts.queue !== undefined && typeof opts.queue !== "string") fail(`--queue needs a value\n${USAGE}`);
  if (opts.run !== undefined && typeof opts.run !== "string") fail(`--run needs a value\n${USAGE}`);
  if (opts.runId !== undefined && typeof opts.runId !== "string") fail(`--run-id needs a value\n${USAGE}`);
  return opts;
}

// ---------------------------------------------------------------- queue

/**
 * Load + fully validate a queue file BEFORE anything spawns. Every problem is
 * collected and reported at once (a worker that dies on task 7 of 8 because
 * task 7 had a typo'd budget is a wasted slot). cwd/brief paths resolve
 * relative to the queue file so queues are portable.
 */
function loadQueue(file) {
  const p = path.resolve(file);
  if (!fs.existsSync(p)) fail(`queue file missing: ${p}`);
  let q;
  try { q = JSON.parse(fs.readFileSync(p, "utf8")); }
  catch (e) { fail(`queue file is not valid JSON: ${p} (${e.message})`); }
  const dir = path.dirname(p);
  const errors = [];
  if (!q || typeof q !== "object" || Array.isArray(q)) fail("queue file must be a JSON object");
  if (q.id != null && typeof q.id !== "string") errors.push("id must be a string");
  const workerCmd = q.workerCmd ?? ["claude"];
  if (!Array.isArray(workerCmd) || !workerCmd.length || workerCmd.some((x) => typeof x !== "string" || !x))
    errors.push("workerCmd must be a non-empty array of strings");
  const defaults = q.defaults ?? {};
  if (typeof defaults !== "object" || defaults === null || Array.isArray(defaults)) errors.push("defaults must be an object");
  if (defaults.model != null && typeof defaults.model !== "string") errors.push("defaults.model must be a string");
  if (defaults.budgetUsd != null && !(Number(defaults.budgetUsd) > 0)) errors.push("defaults.budgetUsd must be a positive number");
  if (!Array.isArray(q.tasks) || !q.tasks.length) errors.push("tasks must be a non-empty array");
  const names = new Set();
  const tasks = [];
  for (const [i, t] of (Array.isArray(q.tasks) ? q.tasks : []).entries()) {
    const at = `tasks[${i}]`;
    if (!t || typeof t !== "object") { errors.push(`${at} must be an object`); continue; }
    const name = typeof t.name === "string" && t.name.trim() ? t.name.trim() : null;
    if (!name) errors.push(`${at}.name required`);
    else if (names.has(name)) errors.push(`${at}.name duplicate: ${name}`); // names key status.json + file names
    else names.add(name);
    if (typeof t.branch !== "string" || !t.branch.trim()) errors.push(`${at}.branch required`);
    const brief = typeof t.brief === "string" && t.brief.trim() ? path.resolve(dir, t.brief) : null;
    if (!brief) errors.push(`${at}.brief required (path to the worker brief file)`);
    else if (!fs.existsSync(brief)) errors.push(`${at}.brief missing: ${brief}`);
    const cwd = typeof t.cwd === "string" && t.cwd.trim() ? path.resolve(dir, t.cwd) : null;
    if (!cwd) errors.push(`${at}.cwd required`);
    else if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) errors.push(`${at}.cwd missing: ${cwd}`);
    if (t.owns != null && (!Array.isArray(t.owns) || t.owns.some((g) => typeof g !== "string")))
      errors.push(`${at}.owns must be an array of glob strings`);
    if (t.model != null && typeof t.model !== "string") errors.push(`${at}.model must be a string`);
    if (t.budgetUsd != null && !(Number(t.budgetUsd) > 0)) errors.push(`${at}.budgetUsd must be a positive number`);
    if (t.extraArgs != null && (!Array.isArray(t.extraArgs) || t.extraArgs.some((x) => typeof x !== "string")))
      errors.push(`${at}.extraArgs must be an array of strings`);
    if (t.timeoutMs != null && !(Number(t.timeoutMs) > 0)) errors.push(`${at}.timeoutMs must be a positive number`);
    tasks.push({ ...t, name: name || at, brief, cwd });
  }
  if (errors.length) for (const e of errors) console.error(`queue: ${e}`);
  return { q, p, dir, errors, tasks, workerCmd: workerCmd.map(String), defaults };
}

/**
 * The pinned worker argv: workerCmd + the headless-claude dispatch shape this
 * belt's own fan-out used. model/budgetUsd come from the task, else defaults;
 * omitted entirely when neither sets them (a stub worker doesn't need them).
 */
function workerArgv(t, workerCmd, defaults) {
  const model = t.model ?? defaults.model;
  const budget = t.budgetUsd ?? defaults.budgetUsd;
  const prompt = `Read ${t.brief} and execute it exactly. You are worker ${t.name}. Work only inside the current directory.`;
  const argv = [...workerCmd, "-p", prompt];
  if (model != null) argv.push("--model", String(model));
  if (budget != null) argv.push("--max-budget-usd", String(budget));
  argv.push("--dangerously-skip-permissions", "--strict-mcp-config", "--output-format", "json");
  if (Array.isArray(t.extraArgs)) argv.push(...t.extraArgs);
  return argv;
}

function printPlan(Q, plan, jobs) {
  console.log(`queue: ${Q.p}`);
  console.log(`workerCmd: ${JSON.stringify(Q.workerCmd)}  defaults: ${JSON.stringify(Q.defaults)}  jobs: ${jobs}`);
  console.log(`tasks (${plan.length}):`);
  for (const t of plan) {
    console.log(`  [${t.name}] branch=${t.branch} cwd=${t.cwd}`);
    console.log(`    argv: ${JSON.stringify(t.argv)}`);
  }
}

// ---------------------------------------------------------------- run

function gitBase(cwd) {
  try {
    const r = spawnSync("git", ["-C", cwd, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 15000 });
    return r.status === 0 ? r.stdout.trim() : null;
  } catch { return null; }
}

/**
 * Spawn one worker and resolve when it exits. States: running → done|failed|
 * timeout, each transition persisted to status.json (single writer). The
 * win32 cmd.exe retry covers bare .cmd shims: spawn("claude") throws EINVAL
 * (or ENOENTs via the error event) when only claude.cmd exists.
 */
function runTask(t, runDir, status, save) {
  return new Promise((resolve) => {
    const safe = safeName(t.name);
    const outFd = fs.openSync(path.join(runDir, `${safe}.out`), "a");
    const errFd = fs.openSync(path.join(runDir, `${safe}.err`), "a");
    const st = status[t.name];
    st.state = "running"; st.startedAt = nowIso(); save();
    let settled = false, timedOut = false, timer = null;
    const finish = (state, exit) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { fs.closeSync(outFd); } catch { }
      try { fs.closeSync(errFd); } catch { }
      st.state = state; st.exit = exit; st.endedAt = nowIso(); save();
      resolve();
    };
    const canWrap = (e, argv, wrapped) =>
      process.platform === "win32" && !wrapped && ["ENOENT", "EINVAL"].includes(e.code) &&
      !/[\\/]/.test(argv[0]) && !/\.(cmd|bat)$/i.test(argv[0]);
    const start = (argv, wrapped) => {
      const [exe, ...rest] = argv;
      let child;
      try {
        child = spawn(exe, rest, { cwd: t.cwd, stdio: ["ignore", outFd, errFd], windowsHide: true });
      } catch (e) {
        if (canWrap(e, argv, wrapped)) return start(["cmd.exe", "/c", ...argv], true);
        st.error = e.message; return finish("failed", null);
      }
      st.pid = child.pid ?? null; save();
      child.on("error", (e) => {
        if (canWrap(e, argv, wrapped)) return start(["cmd.exe", "/c", ...argv], true);
        st.error = e.message; finish("failed", null);
      });
      child.on("exit", (code) => finish(timedOut ? "timeout" : code === 0 ? "done" : "failed", code));
      if (t.timeoutMs) timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { } }, Number(t.timeoutMs));
    };
    start(t.argv, false);
  });
}

async function pool(plan, runDir, status, save, jobs) {
  const pending = [...plan];
  const worker = async () => { while (pending.length) await runTask(pending.shift(), runDir, status, save); };
  await Promise.all(Array.from({ length: Math.min(jobs, plan.length) }, worker));
}

async function cmdRun(opts) {
  if (!opts.queue) fail(`--queue required\n${USAGE}`);
  const Q = loadQueue(opts.queue);
  if (Q.errors.length) process.exit(1);
  let jobs = 4;
  if (opts.jobs !== undefined) {
    jobs = Number(opts.jobs);
    if (!Number.isInteger(jobs) || jobs < 1) fail(`--jobs must be a positive integer, got "${opts.jobs}"`);
  }
  const plan = Q.tasks.map((t) => ({ ...t, argv: workerArgv(t, Q.workerCmd, Q.defaults) }));
  if (opts.dryRun) { printPlan(Q, plan, jobs); console.log("dry run — nothing spawned"); return; }
  let runId;
  if (opts.runId !== undefined) {
    if (!RUN_ID_RE.test(opts.runId)) fail(`--run-id must match ${RUN_ID_RE} (no path separators)`);
    runId = opts.runId;
  } else {
    // no queue id → name the run after the queue FILE, not "undefined"
    runId = `${slug(Q.q.id ?? path.basename(Q.p, ".json"))}-${nowIso().slice(0, 19).replace(/[:T]/g, "-")}`;
  }
  const runDir = path.join(ORCH_DIR, runId);
  if (fs.existsSync(runDir)) fail(`run dir already exists: ${runDir} — pick another --run-id`);
  fs.mkdirSync(runDir, { recursive: true });
  // base commit per task, recorded at spawn time — collect diffs base...HEAD
  // so uncommitted pre-run state in a worker cwd can't masquerade as its work
  const bases = plan.map((t) => gitBase(t.cwd));
  writeJson(path.join(runDir, "run.json"), {
    runId, startedAt: nowIso(), queueFile: Q.p, jobs, workerCmd: Q.workerCmd, defaults: Q.defaults,
    tasks: plan.map((t, i) => ({ name: t.name, cwd: t.cwd, branch: t.branch, owns: t.owns ?? [], base: bases[i], argv: t.argv })),
  });
  const status = {};
  for (const t of plan) status[t.name] = { state: "queued", pid: null, exit: null, startedAt: null, endedAt: null };
  const save = () => writeJson(path.join(runDir, "status.json"), status);
  save();
  console.log(`run ${runId} — ${plan.length} task(s), up to ${jobs} concurrent`);
  console.log(`state: ${runDir}`);
  await pool(plan, runDir, status, save, jobs);
  const count = (s) => Object.values(status).filter((x) => x.state === s).length;
  console.log(`finished: ${count("done")} done, ${count("failed")} failed, ${count("timeout")} timeout`);
  process.exitCode = count("done") === plan.length ? 0 : 1;
}

// ---------------------------------------------------------------- status / collect

function resolveRun(id) {
  if (id !== undefined) {
    if (!RUN_ID_RE.test(id)) fail(`bad run id: ${id} (must match ${RUN_ID_RE})`);
    const d = path.join(ORCH_DIR, id);
    if (!fs.existsSync(d)) fail(`no such run: ${id} (looked in ${d})`);
    return d;
  }
  if (!fs.existsSync(ORCH_DIR)) fail(`no runs yet (${ORCH_DIR} does not exist)`);
  // run ids embed their start timestamp, so lexicographic sort == chronological
  const runs = fs.readdirSync(ORCH_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  if (!runs.length) fail(`no runs yet (${ORCH_DIR} is empty)`);
  return path.join(ORCH_DIR, runs[runs.length - 1]);
}

function cmdStatus(opts) {
  const runDir = resolveRun(opts.run);
  const st = readJson(path.join(runDir, "status.json"));
  if (!st) fail(`no readable status.json in ${runDir}`);
  const run = readJson(path.join(runDir, "run.json"), {});
  console.log(`run ${path.basename(runDir)}${run.startedAt ? ` — started ${run.startedAt}` : ""}  (${runDir})`);
  const pad = (s, n) => String(s ?? "-").padEnd(n);
  console.log(`${pad("TASK", 20)} ${pad("STATE", 9)} ${pad("PID", 8)} ${pad("EXIT", 5)} ${pad("STARTED", 26)}ENDED`);
  for (const [name, s] of Object.entries(st))
    console.log(`${pad(name, 20)} ${pad(s.state, 9)} ${pad(s.pid, 8)} ${pad(s.exit, 5)} ${pad(s.startedAt, 26)}${s.endedAt ?? "-"}`);
}

const tailFile = (p, n) => {
  try { return fs.readFileSync(p, "utf8").trimEnd().split(/\r?\n/).slice(-n).join("\n"); }
  catch { return ""; }
};

/**
 * The verification inputs, mechanically gathered: per-task state + exit code,
 * the tail of the worker's stdout (its report/result — claude workers print
 * --output-format json there), and `git diff --stat base...HEAD` in the task
 * cwd. A non-repo cwd or missing git degrades to a note, never a crash.
 */
function cmdCollect(opts) {
  const runDir = resolveRun(opts.run);
  const run = readJson(path.join(runDir, "run.json"));
  if (!run) fail(`no readable run.json in ${runDir}`);
  const st = readJson(path.join(runDir, "status.json"), {});
  for (const t of run.tasks) {
    const s = st[t.name] || {};
    console.log(`=== ${t.name} — ${s.state ?? "?"}${s.exit != null ? ` exit ${s.exit}` : ""}${s.error ? ` (${s.error})` : ""}  branch ${t.branch}  cwd ${t.cwd}`);
    const out = tailFile(path.join(runDir, `${safeName(t.name)}.out`), 15);
    console.log(out ? `--- stdout tail:\n${out}` : "--- (no stdout)");
    const err = tailFile(path.join(runDir, `${safeName(t.name)}.err`), 5);
    if (err) console.log(`--- stderr tail:\n${err}`);
    if (t.cwd && fs.existsSync(t.cwd)) {
      const args = t.base ? ["-C", t.cwd, "diff", "--stat", `${t.base}...HEAD`] : ["-C", t.cwd, "diff", "--stat", "HEAD"];
      const r = spawnSync("git", args, { encoding: "utf8", timeout: 30000 });
      if (r.status !== 0) console.log(`--- git diff --stat failed: ${(r.stderr || r.error?.message || "").toString().trim().slice(0, 200)}`);
      else console.log(`--- git diff --stat${t.base ? " (base...HEAD)" : " (working tree vs HEAD — no base recorded)"}:\n${r.stdout.trim() || "(no changes)"}`);
    } else console.log(`--- git diff skipped: cwd missing (${t.cwd})`);
    console.log("");
  }
}

// ---------------------------------------------------------------- main

const [cmd, ...rest] = process.argv.slice(2);
const opts = parseArgs(rest);
if (cmd === "plan") {
  if (!opts.queue) fail(`--queue required\n${USAGE}`);
  const Q = loadQueue(opts.queue);
  if (Q.errors.length) process.exit(1);
  printPlan(Q, Q.tasks.map((t) => ({ ...t, argv: workerArgv(t, Q.workerCmd, Q.defaults) })), 4);
} else if (cmd === "run") await cmdRun(opts);
else if (cmd === "status") cmdStatus(opts);
else if (cmd === "collect") cmdCollect(opts);
else { console.error(USAGE); process.exit(1); }
