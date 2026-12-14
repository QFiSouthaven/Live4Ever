/**
 * lib.mjs — shared core of the Live4Ever tool belt.
 * Used by belt.mjs (CLI) and mcp/belt-mcp.mjs (MCP server for harnesses).
 * Zero dependencies.
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { createConnection } from "node:net";

export const HUB = path.dirname(fileURLToPath(import.meta.url));
// L4E_TOOLS_DIR / L4E_STORE_DIR redirect the registry + stores — hermetic
// tests run in child processes with these pointed at temp dirs so they never
// touch the real store/ or tools/. Read at import time; set before import.
export const TOOLS_DIR = process.env.L4E_TOOLS_DIR ? path.resolve(process.env.L4E_TOOLS_DIR) : path.join(HUB, "tools");
export const STORE = process.env.L4E_STORE_DIR ? path.resolve(process.env.L4E_STORE_DIR) : path.join(HUB, "store");
export const RUNTIME_FILE = path.join(STORE, "runtime.json");
export const IDEAS_FILE = path.join(STORE, "ideas.json");
export const MEMORY_FILE = path.join(STORE, "memory.jsonl");
export const OUTPUTS_DIR = path.join(STORE, "outputs");
export const LOGS_DIR = path.join(STORE, "logs");
// an ambient L4E_*_DIR (operator profile, inherited env) silently redirects
// every read/write — say so once, loudly, outside the test runner where it's expected
if ((process.env.L4E_TOOLS_DIR || process.env.L4E_STORE_DIR || process.env.L4E_P0_MEMORY) && !process.env.NODE_TEST_CONTEXT)
  console.error(`warn: L4E_*_DIR seam active — tools=${TOOLS_DIR} store=${STORE} (hub defaults NOT used)`);
// L4E_LMSTUDIO_BASE / L4E_OLLAMA_BASE redirect the LLM backends (test seam —
// lets tests point routeWish/llmChat at fakes instead of the real LM Studio)
export const LMSTUDIO_BASE = process.env.L4E_LMSTUDIO_BASE || "http://127.0.0.1:1234";
export const OLLAMA_BASE = process.env.L4E_OLLAMA_BASE || "http://127.0.0.1:11434";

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
// L4E_P0_MEMORY redirects the P0 mirror too — hermetic tests point it at a
// temp file so the mirror path is testable without E: (and never touches it)
export const P0_MEMORY = process.env.L4E_P0_MEMORY ? path.resolve(process.env.L4E_P0_MEMORY) : "E:\\P0\\memory.json"; // Root Memory Hub (may be absent)

// honor the LLM seams so seam'd tests/serve instances never probe the real
// backends (defaults are byte-identical to the old hardcoded urls)
export const BACKENDS = [
  { id: "lmstudio", label: "LM Studio", url: `${LMSTUDIO_BASE}/v1/models` },
  { id: "ollama", label: "Ollama", url: `${OLLAMA_BASE}/api/tags` },
];

export const readJson = (p, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); }
  catch (e) {
    // A corrupt-but-present store silently becoming the fallback is data loss —
    // say so loudly before some later write overwrites it.
    if (fs.existsSync(p)) console.error(`warn: ${p} is not readable JSON (${e.message}) — using fallback; fix the file before it gets overwritten`);
    return fallback;
  }
};
export const writeJson = (p, obj) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  // tmp + rename: a crash mid-write can't leave a truncated store that readJson
  // would silently treat as empty (rename replaces atomically on one volume).
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  // Windows: rename over a file another process holds open (dashboard/MCP
  // polling the store) fails EPERM/EBUSY — retry briefly, then clean up tmp.
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) {
      if (attempt >= 4 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        try { fs.unlinkSync(tmp); } catch { /* tmp already gone */ }
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
};
export const nowIso = () => new Date().toISOString();

// ------------------------------------------------------------------ tools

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

