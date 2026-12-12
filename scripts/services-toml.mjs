#!/usr/bin/env node
/**
 * services-toml.mjs — sync the Live4Ever belt registry into the APL umbrella's
 * shared service-discovery file (services.toml). Zero-dep Node ESM.
 *
 * Sync direction: the belt is the SOURCE OF TRUTH. APL components only READ
 * services.toml (never write it, except lab/onboarding.py seeding a fresh
 * machine). This script regenerates the [services] table from tools/*.tool.json.
 *
 * Target path mirrors the APL parsers (source of truth:
 * platformdirs.user_config_dir("swarm", appauthor=False) in
 * APL component discovery.py services_path()):
 *   Windows:     %LOCALAPPDATA%\swarm\services.toml
 *   Linux/macOS: $XDG_CONFIG_HOME/swarm/services.toml  (default ~/.config/...)
 * NOTE: APL docstrings/README say "%APPDATA%" — they are stale; the code
 * resolves LOCALAPPDATA (charter §2.5). Override with --out <path> or
 * env SWARM_SERVICES_TOML.
 *
 * Schema the APL parsers accept (they are the contract):
 *   [services]  flat map of snake_case peer name -> base URL string.
 *               Values MUST be strings; kind/capabilities have no representation
 *               and are deliberately NOT emitted (non-string values would be
 *               ignored by get_peer_url and pollute get_all_peers).
 *   [models]    optional string pins (development, round_robin_review). Not
 *               derivable from the belt — preserved verbatim from the existing
 *               file on --write.
 *
 * Usage:
 *   node scripts/services-toml.mjs            # dry run: print TOML to stdout
 *   node scripts/services-toml.mjs --check    # diff generated vs existing; exit 1 on drift
 *   node scripts/services-toml.mjs --write    # back up existing, then write
 *   node scripts/services-toml.mjs --out PATH # override target (testing)
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { loadTools } from "../lib.mjs";

// Belt tool id -> APL peer name (snake_case; kebab-case will NOT match the
// APL loaders — see prompt-enhancer/docs/SERVICES.md "Peer name conventions").
const SWARM_KEYS = {
  "prompt-enhancer": "prompt_enhancer",
  "round-robin": "round_robin",
  "apl-development": "development",
};

function defaultTarget() {
  if (process.env.SWARM_SERVICES_TOML) return process.env.SWARM_SERVICES_TOML;
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "swarm", "services.toml");
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "swarm", "services.toml");
}

/** Belt registry -> [[swarmKey, url], ...] sorted by key (stable diffs). */
function registryEntries() {
  const entries = [];
  for (const t of loadTools()) {
    const key = SWARM_KEYS[t.id];
    if (!key) continue;
    const port = t.run?.port;
    if (!Number.isInteger(port)) {
      console.error(`warn: belt tool "${t.id}" maps to peer "${key}" but has no run.port — skipped`);
      continue;
    }
    entries.push([key, `http://127.0.0.1:${port}`]);
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  if (entries.length === 0) {
    console.error("error: no APL-registered tools found in the belt registry");
    process.exit(2);
  }
  return entries;
}

const tomlString = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** Minimal line-based reader for the [services] table (string values only).
 *  Returns { values, unparsed }: lines inside [services] that this reader (and
 *  therefore --write) cannot represent are surfaced so --check can flag that
 *  --write would silently drop them. */
function parseServices(text) {
  const values = {};
  const unparsed = [];
  let inServices = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\[/.test(line)) { inServices = /^\[services\]\s*(#.*)?$/.test(line); continue; }
    if (!inServices || line === "" || line.startsWith("#")) continue;
    const m = line.match(/^([A-Za-z0-9_-]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/);
    if (m) values[m[1]] = m[2].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    else unparsed.push(line);
  }
  return { values, unparsed };
}

/** Verbatim slice of the existing [models] section, including the doc-comment
 *  block directly above its header (blank line + contiguous # lines), down to
 *  the next table header or EOF. Carrying the doc block keeps --write
 *  idempotent (its own fallback block survives a re-check) and stops
 *  hand-written [models] docs from being silently dropped. */
function extractModelsSection(text) {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  // header may carry a trailing comment with zero spaces before # (valid TOML);
  // triple-quote parity keeps a bare [models] line inside a multi-line string
  // from being mistaken for the section header
  let start = -1, inMulti = false;
  for (let i = 0; i < lines.length; i++) {
    // '#' starts a comment only outside multi-line strings — a """ inside a
    // comment (e.g. `[models] # """`) is inert TOML but flipped parity, hid the
    // real header, and silently dropped pinned [models] entries on --write
    let line = lines[i];
    if (!inMulti) {
      // '#' inside a quoted value (desc = """has # hash inside""") is data, not
      // a comment — a naive indexOf cut there broke """ parity, hid the real
      // [models] header, and silently dropped pinned entries on --write;
      // scan and cut only at the first '#' outside "..." / '...' quotes
      let cut = -1, inQ = "";
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        if (inQ) { if (ch === "\\") c++; else if (ch === inQ) inQ = ""; }
        else if (ch === '"' || ch === "'") inQ = ch;
        else if (ch === "#") { cut = c; break; }
      }
      if (cut >= 0) line = line.slice(0, cut);
    }
    if (((line.match(/"""/g) || []).length) % 2) { inMulti = !inMulti; continue; }
    if (!inMulti && /^\[models\]\s*(#.*)?$/.test(lines[i].trim())) { start = i; break; }
  }
  if (start === -1) return null;
  let docStart = start;
  if (docStart >= 2 && lines[docStart - 1].trim() === "" && lines[docStart - 2].trim().startsWith("#")) docStart--;
  while (docStart > 0 && lines[docStart - 1].trim().startsWith("#")) docStart--;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) { end = i; break; }
  }
  return lines.slice(docStart, end).join("\n").replace(/\s+$/, "");
}

function buildToml(entries, existingText) {
  const header = [
    "# services.toml — APL inter-product service discovery",
    "#",
    "# GENERATED by the Live4Ever belt — do not hand-edit the [services] table.",
    "# Source of truth: Live4Ever tools/*.tool.json (belt registry).",
    "# Regenerate with:  node scripts/services-toml.mjs --write",
    "#",
    "# Peer names are snake_case (round_robin, NOT round-robin); values are base",
    "# URLs. Trailing slashes are stripped on read; unknown keys pass through as",
    "# extra peers. The APL schema is [services] name->url strings only — belt",
    "# kind/capabilities have no representation here and live in the manifests.",
    "",
    "[services]",
  ];
  const body = entries.map(([k, url]) => `${k} = ${tomlString(url)}`);
  const preserved = extractModelsSection(existingText);
  // preserved already carries its own doc block (or none) — no separator, or
  // re-writing a written file would duplicate the banner and break idempotency
  const models = preserved
    ? ["", preserved]
    : [
        "",
        "# ---- Fleet model-defaults table -------------------------------------------",
        "# Which brain each role runs on. Read per request by development",
        "# ([models].development) and round-robin ([models].round_robin_review).",
        "# Uncomment a key to pin; leave it commented to let discovery decide.",
        "",
        "[models]",
        "# development = \"\"",
        "# round_robin_review = \"\"",
      ];
  return [...header, ...body, ...models, ""].join("\n");
}

function readExisting(target) {
  try { return fs.readFileSync(target, "utf8"); }
  catch (e) {
    if (e.code === "ENOENT") return null; // genuinely absent
    // a locked/unreadable file is NOT "absent" — proceeding would skip the backup
    throw new Error(`cannot read ${target} (${e.code || e.message}) — refusing to proceed`);
  }
}

/** Existing comment lines and foreign-table lines that --write regeneration
 *  would silently drop (they appear nowhere in the generated output). The
 *  generated header matches itself; [models] (with its doc block) is preserved
 *  verbatim, so those comments survive. Hand-written comment blocks inside
 *  [services], a preamble that differs from the generated header, and extra
 *  tables ([peers]…) land here. */
function droppableContent(existingText, newText) {
  const keep = new Set(newText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  const dropped = [];
  let table = null;
  for (const raw of existingText.split(/\r?\n/)) {
    const line = raw.trim();
    const m = line.match(/^\[([^\]]+)\]/);
    if (m) {
      table = m[1];
      // foreign table headers are droppable content too — an empty [peers]
      // would otherwise vanish without a --check mention or --write warning
      if (table !== "services" && table !== "models" && !keep.has(line)) dropped.push(line);
      continue;
    }
    if (!line) continue;
    const foreign = table !== null && table !== "services" && table !== "models";
    if ((foreign || line.startsWith("#")) && !keep.has(line)) dropped.push(foreign ? `[${table}] ${line}` : line);
  }
  return dropped;
}

function check(target, entries) {
  const existingText = readExisting(target);
  if (existingText === null) {
    console.log(`DRIFT: target file does not exist: ${target}`);
    console.log(`  + ${entries.map(([k, u]) => `${k} = ${u}`).join("\n  + ")}`);
    return 1;
  }
  const { values: existing, unparsed } = parseServices(existingText);
  const expected = Object.fromEntries(entries);
  const drift = [];
  for (const [k, url] of entries) {
    if (!(k in existing)) drift.push(`  ~ ${k}: missing in file, belt wants ${url}`);
    else if (existing[k] !== url) drift.push(`  ~ ${k}: file has "${existing[k]}", belt wants "${url}"`);
  }
  for (const k of Object.keys(existing)) {
    if (!(k in expected)) drift.push(`  ? ${k}: present in file but not in belt registry (extra peer?)`);
  }
  for (const line of unparsed) drift.push(`  ? unparsable line in [services] would be dropped by --write: ${line}`);
  for (const d of droppableContent(existingText, buildToml(entries, existingText)))
    drift.push(`  ? hand-written content would be dropped by --write: ${d}`);
  if (drift.length === 0) {
    console.log(`IN SYNC — ${target}`);
    console.log(`  [services] matches belt registry (${entries.length} peers)`);
    return 0;
  }
  console.log(`DRIFT — ${target}`);
  for (const d of drift) console.log(d);
  console.log("Run: node scripts/services-toml.mjs --write");
  return 1;
}

function write(target, entries) {
  const existingText = readExisting(target);
  let backup = null;
  if (existingText !== null) {
    const ts = new Date().toISOString().replace(/[-:T]/g, "").replace(/\.\d+Z$/, ""); // e.g. 20261210T153000Z -> 20261210153000
    backup = `${target}.bak-${ts}-${process.pid}`; // pid suffix: two writes in one second must not clobber each other's backup
    try { fs.writeFileSync(backup, existingText, "utf8"); }
    catch (e) { throw new Error(`could not back up ${target} (${e.message}) — nothing written`); }
  }
  const payload = buildToml(entries, existingText);
  const dropped = existingText ? droppableContent(existingText, payload) : [];
  if (dropped.length) {
    console.error(`warn: --write drops ${dropped.length} hand-written line(s) it cannot regenerate:`);
    for (const d of dropped.slice(0, 20)) console.error(`  - ${d}`);
    if (dropped.length > 20) console.error(`  … and ${dropped.length - 20} more`);
    console.error("  (the backup has the original — restore from it if these mattered)");
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`; // pid suffix: concurrent writers must not share one tmp
  try {
    fs.writeFileSync(tmp, payload, "utf8");
    fs.renameSync(tmp, target); // atomic-ish, same dir (mirrors lab/onboarding.py)
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort cleanup */ }
    throw new Error(`write to ${target} failed: ${e.message}`);
  }
  console.log(`Wrote ${target}`);
  if (backup) console.log(`Backup of previous file: ${backup}`);
  else console.log("No previous file existed — nothing backed up.");
  return 0;
}

function usage() {
  console.log(`usage: node scripts/services-toml.mjs [--check | --write] [--out PATH]

  (no flags)  dry run — print the generated TOML to stdout
  --check     diff generated [services] vs the existing file; exit 1 on drift
  --write     back up the existing file to services.toml.bak-<timestamp>, then write
  --out PATH  override the target path (default: ${defaultTarget()})`);
}

function main(argv) {
  let mode = "dry";
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--write") mode = "write";
    else if (a === "--check") mode = "check";
    else if (a === "--out") { out = argv[++i]; if (!out) { console.error("error: --out needs a path"); return 2; } }
    else if (a === "-h" || a === "--help") { usage(); return 0; }
    else { console.error(`error: unknown argument "${a}"`); usage(); return 2; }
  }
  const target = out || defaultTarget();
  const entries = registryEntries();
  if (mode === "write") return write(target, entries);
  if (mode === "check") return check(target, entries);
  console.error(`# dry run — not writing. Target: ${target}`);
  process.stdout.write(buildToml(entries, readExisting(target)));
  return 0;
}

try { process.exit(main(process.argv.slice(2))); }
catch (e) { console.error(`services-toml: ${e.message || e}`); process.exit(2); }
