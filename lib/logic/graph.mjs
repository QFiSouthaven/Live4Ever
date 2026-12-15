/**
 * lib/logic/graph.mjs — step-graph store for the Logic layer (idea-mxnp3y36).
 *
 * FROZEN CONTRACT (fan-out 2026-12-14): these signatures and return shapes are
 * what dependent workers (the /logic dashboard slice) code against — change
 * them only together. Zero dependencies beyond sibling lib modules.
 *
 * Store shape (store/logic.json):
 *   { wishes: [{ id, wish, createdAt, updatedAt,
 *       stages:    [{ name, at, method, note }],
 *       steps:     [{ id, title, kind: "human"|"machine",
 *                     status: "pending"|"done"|null,  // null = invalidated by replan
 *                     tool?, action?, notes? }],
 *       transcript:[{ stage, prompt, response, at }] }] }
 *
 * Every mutation is a locked read-modify-write on `logic.json.lock` (the same
 * mkdir mutex ideas.json and runtime.json share, lib/store.mjs withFileLock),
 * and — like buildIdea's saveIdea in lib/ideas.mjs — re-reads the store INSIDE
 * the lock and merges only its own record, so a concurrent add from another
 * process (dashboard, CLI, MCP) is never clobbered by this call's stale snapshot.
 *
 * NOTE: import LOGIC_FILE from "../paths.mjs" directly (as lib/store.mjs does) —
 * re-exporting it here would make the name ambiguous through lib.mjs's double
 * `export *` and silently drop it from the façade. Same rule for any name shared
 * with lib/logic/progression.mjs: export each name from exactly one module.
 */
import fs from "node:fs";
import path from "node:path";
import { LOGIC_FILE } from "../paths.mjs";
import { writeJson, nowIso, withFileLock } from "../store.mjs";
import { isStepStatus, nonEmptyStr, asText } from "../validate.mjs";

// Step kinds: "human" = the operator does it (the Logic layer's primary output
// is a step guide for the HUMAN), "machine" = a belt tool does it and the step
// carries tool/action hints. Unknown kinds normalize to "human" — a step is
// never dropped for a bad kind, it just lands on the safe side of the split.
export const STEP_KINDS = ["human", "machine"];

// The store is forever (ideas.json lesson): cap the runaway cases so one
// pathological LLM reply can't bloat logic.json past recovery.
const MAX_STEPS = 64;
const MAX_STAGES = 32;
const MAX_TRANSCRIPT = 200;
const MAX_TITLE = 500;
const MAX_NOTE = 2000;
const MAX_PROMPT = 6000;
const MAX_RESPONSE = 12000;

/**
 * Read the step-graph store. Missing file = first run = `{wishes: []}`;
 * present-but-mis-shaped is quarantined to `logic.json.corrupt-<ts>` (same
 * recovery pattern as loadIdeas) so a hand-edited or half-written file can't
 * wedge every consumer with a TypeError, and non-object entries inside the
 * array are dropped loudly instead of crashing `.steps.find()`.
 */
