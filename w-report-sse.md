# W-sse report — SSE push channel

Worker **sse**, branch `fanout2/w-sse`, based on `cea97b1`. Owned files touched:
`sse.mjs` (new), `serve.mjs`, `ui/shell.mjs`, `test/sse.test.mjs` (new),
`docs/e2e/dashboard-and-data.md`, this report. Nothing else.

## What was built

**`sse.mjs` (new, repo root, zero deps)** — the hub over live responses.
`addClient(res)` writes the SSE headers (`text/event-stream`, `no-store`,
`X-Accel-Buffering: no`, `Connection: keep-alive`), clears the socket's idle
timer, registers the client, hooks `close`/`error` → `removeClient`, and writes
the `hello` frame. `broadcast(what, payload)` writes
`event: changed\ndata: {"what":…,"at":…[,"payload":…]}\n\n` to every live
client and returns how many took it; a client whose write throws (or that
reports itself ended) is pruned mid-broadcast. A single lazily-started interval
writes the `: ping\n\n` comment frame every 25 s (`unref`'d, stopped when the
last client leaves). `L4E_SSE_PING_MS` is the test seam for the ping cadence
(same style as the other `L4E_*` knobs). `MAX_CLIENTS = 32` bounds the table;
`addClient` returns false when full and serve answers 503. `sseCount()` /
`closeAll()` for diagnostics and tests. No Last-Event-ID resume — a
reconnecting client just refreshes, there is nothing to replay.

**`serve.mjs`** — `GET /api/events` is handled **after** the S1 gate (so the
token is required, 401 without it) and **outside** the API Map (raw stream, not
the envelope); non-GET → 405 + `Allow: GET`. Mutating routes carry a `push`
tag in their `API` entry (`start`, `stop`, `start-all`, `stop-all`, `idea`,
`idea-status`, `idea-build`, `remember`, `backends-approve`/`-disable`/
`-remove`, `backends-scan`, `logic-wish`); `handleApi` carries the tag out and
the request handler broadcasts **after** `sendJson` hands the response off, so
a page reacting to a push can never fetch state ahead of its own POST. The
response path is otherwise untouched. One extra `broadcast("idea-build", {id})`
fires when a background build reaches its terminal phase (in the existing
`buildIdea(...).then/.catch`).

