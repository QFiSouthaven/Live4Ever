/**
 * lib/routing.mjs — wish → tool selection (lexical scoring + LLM-assisted pick).
 * Split out of lib.mjs (security-first refactor, Phase 1). Zero dependencies.
 */
import { loadTools } from "./tools.mjs";
import { llmChat } from "./llm.mjs";

// Pure function words only — domain words (app, build, tool…) are SIGNAL in this catalog.
const ROUTE_STOPWORDS = new Set(("a an the to for with and or of my me i we you it its this that is are be on in at " +
  "some want need please can could just really maybe thing things using use from into new made").split(" "));

/** Lexical scoring of a wish against the tool catalog (id/name x3, capabilities x2, summary x1). */
export function scoreTools(wish, tools = loadTools()) {
  const words = String(wish).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !ROUTE_STOPWORDS.has(w));
  return tools
    .map((t) => {
      const idName = `${(t.id || "")} ${(t.name || "")}`.toLowerCase();
      const caps = (t.capabilities || []).join(" ").toLowerCase();
      const sum = (t.summary || "").toLowerCase();
      let score = 0;
      const hits = [];
      for (const w of words) {
        let s = 0;
        if (idName.includes(w)) s = 3;
        else if (caps.includes(w)) s = 2;
        else if (sum.includes(w)) s = 1;
        if (s) { score += s; hits.push(w); }
      }
      return { id: t.id, name: t.name, score, hits, summary: t.summary || "" };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

/**
 * Route a free-form wish to the best belt tool — the diagram's "tool selection".
 * LLM-assisted when a local backend answers (strict-JSON pick validated against
 * the catalog); always falls back to deterministic lexical scoring. Never throws.
 */
export async function routeWish(wish, { useLlm = true, tools = loadTools() } = {}) {
  const ranked = scoreTools(wish, tools);
  if (!useLlm) return { tool: ranked[0]?.id ?? null, method: "lexical", ranked };
  const catalog = tools.map((t) => ({ id: t.id, name: t.name, kind: t.kind, summary: t.summary, capabilities: t.capabilities || [] }));
  const sys = "You are the router of a local tool belt. Pick the single best tool for the wish. Reply with ONLY one JSON object and nothing else: {\"tool\":\"<catalog id>\",\"why\":\"<one short sentence>\",\"alternatives\":[\"<id>\",...\"]}. Only use ids from the catalog. If nothing fits, use \"tool\":\"none\".";
  const r = await llmChat(`WISH: ${wish}\n\nCATALOG:\n${JSON.stringify(catalog)}`, { system: sys, maxTokens: 600 });
  if (r.ok) {
    const m = String(r.text).match(/\{[\s\S]*\}/);
    if (m) {
      try {
        const pick = JSON.parse(m[0]);
        const known = (x) => tools.some((t) => t.id === x);
        if (pick.tool && pick.tool !== "none" && known(pick.tool))
          return { tool: pick.tool, why: pick.why || null, method: "llm", model: r.model,
            alternatives: (Array.isArray(pick.alternatives) ? pick.alternatives : []).filter(known), ranked };
        if (pick.tool === "none")
          return { tool: null, why: pick.why || null, method: "llm-none", ranked };
      } catch { /* fall through to lexical */ }
    }
    return { tool: ranked[0]?.id ?? null, method: "lexical-fallback", llmNote: "could not parse LLM pick", ranked };
  }
  return { tool: ranked[0]?.id ?? null, method: "lexical-fallback", llmNote: r.message, ranked };
}
