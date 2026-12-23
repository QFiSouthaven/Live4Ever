/**
 * lib/tools.mjs — tool registry, process lifecycle, status/doctor, backups.
 * Split out of lib.mjs (security-first refactor, Phase 1). Zero dependencies.
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import { HUB, TOOLS_DIR, STORE, LOGS_DIR, RUNTIME_FILE, BACKENDS } from "./paths.mjs";
import { readJson, writeJson, nowIso, withRuntimeLock } from "./store.mjs";
import { remember } from "./memory.mjs";

// basename() is load-bearing: belt_logs/MCP pass user-supplied ids, and
// path.join would happily normalize "../.." out of LOGS_DIR
export const toolLogPath = (id) => path.join(LOGS_DIR, `${path.basename(String(id))}.log`);

/** Last n lines of a tool's captured log as a string ("" if no log yet or empty). */
export async function tailLog(id, n = 40) {
  const p = toolLogPath(id);
  let size;
  try { size = fs.statSync(p).size; } catch { return ""; }
  if (!size) return "";
  const want = Math.max(1, Number(n) || 40);
  // read only the tail bytes: belt-started logs never rotate, and a full
  // readFileSync of a GB log stalls the long-lived MCP server (3× copies)
  const len = Math.min(size, Math.max(want * 8192, 65536));
  const fd = fs.openSync(p, "r");
  try {
    const buf = Buffer.alloc(len);
    // readSync returns the bytes actually read — if the log was truncated
    // between stat and read, the zero-filled tail of buf came back as NUL garbage
    const got = fs.readSync(fd, buf, 0, len, size - len);
    if (!got) return "";
    let text = buf.subarray(0, got).toString("utf8").replace(/\r\n?/g, "\n");
    if (size > len) {
      // only drop the first line if the window really starts mid-line — peek
      // the byte before it; \n there means the first line is complete
      const peek = Buffer.alloc(1);
      const pg = fs.readSync(fd, peek, 0, 1, size - len - 1);
      if (!(pg === 1 && peek[0] === 0x0a)) text = text.slice(text.indexOf("\n") + 1);
    }
    const lines = text.split("\n");
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    return lines.slice(-want).join("\n");
  } finally {
    fs.closeSync(fd);
  }
}

const dupWarned = new Set(); // loadTools runs constantly — warn once per id per process
const badManifestWarned = new Set();
export function loadTools() {
  if (!fs.existsSync(TOOLS_DIR)) return [];
  const tools = fs.readdirSync(TOOLS_DIR)
    .filter((f) => f.endsWith(".tool.json"))
    .map((f) => {
      const t = readJson(path.join(TOOLS_DIR, f));
      // a manifest that parses but isn't a plain object (bare string/array file)
      // threw on t.__file or a later path.resolve(t.path) and bricked every
      // status/list/serve call — drop it loudly, once per file
      if (!t || typeof t !== "object" || Array.isArray(t)) {
        if (t !== null && !badManifestWarned.has(f)) { badManifestWarned.add(f); console.error(`warn: ${f} is not a JSON object — skipped`); }
        return null;
      }
      t.__file = f;
      return t;
    })
    .filter(Boolean)
    .sort((a, b) => (a.id || "").localeCompare(b.id || ""));
  // duplicate ids silently shadow (findTool returns the first) — say so once
  const first = new Map();
  for (const t of tools) {
    if (!t.id) continue;
    if (first.has(t.id)) {
      if (!dupWarned.has(t.id)) { dupWarned.add(t.id); console.error(`warn: duplicate tool id "${t.id}" (${first.get(t.id)} and ${t.__file}) — first wins for findTool`); }
    } else first.set(t.id, t.__file);
  }
  return tools;
}

export const findTool = (id) => loadTools().find((t) => t.id === id) || null;

