/**
 * lib/templates.mjs — premade chains over the capsule registry.
 *
 * A template is an ordered set of capsules where each step takes its input from
 * the run's seed or from a named earlier step, and the pairing is checked
 * against lib/capsules.mjs canFeed(). Running one does NOT execute the
 * capsules: the Logic layer is a planner (lib/logic/graph.mjs), so a run
 * materialises the chain as a wish the operator works through and records it in
 * belt memory. Executing a chain is a separate decision — the belt's own rule
 * is that a tool is invoked through a route its manifest documents, and a
 * template that ran four tools to answer one question would be hard to undo.
 *
 * Store shape (store/templates.json):
 *   { version: 1, updatedAt, source, templates: [
 *       { id, name, summary, cadence, status, seed: { port, label },
 *         steps: [{ id, title, capsule, from }] } ] }
 *
 * A step's OUTPUT is deliberately not stored: it is whatever the capsule
 * declares, so a template cannot drift from the registry it points at the way
 * the landing page drifted from its tool list.
 */
import fs from "node:fs";
import path from "node:path";
import { TEMPLATES_FILE } from "./paths.mjs";
import { readJson, writeJson, nowIso, withFileLock } from "./store.mjs";
import { nonEmptyStr } from "./validate.mjs";
import { loadCapsules, getCapsule, canFeed, isInvokable, CAPSULE_PORTS } from "./capsules.mjs";
import { remember } from "./memory.mjs";
import { addWishProgression } from "./logic/graph.mjs";

export const TEMPLATE_CADENCES = ["daily", "weekly", "adhoc"];
const TEMPLATE_ID = /^[a-z0-9][a-z0-9-]*$/;
const MAX_STEPS = 32; // the stores are forever (ideas.json lesson) — cap the runaway case

/**
 * Read the template store. Missing file = nothing authored yet. A file that is
 * present but mis-shaped is quarantined to `templates.json.corrupt-<ts>` before
 * falling back (the loadLogic/loadIdeas recovery pattern), so a hand-edit typo
 * cannot be silently overwritten by the next save.
 */
