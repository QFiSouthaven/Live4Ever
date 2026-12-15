/**
 * lib/logic/progression.mjs — the law-of-progression loop (idea-mxnp3y36).
 *
 * FROZEN CONTRACT (fan-out 2026-12-14): the return shape below is what
 * dependent workers code against. Zero dependencies beyond sibling lib modules.
 *
 * One wish goes through six stages, each of which appends a `stages` entry
 * ({name, at, method, note}) and a `transcript` entry ({stage, prompt,
 * response, at}): for the LLM stages that is the verbatim exchange, for the
 * route stage it is the routing verdict (recorded even under --no-llm), and for
 * a refused backend it is the refusal text itself:
 *
 *   envision   free-text framing of the wish (llmChat)
 *   route      reuse routeWish: which belt tool, if any, fits
 *   step-plan  STRICT-JSON plan of human/machine steps (the routing.mjs idiom:
 *              system prompt demands ONE JSON object, regex-extract `{…}`,
 *              JSON.parse in try/catch, validate against a known set, fall back)
 *   review     LLM critiques the plan in prose
 *   counter    adversarial pass: what would derail these steps
 *   mending    STRICT-JSON revision of the plan from the review + counter notes
 *
 * then the whole progression is persisted via graph.mjs addWishProgression and
 * returned. The loop NEVER throws: every LLM stage degrades to a deterministic
 * plan, and a dead backend short-circuits the remaining LLM stages instead of
 * burning a fresh 90 s ladder each (six sequential ladders would be ~9 min of
 * waiting on a machine that has already said no).
 *
 * `method` on the result says how the plan was produced:
 *   "llm"       the step-plan (and usually the mending pass) came from a backend
 *   "fallback"  an LLM was asked and could not answer usefully — the plan is the
 *               single "operator proceeds by hand" step
 *   "no-llm"    useLlm:false (CLI --no-llm) — deterministic scaffold plan, the
 *               LLM was never contacted (route stage is pure lexical)
 *
 * dryRun persists the progression (the transcript IS the point) and executes
 * nothing: machine steps only ever carry tool/action hints, execution stays
 * with the caller (doWish's dry-by-default posture).
 */
import { llmChat } from "../llm.mjs";
import { routeWish } from "../routing.mjs";
import { remember } from "../memory.mjs";
import { nowIso } from "../store.mjs";
import { nonEmptyStr, asText } from "../validate.mjs";
import { addWishProgression, STEP_KINDS } from "./graph.mjs";

const MAX_PLAN_STEPS = 12; // a 40-step "guide" is noise; the store caps at 64
const MAX_REPLY = 12000;

const short = (s, n = 120) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/**
 * Strict-JSON reply scraping, the lib/routing.mjs idiom verbatim in shape:
 * first `{…}` block, JSON.parse in try/catch, validate against the known set,
 * empty result means "the caller falls back".
 */
function parseSteps(text) {
  const m = String(text ?? "").match(/\{[\s\S]*\}/);
  if (!m) return [];
  try {
    const plan = JSON.parse(m[0]);
    const raw = Array.isArray(plan?.steps) ? plan.steps : [];
    return raw
      .filter((s) => s && typeof s === "object" && nonEmptyStr(asText(s.title)))
      .slice(0, MAX_PLAN_STEPS)
      .map((s, i) => {
        const step = {
          id: `s${i + 1}`,
          title: nonEmptyStr(asText(s.title, 500)),
          // kinds validated against the known set; anything else lands "human"
          kind: STEP_KINDS.includes(s.kind) ? s.kind : "human",
          status: "pending",
        };
        for (const k of ["tool", "action", "notes"]) {
          const v = nonEmptyStr(asText(s[k], 2000));
          if (v) step[k] = v;
        }
        return step;
      });
  } catch {
    return []; // unparseable = no plan, exactly like an unparseable route pick
  }
}

const renderPlan = (steps) =>
  steps.map((s, i) => `${i + 1}. [${s.kind}] ${s.title}${s.tool ? ` (tool: ${s.tool}${s.action ? ` — ${s.action}` : ""})` : ""}${s.notes ? ` — ${s.notes}` : ""}`).join("\n");

/** LLM-down plan: one honest manual step, per the contract. */
function fallbackSteps(wish, why) {
  return [{
    id: "s1",
    title: `run belt do "${short(wish)}" manually / operator proceeds by hand`,
    kind: "human",
    status: "pending",
    notes: `no step-plan could be produced (${short(why, 300)})`,
  }];
}

