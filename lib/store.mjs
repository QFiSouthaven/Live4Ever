/**
 * lib/store.mjs — JSON store primitives + the cross-process lock.
 * Split out of lib.mjs (security-first refactor, Phase 1). Zero dependencies.
 */
import fs from "node:fs";
import path from "node:path";
import { RUNTIME_FILE, IDEAS_FILE } from "./paths.mjs";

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

// Stale-steal window (S5): a crashed holder's lock is stolen after this long.
// The waiter budget equals the window BY CONSTRUCTION — a waiter that gave up
// earlier would proceed unlocked while the crashed holder's lock still blocks
// everyone else (a wide double-writer window; the old 5s-wait/5s-window pair
// only coincided by luck). L4E_LOCK_STALE_MS is the test seam.
const LOCK_STALE_MS = (() => {
  const v = Number(process.env.L4E_LOCK_STALE_MS);
  return Number.isFinite(v) && v > 0 ? v : 10000;
})();

/**
 * Cross-process mutex built on mkdir atomicity — the store's only lock
 * primitive (ideas.json and runtime.json share it; lock path = <file>.lock).
 * Ownership token: a stealer (holder stalled past the stale window) replaces
 * it, so each holder's finally only ever deletes ITS OWN lock — never one a
 * stealer now owns (that cascade let a third writer in beside the holder).
 */
export function withFileLock(lock, fn) {
  const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  let acquired = false;
  const attempts = Math.ceil(LOCK_STALE_MS / 25); // 25ms spin × window
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      fs.mkdirSync(lock);
      try { fs.writeFileSync(path.join(lock, "token"), token); } catch { }
      acquired = true;
      break;
    }
    catch (e) {
      if (e.code !== "EEXIST") break; // store unwritable — proceed, writeJson fails loudly
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) {
          // crashed holder: rm then re-mkdir IMMEDIATELY — mkdir is atomic, so
          // two would-be stealers can't both acquire (the loser gets EEXIST
          // and keeps waiting instead of proceeding as a second writer)
          fs.rmSync(lock, { recursive: true, force: true });
          fs.mkdirSync(lock);
          try { fs.writeFileSync(path.join(lock, "token"), token); } catch { }
          acquired = true;
          break;
        }
      } catch { /* lost the steal race — another process holds it now; keep waiting */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  // budget exhausted while another process holds the lock: proceed unlocked
  // (hanging forever is worse than a possible lost update) but LOUD — a silent
  // degraded write is exactly the lost-update corruption this lock exists to
  // prevent, and under machine saturation it can really happen
  if (!acquired)
    console.error(`warn: lock ${path.basename(lock)} busy past the ${LOCK_STALE_MS}ms budget — proceeding unlocked (degraded; a concurrent writer may win this store write)`);
  try { return fn(); }
  // only delete a lock we actually created AND still own — the timed-out path
  // runs degraded-but-unlocked and must NOT rmSync the real holder's lock
  finally {
    if (acquired) {
      let owned = false;
      try { owned = fs.readFileSync(path.join(lock, "token"), "utf8") === token; } catch { }
      if (owned) {
        try { fs.rmSync(lock, { recursive: true, force: true }); } catch { }
      } else {
        // post-fn token re-check: our lock was replaced while fn() ran — a
        // stealer treated us as crashed and wrote concurrently, so this write
        // may be a lost update. Loud: silent corruption is what this guards.
        console.error(`warn: lock ${path.basename(lock)} was stolen while held — a concurrent writer may have raced this store write`);
      }
    }
  }
}

/**
 * Serialize runtime.json read-modify-write cycles across processes (CLI,
 * dashboard and MCP server all mutate it). writeJson's tmp+rename keeps
 * readers whole; the lock closes the lost-update window between read and save.
 */
export function withRuntimeLock(fn) { return withFileLock(RUNTIME_FILE + ".lock", fn); }

// Cross-process lock for ideas.json read-modify-write: dashboard + CLI + MCP
// all RMW this file, and a stale-snapshot write silently clobbers concurrent
// adds (verified: 15/16 lost under parallel load). Verify-retry can NOT fix
// this — the clobberer's own write contains its own id, so its verify always
// passes. mkdir is atomic across processes; a lock left by a crashed holder is
// stolen after the stale window (LOCK_STALE_MS, default 10s) so the store
// never wedges.
export function withIdeasLock(fn) { return withFileLock(IDEAS_FILE + ".lock", fn); }
