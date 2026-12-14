#!/usr/bin/env node
/**
 * belt-add.mjs — draft a belt tool manifest for a new project directory.
 * Zero-dep Node ESM. READ-ONLY against the scanned project: it never writes
 * inside the target dir; the only write is tools/<id>.tool.json with --write.
 *
 * Usage:
 *   node scripts/belt-add.mjs <path> [--id slug] [--port N] [--write]
 *
 * Behavior:
 *   - Scans <path> (skipping node_modules/.venv/dist/.git/...): package.json
 *     scripts + known deps, pyproject.toml (typer/fastapi/uvicorn/flask),
 *     .bat launchers, README/CLAUDE.md/AGENTS.md/PORTS.md port mentions
 *     (/:(\d{4,5})\b and "port NNNN" / "PORT=NNNN"), existing venv/node_modules.
 *   - Infers kind (web-app | service | suite | reference), run.argv, port
 *     (--port wins, else most-mentioned port weighted config > docs),
 *     health URL, docs list, requires, tags.
 *   - Prints a header comment (INFERRED vs GUESSED/UNCERTAIN) then the JSON
 *     manifest to stdout. Exits 1 if the id collides with an existing tool.
 *   - --write drops it into tools/<id>.tool.json (still refuses collisions,
 *     and refuses to overwrite an existing file).
 */
import fs from "node:fs";
import path from "node:path";
import { loadTools, TOOLS_DIR, writeJson } from "../lib.mjs";

const USAGE = `usage: node scripts/belt-add.mjs <path> [--id slug] [--port N] [--write]`;

const SKIP_DIRS = new Set([
  "node_modules", ".venv", "venv", "dist", "build", ".git", "__pycache__",
  ".next", "out", "coverage", ".pytest_cache", ".turbo", ".idea", ".vscode",
  ".svelte-kit", "target", "env",
]);

// LM Studio / Ollama etc. — mentions of these are dependencies, not the app's own port.
const INFRA_PORTS = new Set([1234, 11434, 4820]);

const FRONTEND_DEPS = ["vite", "react", "react-dom", "vue", "svelte", "@angular/core", "preact", "solid-js"];
const SERVER_DEPS = ["express", "fastify", "koa", "@hapi/hapi", "ws", "socket.io", "next", "hono"];
const PY_SERVER = ["fastapi", "uvicorn", "flask", "tornado", "django"];
const PY_CLI = ["typer", "click", "rich"];

// ------------------------------------------------------------------ args

function parseArgs(argv) {
  const opts = { target: null, id: null, port: null, write: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { console.log(USAGE); process.exit(0); }
    else if (a === "--id") { opts.id = argv[++i]; if (opts.id === undefined) fail("--id needs a value"); }
    else if (a === "--port") { opts.port = argv[++i]; if (opts.port === undefined) fail("--port needs a value"); }
    else if (a === "--write") { opts.write = true; }
    else if (a.startsWith("--")) { fail(`unknown flag: ${a}\n${USAGE}`); }
    else if (opts.target) { fail(`unexpected extra argument: ${a}\n${USAGE}`); }
    else opts.target = a;
  }
  if (!opts.target) fail(USAGE);
  opts.target = path.resolve(opts.target);
  if (!fs.existsSync(opts.target) || !fs.statSync(opts.target).isDirectory())
    fail(`not a directory: ${opts.target}`);
  if (opts.port != null) {
    // Number("0x1a") === 26 — require plain decimal digits
    if (!/^\d+$/.test(String(opts.port).trim())) fail(`--port must be a decimal integer 1-65535, got "${opts.port}"`);
    const n = Number(opts.port);
    if (n < 1 || n > 65535) fail(`--port must be an integer 1-65535, got "${opts.port}"`);
    opts.port = n;
  }
  if (opts.id != null && !/^[a-z0-9][a-z0-9-]*$/.test(opts.id))
    fail(`--id must be a lowercase slug (a-z, 0-9, hyphen), got "${opts.id}"`);
  return opts;
}

function fail(msg) { console.error(`belt-add: ${msg}`); process.exit(1); }

// ---------------------------------------------------------------- scan helpers

