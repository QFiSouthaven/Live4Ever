/**
 * lib/backends.mjs — external LLM backend registry (the "halogen connection point").
 *
 * Anyone running an OpenAI-compatible server ("halogen server") can REGISTER it
 * with the belt via POST /connect/backend (serve.mjs) carrying the registration
 * key; the operator then APPROVES it (belt backends approve <id>) before the
 * llmChat ladder may send it any prompt. Registration alone grants nothing.
 *
 * Security-first rules baked in here:
 * - registration requires the shared secret in store/backend-reg.key (CSPRNG,
 *   auto-generated on first use, gitignored — never printed by list/status)
 * - a candidate must answer GET <base>/v1/models (read-only probe) at
 *   registration time or it is refused — no blind trust of the advertised URL
 * - baseUrl is validated: http(s) only, no embedded credentials/query/hash,
 *   link-local + cloud-metadata addresses refused (SSRF pivot guard)
 * - remote API keys live only in backends.json (gitignored) and are redacted
 *   from every listing that leaves the process
 * - the chat path never auto-pulls or guesses models: an explicit model must
 *   appear in the probed list, same discipline as the Ollama guard in llm.mjs
 * Zero dependencies. Never throws from the chat path (ladder contract).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { STORE } from "./paths.mjs";
import { readJson, writeJson, withFileLock, nowIso } from "./store.mjs";
import { nonEmptyStr } from "./validate.mjs";

export const BACKENDS_FILE = path.join(STORE, "backends.json");
export const REG_KEY_FILE = path.join(STORE, "backend-reg.key");
export const BACKEND_STATES = ["pending", "approved", "disabled"];
export const withBackendsLock = (fn) => withFileLock(BACKENDS_FILE + ".lock", fn);

/** Read (or first-use generate) the registration secret. 48 hex chars. */
export function registrationKey() {
  try {
    const k = fs.readFileSync(REG_KEY_FILE, "utf8").trim();
    if (/^[a-f0-9]{32,96}$/i.test(k)) return k;
  } catch { /* absent — generate below */ }
  const k = crypto.randomBytes(24).toString("hex");
  fs.mkdirSync(STORE, { recursive: true });
  fs.writeFileSync(REG_KEY_FILE, k + "\n");
  return k;
}

