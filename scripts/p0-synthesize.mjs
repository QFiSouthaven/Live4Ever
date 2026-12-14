#!/usr/bin/env node
/**
 * p0-synthesize.mjs — run the P0 Resolution Synthesis agent and push its
 * verdict into the P0 memory hub (the canonical agent only writes
 * synthesis-result.json; this closes the loop through the hub's HTTP API).
 *
 * usage: node scripts/p0-synthesize.mjs [project-dir]   (default: E:\P0\p1Oldcomp)
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { findTool } from "../lib.mjs";

// Derive from the memory-hub manifest (belt etiquette: don't hardcode paths);
// env vars override for odd setups.
const hubTool = findTool("memory-hub");
const CANON = process.env.P0_CANON || path.join(hubTool?.path || "E:\\P0", "p1Oldcomp");
const API = process.env.P0_API || `http://127.0.0.1:${hubTool?.run?.port || 4820}`;
const target = path.resolve(process.argv[2] || CANON); // absolute: argv, cwd, and hub-project matching all depend on it

const j = async (method, url, body) => {
  // never throws: connection refused/timeout come back as status 0 so the
  // status checks below handle them instead of an unhandled-rejection dump
  try {
    const res = await fetch(API + url, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  } catch (e) { return { status: 0, error: e.message }; }
};

// 1. ensure the hub API is up
let health = await j("GET", "/health");
if (health.status !== 200) {
  console.error(`P0 API not reachable at ${API} — start it first: belt start memory-hub`);
  process.exit(1);
}

// 2. run the synthesis agent
const startedAt = Date.now();
// pass the analysis root explicitly — agent.js defaults to <cwd>/src, but
// relying on the cwd default silently couples us to its internal fallback
const run = spawnSync(process.execPath, [path.join(CANON, "src", "synthesis", "agent.js"), path.join(target, "src")], {
  cwd: target, encoding: "utf8", timeout: 120000,
});
const out = (run.stdout || "") + (run.stderr || "");
if (run.error) { console.error(`synthesis agent could not run: ${run.error.message}`); process.exit(1); }
if (run.status !== 0) {
  console.error(`synthesis agent exited ${run.status ?? run.signal} — nothing pushed. tail of its output:`);
  console.error(out.slice(-1500));
  process.exit(run.status ?? 1);
}
console.log(out.split(/\r?\n/).filter((l) => /VERDICT|issue|✗|→/.test(l)).join("\n") || out.slice(-400));

// 3. read the result — must be newer than this run, or we'd push a stale verdict
const resultPath = path.join(target, "synthesis-result.json");
if (!fs.existsSync(resultPath)) { console.error("no synthesis-result.json produced"); process.exit(1); }
if (fs.statSync(resultPath).mtimeMs < startedAt - 5000) {
  console.error(`synthesis-result.json predates this run (${new Date(fs.statSync(resultPath).mtimeMs).toISOString()} < ${new Date(startedAt).toISOString()}) — refusing to push a stale verdict`);
  process.exit(1);
}
let result;
try { result = JSON.parse(fs.readFileSync(resultPath, "utf8")); }
catch (e) { console.error(`synthesis-result.json is not valid JSON: ${e.message}`); process.exit(1); }
if (!result || typeof result !== "object") { console.error("synthesis-result.json is not a JSON object"); process.exit(1); }

// 4. resolve the project key in the hub by matching its memoryPath prefix
const mem = await j("GET", "/memory");
const hub = mem.json;
if (!hub) { console.error(`hub /memory returned ${mem.status} or non-JSON`); process.exit(1); }
const norm = (s) => String(s || "").toLowerCase().replace(/[\\/]+/g, "/").replace(/\/+$/, "");
const t = norm(target);
// S6: project keys arrive from the hub's HTTP response — untrusted data. A key
// carrying path/URL metacharacters could steer the POSTs below at a different
// endpoint; refuse such keys outright (and encodeURIComponent the survivor).
const SAFE_KEY = /^[^/?#\\]{1,100}$/;
let project = null;
for (const [name, reg] of Object.entries(hub.projects || {})) {
  if (!SAFE_KEY.test(name)) continue;
  const mp = norm(reg.memoryPath);
  // boundary-aware: E:\P0\p1Oldcomp must NOT match a p1Oldcomp_v2 registration
  if (mp === t || mp.startsWith(t + "/")) { project = name; break; }
}
if (!project) { console.error(`target ${target} is not a registered hub project`); process.exit(1); }
const key = encodeURIComponent(project);

// 5. push: agent log always; issues deduped by message
const log = await j("POST", `/memory/${key}/log`, {
  entry: { agent: "p0-synthesize", action: "synthesis_run", verdict: result.verdict, issues: (result.issues || []).length },
});
const existing = (await j("GET", `/memory/${key}`)).json;
const have = new Set((existing?.issues || []).map((i) => i.message));
let pushed = 0, failed = 0;
for (const issue of result.issues || []) {
  if (have.has(issue.message)) continue;
  const r = await j("POST", `/memory/${key}/issues`, { issue: { type: issue.type, severity: issue.severity, message: issue.message } });
  if (r.status >= 200 && r.status < 300) pushed++;
  else { failed++; console.error(`issue POST failed (${r.status}): ${issue.message}`); }
}
console.log(`\npushed to hub project "${project}": log=${log.status >= 200 && log.status < 300 ? "ok" : log.status} new-issues=${pushed} (dupes skipped: ${(result.issues || []).length - pushed - failed})`);
if (log.status < 200 || log.status > 299 || failed) { console.error("push incomplete — see errors above"); process.exit(1); }