/** Live command line of a pid (Windows CIM probe), or null if unprobeable. */
export function procCmdline(pid) {
  try {
    const r = spawnSync("powershell", ["-NoProfile", "-Command",
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`],
      { encoding: "utf8", timeout: 8000, windowsHide: true });
    if (r.status === 0 && r.stdout && r.stdout.trim()) return r.stdout.trim();
  } catch { /* probe unavailable — caller fails open */ }
  return null;
}

/**
 * Does the live process behind a runtime record still match what belt launched?
 * pidAlive can't tell a still-booting tool from an unrelated process that
 * recycled the pid after the tool died — this compares the recorded cmd against
 * the live command line (shell:true spawns keep the cmd string in the wrapper's
 * CommandLine). Fails OPEN: an unprobeable pid is treated as a match, so a CIM
 * hiccup never wedges start/stop.
 */
export function pidMatchesRecord(rec) {
  if (!rec?.pid || !pidAlive(rec.pid)) return false;
  if (process.platform !== "win32" || !rec.cmd) return true;
  const cl = procCmdline(rec.pid);
  if (cl === null) return true;
  return cl.toLowerCase().includes(String(rec.cmd).toLowerCase());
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

/**
 * Cross-process mutex built on mkdir atomicity — the store's only lock
 * primitive (ideas.json and runtime.json share it; lock path = <file>.lock).
 * Ownership token: a stealer (holder stalled past the stale window) replaces
 * it, so each holder's finally only ever deletes ITS OWN lock — never one a
 * stealer now owns (that cascade let a third writer in beside the holder).
 */
function withFileLock(lock, fn) {
  const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  let acquired = false;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      fs.mkdirSync(lock);
      try { fs.writeFileSync(path.join(lock, "token"), token); } catch { }
      acquired = true;
      break;
    }
    catch (e) {
      if (e.code !== "EEXIST") break; // store unwritable — proceed, writeJson fails loudly
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { recursive: true, force: true }); } catch { }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); // 25ms × 200 = 5s max wait
    }
  }
  try { return fn(); }
  // only delete a lock we actually created AND still own — the 5s-timeout path
  // runs degraded-but-unlocked and must NOT rmSync the real holder's lock
  finally {
    if (acquired) {
      try {
        if (fs.readFileSync(path.join(lock, "token"), "utf8") === token) fs.rmSync(lock, { recursive: true, force: true });
      } catch { }
    }
  }
}

/**
 * Serialize runtime.json read-modify-write cycles across processes (CLI,
 * dashboard and MCP server all mutate it). writeJson's tmp+rename keeps
 * readers whole; the lock closes the lost-update window between read and save.
 */
export function withRuntimeLock(fn) { return withFileLock(RUNTIME_FILE + ".lock", fn); }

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

export async function startTool(id) {
  const t = findTool(id);
  if (!t) return { ok: false, message: `no tool with id "${id}"` };
  if (!t.run?.cmd) return { ok: false, message: `tool "${id}" has no run command (kind: ${t.kind})` };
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
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    const logPath = toolLogPath(id);
    const logFd = fs.openSync(logPath, "a");
    let child;
    try {
      child = spawn(t.run.cmd, { cwd, shell: true, detached: true, stdio: ["ignore", logFd, logFd], windowsHide: true });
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
        if (process.platform === "win32") spawn(`taskkill /PID ${child.pid} /T /F`, { shell: true, stdio: "ignore" });
        else process.kill(-child.pid, "SIGTERM");
      } catch { /* already gone */ }
      return { ok: true, message: `${id}: already starting/running (pid ${rival.pid}) — duplicate spawn reaped`, pid: rival.pid };
    }
    rt.running[t.id] = { pid: child.pid, startedAt: nowIso(), cmd: t.run.cmd, cwd, logPath };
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
    return { ok: true, message: `launched ${id} pid ${child.pid} (${t.run.cmd})`, pid: child.pid, open: t.run.open || null, logPath };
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

export async function stopTool(id) {
  const rt = runtime();
  const rec = rt.running?.[id];
  if (!rec) return { ok: false, message: `"${id}" not tracked as running by belt (may have been started elsewhere)` };
  if (!pidAlive(rec.pid)) {
    // already dead — the record is the only thing left to clean up
    dropRuntimeRecord(id, rec.pid);
    return { ok: true, message: `${id}: pid ${rec.pid} already gone — record cleared` };
  }
  if (!pidMatchesRecord(rec)) {
    // pid is alive but runs a different program (recycled after the tool died) —
    // taskkill here would murder an innocent process; clear the record instead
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
  if (!t.run?.cmd) return { ok: false, message: `"${id}" is not running and has no run command (kind: ${t.kind})` };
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
    if (!t.run?.cmd) continue;
    results.push({ id: t.id, ...(await startTool(t.id)) });
  }
  return results;
}

export async function stopAll() {
  const ids = Object.keys(runtime().running || {});
  const results = [];
  for (const id of ids) results.push({ id, ...(await stopTool(id)) });
  return results;
}

export function backupHub() {
  const stamp = nowIso().replace(/[:.]/g, "-");
  // L4E_BACKUP_DIR keeps tests (and operators) from writing into the real hub
  const root = process.env.L4E_BACKUP_DIR ? path.resolve(process.env.L4E_BACKUP_DIR) : path.join(HUB, "backups");
  const dest = path.join(root, `belt-${stamp}`);
  fs.mkdirSync(dest, { recursive: true });
  const copied = [];
  for (const item of ["tools", "store", "docs", "scripts", "mcp", "test", "belt.mjs", "lib.mjs", "serve.mjs", "CLAUDE.md", "README.md"]) {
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

/**
 * Drop runtime records whose pid is dead (crash/reboot/Task-Manager leftovers).
 * Dead-pid only — no CIM probe, so it's cheap enough to run on every status
 * poll; reused-pid records are handled by the identity guard where they matter.
 */
export function pruneRuntime() {
  return withRuntimeLock(() => {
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
    results.push({ id: t.id, ok: issues.length === 0, issues });
  }
  return results;
}

// ------------------------------------------------------------- http helpers

/** Minimal JSON-over-http helper. Never throws: transport failures come back as { status: 0, error }. */
export function httpRequest(method, url, body, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch (e) { return resolve({ status: 0, error: `bad url: ${e.message}`, json: null, text: "" }); }
    const payload = body == null ? null : (typeof body === "string" ? body : JSON.stringify(body));
    // http.request throws synchronously on a non-token method (e.g. a path
    // typed where METHOD was expected) — keep the never-throws contract.
    if (!/^[A-Za-z]+$/.test(String(method))) return resolve({ status: 0, error: `bad method: ${method}`, json: null, text: "" });
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
        method: method.toUpperCase(),
        timeout: timeoutMs,
        headers: payload != null
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        // cap buffered response (serve.mjs caps inbound bodies at 64 KB; the
        // outbound client had no equivalent — one huge tool response OOMs belt)
        res.on("data", (c) => {
          if (data.length > 64 * 1024 * 1024) {
            res.destroy();
            resolve({ status: 0, error: "response exceeded 64 MB cap", json: null, text: "" });
            return;
          }
          data += c;
        });
        // server died mid-body: keep the never-throws contract instead of an
        // uncaught ECONNRESET on the response stream (would kill the MCP server)
        res.on("error", (e) => resolve({ status: 0, error: e.code || e.message, json: null, text: "" }));
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(data); } catch { /* not JSON — raw text kept */ }
          resolve({ status: res.statusCode, statusText: res.statusMessage, json, text: data });
        });
      }
    );
    req.on("error", (e) => resolve({ status: 0, error: e.code || e.message, json: null, text: "" }));
    req.on("timeout", () => { req.destroy(); resolve({ status: 0, error: "timeout", json: null, text: "" }); });
    if (payload != null) req.write(payload);
    req.end();
  });
}

/**
 * REST call against a belt tool's local server: http://127.0.0.1:<run.port><path>.
 * body: JSON string, "@file.json", or null. Guard: only ever talks to 127.0.0.1.
 * Returns { ok, method, url, status, statusText, body } on response, or { ok: false, message }.
 */
export async function restCall(id, method = "GET", urlPath = "/", body = null, { autoStart = false, timeoutMs = 30000 } = {}) {
  const t = findTool(id);
  if (!t) return { ok: false, message: `no tool with id "${id}"` };
  const port = t.run?.port;
  if (!port) return { ok: false, message: `tool "${id}" has no run.port — it exposes no local REST API` };
  let p = String(urlPath || "/");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p) || p.startsWith("//"))
    return { ok: false, message: `path must be a path like /api/health, not a full URL — belt only calls http://127.0.0.1:${port}` };
  if (!p.startsWith("/")) p = "/" + p;
  if (!(await portOpen(port))) {
    if (!autoStart)
      return { ok: false, message: `port :${port} closed — is "${id}" running? try: belt start ${id} (or pass autoStart/--start)` };
    const up = await ensureUp(id, { timeoutMs: 90000 });
    if (!up.ok || !(await portOpen(port)))
      return { ok: false, message: up.message || `auto-started ${id} but port :${port} never opened` };
  }
  let payload = null;
  if (body != null && body !== "") {
    if (typeof body === "string" && body.startsWith("@")) {
      const file = body.slice(1);
      try { payload = fs.readFileSync(file, "utf8"); }
      catch (e) { return { ok: false, message: `cannot read body file "${file}": ${e.message}` }; }
    } else payload = typeof body === "string" ? body : JSON.stringify(body); // objects must be serialized, not String()'d
    payload = payload.replace(/^\uFEFF/, ""); // strip UTF-8 BOM (common on Windows-written JSON files)
    try { JSON.parse(payload); }
    catch { return { ok: false, message: "request body is not valid JSON" }; }
  }
  const methodUp = String(method || "GET").toUpperCase();
  const url = `http://127.0.0.1:${port}${p}`;
  const r = await httpRequest(methodUp, url, payload, timeoutMs);
  if (r.status === 0) return { ok: false, message: `request to ${url} failed: ${r.error}` };
  return {
    ok: r.status < 300, // 3xx from a local tool is a redirect we don't follow — not a success
    method: methodUp,
    url,
    status: r.status,
    statusText: r.statusText || "",
    body: r.json !== null ? r.json : r.text,
  };
}

/** Ollama fallback chat. Returns { ok, model, backend, text } or null when Ollama can't serve. */
async function ollamaChat(prompt, { model, system, maxTokens, timeoutMs = 60000 } = {}) {
  const tags = await httpRequest("GET", `${OLLAMA_BASE}/api/tags`, null, 3000);
  // a garbage /api/tags payload (models:"oops") must not crash the ladder
  if (tags.status === 0 || tags.status >= 400 || !Array.isArray(tags.json?.models) || !tags.json.models.length) return null;
  const names = tags.json.models.map((m) => m?.name).filter(Boolean);
  if (!names.length) return null;
  // NEVER POST a model Ollama doesn't have: Ollama auto-PULLS unknown names
  // (multi-GB download) — model management on this machine is operator-only
  if (model && !names.includes(model)) return null;
  const useModel = model || names[0];
  const messages = [];
  if (system) messages.push({ role: "system", content: String(system) });
  messages.push({ role: "user", content: String(prompt) });
  const body = { model: useModel, messages, stream: false };
  if (maxTokens) body.options = { num_predict: Number(maxTokens) };
  const r = await httpRequest("POST", `${OLLAMA_BASE}/api/chat`, body, timeoutMs);
  if (r.status === 0 || r.status >= 400) return null;
  const text = r.json?.message?.content;
  if (text == null || text === "") return null; // empty answer = backend miss, let ladder continue
  return { ok: true, model: useModel, backend: "ollama", text };
}

/**
 * Chat with a local LLM: LM Studio first (OpenAI-compatible), Ollama fallback.
 * opts: { model, system, maxTokens }. Without model, uses the first model the backend reports.
 * Returns { ok, model, backend, text } or { ok: false, message }.
 */
export async function llmChat(prompt, { model, system, maxTokens } = {}) {
  let lmError = null;
  // overall ladder deadline: two wedged-but-listening backends used to burn
  // ~4 min (5s probe + 3×60s + 3s + 60s) and serve /api/do inherited it
  const deadline = Date.now() + 90000;
  const models = await httpRequest("GET", `${LMSTUDIO_BASE}/v1/models`, null, 5000);
  if (models.status === 0)
    lmError = `LM Studio not responding at ${LMSTUDIO_BASE} (${models.error === "timeout" ? "timeout" : models.error})`;
  else if (models.status >= 400 || !Array.isArray(models.json?.data) || !models.json.data.length)
    lmError = `LM Studio reports no loaded models (HTTP ${models.status})`;
  else {
    // Small ladder: reasoning models can burn the whole budget on hidden thinking
    // tokens and answer empty — try up to 3 loaded models before giving up.
    // An explicit model must actually be loaded: LM Studio answers ANY model
    // name from its loaded set (a typo silently gets another model's answer),
    // and Ollama auto-pulls unknown names — model management is operator-only.
    // a garbage /v1/models payload (data:"oops", entries without id) used to
    // crash the ladder — filter to real ids; empty list falls to Ollama
    const loaded = models.json.data.map((m) => m?.id).filter(Boolean);
    let candidates;
    if (!loaded.length) { lmError = `LM Studio /v1/models listed no usable model ids (HTTP ${models.status})`; candidates = []; }
    else if (model && !loaded.includes(model)) {
      lmError = `model "${model}" is not loaded in LM Studio (loaded: ${loaded.join(", ") || "none"})`;
      candidates = []; // skip the ladder; ollamaChat applies the same guard
    } else candidates = model ? [model] : loaded.slice(0, 3);
    const messages = [];
    if (system) messages.push({ role: "system", content: String(system) });
    messages.push({ role: "user", content: String(prompt) });
    for (const useModel of candidates) {
      const left = deadline - Date.now();
      if (left <= 0) { lmError = "LLM ladder budget (90s) exhausted — backends too slow"; break; }
      const body = { model: useModel, messages, stream: false };
      if (maxTokens) body.max_tokens = Number(maxTokens);
      const r = await httpRequest("POST", `${LMSTUDIO_BASE}/v1/chat/completions`, body, Math.min(60000, left));
      if (r.status === 0) { lmError = `LM Studio request failed: ${r.error}`; continue; }
      if (r.status >= 400) { lmError = `LM Studio returned HTTP ${r.status}: ${(r.text || "").slice(0, 400)}`; continue; }
      const ch = r.json?.choices?.[0];
      const text = ch?.message?.content;
      if (text == null) { lmError = `LM Studio response had no message content (HTTP ${r.status})`; continue; }
      if (text === "" && ch.finish_reason === "length") { lmError = `model "${useModel}" burned its token limit on hidden thinking (reasoning model) — tried ${candidates.length}, none produced content`; continue; }
      // an empty answer is not a success: callers can't distinguish it from a
      // real reply, and routeWish would misreport it as "could not parse"
      if (text === "") { lmError = `model "${useModel}" answered with empty content`; continue; }
      return { ok: true, model: useModel, backend: "lmstudio", text };
    }
  }
  const o = await ollamaChat(prompt, { model, system, maxTokens, timeoutMs: Math.max(5000, Math.min(60000, deadline - Date.now())) });
  if (o) return o;
  return { ok: false, message: `${lmError} — and Ollama (:11434) could not serve either (start one, or load a model)` };
}

// ------------------------------------------------------------- wish routing

// Pure function words only — domain words (app, build, tool…) are SIGNAL in this catalog.
const ROUTE_STOPWORDS = new Set(("a an the to for with and or of my me i we you it its this that is are be on in at " +
  "some want need please can could just really maybe thing things using use from into new made").split(" "));

/** Lexical scoring of a wish against the tool catalog (id/name x3, capabilities x2, summary x1). */
export function scoreTools(wish, tools = loadTools()) {
  const words = String(wish).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !ROUTE_STOPWORDS.has(w));
  return tools
    .map((t) => {
      const idName = `${(t.id || "")} ${(t.name || "")}`.toLowerCase();
      const caps = (t.capabilities || []).join(" ").toLowerCase();
      const sum = (t.summary || "").toLowerCase();
      let score = 0;
      const hits = [];
      for (const w of words) {
        let s = 0;
        if (idName.includes(w)) s = 3;
        else if (caps.includes(w)) s = 2;
        else if (sum.includes(w)) s = 1;
        if (s) { score += s; hits.push(w); }
      }
      return { id: t.id, name: t.name, score, hits, summary: t.summary || "" };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

/**
 * Route a free-form wish to the best belt tool — the diagram's "tool selection".
 * LLM-assisted when a local backend answers (strict-JSON pick validated against
 * the catalog); always falls back to deterministic lexical scoring. Never throws.
 */
export async function routeWish(wish, { useLlm = true, tools = loadTools() } = {}) {
  const ranked = scoreTools(wish, tools);
  if (!useLlm) return { tool: ranked[0]?.id ?? null, method: "lexical", ranked };
  const catalog = tools.map((t) => ({ id: t.id, name: t.name, kind: t.kind, summary: t.summary, capabilities: t.capabilities || [] }));
  const sys = "You are the router of a local tool belt. Pick the single best tool for the wish. Reply with ONLY one JSON object and nothing else: {\"tool\":\"<catalog id>\",\"why\":\"<one short sentence>\",\"alternatives\":[\"<id>\",...\"]}. Only use ids from the catalog. If nothing fits, use \"tool\":\"none\".";
  const r = await llmChat(`WISH: ${wish}\n\nCATALOG:\n${JSON.stringify(catalog)}`, { system: sys, maxTokens: 600 });
  if (r.ok) {
    const m = String(r.text).match(/\{[\s\S]*\}/);
    if (m) {
      try {
        const pick = JSON.parse(m[0]);
        const known = (x) => tools.some((t) => t.id === x);
        if (pick.tool && pick.tool !== "none" && known(pick.tool))
          return { tool: pick.tool, why: pick.why || null, method: "llm", model: r.model,
            alternatives: (Array.isArray(pick.alternatives) ? pick.alternatives : []).filter(known), ranked };
        if (pick.tool === "none")
          return { tool: null, why: pick.why || null, method: "llm-none", ranked };
      } catch { /* fall through to lexical */ }
    }
    return { tool: ranked[0]?.id ?? null, method: "lexical-fallback", llmNote: "could not parse LLM pick", ranked };
  }
  return { tool: ranked[0]?.id ?? null, method: "lexical-fallback", llmNote: r.message, ranked };
}

// -------------------------------------------------------------- idea store

export function loadIdeas() {
  let store = null;
  try {
    store = JSON.parse(fs.readFileSync(IDEAS_FILE, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return { ideas: [] }; // first run — nothing to load
    // unparseable-but-present falls through to quarantine BELOW: readJson's
    // fallback used to pass the shape check untouched, and the next addIdea
    // silently overwrote the recoverable file
  }
  // a valid-JSON-but-mis-shaped file ({} or []) makes every consumer crash
  // (.ideas.length/.some/.map) — quarantine it like runtime() does so the
  // idea pipeline and dashboard recover instead of wedging on a TypeError
  if (!store || typeof store !== "object" || !Array.isArray(store.ideas)) {
    let moved = "";
    try {
      const q = `${IDEAS_FILE}.corrupt-${nowIso().replace(/[:.]/g, "-")}`;
      fs.renameSync(IDEAS_FILE, q);
      moved = ` — moved aside to ${path.basename(q)}`;
    } catch { /* locked or already gone — warn and fall back anyway */ }
    console.error(`warn: ideas.json is not {ideas:[...]} — starting fresh${moved}`);
    return { ideas: [] };
  }
  // null/scalar entries inside the array crash every consumer too (i.build,
  // pad(i.id)) — drop them loudly rather than let serve 500 on every idea panel
  const bad = store.ideas.filter((i) => !i || typeof i !== "object").length;
  if (bad) {
    console.error(`warn: ideas.json had ${bad} non-object entr${bad === 1 ? "y" : "ies"} — dropped`);
    store.ideas = store.ideas.filter((i) => i && typeof i === "object");
  }
  return store;
}

// Cross-process lock for ideas.json read-modify-write: dashboard + CLI + MCP
// all RMW this file, and a stale-snapshot write silently clobbers concurrent
// adds (verified: 15/16 lost under parallel load). Verify-retry can NOT fix
// this — the clobberer's own write contains its own id, so its verify always
// passes. mkdir is atomic across processes; a lock left by a crashed holder is
// stolen after 5s so the store never wedges.
export function withIdeasLock(fn) { return withFileLock(IDEAS_FILE + ".lock", fn); }

export function addIdea({ title, notes, complexity, mvp, eta }) {
  return withIdeasLock(() => {
    const store = loadIdeas();
    // Same-millisecond adds must not collide (dashboard double-click, scripted
    // import) — linkIdea/setIdeaStatus find() the first match and would mutate
    // the wrong idea. Suffix only on collision so normal ids keep their shape.
    let id = "idea-" + Date.now().toString(36);
    for (let n = 2; store.ideas.some((x) => x.id === id); n++) id = `idea-${Date.now().toString(36)}-${n}`;
    const idea = {
      id,
      title, notes: notes || "",
      complexity: complexity || null, mvp: mvp || null, eta: eta || null,
      linkedActions: [], status: "new", createdAt: nowIso(),
    };
    store.ideas.push(idea);
    writeJson(IDEAS_FILE, store);
    return idea;
  });
}

export function linkIdea(id, tool, action = "use") {
  return withIdeasLock(() => {
    const store = loadIdeas();
    const i = store.ideas.find((x) => x.id === id);
    if (!i) return null;
    // imported ideas can carry linkedActions:"oops" (import only validated
    // id/title/status) — a non-array crashed linkIdea with a TypeError
    if (!Array.isArray(i.linkedActions)) i.linkedActions = [];
    i.linkedActions.push({ tool, action, linkedAt: nowIso() });
    writeJson(IDEAS_FILE, store);
    return i;
  });
}

export function setIdeaStatus(id, status) {
  return withIdeasLock(() => {
    const store = loadIdeas();
    const i = store.ideas.find((x) => x.id === id);
    if (!i) return null;
    i.status = status;
    // Manual reset to new/noted is the documented crash-recovery path — drop the
    // live build marker so the dashboard's in-flight guard and progress pill
    // stop treating a crashed build as running for the full 45-min window.
    if ((status === "new" || status === "noted") && i.build && i.build.phase) delete i.build.phase;
    i.updatedAt = nowIso();
    writeJson(IDEAS_FILE, store);
    return i;
  });
}

/**
 * Verify a drive-app-builder build for real — the builder's "success" is its
 * word, not proof the app compiles. Uses the builder's own pipeline:
 * /api/export-app writes the files under its EXPORT_ROOT (with tsconfig/
 * index.html normalization), /api/verify-build runs npm install + npm run
 * build there as a background job; we poll to a terminal state.
 * Returns { ok, status: "success"|"failed"|"error"|"timeout", folder?, jobId?, logTail?, message? }.
 */
export async function verifyBuilderBuild(appName, files, { timeoutMs = 20 * 60 * 1000, pollMs = 5000, onProgress = null } = {}) {
  if (!Array.isArray(files) || !files.length) return { ok: false, status: "error", message: "no files to verify" };
  const up = await ensureUp("drive-app-builder", { timeoutMs: 90000 });
  if (!up.ok) return { ok: false, status: "error", message: up.message };
  const exp = await restCall("drive-app-builder", "POST", "/api/export-app", { appName, files }, { timeoutMs: 60000 });
  if (!exp.ok || !exp.body?.folder)
    return { ok: false, status: "error", message: `export-app failed (${exp.status ?? "-"}): ${JSON.stringify(exp.body ?? exp.message).slice(0, 300)}` };
  const folder = exp.body.folder;
  const vb = await restCall("drive-app-builder", "POST", "/api/verify-build", { folder }, { timeoutMs: 30000 });
  if (!vb.ok || !vb.body?.jobId)
    return { ok: false, status: "error", folder, message: `verify-build could not start (${vb.status ?? "-"}): ${JSON.stringify(vb.body ?? vb.message).slice(0, 300)}` };
  const jobId = vb.body.jobId;
  const budget = Math.min(Number(vb.body.pollBudgetMs) || timeoutMs, timeoutMs);
  const deadline = Date.now() + budget + 60000; // server-side budget + grace
  let job = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    const g = await restCall("drive-app-builder", "GET", `/api/verify-build/${jobId}`, null, { timeoutMs: 15000 });
    if (!g.ok) continue; // transient poll miss — keep polling within budget
    job = g.body;
    if (onProgress) { try { onProgress({ jobId, phase: job.phase, status: job.status }); } catch { /* progress is best-effort */ } }
    if (job.status && job.status !== "running") break;
  }
  if (!job || job.status === "running")
    return { ok: false, status: "timeout", jobId, folder, message: `verify job ${jobId} still running after ${Math.round(budget / 60000)} min — check: belt call drive-app-builder GET /api/verify-build/${jobId}` };
  return {
    ok: job.status === "success", status: job.status, jobId, folder, phase: job.phase ?? null,
    error: job.error || null,
    ...(job.status === "success" ? {} : { logTail: String(job.logTail || "").slice(-2000) }),
  };
}

/**
 * Execute an idea ("Build from" in the diagram).
 * - With linkedActions: runs each action against its tool (auto-starts tools;
 *   actions starting with "/" are POSTed as REST paths with {prompt}; other
 *   actions are recorded as guidance for the harness). Idea reaches "built"
 *   only when every action executed ok.
 * - Without: hands the idea to drive-app-builder /api/request (10-min budget),
 *   captures resp.files into store/outputs/<id>, then — unless verify:false —
 *   exports + verifies the app with verifyBuilderBuild(). "built" requires the
 *   verify job to pass; a failed/unrunnable verify leaves the idea "building"
 *   (retryable) with evidence in idea.build.verification.
 * dryRun returns the payload without calling anything.
 */
export async function buildIdea(id, { dryRun = false, verify = true, onLog = () => {} } = {}) {
  const store = loadIdeas();
  const idea = store.ideas.find((i) => i.id === id);
  if (!idea) return { ok: false, message: `no idea "${id}"` };
  if (idea.status === "built") return { ok: false, message: `${id} is already built` };
  // in-flight guard at the source: the CLI and dashboard each had their own,
  // but MCP idea_build (and any future caller) bypassed them and double-spawned
  // builder + verify jobs for the same idea
  if (!dryRun && idea.build?.phase) {
    const LIVE = ["generating", "verifying", "executing"];
    const started = Date.parse(idea.build.startedAt || "");
    if (LIVE.includes(idea.build.phase) && Number.isFinite(started) && Date.now() - started < 45 * 60 * 1000)
      return { ok: false, message: `${id}: a build is already in flight (${idea.build.phase}, started ${idea.build.startedAt}) — if it crashed, reset with: belt idea status ${id} new` };
  }
  // A build can run ~30 min; re-load the store at every write so ideas added or
  // changed meanwhile (dashboard, another terminal) are never clobbered by this
  // call's stale snapshot — only this idea's mutable fields are merged back.
  const saveIdea = () => withIdeasLock(() => {
    // re-merge onto a fresh read under the lock: this build can run ~30 min,
    // and ideas added/changed meanwhile must not be clobbered by this call's
    // stale snapshot — only this idea's mutable fields are merged back
    const fresh = loadIdeas();
    const target = fresh.ideas.find((i) => i.id === id);
    if (target) Object.assign(target, { status: idea.status, build: idea.build, updatedAt: idea.updatedAt });
    writeJson(IDEAS_FILE, fresh);
  });
  const prompt = [
    idea.title,
    idea.mvp && `MVP scope: ${idea.mvp}`,
    idea.notes && String(idea.notes),
    idea.eta && `Target effort: ${idea.eta}`,
  ].filter(Boolean).join("\n\n");

  // --- linked-actions path (the diagram's "link able actions" actually executing) ---
  const actions = (Array.isArray(idea.linkedActions) ? idea.linkedActions : []).filter((a) => a?.tool);
  if (actions.length) {
    if (dryRun)
      return { ok: true, dryRun: true, via: "linkedActions", prompt,
        actions: actions.map((a) => ({ tool: a.tool, action: a.action, rest: String(a.action).startsWith("/") })) };
    // Live marker so the dashboard + /api/idea-build 409 guard treat a
    // linked-actions run as in-flight too (the final write drops the phase).
    idea.build = { startedAt: nowIso(), via: "linkedActions", phase: "executing" };
    idea.updatedAt = nowIso();
    saveIdea();
    try {
    const results = [];
    for (const a of actions) {
      // heartbeat the marker between actions: each REST action can burn the
      // full 10-min restCall budget, and the dashboard's freshness window
      // must reflect liveness, not just when the build started.
      idea.build.startedAt = nowIso();
      saveIdea();
      const t = findTool(a.tool);
      if (!t) { results.push({ tool: a.tool, action: a.action, ok: false, message: "tool not registered in belt" }); continue; }
      const isRest = String(a.action).startsWith("/");
      if (!isRest) { results.push({ tool: a.tool, action: a.action, ok: true, executed: false, message: `manual action — harness performs it (see: belt info ${a.tool})` }); continue; }
      if (!t.run?.port) { results.push({ tool: a.tool, action: a.action, ok: false, message: "tool has no REST port" }); continue; }
      const up = await ensureUp(a.tool);
      if (!up.ok) { results.push({ tool: a.tool, action: a.action, ok: false, message: up.message }); continue; }
      const r = await restCall(a.tool, "POST", a.action, { prompt }, { timeoutMs: 600000 });
      results.push({ tool: a.tool, action: a.action, ok: !!r.ok, executed: true, status: r.status ?? null, response: r.body ?? r.message });
    }
    const allOk = results.every((r) => r.ok);
    const allExecuted = results.every((r) => r.executed !== false);
    idea.status = allOk && allExecuted ? "built" : "building";
    idea.build = { startedAt: nowIso(), via: "linkedActions", results };
    idea.updatedAt = nowIso();
    saveIdea();
    // remember() is best-effort: an EPERM on the memory append must not make
    // the outer catch misclassify a fully executed build as a crash
    try { remember(`${id} "${idea.title}" → linkedActions ${results.filter((r) => r.ok).length}/${results.length} ok — idea ${idea.status}`,
      "belt", { kind: "build-outcome" }); } catch (e) { console.error(`warn: build outcome stored on the idea but memory append failed: ${e.message}`); }
    return { ok: allOk, message: `${id} → ${results.length} linked action(s): ${allOk ? (allExecuted ? "all executed" : "ok, manual actions pending") : "some failed"} — idea status: ${idea.status}`, results };
    } catch (e) {
      // a throw after the marker (store rename EPERM, remember() failure…) must
      // not leave a fresh "executing" marker behind and die unhandled
      idea.status = "building";
      idea.build = { startedAt: idea.build?.startedAt || nowIso(), via: "linkedActions", phase: "failed", error: `crashed: ${e.message || e}`, failedAt: nowIso() };
      idea.updatedAt = nowIso();
      try { saveIdea(); } catch { /* store unwritable — still report */ }
      return { ok: false, message: `linkedActions build crashed: ${e.message || e}` };
    }
  }

  // --- default path: drive-app-builder ---
  const builder = findTool("drive-app-builder");
  // dry-run only reports what *would* run — it must not fail (or claim a
  // target) just because the builder isn't registered; serve's pre-check mirrors
  if (dryRun) return { ok: true, dryRun: true, target: builder?.run?.port ? `http://127.0.0.1:${builder.run.port}/api/request` : null, prompt, verify: !!verify };
  if (!builder?.run?.port) return { ok: false, message: "drive-app-builder is not registered with a port" };
  const url = `http://127.0.0.1:${builder.run.port}/api/request`;
  // Failure paths must retire the live "generating" marker (dashboard hides the
  // build button while it is fresh) and record why, still retryable from "new".
  const failBuild = (message) => {
    idea.build = { ...idea.build, phase: "failed", error: message, failedAt: nowIso() };
    idea.updatedAt = nowIso();
    try { saveIdea(); } catch { /* store unwritable — still report the failure */ }
    return { ok: false, message };
  };
  // Live progress marker for the dashboard (idea.build.phase: generating →
  // verifying → done states below). Written before the cold-start wait so a
  // second click can't start a duplicate build. A crashed build leaves it
  // behind — `belt idea status <id> new` clears; the dashboard ages markers out.
  idea.build = { startedAt: nowIso(), builder: "drive-app-builder", phase: "generating" };
  idea.updatedAt = nowIso();
  saveIdea();
  try {
  const up = await ensureUp("drive-app-builder");
  if (!up.ok) return failBuild(`builder could not start: ${up.message}`);
  const r = await httpRequest("POST", url, { prompt }, 600000);
  if (r.status === 0) return failBuild(`builder request failed: ${r.error}`);
  if (r.status >= 400) return failBuild(`builder returned ${r.status}: ${(r.text || "").slice(0, 300)}`);
  // Persist generated files into the output store (the diagram's "Output: save").
  const resp = r.json ?? r.text;
  let savedTo = null;
  if (resp && Array.isArray(resp.files) && resp.files.length) {
    // ids can arrive from `belt idea import` of any file — keep the output
    // store contained: word-char start (no "." / ".." / separators)
    if (!/^[\w][\w.-]*$/.test(String(id)) || String(id) !== path.basename(String(id))) {
      console.error(`warn: idea id ${JSON.stringify(id)} is not filesystem-safe — generated files not saved`);
    } else {
      savedTo = path.join(OUTPUTS_DIR, id);
      for (const f of resp.files) {
        if (!f?.path || typeof f.content !== "string") continue;
        const dest = path.join(savedTo, f.path);
        if (!dest.startsWith(savedTo + path.sep)) continue; // path traversal guard
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, f.content, "utf8");
      }
    }
  }
  const success = resp && resp.status === "success";
  // Post-build verification: the builder says "success" — prove it compiles
  // before calling the idea built. Opt out with verify:false / --no-verify.
  let verification = null;
  if (success && verify && Array.isArray(resp.files) && resp.files.length) {
    onLog("build returned success — verifying (export + npm install + npm run build in the builder's export dir; minutes)…");
    idea.build.phase = "verifying";
    saveIdea();
    let lastPhase = null;
    verification = await verifyBuilderBuild(resp.appName || idea.title, resp.files, {
      onProgress: (p) => { // persist the verify job's phase (installing/building) so the dashboard can show it
        if (p.phase === lastPhase) return;
        lastPhase = p.phase;
        idea.build.verification = { jobId: p.jobId, phase: p.phase, status: "running", at: nowIso() };
        saveIdea();
      },
    });
  }
  // verified: true = compile passed, false = verify ran and did not pass,
  // null = not verified (opt-out or nothing to verify → builder's word stands).
  const verified = verification ? verification.ok : null;
  idea.status = success && verified !== false ? "built" : "building";
  // persist a trimmed response: the full builder reply (files with contents)
  // can be MBs, and ideas.json is re-parsed by every loadIdeas/saveIdea/state
  // refresh. File contents already live in the output store (savedTo).
  const respSlim = resp && typeof resp === "object" && Array.isArray(resp.files)
    ? { ...resp, files: resp.files.map((f) => ({ path: f?.path, bytes: typeof f?.content === "string" ? f.content.length : 0 })) }
    : resp;
  idea.build = {
    startedAt: idea.build?.startedAt || nowIso(), builder: "drive-app-builder",
    phase: verification ? (verification.ok ? "verified" : "verify-failed") : "generated",
    builderStatus: resp?.status ?? null, appName: resp?.appName ?? null,
    savedTo, verification, response: respSlim,
  };
  idea.updatedAt = nowIso();
  saveIdea();
  // best-effort: a memory-append failure must not fail an already-stored build
  try { remember(`${id} "${idea.title}" → ${idea.status} via drive-app-builder${resp?.appName ? ` (${resp.appName})` : ""}${verification ? `, verify ${verification.status}` : ", verify skipped"}`,
    "belt", { tool: "drive-app-builder", kind: "build-outcome" }); } catch (e) { console.error(`warn: build outcome stored on the idea but memory append failed: ${e.message}`); }
  const vNote = verification
    ? `, verify: ${verification.status}${verification.ok ? "" : ` (${String(verification.error || verification.message || "see idea.build.verification.logTail").slice(0, 160)})`}`
    : "";
  return {
    ok: success && verified !== false,
    message: `${id} → drive-app-builder: ${resp?.status ?? "?"}${savedTo ? `, ${resp.files.length} files saved to ${savedTo}` : ""}${vNote} — idea status: ${idea.status}`,
    savedTo, verification, response: resp,
  };
  } catch (e) {
    // anything that throws after the marker (illegal builder file path →
    // EINVAL on write, store rename EPERM, …) retires the marker as failed
    // instead of dying unhandled and wedging the idea for 45 min
    return failBuild(`build crashed: ${e.message || e}`);
  }
}

/**
 * Next idea to work on: among status "new", lowest complexity first
 * (low < med < high, unknown/null last), tie-break oldest createdAt first.
 */
export function ideaNext() {
  const rank = { low: 0, med: 1, medium: 1, high: 2 };
  const cx = (i) => {
    const v = String(i.complexity || "").toLowerCase();
    return v in rank ? rank[v] : 3;
  };
  const candidates = loadIdeas().ideas
    .filter((i) => i.status === "new")
    .sort((a, b) => cx(a) - cx(b) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  return candidates[0] || null;
}

/**
 * wish → action: the diagram's full path in one call. Routes the wish to the
 * best tool, then acts where the belt can act generically:
 * - drive-app-builder pick → creates an idea from the wish; autoBuild runs
 *   buildIdea now (long: generation + compile verification), otherwise the
 *   caller builds it (CLI dispatches it detached).
 * - any other tool → returns the pick + why + a ready `belt call` hint; using
 *   arbitrary tools is the harness's job, this hands it the decision.
 */
export async function doWish(wish, { useLlm = true, autoBuild = false, dryRun = false, tools } = {}) {
  const routed = await routeWish(wish, { useLlm, tools });
  if (!routed.tool) return { ok: true, routed, action: "none", message: "no belt tool fits this wish" };
  const plan = routed.tool === "drive-app-builder"
    ? { action: "idea-build", hint: `belt idea build <id> --async (build + compile-verify)` }
    : { action: "manual", hint: `belt call ${routed.tool} <METHOD> <path> --start — see: belt info ${routed.tool}` };
  if (dryRun || plan.action !== "idea-build")
    return { ok: true, routed, ...plan, ...(dryRun ? { dryRun: true } : {}) };
  const idea = addIdea({ title: wish, notes: `created by belt do — routed via ${routed.method}${routed.why ? `: ${routed.why}` : ""}` });
  if (!autoBuild)
    return { ok: true, routed, ...plan, ideaId: idea.id, message: `idea ${idea.id} created — dispatch with: belt idea build ${idea.id} --async` };
  const build = await buildIdea(idea.id);
  return { ok: build.ok, routed, ...plan, ideaId: idea.id, build };
}

// ------------------------------------------------------------- memory log

export function remember(text, by = "belt", { tool = null, kind = null } = {}) {
  if (text == null || !String(text).trim()) return { ok: false, message: "remember: text required" };
  fs.mkdirSync(STORE, { recursive: true });
  const entry = { at: nowIso(), by, text };
  if (tool) entry.tool = tool; // which tool the note is about (per-tool learnings)
  if (kind) entry.kind = kind; // free-form label: learning | gotcha | decision | build-outcome …
  fs.appendFileSync(MEMORY_FILE, JSON.stringify(entry) + "\n", "utf8");
  let mirrored = false;
  try {
    const p0 = readJson(P0_MEMORY);
    if (p0 && Array.isArray(p0.activityLog)) {
      const mirrorEntry = { timestamp: nowIso(), project: "live4ever-belt", action: "remember", text };
      const len = p0.activityLog.length;
      // the hub (or another belt process) may have rewritten memory.json since
      // our read — append to a FRESH copy when it changed so neither side's
      // entries are clobbered (still best-effort, just no longer lossy)
      const pre = readJson(P0_MEMORY);
      const target = pre && Array.isArray(pre.activityLog) && pre.activityLog.length !== len ? pre : p0;
      target.activityLog.push(mirrorEntry);
      target.updated = nowIso();
      writeJson(P0_MEMORY, target);
      mirrored = true;
    }
  } catch { /* E: not mounted — hub-local copy is enough */ }
  return { ok: true, mirrored };
}

export function memoryTail(n = 20, { tool = null } = {}) {
  if (!fs.existsSync(MEMORY_FILE)) return [];
  let entries = fs.readFileSync(MEMORY_FILE, "utf8").trim().split(/\r?\n/).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return { text: l }; } });
  if (tool) entries = entries.filter((e) => e.tool === tool); // filter before slice so old matches survive
  // negative n would slice from the FRONT (slice(-(-3)) === slice(3)) — clamp
  return entries.slice(-Math.max(1, Number(n) || 20));
}

// ------------------------------------------------------------- output store

export function saveOutput(name, content) {
  fs.mkdirSync(OUTPUTS_DIR, { recursive: true });
  const dest = path.resolve(OUTPUTS_DIR, String(name));
  if (dest === OUTPUTS_DIR || !dest.startsWith(OUTPUTS_DIR + path.sep))
    throw new Error(`output name escapes the store: ${name}`);
  // Windows reserves these names with OR without an extension (con.txt is as
  // unopenable as con), and strips trailing dots/spaces — "nul " hits the device
  const base = path.basename(dest).replace(/[. ]+$/, "");
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(base))
    throw new Error(`output name is a Windows reserved device: ${name}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (content != null) fs.writeFileSync(dest, content, "utf8");
  return dest;
}

export const listOutputs = () => {
  try { return fs.readdirSync(OUTPUTS_DIR); } catch { return []; }
};