const readText = (p, max = 400_000) => {
  try { return fs.readFileSync(p, "utf8").slice(0, max); } catch { return ""; }
};
const exists = (...p) => fs.existsSync(path.join(...p));

function readDirNames(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, "")); } catch { return null; }
}

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "tool";
const titleCase = (s) => s.split(/[\s_-]+/).filter(Boolean)
  .map((w) => w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)).join(" ");

// ------------------------------------------------------------- port mining

/**
 * Find port mentions in one text blob. Returns [{port, why}] using the two
 * documented shapes: ":NNNN" and "port NNNN" / "PORT=NNNN" (case-insensitive).
 */
function portMentions(text) {
  const hits = [];
  for (const m of text.matchAll(/:(\d{4,5})\b/g)) hits.push({ port: Number(m[1]), why: ":NNNN" });
  for (const m of text.matchAll(/\bport\D{0,3}?(\d{4,5})\b/gi)) hits.push({ port: Number(m[1]), why: "port NNNN" });
  return hits;
}

/**
 * Weighted tally of port mentions across the project.
 * weight 3 = config/launcher/script files (vite.config.*, *.bat, package.json scripts)
 * weight 1 = docs (README/CLAUDE/AGENTS/PORTS/*.md)
 * Infra ports (LM Studio/Ollama) only count when seen in a config file.
 */
function tallyPorts(root) {
  const tally = new Map(); // port -> { weight, sources:Set }
  const add = (port, weight, src) => {
    if (port < 1024 || port > 65535) return;
    if (INFRA_PORTS.has(port) && weight < 3) return;
    const e = tally.get(port) || { weight: 0, sources: new Set() };
    e.weight += weight; e.sources.add(src);
    tally.set(port, e);
  };

  // docs
  for (const f of readDirNames(root)) {
    if (!/\.md$/i.test(f)) continue;
    for (const h of portMentions(readText(path.join(root, f)))) add(h.port, 1, f);
  }
  // config / launcher files
  const cfgs = readDirNames(root).filter((f) =>
    /^(vite|webpack|next|nuxt|rollup|vue|svelte)\.config\.[cm]?[jt]s$|\.bat$|\.cmd$|docker-compose\.ya?ml$|\.env(\.example)?$/i.test(f));
  for (const f of cfgs) {
    for (const h of portMentions(readText(path.join(root, f)))) add(h.port, 3, f);
  }
  // package.json scripts
  const pkg = readJsonSafe(path.join(root, "package.json"));
  if (pkg?.scripts) {
    for (const [name, cmd] of Object.entries(pkg.scripts)) {
      for (const h of portMentions(String(cmd))) add(h.port, 3, `package.json scripts.${name}`);
    }
  }
  return tally;
}

// ------------------------------------------------------------------ infer

function subProjects(root) {
  const out = [];
  for (const d of readDirNames(root)) {
    if (SKIP_DIRS.has(d)) continue;
    const p = path.join(root, d);
    try { if (!fs.statSync(p).isDirectory()) continue; } catch { continue; }
    if (exists(p, "package.json") || exists(p, "pyproject.toml") || exists(p, "requirements.txt")) out.push(d);
  }
  return out;
}

function firstBat(root) {
  const bats = readDirNames(root).filter((f) => /\.bat$/i.test(f)).sort();
  return bats.find((f) => /^start/i.test(f)) || bats[0] || null;
}

function firstHeading(text) {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^#{1,3}\s+(.+?)\s*$/);
    if (m) return m[1].replace(/<[^>]+>/g, "").trim();
  }
  return null;
}

