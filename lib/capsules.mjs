/**
 * lib/capsules.mjs — the capsule registry (store/capsules.json), read side.
 *
 * A capsule is a registered tool seen as a chainable unit: its identity, how
 * you reach it (access/invoke) and what it accepts and produces (ports). The
 * file is authored in the hub and consumed twice: by
 * scripts/gen-site-registry.mjs, which generates the landing page's project
 * list, and by lib/templates.mjs, which chains capsules into templates.
 *
 * This module only reads and answers questions about the registry — it never
 * writes it. The registry changes when a tool's manifest changes, and the
 * generator's validator is what keeps the file honest; a runtime write would
 * let a bad value in through a path the validator never saw.
 */
import { CAPSULES_FILE } from "./paths.mjs";
import { readJson } from "./store.mjs";

// The port vocabulary, shared with the generator's enum. `text` is the
// universal port: everything a capsule produces has a text form (a prompt, a
// path, a summary) and everything that accepts input accepts it as text, so a
// text port satisfies a link from either side.
export const CAPSULE_PORTS = ["text", "file", "app", "memory", "shell", "none"];
export const INVOKE_VIAS = ["rest", "cli", "ws", "ui", "mcp", "none"];

/**
 * Read the registry. A missing file is not an error — it means the hub has no
 * capsules registered yet, and every caller degrades to "nothing to chain".
 * Non-object entries and entries without an id are dropped loudly rather than
 * crashing a caller's `.find()`.
 */
export function loadCapsules() {
  const store = readJson(CAPSULES_FILE, null);
  if (!store || typeof store !== "object" || !Array.isArray(store.capsules))
    return { capsules: [] };
  const bad = store.capsules.filter((c) => !c || typeof c !== "object" || typeof c.id !== "string").length;
  const capsules = store.capsules.filter((c) => c && typeof c === "object" && typeof c.id === "string");
  if (bad) console.error(`warn: capsules.json had ${bad} unusable entr${bad === 1 ? "y" : "ies"} — dropped`);
  return { ...store, capsules };
}

/** One capsule by id, or null. Pass a loaded registry to avoid re-reading. */
export function getCapsule(id, registry = loadCapsules()) {
  return registry.capsules.find((c) => c.id === id) || null;
}

/**
 * Can a step that produces `from` feed a step whose capsule accepts `to`?
 *
 * The rule the registry's own notes state, made executable: a step's input must
 * match a prior step's output, `text` being the universal port. `none` is
 * deliberately excluded on both sides — a capsule that produces nothing has
 * nothing to hand on, and one that accepts nothing cannot be fed, which is
 * recorded in the registry as a gap rather than chained anyway.
 */
export function canFeed(from, to) {
  if (!CAPSULE_PORTS.includes(from) || !CAPSULE_PORTS.includes(to)) return false;
  if (from === "none" || to === "none") return false;
  return from === to || from === "text" || to === "text";
}

/**
 * Is this capsule reachable at all? `via: "none"` means the manifest documents
 * no functional route (apl-development: health and peers only), so the capsule
 * exists but cannot be invoked — a template step naming it would plan work that
 * has no way to happen.
 */
export const isInvokable = (capsule) =>
  Boolean(capsule) && Boolean(capsule.invoke) && capsule.invoke.via !== "none" &&
  (capsule.invoke.via === "none" ? Boolean(capsule.invoke.gap) : true);