/** useLlm:false plan: deterministic scaffold, no backend contacted. */
function deterministicSteps(wish, routed) {
  const steps = [
    { id: "s1", title: `Write down what "done" looks like for: ${short(wish)}`, kind: "human", status: "pending",
      notes: "deterministic scaffold — no LLM consulted (--no-llm)" },
  ];
  if (routed?.tool)
    steps.push({ id: "s2", title: `Run the routed belt tool: ${routed.tool}`, kind: "machine", status: "pending",
      tool: routed.tool, action: `belt call ${routed.tool} <METHOD> <path> --start`,
      notes: `picked by lexical scoring (${routed.method})` });
  steps.push({ id: `s${steps.length + 1}`, title: "Do the next physical action, then mark this step done", kind: "human", status: "pending" });
  return steps;
}

/**
 * Run one wish through the progression loop.
 * @returns {Promise<{ok:boolean, wishId:string, steps:Array, transcript:Array,
 *                    stages:Array, method:"llm"|"fallback"|"no-llm", message?:string}>}
 */
export async function runWishProgression(wish, { useLlm = true, dryRun = false } = {}) {
  const text = nonEmptyStr(asText(wish));
  const stages = [];
  const transcript = [];
  const stage = (name, method, note) => stages.push({ name, at: nowIso(), method, note: short(note, 2000) });
  const log = (name, prompt, response) => transcript.push({ stage: name, prompt: String(prompt ?? ""), response: asText(response, MAX_REPLY) ?? "", at: nowIso() });
  const fail = (message) => ({ ok: false, wishId: "", steps: [], transcript, stages, method: "fallback", message });

  try {
    if (!text) return fail("runWishProgression: wish required");

    // One dead-backend flag for the whole loop: llmChat's ladder is up to 90 s,
    // so after the first "no" there is no point asking five more times.
    let llmDown = false;
    let envisionNote = "LLM disabled (--no-llm) — no envisioning pass";
    if (useLlm) {
      const p = `ENVISION REQUEST\nWISH: ${text}\n\nFrame this wish in 2-3 short sentences: what the operator actually wants to end up with, and the single hardest part of getting there.`;
      const r = await llmChat(p, { system: "You are the envisioning pass of a local planning loop. Answer in plain prose, 2-3 sentences, no preamble.", maxTokens: 400 });
      if (r.ok) { log("envision", p, r.text); envisionNote = short(r.text, 2000); }
      else { llmDown = true; log("envision", p, `(llm unavailable: ${r.message})`); envisionNote = `envisioning skipped — ${short(r.message, 300)}`; }
    }
    stage("envision", useLlm && !llmDown ? "llm" : llmDown ? "fallback" : "no-llm", envisionNote);

    // route: the diagram's tool-selection box, reused whole (never throws)
    const routed = await routeWish(text, { useLlm: useLlm && !llmDown });
    stage("route", routed.method, routed.tool ? `tool: ${routed.tool}${routed.why ? ` — ${short(routed.why, 300)}` : ""}` : "no belt tool fits this wish");
    log("route", `WISH: ${text}`, JSON.stringify({ tool: routed.tool, method: routed.method, why: routed.why ?? null, llmNote: routed.llmNote ?? null }));

    // step-plan: strict JSON, validated against STEP_KINDS, deterministic on miss
    let steps = [];
    let method = "no-llm";
    let planNote;
    if (useLlm && !llmDown) {
      const sys = 'You are the step-planning pass of a local planning loop. Reply with ONLY one JSON object and nothing else: {"steps":[{"title":"<short imperative step>","kind":"human|machine","tool":"<belt tool id, only for kind machine>","action":"<belt call hint, only for kind machine>","notes":"<one short line>"}]}. Use 2 to 8 steps. "human" means the operator does it by hand; "machine" means a belt tool does it. If you cannot produce useful steps use "steps":[].';
      const p = `STEP-PLAN REQUEST\nWISH: ${text}\nENVISIONED: ${envisionNote}\nROUTED TOOL: ${routed.tool ?? "none"}\n\nProduce the ordered step guide for this wish.`;
      const r = await llmChat(p, { system: sys, maxTokens: 900 });
      if (r.ok) {
        log("step-plan", p, r.text);
        steps = parseSteps(r.text);
        if (steps.length) { method = "llm"; planNote = `${steps.length} step(s) from the LLM plan`; }
        else { method = "fallback"; planNote = "LLM reply had no usable steps — deterministic fallback plan"; }
      } else { llmDown = true; log("step-plan", p, `(llm unavailable: ${r.message})`); method = "fallback"; planNote = `step-plan backend down — ${short(r.message, 300)}`; }
    } else {
      method = useLlm ? "fallback" : "no-llm";
      planNote = useLlm ? "step-plan skipped — a backend already refused this run" : "step-plan skipped — LLM disabled (--no-llm)";
    }
    if (!steps.length)
      steps = method === "no-llm" ? deterministicSteps(text, routed) : fallbackSteps(text, planNote);
    stage("step-plan", method, planNote);

    // review → counter → mending: prose critique, adversarial critique, then a
    // strict-JSON revision. Any of them failing keeps the plan we already have.
    if (method === "llm") {
      const passes = [
        ["review", "You are the review pass of a local planning loop. In 2-4 short sentences, critique this step plan: what is vague, out of order, or missing.",
          `REVIEW REQUEST\nWISH: ${text}\nPLAN:\n${renderPlan(steps)}`],
        ["counter", "You are the adversarial counter pass of a local planning loop. In 2-4 short sentences, name what would actually derail these steps in practice (missing prerequisites, dead tools, human procrastination).",
          `COUNTER REQUEST\nWISH: ${text}\nPLAN:\n${renderPlan(steps)}`],
      ];
      const findings = [];
      for (const [name, system, prompt] of passes) {
        const r = await llmChat(prompt, { system, maxTokens: 400 });
        if (!r.ok) { llmDown = true; log(name, prompt, `(llm unavailable: ${r.message})`); stage(name, "fallback", `${name} skipped — backend down`); break; }
        log(name, prompt, r.text);
        findings.push(`${name}: ${short(r.text, 1000)}`);
        stage(name, "llm", short(r.text, 2000));
      }

      if (!llmDown && findings.length) {
        const sys = 'You are the mending pass of a local planning loop. Revise the step plan using the review and counter findings. Reply with ONLY one JSON object and nothing else: {"steps":[{"title":"<short imperative step>","kind":"human|machine","tool":"<belt tool id, only for kind machine>","action":"<belt call hint, only for kind machine>","notes":"<one short line>"}]}. Keep 2 to 8 steps. Use "steps":[] only if the original plan was already correct.';
        const p = `MENDING REQUEST\nWISH: ${text}\nCURRENT PLAN:\n${renderPlan(steps)}\n\nFINDINGS:\n${findings.join("\n")}\n\nReturn the revised plan as JSON.`;
        const r = await llmChat(p, { system: sys, maxTokens: 900 });
        if (r.ok) {
          log("mending", p, r.text);
          const mended = parseSteps(r.text);
          if (mended.length) { steps = mended; stage("mending", "llm", `plan revised to ${mended.length} step(s) from ${findings.length} finding(s)`); }
          else stage("mending", "llm", "reply had no usable steps — keeping the original plan");
        } else { llmDown = true; log("mending", p, `(llm unavailable: ${r.message})`); stage("mending", "fallback", "mending skipped — backend down"); }
      }
    }

    // persist: dryRun still writes the record — the transcript is the artifact
    const rec = addWishProgression({ wish: text, stages, steps, transcript });
    // audit: one line per run, mirror:false so a sleeping E: never stalls the loop
    try {
      remember(`logic: "${short(text)}" → ${rec.steps.length} step(s) (${rec.id}, ${method}${dryRun ? ", dry-run" : ""})`,
        "belt", { kind: "logic-outcome", actor: "auto", mirror: false });
    } catch { }
    return {
      ok: true, wishId: rec.id, steps: rec.steps, transcript, stages: rec.stages, method,
      ...(dryRun ? { dryRun: true } : {}),
      ...(method === "fallback" ? { message: `no LLM step-plan available (${planNote}) — deterministic fallback persisted` } : {}),
    };
  } catch (e) {
    // the loop's contract is a plan or a clean failure — never a stack trace
    // reaching the CLI, the dashboard or the MCP server
    return fail(`progression failed: ${e?.message || e}`);
  }
}
