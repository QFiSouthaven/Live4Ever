# Dashboard — `serve.mjs`

A zero-dependency web dashboard for the Live4Ever tool belt: the diagram's
"view built ideas" box as a live page. It is a thin layer over `lib.mjs` —
no new state, no new storage, no dependencies.

## Run

```
node serve.mjs
```

Then open **http://127.0.0.1:4810** (set env `PORT` to use another port, e.g.
`set PORT=5000 && node serve.mjs`). The server binds `127.0.0.1` only — it is
not reachable from the network, and loopback alone is not treated as
authorization: at boot it writes a per-startup CSPRNG token to
`store/dashboard.token` (gitignored) that gates every `/api/*` call — if that
file is unwritable the server refuses to start rather than run ungated. Ctrl+C
stops it; tools it started keep running (same as `belt start`).

## The page

A tabbed single page assembled at startup by the `ui/` modules (see
[`UI-CONTRACT.md`](UI-CONTRACT.md) for the tab contract) — still one
self-contained HTML file (inline CSS/JS, no CDNs), dark by default with a
light mode via `prefers-color-scheme`. A sticky nav switches tabs via
`#hash` deep-links (`#tools`, `#ideas`, …); each tab carries a badge when it
has news (running tools, open ideas, pending backends, failing doctor
checks). Auto-refreshes every 5 s by polling `/api/state` (paused while the
tab is hidden; only the active tab re-renders). The page embeds the boot token
and sends it on every fetch; if serve restarts (tokens are per-startup) the
401 is surfaced as a red "dashboard restarted — reload the page (F5)" banner
and polling stops instead of spamming. A **hints** toggle (persisted in
localStorage) reveals per-section guidance lines on every tab. Tabs:

- **Overview** — wish box (POSTs `/api/do`, the wish→route→idea path) plus a
  status strip (tools running, backends up, doctor, pending backends, open
  ideas).
- **Tools** — one card per registered tool (id, status, port, summary, health
  detail) with Start/Stop buttons wired to `belt`'s own start/stop logic.
- **Ideas** — the idea pipeline (title, status, complexity, ETA) with build /
  "mark built" buttons per open idea; built ideas dim and sink to the bottom.
- **Logic** — the Logic layer; currently links out to the standalone neon-bar
  page at `/logic` (that route stays).
- **Memory** — tail of `store/memory.jsonl` (newest first) plus a one-line
  "remember something" box.
- **Outputs** — contents of `store/outputs/`.
- **Backends** — LM Studio / Ollama up-or-down chips with probe detail, plus
  the halogen **registry** table (state pill, baseUrl, model count,
  approve/disable buttons) and a **scan LAN** button that runs
  `POST /api/backends-scan` to auto-discover local OpenAI-compatible servers.
- **Doctor** — `belt doctor` checks per tool, kept quiet when healthy: one
  muted line (`doctor: 8/8 ok`) if everything passes, plus a red line per
  failing tool listing its issues (missing path/node_modules/.venv/env file;
  a port conflict is suppressed only when the belt itself owns the port (live
  tracked pid in `store/runtime.json`) — a foreign squatter keeps the conflict
  visible even though the port looks open).

