/**
 * lib/memory.mjs — shared memory log (+ P0 mirror) and the output store.
 * Split out of lib.mjs (security-first refactor, Phase 1). Zero dependencies.
 *
 * Audit chain (Phase 3): every entry carries prev = SHA-256 of the previous
 * raw line, computed under a small memory lock so interleaved appends from
 * CLI/MCP/dashboard/builds can't fork the chain. Genesis rule: pre-chain
 * legacy lines are unanchored and only valid as a file prefix — the chain
 * verifies from the first anchored line onward.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { STORE, MEMORY_FILE, P0_MEMORY, OUTPUTS_DIR } from "./paths.mjs";
import { readJson, writeJson, nowIso, withFileLock } from "./store.mjs";

export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
// length cap: one pathological line must not bloat the audit log
const MEMORY_MAX_LEN = 8000;

/**
 * Append one entry under the memory lock, chaining it to the last line.
 * `mirror: false` skips the synchronous E:\P0 round-trip — security events
 * (tool-start/kill/build-dispatch/do-dispatch) must never stall on a sleeping
 * drive; the hub-local chain is the audit trail of record.
 */
export function remember(text, by = "belt", { tool = null, kind = null, actor = null, mirror = true } = {}) {
  if (text == null || !String(text).trim()) return { ok: false, message: "remember: text required" };
  let t = String(text);
  if (t.length > MEMORY_MAX_LEN) t = t.slice(0, MEMORY_MAX_LEN) + `… [truncated at ${MEMORY_MAX_LEN} chars]`;
  fs.mkdirSync(STORE, { recursive: true });
  const entry = { at: nowIso(), by, actor: actor || by, text: t };
  if (tool) entry.tool = tool; // which tool the note is about (per-tool learnings)
  if (kind) entry.kind = kind; // free-form label: learning | gotcha | decision | build-outcome | tool-start | kill | build-dispatch | do-dispatch …
  withFileLock(MEMORY_FILE + ".lock", () => {
    try {
      const lines = fs.readFileSync(MEMORY_FILE, "utf8").split(/\r?\n/).filter(Boolean);
      // anchor on the last raw line whether or not it is itself chained —
      // the first post-upgrade entry anchors the chain at the legacy tail
      if (lines.length) entry.prev = sha256(lines[lines.length - 1]);
    } catch { }
    fs.appendFileSync(MEMORY_FILE, JSON.stringify(entry) + "\n", "utf8");
  });
  let mirrored = false;
  if (mirror) {
    try {
      const p0 = readJson(P0_MEMORY);
      if (p0 && Array.isArray(p0.activityLog)) {
        const mirrorEntry = { timestamp: nowIso(), project: "live4ever-belt", action: "remember", text: t };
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
  }
  return { ok: true, mirrored };
}

/**
 * Verify the audit chain: every line from the first anchored one onward must
 * carry prev = SHA-256(previous raw line). Unchained lines are legal only
 * before the first anchored line (legacy prefix). Returns the first broken
 * line (1-based) — edit, delete or insert anywhere breaks the next prev link.
 */
export function verifyMemoryChain() {
  if (!fs.existsSync(MEMORY_FILE)) return { ok: true, entries: 0, anchored: 0, brokenAt: null };
  const lines = fs.readFileSync(MEMORY_FILE, "utf8").split(/\r?\n/).filter(Boolean);
  let anchored = 0, brokenAt = null;
  for (let i = 0; i < lines.length; i++) {
    let e = null;
    try { e = JSON.parse(lines[i]); } catch { }
    const hasPrev = e && typeof e.prev === "string";
    if (hasPrev) {
      anchored++;
      if (i === 0 || sha256(lines[i - 1]) !== e.prev) brokenAt = brokenAt ?? i + 1;
    } else if (anchored) {
      brokenAt = brokenAt ?? i + 1; // unchained line inside the chain region = hole
    }
  }
  return { ok: !brokenAt, entries: lines.length, anchored, brokenAt };
}

export function memoryTail(n = 20, { tool = null } = {}) {
  if (!fs.existsSync(MEMORY_FILE)) return [];
  let entries = fs.readFileSync(MEMORY_FILE, "utf8").trim().split(/\r?\n/).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return { text: l }; } });
  if (tool) entries = entries.filter((e) => e.tool === tool); // filter before slice so old matches survive
  // negative n would slice from the FRONT (slice(-(-3)) === slice(3)) — clamp
  return entries.slice(-Math.max(1, Number(n) || 20));
}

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