function infer(root, opts) {
  const inferred = []; // {field, value, evidence}
  const uncertain = []; // strings
  const base = path.basename(root);
  const id = opts.id || slugify(base);
  const name = titleCase(base);

  const pkg = readJsonSafe(path.join(root, "package.json"));
  const pkgDeps = pkg ? { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) } : {};
  const hasPkg = !!pkg;
  const pyproject = readText(path.join(root, "pyproject.toml"));
  const hasPy = !!pyproject;
  const pyLow = pyproject.toLowerCase();
  // matches both styles: dependencies = ["fastapi>=0.1"] and [tool.poetry.dependencies] fastapi = "^0.1"
  const pyDeps = PY_SERVER.concat(PY_CLI).filter((d) => new RegExp(`(^|[^a-z0-9_-])${d}([^a-z0-9_-]|$)`, "i").test(pyLow));
  const isPyServer = pyDeps.some((d) => PY_SERVER.includes(d));
  const isPyCli = pyDeps.some((d) => PY_CLI.includes(d));

  const subs = subProjects(root);
  const bat = firstBat(root);
  const hasNodeModules = exists(root, "node_modules");
  const hasVenv = exists(root, ".venv") || exists(root, "venv");
  const hasTs = exists(root, "tsconfig.json");

  // ---- ports
  const tally = tallyPorts(root);
  let port = opts.port || null;
  let portSrc = "--port flag";
  if (!port && tally.size) {
    const best = [...tally.entries()].sort((a, b) => b[1].weight - a[1].weight || a[0] - b[0])[0];
    port = best[0];
    portSrc = `weighted mentions in ${[...best[1].sources].join(", ")}`;
  }
  if (!port && pkgDeps.vite) { port = 5173; portSrc = "vite default (no port mention found) — GUESS"; uncertain.push(`port ${port} is the vite default, not found in any file — verify`); }
  if (port) inferred.push({ field: "run.port", value: port, evidence: portSrc });

  // ---- kind
  const frontend = FRONTEND_DEPS.some((d) => d in pkgDeps);
  const server = SERVER_DEPS.some((d) => d in pkgDeps) || isPyServer;
  let kind, kindWhy;
  if (subs.length >= 2) { kind = "suite"; kindWhy = `${subs.length} sub-projects each with their own manifest: ${subs.join(", ")}`; }
  else if (server && port) { kind = "service"; kindWhy = `server framework (${[...SERVER_DEPS.filter((d) => d in pkgDeps), ...pyDeps.filter((d) => PY_SERVER.includes(d))].join("/")}) + port ${port} found`; }
  else if (frontend) { kind = "web-app"; kindWhy = `frontend framework in package.json (${FRONTEND_DEPS.filter((d) => d in pkgDeps).join("/")})`; }
  else if (server) { kind = "service"; kindWhy = "server framework found (no port detected)"; }
  else if (isPyCli) { kind = "service"; kindWhy = `python CLI framework (${pyDeps.join("/")})`; }
  else { kind = "reference"; kindWhy = "no runnable app signature (no server/frontend framework, no launcher)"; }
  inferred.push({ field: "kind", value: kind, evidence: kindWhy });

  // ---- run (S2: drafts are born argv-native — a cmd string would need a
  // shell at start time, so nothing inferred here may smuggle shell
  // metacharacters into a draft; an operator who really wants a shell
  // hand-writes run.cmd + run.shell:true afterwards)
  const SHELLY = /[&|<>^%]/;
  const npmArgv = (...a) => ["cmd.exe", "/c", "npm.cmd", ...a]; // npm/npx are .cmd shims Node won't spawn directly
  let run = null;
  if (kind === "suite") {
    if (bat) { run = { argv: ["cmd.exe", "/c", bat] }; inferred.push({ field: "run.argv", value: `cmd.exe /c ${bat}`, evidence: "root .bat launcher (first Start*.bat)" }); }
    else if (subs.length) {
      const subPkg = readJsonSafe(path.join(root, subs[0], "package.json"));
      const npm = subPkg?.scripts?.dev ? ["run", "dev"] : subPkg?.scripts?.start ? ["start"] : null;
      if (npm) { run = { argv: npmArgv(...npm), cwd: subs[0] }; inferred.push({ field: "run.argv", value: `npm ${npm.join(" ")} (cwd ${subs[0]})`, evidence: "first sub-project package.json scripts" }); }
    }
  } else if (hasPkg && pkg.scripts?.dev) {
    run = { argv: npmArgv("run", "dev") };
    inferred.push({ field: "run.argv", value: "npm run dev", evidence: "package.json scripts.dev" });
  } else if (hasPkg && pkg.scripts?.start) {
    run = { argv: npmArgv("start") };
    inferred.push({ field: "run.argv", value: "npm start", evidence: "package.json scripts.start" });
  } else if (exists(root, "app.py")) {
    run = { argv: ["python", "app.py"] };
    inferred.push({ field: "run.argv", value: "python app.py", evidence: "root app.py" });
  } else if (exists(root, "main.py")) {
    run = { argv: ["python", "main.py"] };
    inferred.push({ field: "run.argv", value: "python main.py", evidence: "root main.py" });
  } else if (bat) {
    run = { argv: ["cmd.exe", "/c", bat] };
    inferred.push({ field: "run.argv", value: `cmd.exe /c ${bat}`, evidence: "first .bat launcher at repo root" });
  }
  if (run && run.argv.some((a) => SHELLY.test(a))) {
    uncertain.push(`inferred run argv contains shell metacharacters (${run.argv.join(" ")}) — refused at generation; fill run.argv by hand if the launcher is really that named`);
    run = null;
  }
  if (!run) uncertain.push("no run command inferred — kind stays 'reference'; fill run.argv by hand if it is actually runnable");

  // ---- health / open
  let health = null;
  if (port && run) {
    const docText = readDirNames(root).filter((f) => /\.md$/i.test(f)).map((f) => readText(path.join(root, f))).join("\n");
    let hpath = "/health";
    if (/\/api\/health\b/.test(docText)) hpath = "/api/health";
    else if (/\/health\b/.test(docText)) hpath = "/health";
    else if (SERVER_DEPS.some((d) => ["express", "fastify", "koa"].includes(d))) hpath = "/api/health";
    if (kind === "web-app") hpath = "/";
    health = `http://127.0.0.1:${port}${hpath}`;
    inferred.push({ field: "health", value: health, evidence: kind === "web-app" ? "root URL (static dev server)" : `docs mention ${hpath} / framework convention` });
    uncertain.push(`health endpoint "${hpath}" is a guess — confirm the app actually serves it`);
  }
  const open = port && run && (kind === "web-app" || kind === "service") ? `http://127.0.0.1:${port}` : undefined;

  // ---- requires
  const requires = {};
  if (hasPkg) requires.node_modules = true;
  if (hasPy || exists(root, "requirements.txt")) requires.venv = true;
  const envFile = [];
  for (const tpl of [".env.example", ".env.local.example", ".env.sample"]) {
    const real = tpl.replace(/\.example$|\.sample$/, "");
    if (exists(root, tpl) && !exists(root, real)) envFile.push(real);
  }
  if (envFile.length) { requires.env_file = envFile; inferred.push({ field: "requires.env_file", value: envFile.join(", "), evidence: "template present, real file missing" }); }
  if (hasNodeModules) inferred.push({ field: "requires.node_modules", value: "true", evidence: "package.json present; node_modules already installed" });
  else if (hasPkg) uncertain.push("node_modules missing — run npm install before belt start");
  if (hasVenv) inferred.push({ field: "requires.venv", value: "true", evidence: "python project; .venv already present" });
  else if (requires.venv) uncertain.push(".venv missing — provision it before belt start");

  // ---- docs
  const docs = ["README.md", "CLAUDE.md", "AGENTS.md", "PORTS.md", "STATUS.md", "HANDOFF_README.md"].filter((f) => exists(root, f));
  if (docs.length) inferred.push({ field: "docs", value: docs.join(", "), evidence: "present at repo root" });

  // ---- summary / capabilities / tags
  const readme = readText(path.join(root, "README.md"));
  let summary = pkg?.description || firstHeading(readme) || `${name} (${kind})`;
  if (!pkg?.description) uncertain.push(`summary auto-derived ("${summary}") — rewrite it as one honest sentence`);
  uncertain.push(`name "${name}" derived from directory name — edit if the project has a real product name`);

  const capabilities = [];
  if (run) capabilities.push(`belt start: ${run.argv.join(" ")}${run.cwd ? ` (cwd ${run.cwd})` : ""}${port ? ` on :${port}` : ""}`);
  if (pkg?.scripts) {
    const others = Object.keys(pkg.scripts).filter((s) => !["dev", "start"].includes(s));
    if (others.length) capabilities.push(`npm scripts: ${others.join(", ")}`);
  }
  if (bat) capabilities.push(`${bat} launcher at repo root (port preflight + install + run)`);
  if (docs.includes("PORTS.md")) capabilities.push("port assignments documented in PORTS.md");
  if (isPyCli) capabilities.push(`python CLI (${pyDeps.filter((d) => PY_CLI.includes(d)).join("/")})`);
  if (isPyServer) capabilities.push(`python server (${pyDeps.filter((d) => PY_SERVER.includes(d)).join("/")})`);
  if (!capabilities.length) capabilities.push("no capabilities auto-detected — describe what this project is for");
  uncertain.push("capabilities are mechanical detections — replace with what the tool actually does");

  const tags = [];
  if (frontend) tags.push("ui");
  if (pkgDeps.vite) tags.push("vite");
  if (pkgDeps.react) tags.push("react");
  if (hasTs) tags.push("typescript");
  if (hasPy) tags.push("python");
  if (isPyServer || server) tags.push("rest");
  if (isPyCli) tags.push("cli");
  if (!tags.length) tags.push("reference");
  uncertain.push("tags are heuristic — curate to match the rest of the belt");

  const status = run ? "runnable" : "reference";
  if (run) inferred.push({ field: "status", value: status, evidence: "run command inferred" });

  const notes = uncertain.length ? `DRAFT — verify: ${uncertain.join("; ")}.` : "Drafted by belt-add.";

  const manifest = {
    id, name, path: root, kind, summary, capabilities,
    run: run ? { argv: run.argv, ...(run.cwd ? { cwd: run.cwd } : {}), ...(port ? { port } : {}), ...(open ? { open } : {}) } : null,
    health, requires, docs, status, tags, notes,
  };

  return { manifest, inferred, uncertain };
}