export function httpCheck(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    if (!url) return resolve({ ok: false, detail: "no url" });
    let req;
    try {
      req = http.get(url, { timeout: timeoutMs }, (res) => {
        // headers arrived, so the check's answer is already decided — but a reset
        // mid-body would emit an unhandled 'error' on the response stream and
        // crash the process; swallow it (resolve above already won).
        res.on("error", () => {});
        res.resume();
        resolve({ ok: res.statusCode < 500, detail: `HTTP ${res.statusCode}` });
      });
    } catch (e) {
      // schemeless health URL ("example.com/health") threw ERR_INVALID_URL
      // and bricked status/report — a bad URL is just a failed check
      return resolve({ ok: false, detail: `invalid health url: ${e.message}` });
    }
    req.on("error", (e) => resolve({ ok: false, detail: e.code || e.message }));
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, detail: "timeout" }); });
  });
}

export function portOpen(port, host = "127.0.0.1", timeoutMs = 700) {
  return new Promise((resolve) => {
    // a manifest typo (port 70000) made createConnection throw RangeError and
    // bricked status/list/doctor/serve — an out-of-range port is simply closed
    if (!(Number.isInteger(port) && port > 0 && port < 65536)) return resolve(false);
    const sock = createConnection({ port, host }, () => { sock.destroy(); resolve(true); });
    sock.on("error", () => resolve(false));
    sock.setTimeout(timeoutMs, () => { sock.destroy(); resolve(false); });
  });
}

export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; }
  // EPERM = exists but not openable (elevated/protected) — alive, not dead;
  // treating it as dead would double-spawn past the guard
  catch (e) { return e.code === "EPERM"; }
}

/**
 * Live command line of a pid, or null if unprobeable.
 * win32: CIM via powershell. Linux: /proc/<pid>/cmdline (NUL-separated argv).
 * Other posix (macOS): `ps -o args=`.
 */