The header carries "start all" / "stop all" beside the updated stamp; they
POST `/api/start-all` / `/api/stop-all`, toast a summary ("started 5,
skipped 2" / "stopped N"), then refresh.

## JSON API

Every `/api/*` call — `GET /api/state` included — must send the
`x-belt-token` header matching `store/dashboard.token` (401 on
missing/stale token, e.g. an old tab after a serve restart); a foreign
`Host`/`Origin` gets 403 (DNS-rebinding guard). All POST endpoints take a
JSON body (`Content-Type: application/json`, max 64 KB) and return JSON.
POSTs without that Content-Type are rejected with 415 (CSRF guard, see
Notes). Errors come back as `{"ok": false, "message": "…"}` with a 4xx
status; unexpected 5xx bodies stay generic (`"internal error — see the
serve console"`) — details only in the server log.

| Method | Path                | Body                                        | Result |
|--------|---------------------|---------------------------------------------|--------|
| GET    | `/api/state`        | —                                           | `{generatedAt, backends, registry, tools, doctor, ideas, memory, outputs}` |
| POST   | `/api/start`        | `{id}`                                      | `{ok, message, pid?, open?, logPath?}` (400 if unknown/no run cmd) |
| POST   | `/api/stop`         | `{id}`                                      | `{ok, message}` |
| POST   | `/api/start-all`    | —                                           | `{ok:true, results:[{id, ok, message}]}` — starts every tool with a run cmd (per-tool results) |
| POST   | `/api/stop-all`     | —                                           | `{ok:true, results:[{id, ok, message}]}` — stops everything tracked in `store/runtime.json` |
| POST   | `/api/idea`         | `{title, complexity?, mvp?, eta?}`          | `201 {ok, idea}` |
| POST   | `/api/idea-status`  | `{id, status}`                              | `{ok, idea}` (404 if no such idea) |
| POST   | `/api/idea-build`   | `{id, dryRun?, verify?}`                    | `200 {ok:true, started:true}` immediately — the build runs in the background; `verify` defaults true (compile-verify after build); both also accept the strings `"true"`/`"false"` (400 unknown id / already built, 409 build in flight) |
| POST   | `/api/do`           | `{wish, dryRun?}`                           | `{ok, action, routed, hint?, ideaId?}` — wish → route → idea/manual hint; LLM routing can take ~10 s; single-flight — a concurrent POST gets 409 while one is running |
| POST   | `/api/remember`     | `{text}`                                    | `{ok, mirrored}` (logged to memory as `by: "dashboard"`, `actor: "dashboard"`) |

Anything else is 404/405 JSON.

### Examples

Every call needs `-H "x-belt-token: <token>"` — substitute the contents of
`store\dashboard.token` (per-startup; re-read after a serve restart):

```
curl http://127.0.0.1:4810/api/state -H "x-belt-token: <token>"
curl -X POST http://127.0.0.1:4810/api/start -H "Content-Type: application/json" -H "x-belt-token: <token>" -d "{\"id\":\"round-robin\"}"
curl -X POST http://127.0.0.1:4810/api/stop -H "Content-Type: application/json" -H "x-belt-token: <token>" -d "{\"id\":\"round-robin\"}"
curl -X POST http://127.0.0.1:4810/api/start-all -H "Content-Type: application/json" -H "x-belt-token: <token>"
curl -X POST http://127.0.0.1:4810/api/stop-all -H "Content-Type: application/json" -H "x-belt-token: <token>"
curl -X POST http://127.0.0.1:4810/api/idea -H "Content-Type: application/json" -H "x-belt-token: <token>" -d "{\"title\":\"do the thing\",\"complexity\":\"low\",\"eta\":\"30m\"}"
curl -X POST http://127.0.0.1:4810/api/idea-status -H "Content-Type: application/json" -H "x-belt-token: <token>" -d "{\"id\":\"idea-mxh17fbp\",\"status\":\"built\"}"
curl -X POST http://127.0.0.1:4810/api/idea-build -H "Content-Type: application/json" -H "x-belt-token: <token>" -d "{\"id\":\"idea-mxh17fbp\"}"
curl -X POST http://127.0.0.1:4810/api/idea-build -H "Content-Type: application/json" -H "x-belt-token: <token>" -d "{\"id\":\"idea-mxh17fbp\",\"dryRun\":true}"
curl -X POST http://127.0.0.1:4810/api/remember -H "Content-Type: application/json" -H "x-belt-token: <token>" -d "{\"text\":\"dashboard smoke test\"}"
```

## Notes

- Ideas in `/api/state` are slimmed: `build.response`, `build.savedTo`, and
  `build.verification.folder` are stripped (payload size; absolute paths stay
  off the wire). The page only reads `build.phase`/`startedAt`/`verification.phase`.
- `/api/state` probes backends and ports live and runs the doctor checks
  (same checks as `belt status` / `belt doctor`, via `lib.doctorAll`);
  concurrent requests share one in-flight probe pass, so the 5 s refresh never
  piles up.
- Start/Stop use `lib.startTool`/`lib.stopTool`, so pids land in
  `store/runtime.json` and `belt stop <id>` still works from the CLI.
- `/api/idea-build` is fire-and-forget: it responds immediately and hands the
  idea to `lib.buildIdea` in the background (auto-starts drive-app-builder,
  POSTs the idea to its `/api/request`, compile-verifies the result unless
  `"verify": false` — takes minutes). The page picks progress up on its next
  5 s refresh: a live build shows "⏳ generating code…" / "verifying (phase)…"
  and while that marker is fresh a second build attempt gets a 409; a
  failed/abandoned `building` idea shows a "retry build" button. Errors are
  logged to the server console, not the response. Pass `"dryRun": true` to
  have `buildIdea` return the payload without touching the builder (test
  mode).
- The page escapes all dynamic text. Auth is the per-startup token: every
  `/api/*` call (GET included) must send `x-belt-token` matching
  `store/dashboard.token` (401 otherwise — the page shows a reload banner
  when its embedded token goes stale). Gate order: Host allowlist → Origin
  allowlist (when present) → token → content-type; a foreign Host/Origin is
  403 (DNS-rebinding guard). Loopback alone is not an authorization boundary:
  any local process can reach :4810, and idea→build reaches `npm install`.
- Every POST must also send `Content-Type: application/json` (415 otherwise):
  a hostile page could otherwise form-POST start/stop/build/remember
  cross-origin — a plain form POST is a CORS "simple request" needing no
  preflight. The JSON content-type forces a preflight a foreign origin
  cannot forge.
- The page's inline script runs under a **per-startup CSP nonce**
  (`script-src 'nonce-…'`, no `unsafe-inline` for scripts; inline styles are
  accepted). Unexpected server errors answer a generic
  `"internal error — see the serve console"` — internals stay in the log.
- `/api/do` is single-flight (process-local): while a wish is routing, a
  second POST gets 409. CLI and MCP calls bypass this guard.
