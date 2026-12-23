#!/usr/bin/env node
// Generates the qfinstall landing page's src/projects.ts from store/capsules.json.
//
// The hub owns the registry; the site renders it. Everything the site shows about a
// project — identity, access URL, ports, invoke string — comes from this one file, so
// a card can never advertise a capability the manifest does not carry.
//
//   node scripts/gen-site-registry.mjs [--out=<file>] [--check]
//
// --out defaults to $L4E_SITE_DIR/src/projects.ts, then to C:/Users/Falki/Documents/code.
// --check exits 1 if the generated content differs from what is on disk (writes nothing).
// Read-only against the store; the only write is the generated file.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { STORE } from "../lib/paths.mjs";

// the store comes from lib/paths so L4E_STORE_DIR redirects it for hermetic tests
const CAPSULES_FILE = path.join(STORE, "capsules.json");
// L4E_SITE_DIR points at the qfinstall checkout; the default is this machine's copy
const SITE_DIR = process.env.L4E_SITE_DIR || "C:\\Users\\Falki\\Documents\\code";

// same --flag=value semantics as belt.mjs's own parser (value = everything after
// the first "="), reimplemented here because belt.mjs does not export it
function parseFlags(arr) {
  const out = {};
  for (let i = 0; i < arr.length; i++) {
    if (!arr[i].startsWith("--")) continue;
    const eq = arr[i].indexOf("=");
    if (eq > 2) out[arr[i].slice(2, eq)] = arr[i].slice(eq + 1);
    else out[arr[i].slice(2)] = arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[++i] : true;
  }
  return out;
}

const args = parseFlags(process.argv.slice(2));
const outArg = typeof args.out === "string" ? args.out : null;
const checkOnly = Boolean(args.check);
const outFile = path.resolve(String(outArg || `${SITE_DIR}/src/projects.ts`));

const PORT_TYPES = ["text", "file", "app", "memory", "shell", "none"];
const INVOKE_VIAS = ["rest", "cli", "ws", "ui", "mcp", "none"];
const KINDS = ["web-app", "service", "daemon", "suite"];
const AGENT_ROLES = ["telemetry"];