export function loadTemplates() {
  let store = null;
  try {
    store = JSON.parse(fs.readFileSync(TEMPLATES_FILE, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return { version: 1, templates: [] };
  }
  if (!store || typeof store !== "object" || !Array.isArray(store.templates)) {
    let moved = "";
    try {
      const q = `${TEMPLATES_FILE}.corrupt-${nowIso().replace(/[:.]/g, "-")}`;
      fs.renameSync(TEMPLATES_FILE, q);
      moved = ` — moved aside to ${path.basename(q)}`;
    } catch { /* locked or already gone — warn and fall back anyway */ }
    console.error(`warn: templates.json is not {version,templates:[...]} — starting empty${moved}`);
    return { version: 1, templates: [] };
  }
  return store;
}

export function withTemplatesLock(fn) { return withFileLock(TEMPLATES_FILE + ".lock", fn); }

/** Locked wholesale write. Validates first, so a bad store cannot be saved. */
export function saveTemplates(obj) {
  const errors = validateTemplates(obj);
  if (errors.length) throw new Error(`saveTemplates: ${errors.join("; ")}`);
  return withTemplatesLock(() => { writeJson(TEMPLATES_FILE, obj); return obj; });
}

/**
 * Every rule a template has to satisfy, as a list of strings. Pure — no file
 * writes — so the CLI, the tests and a future dashboard tab all ask the same
 * question the same way (the lib/validate.mjs argument, applied one layer up).
 */
export function validateTemplates(store, registry = loadCapsules()) {
  const errors = [];
  if (!store || typeof store !== "object") return ["store is not an object"];
  if (store.version !== 1) errors.push(`version must be 1 (got ${JSON.stringify(store.version)})`);
  if (!Array.isArray(store.templates)) { errors.push("templates must be an array"); return errors; }

  const seen = new Set();
  for (const t of store.templates) {
    if (!t || typeof t !== "object") { errors.push("a template entry is not an object"); continue; }
    const at = TEMPLATE_ID.test(String(t.id ?? "")) ? String(t.id) : "(bad id)";
    if (at === "(bad id)") errors.push(`${JSON.stringify(t.id)}: id must be lowercase kebab-case`);
    if (seen.has(t.id)) errors.push(`${at}: duplicate template id`);
    seen.add(t.id);
    if (!nonEmptyStr(t.name)) errors.push(`${at}: name required`);
    if (!nonEmptyStr(t.summary)) errors.push(`${at}: summary required`);
    if (!TEMPLATE_CADENCES.includes(t.cadence)) errors.push(`${at}: cadence must be one of ${TEMPLATE_CADENCES.join(", ")}`);
    const seedPort = t.seed && typeof t.seed === "object" ? t.seed.port : undefined;
    const seeded = requireSeed(t);
    if (!seeded.ok) errors.push(`${at}: ${seeded.error}`);
    if (!Array.isArray(t.steps) || !t.steps.length) { errors.push(`${at}: steps must be a non-empty array`); continue; }
    if (t.steps.length > MAX_STEPS) errors.push(`${at}: ${t.steps.length} steps exceeds the ${MAX_STEPS} cap`);

    // prior maps a step id to the port it produces, built as we walk the chain:
    // a step may only read from the seed or from a step BEFORE it, so the chain
    // always has an order it can actually be carried out in
    const prior = new Map();
    t.steps.forEach((s, i) => {
      const where = `${at}.steps[${i}]`;
      if (!s || typeof s !== "object") { errors.push(`${where}: not an object`); return; }
      const sid = nonEmptyStr(s.id);
      if (!sid) errors.push(`${where}: id required`);
      else if (prior.has(sid)) errors.push(`${where}: duplicate step id ${sid}`);
      if (!nonEmptyStr(s.title)) errors.push(`${where}: title required`);
      const cap = getCapsule(s.capsule, registry);
      if (!cap) { errors.push(`${where}: capsule "${s.capsule}" is not registered`); return; }
      if (!isInvokable(cap)) {
        errors.push(`${where}: ${s.capsule} documents no route (invoke.via "none") — it cannot be a step yet`);
        return;
      }
      const from = String(s.from ?? "");
      const inPort = from === "seed" ? seedPort : prior.get(from);
      if (from !== "seed" && inPort === undefined)
        errors.push(`${where}: input comes from "${from}", which is not an earlier step`);
      else if (!canFeed(inPort, cap.ports && cap.ports.input))
        errors.push(`${where}: ${inPort} cannot feed ${s.capsule}, which takes ${cap.ports && cap.ports.input}`);
      // a capsule that produces nothing can still be the chain's end, but
      // nothing downstream could ever read from it
      if (cap.ports && cap.ports.output === "none" && i < t.steps.length - 1)
        errors.push(`${where}: ${s.capsule} produces "none" but is not the last step`);
      if (sid) prior.set(sid, cap.ports ? cap.ports.output : undefined);
    });
  }
  return errors;
}

/**
 * The seed is the template's external input — the one thing a human supplies at
 * run time. It has to name a real port; whether that port can actually feed the
 * first step is the step loop's check, not this one.
 */
function requireSeed(t) {
  const seed = t.seed;
  if (!seed || typeof seed !== "object") return { ok: false, error: "seed { port, label } required" };
  if (!CAPSULE_PORTS.includes(seed.port)) return { ok: false, error: `seed.port must be one of ${CAPSULE_PORTS.join(", ")}` };
  if (!nonEmptyStr(seed.label)) return { ok: false, error: "seed.label required" };
  return { ok: true };
}

/** All templates, in file order. */
export function listTemplates() { return loadTemplates().templates.filter((t) => t && typeof t === "object"); }

/** One template by id, or null. */
export function getTemplate(id) { return listTemplates().find((t) => t.id === id) || null; }

/** Substitute the resolved input wherever a call or body names `{input}`. */
function withInput(text, value) { return String(text).replace(/\{input\}/g, value); }

function renderCall(capsule, value) {
  const inv = capsule.invoke || {};
  if (!inv.call) return "";
  if (inv.via === "none") return "";
  if (inv.body && typeof inv.body === "object" && !Array.isArray(inv.body)) {
    const body = Object.fromEntries(Object.entries(inv.body).map(([k, v]) =>
      [k, typeof v === "string" ? withInput(v, value) : v]));
    return `${inv.call} ${JSON.stringify(body)}`;
  }
  return withInput(inv.call, value);
}

/**
 * Resolve a template against a seed: every step becomes the concrete call its
 * capsule documents, with its input filled in (the seed text, or a placeholder
 * naming the step whose output it consumes — the outputs of earlier steps are
 * only known once someone has run them).
 */
export function planTemplate(id, { seed = null } = {}) {
  const t = getTemplate(id);
  if (!t) return { ok: false, message: `no template "${id}" — see: belt template list` };
  const registry = loadCapsules();
  const errors = validateTemplates({ version: 1, templates: [t] }, registry);
  if (errors.length) return { ok: false, message: `template "${id}" is invalid:\n  ${errors.join("\n  ")}` };

  const seedText = nonEmptyStr(seed);
  const prior = new Map();
  const steps = t.steps.map((s) => {
    const cap = getCapsule(s.capsule, registry);
    const value = s.from === "seed" ? (seedText || `<seed:${t.seed.port}>`) : `<${s.from}:output>`;
    const step = {
      id: s.id,
      title: s.title,
      capsule: s.capsule,
      via: cap.invoke.via,
      from: s.from,
      input: value,
      call: renderCall(cap, value),
      reads: cap.invoke.reads || null,
      output: cap.ports.output,
    };
    prior.set(s.id, cap.ports.output);
    return step;
  });
  return { ok: true, template: t, seed: seedText, steps };
}

/**
 * Run a template: plan it, materialise the plan as a Logic wish the operator
 * works through, and record the run in belt memory. `dryRun` stops at the plan
 * and writes nothing — that is the default way to look at a template's second
 * form without spending a wish on it.
 */
export function runTemplate(id, { seed = null, dryRun = false } = {}) {
  const plan = planTemplate(id, { seed });
  if (!plan.ok) return plan;
  if (dryRun) return { ...plan, dryRun: true };
  if (!plan.seed)
    return { ok: false, message: `template "${id}" needs --seed "..." (it takes ${plan.template.seed.port} in)` };

  const wish = addWishProgression({
    wish: `${plan.template.name} — template ${plan.template.id}`,
    stages: [{ name: "planned", at: nowIso(), method: `template:${plan.template.id}` }],
    steps: plan.steps.map((s) => ({
      id: s.id, title: s.title, kind: "machine", status: "pending",
      tool: s.capsule, action: s.call || s.via, notes: `input from ${s.from}`,
    })),
  });
  remember(`ran template ${plan.template.id} → wish ${wish.id} (${plan.steps.length} steps)`, "belt",
    { tool: plan.steps[0].capsule, kind: "template" });
  return { ...plan, wishId: wish.id };
}
