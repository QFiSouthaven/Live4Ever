/**
 * lib/memory.mjs — shared memory log (+ P0 mirror) and the output store.
 * Split out of lib.mjs (security-first refactor, Phase 1). Zero dependencies.
 */
import fs from "node:fs";
import path from "node:path";
import { STORE, MEMORY_FILE, P0_MEMORY, OUTPUTS_DIR } from "./paths.mjs";
import { readJson, writeJson, nowIso } from "./store.mjs";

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
