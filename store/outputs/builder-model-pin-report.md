# Builder model-pin report — drive-app-builder sovereign gate

Date: 2026-12-11 · Repo: `C:\Dev\Claude\Projects\remix_-drive-app-builder-3 (1)` · Read-only investigation; no repo file touched, no model loaded.

## Recommendation

**Primary pin: `qwen3.8-27b@q4_k_m`** — dense 27b, the capability tier the AnalyzedSpec gate actually needs (large strict-JSON with many enums). Caveat: it is in the LM Studio catalog but currently **not loaded** (`state: not-loaded`); the first builder request will JIT-load it, or the operator can load it in the UI first. Probing it was skipped here because a chat request would itself load it (operator-only action).

**Fallback pin: `qwen2.5-coder-3b-instruct-abliterated`** — already loaded right now, probe-verified (valid schema-shaped JSON in 1.9 s, no reasoning black hole). Immediate zero-risk fix; risk is truncation on the full multi-KB blueprint (3b class — the repo's own comments note local models truncate large JSON batches).

**Disqualified: `qwen3.8-9b-distill`** (the current de-facto fallback). Probe returned EMPTY content (finish_reason=length, 2105 reasoning chars, 0 content chars at 600-token budget) — the known reasoning-model empty-content failure on this gateway. Today's log shows it "succeeding" at call level in 47–60 s while the gate kept rejecting.

## The exact .env change (operator makes this edit — line 19)

```
LOCAL_LLM_MODEL="qwen3.8-flash-next@iq4_xs"          # current — matches NOTHING
LOCAL_LLM_MODEL="qwen3.8-27b@q4_k_m"                 # primary
LOCAL_LLM_MODEL="qwen2.5-coder-3b-instruct-abliterated"  # fallback
```

The pin must match a catalog id **exactly**. The current miss is `qwen3.8-flash-next@iq4_xs` (does not exist at all; nearest catalog entry is `qwen3.8-flash-next-gsq-rco-abliterated`). LM Studio answers any mismatch with instant HTTP 400 `model_not_found`, and the ladder silently falls through.

## Evidence — probe (mini strict-JSON blueprint, temp 0.2, max_tokens 600)

| Model | Valid JSON | Latency | Notes |
|---|---|---|---|
| qwen3.8-9b-distill | **NO — empty content** | 5.1 s | finish=length; 2105 reasoning chars, 0 content chars. Disqualified. |
| qwen2.5-coder-3b-instruct-abliterated | **YES** | 1.9 s | appName + 4 wireframeBlocks, all placement enums valid, no fences. |
| qwen3.8-27b@q4_k_m | not probed | — | Downloaded but not loaded; probing would auto-load (forbidden). |
| qwen3.8-27b-turbo-…-neo-coder-max-mtp | not probed | — | Same; coder-specialized + MTP (fast), but "heretic/uncensored" merge risks instruction drift. |
| qwen4-35b-a3b | not probed | — | Same; MoE with ~3b active params — same weak-active-capacity class as the failing distill. |
| qwen3.8-35b-a3b-distill | not probed | — | Same; distill + a3b — the class already failing the gate. |
| qwen3.8-flash-next@iq4_xs (current pin) | n/a | <20 ms | HTTP 400 model_not_found — id exists nowhere. |

Loaded at probe time (`/api/v0/models` state): only `qwen3.8-9b-distill`, `qwen2.5-coder-3b-instruct-abliterated` (+ nomic embed). All 27b/35b candidates are `not-loaded`.

## Today's log (logs/llm-events.jsonl, 2026-12-11, 58 events)

- 11 server boots (00:11–05:19), each logging `model_pin_missing` warn: pin `qwen3.8-flash-next@iq4_xs` not in detected list (27 catalog models).
- 3 generation runs (05:19, 05:30, 05:31): pin attempts 1+2 fail **instantly** (3–17 ms, HTTP 400 `model_not_found`), then ladder falls to `qwen3.8-9b-distill` → `llm_success` at 47.6 s / 60.1 s / 52.6 s. Call-level success, gate-level failure — the loop the operator is seeing.
- No 422/500 in the event log itself; those are route statuses: spec.ts:221 returns **422** "Sovereign validation gate failed: the model returned structurally invalid blueprint data (self-repair pass also failed)" (spec.ts:174), :222 returns **500** for non-schema failures (e.g. truncated JSON that won't parse); build.ts:274 is the compile-gate 422.

## Ladder semantics (src/server/llm.ts pickLocalModels, ~line 298)

`[pin, ...detectedChat.filter(m => m !== pin)].slice(0, 3)` — pin is rung 1 (kept as preference even when missing, warned loudly once per boot, never silently switched); embedding models (`/embed/i`) filtered out. With the bad pin, today's ladder was `[qwen3.8-flash-next@iq4_xs, qwen3.8-9b-distill, qwen2.5-coder-3b-instruct-abliterated]` — rung 2 "succeeds" so the coder-3b rung never gets a turn.

## What the gate demands (src/lib/validation.ts AnalyzedSpecSchema)

Strict Zod: 11 top-level fields; nested arrays `features[]` (priority enum high|medium|low), `techStack` (4 string arrays), `databaseSchema[]→fields[]`, `uiLayout.wireframeBlocks[]` (**placement enum header|sidebar|main|footer**, tailwindClasses, stateVariables), `kanbanTasks[]` (column + priority enums), `developmentPrompts[]`. Multi-KB strict JSON with many exact enums — llm.ts:60 records models inventing values like `"Critical"` that the gate 422s. This is a dense-instruction-following task; a 3b/9b reasoning-distill is the wrong tool, a 27b dense is the right tier.