export function procCmdline(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return null;
  if (process.platform === "win32") {
    try {
      const r = spawnSync("powershell", ["-NoProfile", "-Command",
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${n}").CommandLine`],
        { encoding: "utf8", timeout: 8000, windowsHide: true });
      if (r.status === 0 && r.stdout && r.stdout.trim()) return r.stdout.trim();
    } catch { /* probe unavailable — caller fails open */ }
    return null;
  }
  // procfs: the file exists for every live pid, so an empty read (zombie,
  // kernel thread) is a genuine "unprobeable" and must NOT fall through to ps —
  // ps would report "node <defunct>" and read as a brand-new identity.
  if (fs.existsSync(`/proc/${n}`)) {
    try {
      const argv = fs.readFileSync(`/proc/${n}/cmdline`, "utf8").split("\0").filter(Boolean);
      return argv.length ? argv.join(" ") : null;
    } catch { return null; } // EACCES on another user's process → unprobeable
  }
  try {
    const r = spawnSync("ps", ["-p", String(n), "-o", "args="], { encoding: "utf8", timeout: 5000 });
    if (r.status === 0 && r.stdout && r.stdout.trim()) return r.stdout.trim();
  } catch { /* probe unavailable — caller fails open */ }
  return null;
}

// Identity needles for a runtime record: argv-era records carry the argv array
// (every element must appear in the live command line — cmd.exe quotes path
// arguments, so a joined string would miss them); legacy records carry the cmd
// string. Substring matching stays a documented weakness (a needle can appear
// inside unrelated arguments) — it only ever has to reject a recycled pid.
const identityNeedles = (rec) =>
  Array.isArray(rec?.argv) && rec.argv.length ? rec.argv.map(String)
    : rec?.cmd ? [String(rec.cmd)] : null;

/**
 * Three-state identity probe for the KILL path (S4): unlike pidMatchesRecord
 * (fail-open for start paths), an unprobeable pid is its own answer here.
 * Returns "match" | "mismatch" | "unprobeable".
 */
function probeIdentity(rec) {
  const needles = identityNeedles(rec);
  if (!needles) return "match"; // nothing recorded to match against — legacy behavior
  const cl = procCmdline(rec.pid);
  if (cl === null) return "unprobeable";
  const low = cl.toLowerCase();
  return needles.every((n) => low.includes(n.toLowerCase())) ? "match" : "mismatch";
}

/**
 * Does the live process behind a runtime record still match what belt launched?
 * pidAlive can't tell a still-booting tool from an unrelated process that
 * recycled the pid after the tool died — this compares the recorded identity
 * against the live command line. Fails OPEN: an unprobeable pid is treated as
 * a match, so a CIM hiccup never wedges start/ensureUp (the kill path uses
 * probeIdentity and fails closed instead).
 */
export function pidMatchesRecord(rec) {
  if (!rec?.pid || !pidAlive(rec.pid)) return false;
  return probeIdentity(rec) !== "mismatch";
}

export function runtime() {
  if (!fs.existsSync(RUNTIME_FILE)) return { running: {} };
  try {
    const rt = JSON.parse(fs.readFileSync(RUNTIME_FILE, "utf8"));
    if (!rt || typeof rt !== "object" || Array.isArray(rt)) throw new Error("not an object");
    if (!rt.running || typeof rt.running !== "object" || Array.isArray(rt.running)) rt.running = {};
    return rt;
  } catch (e) {
    // a corrupt runtime.json must not silently become the empty fallback: the
    // next start would rewrite it from the empty base and orphan every tracked
    // pid — quarantine the bad file first so the loss is recoverable
    let moved = "";
    try {
      const q = `${RUNTIME_FILE}.corrupt-${nowIso().replace(/[:.]/g, "-")}`;
      fs.renameSync(RUNTIME_FILE, q);
      moved = ` — moved aside to ${path.basename(q)}`;
    } catch { /* locked or already gone — warn and fall back anyway */ }
    console.error(`warn: runtime.json is not readable JSON (${e.message}) — starting fresh${moved}`);
    return { running: {} };
  }
}
export const saveRuntime = (rt) => writeJson(RUNTIME_FILE, rt);

export async function toolRunning(t) {
  if (t.run?.port && await portOpen(t.run.port)) return true;
  const rec = runtime().running?.[t.id];
  return rec && pidAlive(rec.pid) ? true : false;
}

export async function listToolsStatus() {
  const out = [];
  for (const t of loadTools()) {
    out.push({
      id: t.id,
      name: t.name,
      kind: t.kind,
      status: (await toolRunning(t)) ? "running" : (t.status || "unknown"),
      port: t.run?.port ?? null,
      summary: t.summary,
    });
  }
  return out;
}

/** Resolve argv[0] against the tool cwd when it carries a separator — Node
 * would otherwise resolve a relative executable against the belt's own cwd.
 * Shared by startTool and the `belt test` runner so both agree. */
export function resolveSpawnArgv(argv, cwd) {
  const [exe, ...rest] = argv.map(String);
  return [/[\\/]/.test(exe) && !path.isAbsolute(exe) ? path.resolve(cwd, exe) : exe, ...rest];
}

export async function startTool(id) {
  const t = findTool(id);
  if (!t) return { ok: false, message: `no tool with id "${id}"` };
  if (!t.run?.cmd && !t.run?.argv) return { ok: false, message: `tool "${id}" has no run command (kind: ${t.kind})` };
  if (t.run.port && await portOpen(t.run.port))
    return { ok: true, message: `${id}: already listening on :${t.run.port}` };
  // The whole guard→spawn→record cycle runs under the runtime lock, so two
  // processes starting the same tool serialize instead of racing. A
  // tracked-but-still-booting pid (cold starts take tens of seconds to bind
  // the port) must not be double-spawned — the second spawn orphans the first
  // and overwrites its runtime record, so `belt stop` could never kill it.
  return withRuntimeLock(() => {
    const prior = runtime().running?.[id];
    if (prior?.pid && pidAlive(prior.pid)) {
      if (pidMatchesRecord(prior))
        return { ok: true, message: `${id}: already starting/running (pid ${prior.pid}) — check: belt logs ${id}` };
      // alive but a different program — the pid was recycled after the tool died;
      // drop the stale record and fall through to a fresh spawn
      const rt0 = runtime();
      if (rt0.running?.[id]?.pid === prior.pid) { delete rt0.running[id]; saveRuntime(rt0); }
    }
    const cwd = path.resolve(HUB, t.path || ".", t.run.cwd || "."); // path optional in hand-written manifests
    if (!fs.existsSync(cwd)) return { ok: false, message: `path missing: ${cwd}` };
    // S2: argv spawn (shell:false) is the default — the manifest never hands a
    // string to cmd.exe. A bare run.cmd is REFUSED; shell:true survives only as
    // an explicit per-manifest opt-in (doctor warns about it).
    const argv = Array.isArray(t.run.argv) && t.run.argv.length ? t.run.argv.map(String) : null;
    if (!argv && t.run.shell !== true)
      return { ok: false, message: `tool "${id}" has no run.argv and no explicit "shell": true — refusing to spawn a command string through a shell` };
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    const logPath = toolLogPath(id);
    const logFd = fs.openSync(logPath, "a");
    let child;
    try {
      if (argv) {
        // .cmd/.bat shims can't be spawned directly (Node throws EINVAL,
        // CVE-2024-27980) — manifests wrap those in cmd.exe /c themselves.
        const [exe, ...rest] = resolveSpawnArgv(argv, cwd);
        child = spawn(exe, rest, { cwd, env: { ...process.env, ...(t.run.env || {}) }, detached: true, stdio: ["ignore", logFd, logFd], windowsHide: true });
      } else {
        child = spawn(t.run.cmd, { cwd, shell: true, detached: true, stdio: ["ignore", logFd, logFd], windowsHide: true });
      }
    } finally {
      fs.closeSync(logFd); // child inherited the handle at spawn time
    }
    child.unref();
    const rt = runtime();
    // defense-in-depth under the lock: a writer that bypassed it (older code,
    // manual edit) still loses its race here instead of orphaning our pid
    const rival = rt.running?.[t.id];
    // identity-gated: a rival record whose pid was recycled must not make us
    // reap our own healthy spawn and report a bogus "already running"
    if (rival?.pid && rival.pid !== child.pid && pidAlive(rival.pid) && pidMatchesRecord(rival)) {
      try {
        if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        else process.kill(-child.pid, "SIGTERM");
      } catch { /* already gone */ }
      return { ok: true, message: `${id}: already starting/running (pid ${rival.pid}) — duplicate spawn reaped`, pid: rival.pid };
    }
    // argv is recorded alongside the joined cmd: the join is the human-readable
    // legacy field, the array is what pidMatchesRecord probes element-wise
    rt.running[t.id] = { pid: child.pid, startedAt: nowIso(), cmd: argv ? argv.join(" ") : t.run.cmd, ...(argv ? { argv } : {}), cwd, logPath };
    saveRuntime(rt);
    // verify-retry: a lockless stale writer can still clobber our record from
    // its snapshot (verified loss) — re-apply on a fresh read
    for (let attempt = 0; attempt < 2; attempt++) {
      const fresh = runtime();
      if (fresh.running?.[t.id]?.pid === child.pid) break; // ours survived
      if (fresh.running?.[t.id]) break; // a rival recorded this id meanwhile — they win
      fresh.running[t.id] = rt.running[t.id];
      saveRuntime(fresh);
    }
    // audit: security event in the chain — mirror:false so a sleeping E: never
    // stalls a start (the hub-local chain is the audit trail of record)
    try { remember(`started ${id} (pid ${child.pid})`, "belt", { tool: id, kind: "tool-start", actor: "auto", mirror: false }); } catch { }
    return { ok: true, message: `launched ${id} pid ${child.pid} (${argv ? argv.join(" ") : t.run.cmd})`, pid: child.pid, open: t.run.open || null, logPath };
  });
}

/**
 * Delete one runtime record from a FRESH read of the file. stopTool holds its
 * snapshot across a taskkill that can take seconds — saving that stale object
 * would clobber records another process (dashboard/MCP/CLI, other tool) added
 * meanwhile. The runtime lock plus this fresh read close that window.
 */
export function dropRuntimeRecord(id, expectedPid) {
  return withRuntimeLock(() => {
    const rt = runtime();
    const rec = rt.running?.[id];
    if (!rec) return;
    // If the record was replaced (tool restarted elsewhere) while our taskkill
    // ran, the fresh record belongs to the NEW process — deleting it would
    // orphan a live tool with no belt record.
    if (expectedPid != null && rec.pid !== expectedPid) return;
    delete rt.running[id];
    saveRuntime(rt);
    // a lockless stale writer may have resurrected the record — re-delete once,
    // but only the SAME (killed) pid; a new pid means a legitimate restart
    if (expectedPid != null && runtime().running?.[id]?.pid === expectedPid) {
      const fresh = runtime();
      if (fresh.running?.[id]?.pid === expectedPid) { delete fresh.running[id]; saveRuntime(fresh); }
    }
  });
}

export async function stopTool(id, { force = false } = {}) {
  const rt = runtime();
  const rec = rt.running?.[id];
  if (!rec) return { ok: false, message: `"${id}" not tracked as running by belt (may have been started elsewhere)` };
  if (!pidAlive(rec.pid)) {
    // already dead — the record is the only thing left to clean up
    dropRuntimeRecord(id, rec.pid);
    return { ok: true, message: `${id}: pid ${rec.pid} already gone — record cleared` };
  }
  // S4: the KILL path fails closed where start/ensureUp fail open. A CIM probe
  // that can't answer must not become a blind taskkill of a possibly-recycled
  // pid — refuse and make the operator vouch for the pid with --force.
  // (pidMatchesRecord stays fail-open for the start paths; test :491 pins that.)
  const ident = probeIdentity(rec);
  if (ident === "unprobeable" && !force)
    return { ok: false, message: `${id}: cannot verify pid ${rec.pid} still runs the recorded command (CIM probe unavailable) — refusing to kill blind; check the pid yourself, then retry with --force` };
  if (ident === "mismatch") {
    // pid is alive but runs a different program (recycled after the tool
    // died) — taskkill here would murder an innocent process; clear the record
    dropRuntimeRecord(id, rec.pid);
    return { ok: false, message: `${id}: pid ${rec.pid} is alive but no longer matches the recorded command (pid recycled?) — NOT killed, record cleared` };
  }
  if (process.platform === "win32") {
    // wait for taskkill and verify the pid actually died: a fire-and-forget
    // spawn reported "stopped" even when the kill failed (access denied,
    // elevated target), and the deleted record left the survivor unkillable
    // via belt while its port still showed running
    try { spawnSync("taskkill", ["/PID", String(rec.pid), "/T", "/F"], { timeout: 15000, windowsHide: true }); } catch { /* fall through to the pid check */ }
    if (pidAlive(rec.pid))
      return { ok: false, message: `taskkill could not terminate pid ${rec.pid} (still alive) — record kept; retry or kill it manually` };
    dropRuntimeRecord(id, rec.pid);
    try { remember(`stopped ${id} (pid ${rec.pid})`, "belt", { tool: id, kind: "kill", actor: "auto", mirror: false }); } catch { }
    return { ok: true, message: `stopped ${id} (pid ${rec.pid})` };
  }
  try {
    process.kill(-rec.pid, "SIGTERM");
  } catch (e) {
    // ESRCH etc. on an already-gone group must not strand the record forever
    if (pidAlive(rec.pid)) return { ok: false, message: `failed to stop pid ${rec.pid}: ${e.message}` };
    dropRuntimeRecord(id, rec.pid);
    return { ok: true, message: `${id}: pid ${rec.pid} already gone — record cleared` };
  }
  dropRuntimeRecord(id, rec.pid);
  try { remember(`stopped ${id} (pid ${rec.pid})`, "belt", { tool: id, kind: "kill", actor: "auto", mirror: false }); } catch { }
  return { ok: true, message: `stopped ${id} (pid ${rec.pid})` };
}

/**
 * Make sure a tool is up: if not running, start it and wait (poll toolRunning)
 * until it answers or timeoutMs expires. The autonomy primitive: harnesses
 * call this instead of babysitting start+poll loops.
 */
export async function ensureUp(id, opts = {}) {
  // coerce before use: a string timeoutMs made Date.now()+timeoutMs a string
  // concat, so the deadline was never reached and the poll loop hung forever
  let timeoutMs = Number(opts.timeoutMs);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) timeoutMs = 60000;
  timeoutMs = Math.min(timeoutMs, 600000);
  const t = findTool(id);
  if (!t) return { ok: false, message: `no tool with id "${id}"` };
  if (t.run?.port && await portOpen(t.run.port)) return { ok: true, running: true, wasRunning: true };
  // a tracked pid only counts as up if it still matches what belt launched —
  // a recycled pid would otherwise make ensureUp claim a dead tool is running
  // (and for portless tools, send restCall traffic into the void)
  const rec = runtime().running?.[id];
  if (rec?.pid && pidAlive(rec.pid) && pidMatchesRecord(rec)) return { ok: true, running: true, wasRunning: true };
  if (!t.run?.cmd && !t.run?.argv) return { ok: false, message: `"${id}" is not running and has no run command (kind: ${t.kind})` };
  const s = await startTool(id);
  if (!s.ok) return { ok: false, message: `could not start ${id}: ${s.message}` };
  const deadline = Date.now() + timeoutMs;
  // A live pid is NOT up — wait for the port to actually bind (tsx cold starts take tens of seconds).
  while (Date.now() < deadline) {
    const up = t.run.port ? await portOpen(t.run.port) : await toolRunning(t);
    if (up) return { ok: true, running: true, wasRunning: false, startedAs: s };
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { ok: false, message: `${id} did not come up within ${Math.round(timeoutMs / 1000)}s — check: belt logs ${id}` };
}

export async function startAll() {
  const results = [];
  for (const t of loadTools()) {
    if (!t.run?.cmd && !t.run?.argv) continue;
    results.push({ id: t.id, ...(await startTool(t.id)) });
  }
  return results;
}

export async function stopAll(opts = {}) {
  const ids = Object.keys(runtime().running || {});
  const results = [];
  for (const id of ids) results.push({ id, ...(await stopTool(id, opts)) });
  return results;
}

export function backupHub() {
  const stamp = nowIso().replace(/[:.]/g, "-");
  // L4E_BACKUP_DIR keeps tests (and operators) from writing into the real hub
  const root = process.env.L4E_BACKUP_DIR ? path.resolve(process.env.L4E_BACKUP_DIR) : path.join(HUB, "backups");
  const dest = path.join(root, `belt-${stamp}`);
  fs.mkdirSync(dest, { recursive: true });
  const copied = [];
  // "lib" is the split core (Phase 1 refactor) — omitting it would back up
  // only the lib.mjs re-export stub and silently lose every module
  for (const item of ["tools", "store", "docs", "scripts", "mcp", "test", "lib", "belt.mjs", "lib.mjs", "serve.mjs", "CLAUDE.md", "README.md"]) {
    // with the L4E_*_DIR seam active the backup must capture the ACTIVE
    // registry/store, not the untouched defaults under HUB
    const src = item === "tools" ? TOOLS_DIR : item === "store" ? STORE : path.join(HUB, item);
    if (!fs.existsSync(src)) continue;
    // store: back up the data files only (skip logs/ noise and outputs/ bulk)
    if (item === "store") {
      fs.mkdirSync(path.join(dest, "store"), { recursive: true });
      for (const s of ["ideas.json", "memory.jsonl", "runtime.json"])
        if (fs.existsSync(path.join(src, s))) fs.copyFileSync(path.join(src, s), path.join(dest, "store", s));
      copied.push("store (data files only)");
      continue;
    }
    fs.cpSync(src, path.join(dest, item), { recursive: true });
    copied.push(item);
  }
  // backups/ grew unbounded — nudge rather than auto-delete operator data
  try {
    const snaps = fs.readdirSync(root).filter((d) => d.startsWith("belt-")).sort();
    if (snaps.length > 10) console.error(`note: ${root} holds ${snaps.length} snapshots — oldest is ${snaps[0]}; prune if you don't need them`);
  } catch { /* unreadable root — nothing to say */ }
  return { dest, copied };
}

// writeJson's tmp+rename leaves a `*.tmp-<pid>` behind if the writer dies
// between write and rename. A SUSPENDED (not crashed) writer can legitimately
// hold one for minutes, so the floor is 30 min — far past any real rename,
// short enough that a dead writer's litter doesn't outlive the day. Runs
// under the runtime lock on every status poll.
function sweepStaleTmp() {
  const FLOOR_MS = 30 * 60 * 1000;
  let names;
  try { names = fs.readdirSync(STORE); } catch { return; }
  for (const f of names) {
    if (!/\.tmp-\d+$/.test(f)) continue;
    const p = path.join(STORE, f);
    try { if (Date.now() - fs.statSync(p).mtimeMs > FLOOR_MS) fs.rmSync(p, { force: true }); } catch { }
  }
}

/**
 * Drop runtime records whose pid is dead (crash/reboot/Task-Manager leftovers).
 * Dead-pid only — no CIM probe, so it's cheap enough to run on every status
 * poll; reused-pid records are handled by the identity guard where they matter.
 */
export function pruneRuntime() {
  return withRuntimeLock(() => {
    sweepStaleTmp();
    const rt = runtime();
    const dead = [];
    for (const [id, rec] of Object.entries(rt.running || {}))
      if (!pidAlive(rec?.pid)) dead.push(id);
    if (dead.length) {
      // re-read fresh before writing: a record another process added during our
      // pidAlive sweep must not be clobbered by this stale snapshot
      const fresh = runtime();
      for (const id of dead)
        if (fresh.running?.[id] && !pidAlive(fresh.running[id].pid)) delete fresh.running[id];
      saveRuntime(fresh);
    }
    return dead.length;
  });
}

export async function statusAll() {
  pruneRuntime(); // status is the most-polled path — auto-reaps dead records
  const backends = [];
  for (const b of BACKENDS) {
    const r = await httpCheck(b.url);
    backends.push({ ...b, up: r.ok, detail: r.detail });
  }
  const tools = [];
  for (const t of loadTools()) {
    const running = await toolRunning(t);
    let detail = null;
    if (t.health) detail = (await httpCheck(t.health)).ok ? "healthy" : "no health response";
    else if (t.run?.port) detail = (await portOpen(t.run.port)) ? `port :${t.run.port} open` : `port :${t.run.port} closed`;
    tools.push({ id: t.id, running, detail });
  }
  return { backends, tools };
}

export async function doctorAll() {
  const results = [];
  for (const t of loadTools()) {
    const issues = [];
    const toolPath = path.resolve(HUB, t.path || "."); // same HUB-relative resolution startTool uses
    if (!fs.existsSync(toolPath)) issues.push(`path missing: ${toolPath}`);
    if (t.requires?.node_modules && !fs.existsSync(path.join(toolPath, "node_modules")))
      issues.push("node_modules missing — run npm install there");
    if (t.requires?.venv && !fs.existsSync(path.join(toolPath, ".venv")))
      issues.push(".venv missing — provision the venv (see tool docs)");
    for (const f of t.requires?.env_file || []) {
      if (!fs.existsSync(path.join(toolPath, f))) issues.push(`missing ${f}`);
    }
    if (t.run?.port && await portOpen(t.run.port)) issues.push(`port :${t.run.port} already in use (already running?)`);
    // S2 warnings (not issues — a shell opt-in is legal, just loud): shell:true
    // hands the manifest string to cmd.exe; a bare run.cmd is refused at start
    const warnings = [];
    if (t.run?.shell === true) warnings.push(`run.shell=true — command string goes through cmd.exe (prefer run.argv)`);
    else if (t.run?.cmd && !t.run?.argv) warnings.push(`run.cmd without run.argv — start refuses until converted (or set run.shell=true)`);
    results.push({ id: t.id, ok: issues.length === 0, issues, warnings });
  }
  return results;
}