export function loadLogic() {
  let store = null;
  try {
    store = JSON.parse(fs.readFileSync(LOGIC_FILE, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return { wishes: [] }; // first run — nothing to load
    // unparseable-but-present falls through to quarantine BELOW: a silent
    // fallback would let the next write overwrite a recoverable file
  }
  if (!store || typeof store !== "object" || !Array.isArray(store.wishes)) {
    let moved = "";
    try {
      const q = `${LOGIC_FILE}.corrupt-${nowIso().replace(/[:.]/g, "-")}`;
      fs.renameSync(LOGIC_FILE, q);
      moved = ` — moved aside to ${path.basename(q)}`;
    } catch { /* locked or already gone — warn and fall back anyway */ }
    console.error(`warn: logic.json is not {wishes:[...]} — starting fresh${moved}`);
    return { wishes: [] };
  }
  const bad = store.wishes.filter((w) => !w || typeof w !== "object").length;
  if (bad) {
    console.error(`warn: logic.json had ${bad} non-object wish${bad === 1 ? "y" : "ies"} — dropped`);
    store.wishes = store.wishes.filter((w) => w && typeof w === "object");
  }
  return store;
}

/** Unlocked write — callers hold the lock (or are saveLogic, which takes it). */
function writeLogic(store) {
  writeJson(LOGIC_FILE, store);
  return store;
}

/**
 * The store's lock, with the store dir created first (the remember() idiom,
 * lib/memory.mjs): mkdirSync(lock) on a missing parent fails ENOENT, and
 * withFileLock treats non-EEXIST as "store unwritable — proceed unlocked", so
 * the very first write to a fresh store would otherwise run unlocked and warn.
 */
function withLogicLock(fn) {
  try { fs.mkdirSync(path.dirname(LOGIC_FILE), { recursive: true }); } catch { /* unwritable — writeJson fails loudly */ }
  return withFileLock(LOGIC_FILE + ".lock", fn);
}

/**
 * Wholesale write of a whole `{wishes:[...]}` store, under the lock. For
 * replaces and tests; ordinary mutations go through addWishProgression /
 * setStepStatus so the re-read-under-lock merge applies. Rejects a shape that
 * would poison the file (loadLogic would only quarantine it later).
 */
export function saveLogic(obj) {
  if (!obj || typeof obj !== "object" || !Array.isArray(obj.wishes))
    throw new Error("saveLogic: expected a {wishes:[...]} store object");
  return withLogicLock(() => writeLogic(obj));
}

/** One normalized step: known kind, valid status (null = invalidated), unique id. */
function normalizeStep(s, i, taken) {
  const src = s && typeof s === "object" ? s : {};
  let id = nonEmptyStr(asText(src.id, 64)) || `s${i + 1}`;
  for (let n = 2; taken.has(id); n++) id = `${id}-${n}`; // same-millisecond/duplicate ids
  taken.add(id);
  const step = {
    id,
    title: nonEmptyStr(asText(src.title, MAX_TITLE)) || "(untitled step)",
    kind: STEP_KINDS.includes(src.kind) ? src.kind : "human",
    // null is the invalidated-by-replan marker, NOT an enum member — keep it,
    // anything else (junk string, missing) lands on "pending"
    status: src.status === null ? null : isStepStatus(src.status) ? src.status : "pending",
  };
  for (const k of ["tool", "action", "notes"]) {
    const v = nonEmptyStr(asText(src[k], MAX_NOTE));
    if (v) step[k] = v;
  }
  return step;
}

function normalizeStage(s) {
  const src = s && typeof s === "object" ? s : {};
  const stage = { name: nonEmptyStr(asText(src.name, 64)) || "stage", at: nonEmptyStr(asText(src.at, 64)) || nowIso() };
  const method = nonEmptyStr(asText(src.method, 64));
  if (method) stage.method = method;
  const note = nonEmptyStr(asText(src.note, MAX_NOTE));
  if (note) stage.note = note;
  return stage;
}

function normalizeTranscript(t) {
  const src = t && typeof t === "object" ? t : {};
  return {
    stage: nonEmptyStr(asText(src.stage, 64)) || "stage",
    prompt: asText(src.prompt, MAX_PROMPT) ?? "",
    response: asText(src.response, MAX_RESPONSE) ?? "",
    at: nonEmptyStr(asText(src.at, 64)) || nowIso(),
  };
}

const list = (v) => (Array.isArray(v) ? v : []);
const capped = (arr, max, what) => {
  if (arr.length > max) console.error(`warn: ${arr.length} ${what} — kept the first ${max}`);
  return arr.slice(0, max);
};

/**
 * Persist a new wish progression; returns the stored wishProgression record
 * (normalized: step ids/statuses/kinds filled in, junk entries dropped). Throws
 * only on a missing wish text or an unwritable store — the progression loop
 * wraps its own call so a caller never sees the throw.
 */
export function addWishProgression({ wish, stages = [], steps = [], transcript = [] } = {}) {
  const text = nonEmptyStr(asText(wish));
  if (!text) throw new Error("addWishProgression: wish required");
  return withLogicLock(() => {
    const store = loadLogic();
    // same-millisecond adds must not collide (two dashboard clicks) — later
    // setStepStatus/listSteps find() the first id match and would hit the
    // wrong wish, so suffix only on collision (the addIdea idiom)
    let id = "wish-" + Date.now().toString(36);
    for (let n = 2; store.wishes.some((w) => w.id === id); n++) id = `wish-${Date.now().toString(36)}-${n}`;
    const at = nowIso();
    const taken = new Set();
    const rec = {
      id,
      wish: text,
      createdAt: at,
      updatedAt: at,
      stages: capped(list(stages), MAX_STAGES, "stages").map(normalizeStage),
      steps: capped(list(steps), MAX_STEPS, "steps").map((s, i) => normalizeStep(s, i, taken)),
      transcript: capped(list(transcript), MAX_TRANSCRIPT, "transcript entries").map(normalizeTranscript),
    };
    store.wishes.push(rec);
    writeLogic(store);
    return rec;
  });
}

/**
 * Set one step's status: "pending" | "done" | null (null = invalidated-by-replan,
 * the step stays visible but the UI greys it out). Returns the updated step, or
 * null when the wish/step is unknown OR the status is not one of those three —
 * a typo'd enum must not strand a step in an unrenderable state.
 */
export function setStepStatus(wishId, stepId, status) {
  if (status !== null && !isStepStatus(status)) return null;
  return withLogicLock(() => {
    const store = loadLogic();
    const wish = store.wishes.find((w) => w && w.id === wishId);
    if (!wish) return null;
    const steps = Array.isArray(wish.steps) ? wish.steps : [];
    const step = steps.find((s) => s && s.id === stepId);
    if (!step) return null;
    step.status = status;
    wish.updatedAt = nowIso();
    writeLogic(store);
    return step;
  });
}

/** Steps of one wish (empty array when the wish is unknown or has no steps). */
export function listSteps(wishId) {
  const wish = loadLogic().wishes.find((w) => w && w.id === wishId);
  return wish && Array.isArray(wish.steps) ? wish.steps : [];
}
