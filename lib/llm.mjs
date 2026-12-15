/**
 * lib/llm.mjs — local LLM access: LM Studio ladder + Ollama fallback.
 * Split out of lib.mjs (security-first refactor, Phase 1). Zero dependencies.
 */
import { httpRequest } from "./net.mjs";
import { LMSTUDIO_BASE, OLLAMA_BASE } from "./paths.mjs";
import { llmChatViaBackends } from "./backends.mjs";

/** Ollama fallback chat. Returns { ok, model, backend, text } or null when Ollama can't serve. */
async function ollamaChat(prompt, { model, system, maxTokens, timeoutMs = 60000 } = {}) {
  const tags = await httpRequest("GET", `${OLLAMA_BASE}/api/tags`, null, 3000);
  // a garbage /api/tags payload (models:"oops") must not crash the ladder
  if (tags.status === 0 || tags.status >= 400 || !Array.isArray(tags.json?.models) || !tags.json.models.length) return null;
  const names = tags.json.models.map((m) => m?.name).filter(Boolean);
  if (!names.length) return null;
  // NEVER POST a model Ollama doesn't have: Ollama auto-PULLS unknown names
  // (multi-GB download) — model management on this machine is operator-only
  if (model && !names.includes(model)) return null;
  const useModel = model || names[0];
  const messages = [];
  if (system) messages.push({ role: "system", content: String(system) });
  messages.push({ role: "user", content: String(prompt) });
  const body = { model: useModel, messages, stream: false };
  if (maxTokens) body.options = { num_predict: Number(maxTokens) };
  const r = await httpRequest("POST", `${OLLAMA_BASE}/api/chat`, body, timeoutMs);
  if (r.status === 0 || r.status >= 400) return null;
  const text = r.json?.message?.content;
  if (text == null || text === "") return null; // empty answer = backend miss, let ladder continue
  return { ok: true, model: useModel, backend: "ollama", text };
}

/**
 * Chat with a local LLM: LM Studio first (OpenAI-compatible), Ollama fallback.
 * opts: { model, system, maxTokens }. Without model, uses the first model the backend reports.
 * Returns { ok, model, backend, text } or { ok: false, message }.
 */
export async function llmChat(prompt, { model, system, maxTokens } = {}) {
  let lmError = null;
  // overall ladder deadline: two wedged-but-listening backends used to burn
  // ~4 min (5s probe + 3×60s + 3s + 60s) and serve /api/do inherited it
  const deadline = Date.now() + 90000;
  const models = await httpRequest("GET", `${LMSTUDIO_BASE}/v1/models`, null, 5000);
  if (models.status === 0)
    lmError = `LM Studio not responding at ${LMSTUDIO_BASE} (${models.error === "timeout" ? "timeout" : models.error})`;
  else if (models.status >= 400 || !Array.isArray(models.json?.data) || !models.json.data.length)
    lmError = `LM Studio reports no loaded models (HTTP ${models.status})`;
  else {
    // Small ladder: reasoning models can burn the whole budget on hidden thinking
    // tokens and answer empty — try up to 3 loaded models before giving up.
    // An explicit model must actually be loaded: LM Studio answers ANY model
    // name from its loaded set (a typo silently gets another model's answer),
    // and Ollama auto-pulls unknown names — model management is operator-only.
    // a garbage /v1/models payload (data:"oops", entries without id) used to
    // crash the ladder — filter to real ids; empty list falls to Ollama
    const loaded = models.json.data.map((m) => m?.id).filter(Boolean);
    let candidates;
    if (!loaded.length) { lmError = `LM Studio /v1/models listed no usable model ids (HTTP ${models.status})`; candidates = []; }
    else if (model && !loaded.includes(model)) {
      lmError = `model "${model}" is not loaded in LM Studio (loaded: ${loaded.join(", ") || "none"})`;
      candidates = []; // skip the ladder; ollamaChat applies the same guard
    } else candidates = model ? [model] : loaded.slice(0, 3);
    const messages = [];
    if (system) messages.push({ role: "system", content: String(system) });
    messages.push({ role: "user", content: String(prompt) });
    for (const useModel of candidates) {
      const left = deadline - Date.now();
      if (left <= 0) { lmError = "LLM ladder budget (90s) exhausted — backends too slow"; break; }
      const body = { model: useModel, messages, stream: false };
      if (maxTokens) body.max_tokens = Number(maxTokens);
      const r = await httpRequest("POST", `${LMSTUDIO_BASE}/v1/chat/completions`, body, Math.min(60000, left));
      if (r.status === 0) { lmError = `LM Studio request failed: ${r.error}`; continue; }
      if (r.status >= 400) { lmError = `LM Studio returned HTTP ${r.status}: ${(r.text || "").slice(0, 400)}`; continue; }
      const ch = r.json?.choices?.[0];
      const text = ch?.message?.content;
      if (text == null) { lmError = `LM Studio response had no message content (HTTP ${r.status})`; continue; }
      if (text === "" && ch.finish_reason === "length") { lmError = `model "${useModel}" burned its token limit on hidden thinking (reasoning model) — tried ${candidates.length}, none produced content`; continue; }
      // an empty answer is not a success: callers can't distinguish it from a
      // real reply, and routeWish would misreport it as "could not parse"
      if (text === "") { lmError = `model "${useModel}" answered with empty content`; continue; }
      return { ok: true, model: useModel, backend: "lmstudio", text };
    }
  }
  // operator-approved external backends (halogen registry) sit between the
  // local host and the Ollama fallback: local-first, then vetted remotes
  const ext = await llmChatViaBackends(prompt, { model, system, maxTokens, deadlineMs: Math.max(5000, deadline - Date.now()) });
  if (ext) return ext;
  const o = await ollamaChat(prompt, { model, system, maxTokens, timeoutMs: Math.max(5000, Math.min(60000, deadline - Date.now())) });
  if (o) return o;
  return { ok: false, message: `${lmError} — approved backends (belt backends list) and Ollama (:11434) could not serve either (start one, or load a model)` };
}