**`ui/shell.mjs`** — `startStream()` uses `fetch('/api/events')` +
`res.body.getReader()` (EventSource cannot send `x-belt-token`), decodes with
`TextDecoder`, buffers frames split on `\n\n`, ignores `:` comment frames, and
calls `L4E.refreshNow()` on every `changed` (skipped while `document.hidden`,
matching the poll's pause rule). Backoff 1 s → 30 s on any failure
(`streamFail`), reset on a successful connect, and on connect the poll interval
slows to 30 s (`POLL_CONNECTED_MS`); on drop it goes straight back to 5 s — the
poll is the fallback and the page is exactly as live with SSE dead as before.
A 401 on the stream routes through a new `goStale()` (shared with `unwrap`)
that stops poll **and** stream once. Added a `visibilitychange` → `refresh()`
so a tab returning to the foreground after a 30 s poll doesn't sit stale.
ES5 house style kept: no backticks, no literal `${` beyond the one token line.

**`test/sse.test.mjs` (new, 7 tests)** — hub unit tests against a fake
`ServerResponse` (hello-first, exact `changed` frame format, headers,
`close` removal, write-failure pruning, ping seam on/off, the 32-client cap),
two shell-client tests (the emitted script **compiles** via `new Function`; the
shipped `streamFeed` parser is extracted from the emitted source and fed the
exact bytes the server writes, split mid-frame), and the live serve test on a
temp store using **raw `http.request`**: 401 without the token, 405 + `Allow`
for POST, the SSE headers, the hello frame, a `changed` frame for
`POST /api/remember` within 2 s, no push for `GET /api/state`, clean close, and
a second stream that still works after the first is destroyed.

**`docs/e2e/dashboard-and-data.md`** — one `/api/events` row in the endpoint
table + one paragraph (the only other edit: the "Every response is JSON"
sentence now says "except the `/api/events` stream", and one stale line
citation in my own doc was re-pointed, see findings).

## Browser verification (beyond the exit checks)

`serve.mjs` was run directly on a **temp store** (`L4E_STORE_DIR` under
`%TEMP%`, port 4819 — no belt CLI, no real store, no tools started) and driven
with a headless Chromium. Measured, not asserted:

```
url        http://127.0.0.1:4819/
http       200
title      "Live4Ever Belt"
browser    pinned Chromium  C:\Users\Falki\AppData\Local\ms-playwright\chromium-1248\chrome-win64\chrome.exe
script     {
 "tokenFound": true,
 "updatedAtLoad": "updated 3:53:13 AM",
 "pollsIn12s_connected": 0,
 "postStatus": 200,
 "pushRefreshMs": 281,
 "updatedAfterPush": "updated 3:53:25 AM",
 "pollsIn12s_disconnected": 3,
 "fallbackRefreshMs": 3024,
 "updatedAtEnd": "updated 3:53:40 AM"
}

console errors/warnings (0):
requests failed (0):
```

Read: with the stream up, **zero** extra `/api/state` requests in 12 s (the poll
really slowed to 30 s) and a `POST /api/remember` refreshed the page **281 ms**
later — that is the push (the debounce is 250 ms), not the poll. With
`fetch('/api/events')` blocked by an init script, the page went back to **3**
polls per 12 s (the 5 s fallback) and still picked the same change up in 3 s.
Zero console errors means no CSP violation from the stream fetch and no
uncaught exception on either the connected or the broken-stream path. The serve
console stayed clean (only the two `POST /api/remember` lines).

## Exit checks — real output

### `node --test test/sse.test.mjs`

```
✔ sse hub: hello on connect, changed frames, headers, removal on close (2.487ms)
✔ sse hub: a client that cannot be written to is dropped, the rest keep receiving (0.2715ms)
✔ sse hub: the ping comment frame fires while a client is live and stops after (404.2153ms)
✔ sse hub: the client table is capped (503 path in serve) (1.0194ms)
✔ shell client: emitted script compiles and carries the stream wiring (0.7458ms)
✔ shell client: the shipped parser splits the exact bytes the server writes (1.0517ms)
✔ serve: /api/events is gated, greets, pushes 'changed' after a mutation, closes clean (776.3255ms)
ℹ tests 7
ℹ pass 7
ℹ fail 0
```

### `node --test --test-concurrency=1 test/belt.test.mjs test/logic.test.mjs test/logic-ui.test.mjs test/orchestrate.test.mjs test/backends.test.mjs test/ui.test.mjs test/sse.test.mjs`

```
✔ sse hub: hello on connect, changed frames, headers, removal on close (2.599ms)
✔ sse hub: a client that cannot be written to is dropped, the rest keep receiving (0.3118ms)
✔ sse hub: the ping comment frame fires while a client is live and stops after (399.1004ms)
✔ sse hub: the client table is capped (503 path in serve) (0.5669ms)
✔ shell client: emitted script compiles and carries the stream wiring (0.7054ms)
✔ shell client: the shipped parser splits the exact bytes the server writes (0.7108ms)
✔ serve: /api/events is gated, greets, pushes 'changed' after a mutation, closes clean (666.9937ms)
✔ built pages: nonce on every script, no literal dollar-brace, no external assets (1.057ms)
✔ tabbed page: 8 sections, nav links, badge slots, hints toggle, logic link (0.7537ms)
✔ serve: dashboard page headers + /api/state tools slice (isolated store) (172.6162ms)
ℹ tests 135
ℹ pass 135
ℹ fail 0
ℹ duration_ms 32665.0945
```

### `node scripts/check-doc-refs.mjs` — **1 mismatch, not fixable inside my ownership**

```
MISMATCHES (1/203):
core-internals.md:490 serve.mjs:313 cites `dashboard` not found in range: if (!r.ok) return bad(r.message);
```

Cause and the one-line fix for the integrator: my authorized `serve.mjs` edits
add 9 lines above the `/api/remember` handler, so the symbol `dashboard` moved
from `serve.mjs:313` to **`serve.mjs:322`**. `docs/e2e/core-internals.md` is not
in my owned list, so per COMMON I did **not** edit it — change `313` → `322` on
`docs/e2e/core-internals.md:490` and the checker is green again. (The two other
citations my line shifts touched I could and did handle: `dashboard-and-data.md`
is mine, re-pointed `HTML_HEADERS` `serve.mjs:366` → `serve.mjs:378`; and
`core-internals.md:609` cites `ui/shell.mjs:41` for `shellClient`, so I kept
`shell.mjs`'s header block at its original line count and `shellClient` is still
byte-for-byte on line 41 — that citation still passes.)

### `git diff --stat cea97b1..HEAD` (code commit `7c86c7b`; this report is added on top of it)

```
 docs/e2e/dashboard-and-data.md |  24 +++-
 serve.mjs                      |  63 ++++++---
 sse.mjs                        | 129 +++++++++++++++++++
 test/sse.test.mjs              | 281 +++++++++++++++++++++++++++++++++++++++++
 ui/shell.mjs                   | 104 +++++++++++++--
 5 files changed, 570 insertions(+), 31 deletions(-)
```

## Findings for the integrator

1. **`core-internals.md:490` citation** — see above; needs `313` → `322`.
   Root cause is structural: the doc checker pins **line numbers**, so any worker
   that adds lines to `serve.mjs` breaks citations in docs it is forbidden to
   edit. Worth re-running `check-doc-refs` on the merge and fixing numbers there.
2. **`belt.test.mjs` writes to the real store.** Running the full suite appended
   two `do-dispatch` entries to this worktree's `store/memory.jsonl` (the doWish
   test does not set `L4E_STORE_DIR`, unlike the other suites). I reverted the
   file and did not commit it — but the suite is not store-clean, so every worker
   that runs the exit command dirties `store/` and risks a merge conflict.
3. **`docs/UI-CONTRACT.md` §3 is now slightly stale** ("Poll loop: one 5 s
   interval"). The shell's cadence is now 5 s / 30 s-while-streamed. That doc is
   foundation-owned and outside my brief; one-line update for whoever owns it.
4. **New `L4E_*` seam**: `L4E_SSE_PING_MS` (ping interval, clamped 50–600000 ms,
   default 25000; test seam only). `CLAUDE.md` lists the other seams and is not
   mine to edit.
5. **`/api/do` has no push tag** — it was not in the brief's broadcast list, so I
   left it out; the shell already refreshes after its own POST resolves. Adding
   `push: "do"` is a one-word follow-up if wanted.
6. **Build-phase pushes are terminal-only.** `buildIdea` owns the intermediate
   phase writes inside `lib/ideas` (not mine), so the extra push fires when the
   build finishes, not at each phase transition. The brief allowed "if cheap to
   hook"; per-phase hooks would mean touching `lib/ideas`.
7. **`MAX_CLIENTS = 32` → 503** is a new (documented) failure mode; the shell
   treats a non-OK stream response like any other failure and retries with
   backoff, so a 33rd tab just stays on the 5 s poll.