// ------------------------------------------------------------------ main

const opts = parseArgs(process.argv.slice(2));

// collision checks (before printing anything, so exit code is the contract)
const existing = loadTools();
if (opts.id && existing.some((t) => t.id === opts.id)) {
  const clash = existing.find((t) => t.id === opts.id);
  fail(`id "${opts.id}" collides with existing tool "${clash.id}" (${clash.__file}) — pick another --id`);
}
const normPath = (p) => (process.platform === "win32" ? p.toLowerCase() : p); // case-insensitive FS
const targetClash = existing.find((t) => t.path && normPath(path.resolve(t.path)) === normPath(opts.target));
if (targetClash) fail(`this directory is already registered as "${targetClash.id}" (${targetClash.__file})`);

const { manifest, inferred, uncertain } = infer(opts.target, opts);
if (manifest.run?.port) {
  const clash = existing.find((t) => t.run?.port === manifest.run.port);
  if (clash) console.error(`belt-add: warn — port ${manifest.run.port} is already used by "${clash.id}" — pick another --port`);
}

if (existing.some((t) => t.id === manifest.id))
  fail(`id "${manifest.id}" (from directory name) collides with an existing tool — pass --id <slug>`);
const dest = path.join(TOOLS_DIR, `${manifest.id}.tool.json`);
if (fs.existsSync(dest)) fail(`${dest} already exists — refusing to overwrite (pass --id)`);

const header = [
  `// belt-add draft — ${manifest.path}`,
  `// id: ${manifest.id}  kind: ${manifest.kind}  (draft only — nothing written${opts.write ? " yet" : ""})`,
  `//`,
  `// INFERRED (evidence-backed):`,
  ...inferred.map((i) => `//   ${i.field} = ${i.value}  —  ${i.evidence}`),
  `//`,
  `// GUESSED / UNCERTAIN (verify before trusting):`,
  ...(uncertain.length ? uncertain.map((u) => `//   - ${u}`) : ["//   - none"]),
  `//`,
].join("\n");

console.log(header);
console.log(JSON.stringify(manifest, null, 2));

if (opts.write) {
  try { writeJson(dest, manifest); }
  catch (e) { console.error(`belt-add: cannot write ${dest}: ${e.message}`); process.exit(1); }
  console.error(`belt-add: wrote ${dest}`);
} else {
  console.error(`belt-add: dry run — re-run with --write to create ${dest}`);
}
