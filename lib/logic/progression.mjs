/**
 * lib/logic/progression.mjs — the law-of-progression loop (idea-mxnp3y36).
 *
 * SCAFFOLD STUB (fan-out 2026-12-14): FROZEN CONTRACT — the return shape below
 * is pinned (dependent workers code against it). W3 (logic-core) replaces the
 * body with the real loop: envision → route (routeWish) → strict-JSON step-plan
 * → Review → Counter → Mending passes → persist via graph.mjs. Must never
 * throw: llmChat {ok:false} lands a deterministic fallback plan (method
 * "fallback"). Zero dependencies beyond sibling lib modules.
 */

/**
 * Run one wish through the progression loop.
 * @returns {Promise<{ok:boolean, wishId:string, steps:Array, transcript:Array,
 *                    method:string, message?:string}>}
 */
export async function runWishProgression(wish, { useLlm = true, dryRun = false } = {}) {
  return {
    ok: true,
    wishId: "stub-1",
    steps: [{ id: "s1", title: "stub step", kind: "human", status: "pending" }],
    transcript: [],
    method: "stub",
  };
}