function fail(message) {
  console.error(`capsules.json: ${message}`);
  process.exit(1);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validate(registry) {
  if (!registry || typeof registry !== "object") fail("root must be an object");
  if (registry.version !== 1) fail(`unsupported registry version ${registry.version}`);
  if (!Array.isArray(registry.capsules) || registry.capsules.length === 0) {
    fail("capsules[] must be a non-empty array");
  }

  const seen = new Set();
  for (const [i, capsule] of registry.capsules.entries()) {
    const at = `capsules[${i}]`;
    if (!capsule || typeof capsule !== "object") fail(`${at} must be an object`);
    if (!isNonEmptyString(capsule.id)) fail(`${at}.id is required`);
    if (seen.has(capsule.id)) fail(`${at}.id duplicates an earlier capsule`);
    seen.add(capsule.id);

    const agent = capsule.agent;
    if (!agent || typeof agent !== "object") {
      fail(`${at}.agent is required — every registered project has a resident`);
    }
    if (!isNonEmptyString(agent.name)) fail(`${at}.agent.name is required`);
    if (!AGENT_ROLES.includes(agent.role)) {
      fail(`${at}.agent.role must be one of ${AGENT_ROLES.join(", ")}`);
    }

    for (const field of ["label", "name", "icon", "summary"]) {
      if (!isNonEmptyString(capsule[field])) fail(`${at}.${field} is required`);
    }
    if (!KINDS.includes(capsule.kind)) fail(`${at}.kind must be one of ${KINDS.join(", ")}`);
    if (!Array.isArray(capsule.capabilities) || capsule.capabilities.length === 0) {
      fail(`${at}.capabilities must be a non-empty array`);
    }
    if (!capsule.capabilities.every(isNonEmptyString)) {
      fail(`${at}.capabilities must contain only strings`);
    }

    const access = capsule.access;
    if (!access || typeof access !== "object") fail(`${at}.access is required`);
    if (access.url !== null && !isNonEmptyString(access.url)) fail(`${at}.access.url must be a URL or null`);
    if (access.url === null && capsule.capabilities.length < 1) fail(`${at} has no url and no capabilities`);
    if (!Array.isArray(access.launchArgv) || access.launchArgv.length === 0) {
      fail(`${at}.access.launchArgv must be a non-empty array`);
    }

    const ports = capsule.ports;
    if (!ports || typeof ports !== "object") fail(`${at}.ports is required`);
    for (const side of ["input", "output"]) {
      if (!PORT_TYPES.includes(ports[side])) {
        fail(`${at}.ports.${side} must be one of ${PORT_TYPES.join(", ")}`);
      }
    }

    const invoke = capsule.invoke;
    if (!invoke || typeof invoke !== "object") fail(`${at}.invoke is required`);
    if (!INVOKE_VIAS.includes(invoke.via)) fail(`${at}.invoke.via must be one of ${INVOKE_VIAS.join(", ")}`);
    if (invoke.call === undefined) fail(`${at}.invoke.call is required (null when undocumented)`);
    if (invoke.call === null && invoke.via !== "none") {
      fail(`${at}.invoke.call is null but via is ${invoke.via} — use via "none" when undocumented`);
    }
    if (invoke.via === "none" && !isNonEmptyString(invoke.gap)) {
      fail(`${at}.invoke.gap must explain why the capsule cannot be invoked`);
    }

    if (capsule.modules !== undefined) {
      if (!Array.isArray(capsule.modules) || capsule.modules.length === 0) {
        fail(`${at}.modules must be a non-empty array when present`);
      }
      for (const [j, mod] of capsule.modules.entries()) {
        if (!mod || !isNonEmptyString(mod.name) || !isNonEmptyString(mod.description)) {
          fail(`${at}.modules[${j}] needs name and description`);
        }
      }
    }
  }
}

function render(registry) {
  const body = JSON.stringify(registry.capsules, null, 2);
  return `// GENERATED by Live4Ever/scripts/gen-site-registry.mjs — do not edit by hand.
// Source: Live4Ever store/capsules.json (the belt's capsule registry).
// Edit the store and regenerate; the landing page renders whatever the belt registers.

export type PortType = "text" | "file" | "app" | "memory" | "shell" | "none";
export type ProjectKind = ${KINDS.map((kind) => `"${kind}"`).join(" | ")};
export type InvokeVia = ${INVOKE_VIAS.map((via) => `"${via}"`).join(" | ")};
export type AgentRole = ${AGENT_ROLES.map((role) => `"${role}"`).join(" | ")};
export type Resident = { name: string; role: AgentRole };

export type ProjectModule = { name: string; description: string };

export type ProjectInvoke = {
  via: InvokeVia;
  call: string | null;
  reads?: string;
  note?: string;
  gap?: string;
  alt?: string;
  body?: Record<string, string>;
  auth?: string;
};

export type Project = {
  id: string;
  agent: Resident;
  label: string;
  name: string;
  icon: string;
  summary: string;
  capabilities: string[];
  kind: ProjectKind;
  status: string;
  access: { url: string | null; port: number | null; launchArgv: string[] };
  ports: { input: PortType; output: PortType };
  invoke: ProjectInvoke;
  requires: string[];
  modules?: ProjectModule[];
  frozen?: string;
  degrades?: string;
};

export const projects: Project[] = ${body};

export default projects;
`;
}

let registry;
try {
  registry = JSON.parse(readFileSync(CAPSULES_FILE, "utf8"));
} catch (error) {
  fail(`cannot read ${CAPSULES_FILE}: ${error.message}`);
}

validate(registry);

// Git on Windows checks the site's files out with CRLF while writeFileSync emits LF, so
// a byte compare would report drift after every checkout. Match the target's existing
// ending, and compare normalized.
const normalize = (text) => text.replace(/\r\n?/g, "\n");
let existing = null;
try {
  existing = readFileSync(outFile, "utf8");
} catch {
  existing = null;
}
const rendered =
  existing !== null && existing.includes("\r\n")
    ? normalize(render(registry)).replace(/\n/g, "\r\n")
    : render(registry);

if (checkOnly) {
  if (existing !== null && normalize(existing) === normalize(rendered)) {
    console.log(`${outFile} is up to date`);
    process.exit(0);
  }
  console.error(`${outFile} is stale — regenerate with node scripts/gen-site-registry.mjs`);
  process.exit(1);
}

if (existing !== null && !args.force && normalize(existing) !== normalize(rendered)) {
  // The generated file is the site's only copy of the registry, so overwriting it is
  // the intended path — but a hand-edit would be lost, so say so instead of silently.
  if (!args.yes) {
    console.error(
      `${outFile} differs from the generated output (hand-edited?).\n` +
        `Re-run with --yes to overwrite, or --force to skip the check.`,
    );
    process.exit(1);
  }
}

mkdirSync(path.dirname(outFile), { recursive: true });
writeFileSync(outFile, rendered);
console.log(`wrote ${outFile} (${registry.capsules.length} capsules)`);
