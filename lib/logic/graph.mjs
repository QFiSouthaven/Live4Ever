/**
 * lib/logic/graph.mjs — step-graph store for the Logic layer (idea-mxnp3y36).
 *
 * SCAFFOLD STUB (fan-out 2026-12-14): the FROZEN CONTRACT below is law —
 * signatures and return shapes are pinned so dependent workers can code
 * against it. W3 (logic-core) replaces the bodies with the real LOGIC_FILE
 * store (withFileLock(LOGIC_FILE + ".lock") + writeJson, ideas.mjs saveIdea
 * re-read-under-lock merge idiom). Zero dependencies beyond sibling lib modules.
 *
 * Store shape (store/logic.json):
 *   { wishes: [{ id, wish, createdAt, updatedAt,
 *       stages:    [{ name, at, method, note }],
 *       steps:     [{ id, title, kind: "human"|"machine",
 *                     status: "pending"|"done"|null,  // null = invalidated by replan
 *                     tool?, action?, notes? }],
 *       transcript:[{ stage, prompt, response, at }] }] }
 */
// NOTE: import LOGIC_FILE from "../paths.mjs" directly (as lib/store.mjs does) —
// re-exporting it here would make the name ambiguous through lib.mjs's double
// `export *` and silently drop it from the façade.

export function loadLogic() {
  return { wishes: [] };
}

export function saveLogic(obj) {
  return obj;
}

/** Persist a new wish progression; returns the stored wishProgression record. */
export function addWishProgression({ wish, stages = [], steps = [], transcript = [] } = {}) {
  return {
    id: "stub-" + Date.now().toString(36),
    wish: String(wish ?? ""),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    stages,
    steps,
    transcript,
  };
}

/** status ∈ "pending" | "done" | null (null = invalidated-by-replan). Returns the updated step or null. */
export function setStepStatus(wishId, stepId, status) {
  return null;
}

/** Steps of one wish (empty array when unknown). */
export function listSteps(wishId) {
  return [];
}
