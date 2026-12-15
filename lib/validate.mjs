/**
 * lib/validate.mjs — input guards shared identically by all three front-ends
 * (CLI, dashboard, MCP).
 *
 * JSON from a harness or a dashboard body is not type-safe: the string "false"
 * is truthy, objects stringify to "[object Object]" and persist into the stores
 * forever, and a typo'd enum strands an idea in an unknown state. serve/mcp/cli
 * used to hand-roll these guards and drift (MCP stringified objects that serve
 * dropped). One implementation, imported through the lib façade everywhere.
 */

export const IDEA_STATUSES = ["new", "noted", "building", "built", "dropped"];
export const IDEA_COMPLEXITIES = ["low", "med", "high"];
// non-strings never match (String() would let [object Object] through the check)
export const isIdeaStatus = (v) => (typeof v === "string" && IDEA_STATUSES.includes(v));
export const isIdeaComplexity = (v) => (typeof v === "string" && IDEA_COMPLEXITIES.includes(v));

// Logic-layer step lifecycle: "pending" | "done". A step invalidated by a replan
// is set to null (null is deliberately NOT an enum member — it means "no longer
// valid", not a state a step sits in).
export const STEP_STATUSES = ["pending", "done"];
export const isStepStatus = (v) => (typeof v === "string" && STEP_STATUSES.includes(v));

// JSON booleans arrive as true/false from fetch but "true"/"false" strings from
// sloppier clients; anything else is not a bool and falls back to def.
export const asBool = (v, def = false) =>
  v === true || v === "true" ? true : v === false || v === "false" ? false : def;
// default-true flags (verify, useLlm): only an explicit false/"false" turns off
export const notFalse = (v) => asBool(v, true);

// trimmed non-empty string, else null — the "required arg" shape
export const nonEmptyStr = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

// String() only real primitives — objects/arrays would persist "[object Object]"
// into ideas.json forever; max caps runaway bodies (the stores are forever).
export const asText = (v, max = 4000) =>
  typeof v === "string" ? v.slice(0, max)
    : typeof v === "number" || typeof v === "boolean" ? String(v)
      : undefined;
