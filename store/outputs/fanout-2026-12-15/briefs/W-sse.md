# Worker W-sse — SSE push channel

Read C:/Users/Falki/Documents/Live4Ever/store/outputs/fanout-2026-12-15/briefs/COMMON.md FIRST and follow it exactly, then this brief. You are worker
sse. Work only inside the current directory (your worktree).

## Owns (exclusively)
- sse.mjs                (NEW, repo root)
- serve.mjs              (granted for this worker only: /api/events route + broadcast points)
- ui/shell.mjs           (granted for this worker only: startStream + poll cadence)
- test/sse.test.mjs
- w-report-sse.md

## Mission
"Instant reactive": SSE push so the dashboard reacts without waiting for the
5s poll. Design (already agreed — implement this):

1. sse.mjs: hub over live responses — addClient(res), broadcast(what, payload)
   writing "event: changed\ndata: {\"what\":...}\n\n", a hello frame on
   connect, 25s ping (comment frame ": ping\n\n"), removeClient on close/error.
   No deps.
2. serve.mjs: GET /api/events AFTER the S1 gate (token required; raw SSE
   response: text/event-stream, no-store, X-Accel-Buffering:no — NOT via the
   API Map envelope). Broadcast "changed" with a what-tag after the RESPONSE
   is sent for: start, stop, start-all, stop-all, idea, idea-status,
   idea-build, remember, backends-approve/disable/remove, backends-scan,
   logic-wish, and build-phase updates if cheap to hook. Keep the response
   path unchanged otherwise.
3. ui/shell.mjs: startStream() using fetch + res.body.getReader() (EventSource
   cannot send x-belt-token). Parse frames; on "changed" → L4E.refreshNow().
   Backoff 1s→30s on failure; while CONNECTED slow the poll interval to 30s,
   while disconnected keep 5s (poll is the fallback — the UI must stay live
   with SSE dead). Keep the no-${ rule: shell client source still must not
   contain a literal "${" beyond the single token interpolation line.
4. test/sse.test.mjs: spawn serve on temp store; GET /api/events without
   token → 401; with token → hello frame arrives; POST /api/remember →
   changed frame observed within 2s; then close. Use raw http.request.

## Extra exit checks
Full suite INCLUDING test/ui.test.mjs (you changed shell.mjs — the
no-literal-${ and nonce assertions must still pass) + check-doc-refs.
Update docs/e2e/dashboard-and-data.md with an /api/events row (you own that
doc edit too, minimal: one row + one paragraph).
