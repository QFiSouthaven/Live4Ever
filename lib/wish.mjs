/**
 * lib/wish.mjs — doWish: the diagram's wish → route → act path in one call.
 * Split out of lib.mjs (security-first refactor, Phase 1). Zero dependencies.
 */
import { routeWish } from "./routing.mjs";
import { addIdea, buildIdea } from "./ideas.mjs";
import { remember } from "./memory.mjs";

/**
 * wish → action: the diagram's full path in one call. Routes the wish to the
 * best tool, then acts where the belt can act generically:
 * - drive-app-builder pick → creates an idea from the wish; autoBuild runs
 *   buildIdea now (long: generation + compile verification), otherwise the
 *   caller builds it (CLI dispatches it detached).
 * - any other tool → returns the pick + why + a ready `belt call` hint; using
 *   arbitrary tools is the harness's job, this hands it the decision.
 */
export async function doWish(wish, { useLlm = true, autoBuild = false, dryRun = false, tools } = {}) {
  const routed = await routeWish(wish, { useLlm, tools });
  // audit: every wish dispatch lands in the memory chain (mirror:false — a
  // sleeping E: drive must never stall the wish path)
  try { remember(`do: "${String(wish).slice(0, 120)}" → ${routed.tool || "none"} (${routed.method}${dryRun ? ", dry-run" : ""})`,
    "belt", { kind: "do-dispatch", actor: "auto", mirror: false }); } catch { }
  if (!routed.tool) return { ok: true, routed, action: "none", message: "no belt tool fits this wish" };
  const plan = routed.tool === "drive-app-builder"
    ? { action: "idea-build", hint: `belt idea build <id> --async (build + compile-verify)` }
    : { action: "manual", hint: `belt call ${routed.tool} <METHOD> <path> --start — see: belt info ${routed.tool}` };
  if (dryRun || plan.action !== "idea-build")
    return { ok: true, routed, ...plan, ...(dryRun ? { dryRun: true } : {}) };
  const idea = addIdea({ title: wish, notes: `created by belt do — routed via ${routed.method}${routed.why ? `: ${routed.why}` : ""}` });
  if (!autoBuild)
    return { ok: true, routed, ...plan, ideaId: idea.id, message: `idea ${idea.id} created — dispatch with: belt idea build ${idea.id} --async` };
  const build = await buildIdea(idea.id);
  return { ok: build.ok, routed, ...plan, ideaId: idea.id, build };
}