/** Timing-safe compare of a candidate registration key against the secret. */
export function checkRegistrationKey(candidate) {
  const a = Buffer.from(String(candidate == null ? "" : candidate));
  const b = Buffer.from(registrationKey());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function loadBackends() {
  const j = readJson(BACKENDS_FILE, { backends: [] });
  const backends = Array.isArray(j?.backends) ? j.backends.filter((b) => b && typeof b === "object" && b.id) : [];
  return { backends };
}
function saveBackends(data) { writeJson(BACKENDS_FILE, data); }

/** Strip the remote API key — listings that leave the process never carry it. */
export function redactBackend(b) {
  const { key, ...rest } = b;
  return rest;
}

/**
 * Validate a candidate base URL. Returns { ok, url } (normalized origin+path,
 * no trailing slash) or { ok: false, message }.
 */
export function validateBackendUrl(raw) {
  const s = nonEmptyStr(raw);
  if (!s) return { ok: false, message: "baseUrl is required" };
  let u;
  try { u = new URL(s); } catch { return { ok: false, message: "baseUrl is not a valid URL" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, message: "baseUrl must be http(s)" };
  if (u.username || u.password) return { ok: false, message: "credentials in baseUrl are not allowed — pass the server's token via the key field" };
  if (u.search || u.hash) return { ok: false, message: "baseUrl must not carry a query or hash" };
  const host = u.hostname.toLowerCase();
  if (!host) return { ok: false, message: "baseUrl has no host" };
  // SSRF pivot guard: link-local + cloud metadata must never be reachable via
  // a registered URL (the belt probes what you register).
  if (host === "169.254.169.254" || host.startsWith("169.254.") || host.startsWith("fe80:") || host === "metadata.google.internal")
    return { ok: false, message: "link-local/metadata addresses are not allowed" };
  const p = u.pathname.replace(/\/+$/, "");
  if (p.includes("..")) return { ok: false, message: "baseUrl path must not contain .." };
  return { ok: true, url: u.origin + p };
}

/**
 * Read-only probe: GET <base>/v1/models (OpenAI shape). Returns
 * { ok, models } or { ok: false, error }. Never throws.
 */
export async function probeBackend({ baseUrl, key }, timeoutMs = 5000) {
  try {
    const res = await fetch(String(baseUrl).replace(/\/+$/, "") + "/v1/models", {
      headers: key ? { authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (text.length > 2 * 1024 * 1024) return { ok: false, error: "models response exceeded 2 MB cap" };
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    let j = null;
    try { j = JSON.parse(text); } catch { return { ok: false, error: "response was not JSON" }; }
    if (!Array.isArray(j?.data)) return { ok: false, error: "no data[] model list (OpenAI /v1/models shape expected)" };
    return { ok: true, models: j.data.map((m) => m?.id).filter(Boolean).slice(0, 100) };
  } catch (e) {
    return { ok: false, error: e?.name === "TimeoutError" || e?.name === "AbortError" ? `timeout after ${timeoutMs}ms` : String(e?.message || e) };
  }
}

/**
 * Register a candidate server (called by /connect/backend and `belt backends
 * register`). Validates + probes, then stores it in state "pending" — it joins
 * the llmChat ladder only after operator approval.
 */
export async function registerBackend({ name, baseUrl, key } = {}) {
  const n = nonEmptyStr(name);
  if (!n) return { ok: false, message: "missing name" };
  const v = validateBackendUrl(baseUrl);
  if (!v.ok) return v;
  const k = nonEmptyStr(key);
  if (k && k.length > 512) return { ok: false, message: "key too long (max 512)" };
  const dup = loadBackends().backends.find((b) => b.baseUrl === v.url);
  if (dup) return { ok: false, message: `a backend for ${v.url} already exists (${dup.id}, ${dup.state})` };
  const probe = await probeBackend({ baseUrl: v.url, key: k });
  if (!probe.ok) return { ok: false, message: `probe failed: ${probe.error} — the belt only registers servers that answer GET /v1/models` };
  const backend = {
    id: `halogen-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`,
    name: n.slice(0, 80),
    baseUrl: v.url,
    ...(k ? { key: k } : {}),
    models: probe.models,
    state: "pending",
    addedAt: nowIso(),
    lastProbe: { at: nowIso(), ok: true, count: probe.models.length },
  };
  withBackendsLock(() => { const d = loadBackends(); d.backends.push(backend); saveBackends(d); });
  return { ok: true, backend: redactBackend(backend), note: `registered as pending — operator approval required: belt backends approve ${backend.id}` };
}

function mutateBackend(id, patch) {
  let found = null;
  withBackendsLock(() => {
    const d = loadBackends();
    const b = d.backends.find((x) => x.id === id);
    if (b) { Object.assign(b, patch); found = b; saveBackends(d); }
  });
  return found ? redactBackend(found) : null;
}

export const approveBackend = (id) => mutateBackend(nonEmptyStr(id), { state: "approved", approvedAt: nowIso() });
export const disableBackend = (id) => mutateBackend(nonEmptyStr(id), { state: "disabled" });

export function removeBackend(id) {
  const s = nonEmptyStr(id);
  let removed = null;
  withBackendsLock(() => {
    const d = loadBackends();
    const i = d.backends.findIndex((x) => x.id === s);
    if (i >= 0) { removed = redactBackend(d.backends[i]); d.backends.splice(i, 1); saveBackends(d); }
  });
  return removed;
}

/** Re-probe one backend (refreshes its model list + lastProbe). */
export async function probeBackendById(id) {
  const b = loadBackends().backends.find((x) => x.id === nonEmptyStr(id));
  if (!b) return { ok: false, message: `no backend with id "${id}"` };
  const probe = await probeBackend({ baseUrl: b.baseUrl, key: b.key });
  mutateBackend(b.id, { models: probe.ok ? probe.models : b.models, lastProbe: { at: nowIso(), ok: probe.ok, count: probe.ok ? probe.models.length : 0, ...(probe.ok ? {} : { error: probe.error }) } });
  return probe.ok ? { ok: true, models: probe.models } : probe;
}

/**
 * Ladder segment: try every APPROVED backend in registration order.
 * Returns { ok, model, backend, text } on the first real answer, else null.
 * Never throws — a dead backend is skipped, same contract as the Ollama rung.
 */
export async function llmChatViaBackends(prompt, { model, system, maxTokens, deadlineMs = 60000 } = {}) {
  const approved = loadBackends().backends.filter((b) => b.state === "approved");
  const deadline = Date.now() + deadlineMs;
  for (const b of approved) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    // model guard: an explicit model must be one the probe actually saw (a
    // remote server answering arbitrary names silently is worse than silence)
    if (model && Array.isArray(b.models) && b.models.length && !b.models.includes(model)) continue;
    const useModel = model || (Array.isArray(b.models) && b.models[0]);
    if (!useModel) continue; // nothing verified to ask for — skip rather than guess
    try {
      const res = await fetch(String(b.baseUrl).replace(/\/+$/, "") + "/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", ...(b.key ? { authorization: `Bearer ${b.key}` } : {}) },
        body: JSON.stringify({
          model: useModel,
          messages: [...(system ? [{ role: "system", content: String(system) }] : []), { role: "user", content: String(prompt) }],
          stream: false,
          ...(maxTokens ? { max_tokens: Number(maxTokens) } : {}),
        }),
        signal: AbortSignal.timeout(Math.min(60000, left)),
      });
      const text0 = await res.text();
      if (!res.ok) continue;
      let j = null;
      try { j = JSON.parse(text0); } catch { continue; }
      const text = j?.choices?.[0]?.message?.content;
      if (text == null || text === "") continue; // empty answer = miss, keep walking
      return { ok: true, model: useModel, backend: b.id, text };
    } catch { continue; }
  }
  return null;
}
