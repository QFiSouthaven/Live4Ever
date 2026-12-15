# Dashboard, data stores & scripts

Reference for the three surfaces that sit on top of `lib.mjs`: the web dashboard
and its HTTP API (`serve.mjs`), the on-disk stores under `store/`, and the helper
scripts under `scripts/`. For the CLI that drives the same core see
[cli-reference.md](cli-reference.md); for `lib.mjs` internals see
[core-internals.md](core-internals.md); for the MCP surface see
[mcp-integration.md](mcp-integration.md); per-tool notes in
[tool-reference.md](tool-reference.md); operational procedures in
[runbook.md](runbook.md).

---

## Part 1 — Web dashboard (`serve.mjs`)

### Run

```
node serve.mjs
```

Serves **http://127.0.0.1:4810**. Details (all verified against `serve.mjs`):

- **Bind**: `127.0.0.1` only — never reachable from the network. Loopback is
  **not** an authorization boundary (any local process can reach :4810, and
  idea→build reaches `npm install`), so every `/api/*` call — `GET
  /api/state` included — passes the S1 token gate below.
- **S1 token gate**: at boot serve generates a CSPRNG token (32 random bytes,
  hex) and writes it to `store/dashboard.token` (gitignored); if the file is
  unwritable the server **refuses to start** (exit 1) rather than run
  ungated. Gate order per request: **Host allowlist → Origin allowlist (only
  when the header is present) → `x-belt-token` header on every `/api/*` →
  content-type (POSTs, in `handleApi`)**. `401` = missing/wrong token — a
  stale tab after a serve restart (tokens are per-startup); the page notices
  and shows a "reload the page" banner. `403` = foreign `Host`/`Origin`
  (DNS-rebinding guard — a rebinding attack arrives with the hostile hostname
  in `Host`). The allowlists are built from the **effective** port (env
  `PORT` override included). Same-user malware that reads
  `dashboard.token` is a documented accepted residual — the token closes
  the other-user/process gap.
- **Port**: env `PORT` overrides 4810. The value is validated (round-10): a
  non-integer or out-of-range `PORT` silently falls back to 4810 instead of
  throwing at `listen()`. If the port is taken the server prints
  `serve.mjs: port <N> is already in use — is the dashboard already running?`
  and exits 1.
- **Timeouts**: `server.requestTimeout = 30000` (30 s) — a stalled client
  (half-sent body, slow-loris) cannot pin a socket open forever.
- **The page** (`GET /`) is one self-contained HTML file (inline CSS/JS, no
  CDNs), auto-refreshing every 5 s. The token is interpolated into the page
  at build time and sent on every fetch, so a normal browser session never
  sees the 401. For the visual tour see [../DASHBOARD.md](../DASHBOARD.md) —
  this document covers the API contract.
- **The Logic page** (`GET /logic`) is a second page (`buildLogicPage`,
  ui/logic-page.mjs:10) served by the same dispatch as `/` (serve.mjs:421)
  with the same headers and the same embedded token/nonce. It is the first face
  of the Logic layer — see [`GET /logic`](#get-logic--the-neon-bar-page) below.
- **Security headers on `/` and `/logic`**: `X-Frame-Options: DENY` +
  `Content-Security-Policy: default-src 'none'; script-src 'nonce-…';
  style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'`.
  The inline script carries a **per-startup nonce** — `'unsafe-inline'` for
  scripts would make the CSP header theater (any injected inline script
  would run); inline styles stay allowed (accepted) and the page has no
  external assets. `GET /favicon.ico` answers `204`.
- **Log injection guard**: every server-console log line has newlines stripped,
  so user strings (wish text, idea titles) cannot forge extra console lines.

### Global API rules

Every response except the `/api/events` stream is JSON (`Cache-Control:
no-store`). Errors use one envelope:

```json
{ "ok": false, "message": "what went wrong" }
```

| Rule | Status |
|---|---|
| Missing or wrong `x-belt-token` header on any `/api/*` call (`GET /api/state` included) | `401` |
| `Host` not allowlisted, or a present `Origin` not allowlisted (DNS-rebinding guard) | `403` |
| Unknown `/api/*` path (checked **before** method, so `GET /api/typo` is 404, not 405) | `404` |
| Known route called with the wrong method | `405` (with an `Allow` header naming the right method) |
| POST without `Content-Type: application/json` (CSRF guard — forces a CORS preflight a foreign origin cannot forge; a hostile page's form-POST would otherwise need no preflight) | `415` |
| Body larger than **64 KB** (`MAX_BODY`) | `413` |
| Body is not valid JSON | `400` |
| Non-object JSON body (`null`, `5`, `"x"`) | treated as `{}` (empty body) |
| Unhandled server error | `500` — body is generic (`"internal error — see the serve console"`); internals (paths, stack fragments) go only to the server console, never on the wire. 4xx validation messages stay specific — they are deliberate feedback |

The route table is exact — the `API` Map (`serve.mjs:207`) holds every endpoint
with its method; anything else is 404, a known path with the wrong method is
405. POST routes: `/api/start`, `/api/stop`, `/api/start-all`, `/api/stop-all`,
`/api/idea`, `/api/idea-status`, `/api/idea-build`, `/api/do`, `/api/remember`,
`/api/logic-wish`, `/api/backends-approve`, `/api/backends-disable`,
`/api/backends-remove`, `/api/backends-scan`; GET routes: `/api/state`,
`/api/backends`. Handlers share one envelope (`ok()`/`err()` helpers) and the
`flight()` single-flight helper (`/api/do`, `/api/logic-wish`, `/api/backends-scan`).

### Endpoint reference

Every row below additionally requires the `x-belt-token` header (401) and an
allowlisted Host/Origin (403) — the S1 gate runs before routing.

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | `/api/state` | — | `200` state object (below) | `401`/`403`/`500` |
| GET | `/api/events` | — (**SSE**, not the envelope) | `200` `text/event-stream`: `hello` frame on connect, `event: changed` + `data: {"what":"<tag>","at":"…"}` per mutation, `: ping` comment every 25 s | `401`/`403` (the S1 gate runs first); `405` non-GET; `503` client table full (32 streams) |
| POST | `/api/start` | `{id}` | `200 {ok:true, message, pid?, open?, logPath?}` | `400` missing id / unknown tool / no run cmd / path missing. "already listening" is `200 ok:true` |
| POST | `/api/stop` | `{id}` | `200 {ok:true, message}` | `400` missing id / not tracked / taskkill failed / pid recycled (record cleared, process untouched) |
| POST | `/api/start-all` | — (empty `{}` fine) | `200 {ok:true, results:[{id, ok, message}]}` — one entry per tool with a run cmd | — |
| POST | `/api/stop-all` | — | `200 {ok:true, results:[{id, ok, message}]}` — everything tracked in `runtime.json` | — |
| POST | `/api/idea` | `{title, complexity?, mvp?, eta?}` | `201 {ok:true, idea}` (new idea, `status:"new"`) | `400` missing/blank title |
| POST | `/api/idea-status` | `{id, status}` | `200 {ok:true, idea}` | `400` missing id/status, or status not in `new\|noted\|building\|built\|dropped`; `404` no such idea |
| POST | `/api/idea-build` | `{id, dryRun?, verify?}` | `200 {ok:true, started:true}` (+`dryRun:true`) — build runs in background | `400` missing id, already built, builder unregistered; `404` no such idea; `409` build in flight |
| POST | `/api/do` | `{wish, dryRun?}` | `200` doWish result (below) — can take ~10 s (LLM routing) | `400` missing/blank wish; `409` another `/api/do` already running (single-flight) |
| POST | `/api/remember` | `{text}` | `200 {ok:true, mirrored}` (logged as `by:"dashboard"`, `actor:"dashboard"`) | `400` missing/blank text |
| POST | `/api/logic-wish` | `{wish}` | `200` progression contract (below) — can take a while (LLM passes) | `400` missing/blank wish; `409` another `/api/logic-wish` already running (single-flight) |
| GET | `/api/backends` | — | `200 {ok:true, backends:[…]}` — registry listing, remote keys redacted | `401`/`403` |
| POST | `/api/backends-approve` / `-disable` / `-remove` | `{id}` | `200 {ok:true, backend}` (redacted) | `400` missing id; `404` no such backend |
| POST | `/api/backends-scan` | `{approve?}` | `200 {ok:true, scanned, found, results:[…]}` — LAN sweep for OpenAI-compatible servers (private space only; `approve:true` auto-admits new private hits) | `409` a scan is already running (single-flight) |

**`GET /api/events` — the SSE push channel.** The one non-JSON route, and the
one `/api/*` path not in the `API` Map (`serve.mjs:213`): it passes the same S1
gate, then hands the socket to `addClient` (`serve.mjs:442`) and answers a raw
`text/event-stream` — `hello` on connect, a `: ping` comment every 25 s, and one
`changed` frame per mutation. The tags are the mutating routes' names (`start`,
`stop`, `start-all`, `stop-all`, `idea`, `idea-status`, `idea-build`, `remember`,
`backends-approve`/`-disable`/`-remove`, `backends-scan`, `logic-wish`), declared
as a `push` field on their `API` entries and broadcast **after** that route's own
response has been handed off (`serve.mjs:450`), so a page reacting to a push can
never fetch state ahead of its own POST; a background build pushes `idea-build`
again when it reaches its terminal phase. Client table, frames and the ping live
in `sse.mjs`. The dashboard reads the stream with `fetch` + a body reader
(EventSource cannot send `x-belt-token`), refreshes on every `changed`, and slows
its poll from 5 s to 30 s **only while the stream is connected** — SSE is an
optimization, never a dependency: with the stream dead (or the browser too old to
stream) the page is exactly as live as it was before, and reconnects with 1 s→30 s
backoff.

**`POST /connect/backend` — the halogen connection point (pre-gate).** This is
the one API route NOT under the S1 gate (`serve.mjs:362`): remote LLM servers
arrive with their own Host header and can't hold the per-startup dashboard
token. Its own auth: the shared registration key in `x-belt-register`
(timing-safe compare against `store/backend-reg.key`, printed by
`belt backends key`) + `Content-Type: application/json` (a foreign page's
form-POST can't set that without a CORS preflight this server never answers) +
Origin rejection when present. Body `{name, baseUrl, key?}` → `201` with the
redacted backend in state `pending` (operator approves via
`belt backends approve` or `/api/backends-approve`); `401` bad key, `400`
validation/probe failure, `405` non-POST. The registration itself probes
`GET <base>/v1/models` read-only — unreachable or non-OpenAI-shaped servers
never enter the registry. Since the server binds 127.0.0.1, remote reachability
is the operator's explicit choice (e.g. a Cloudflare Tunnel to :4810).

Input coercion runs through the shared guards in `lib/validate.mjs` — the
**same** functions the MCP server and the CLI use (they used to be hand-rolled
per front-end and drifted; one implementation now, imported through the
`lib.mjs` façade):

- `/api/idea` coerces types: `complexity` must be exactly `low`/`med`/`high`
  (`isIdeaComplexity` — non-strings never match; anything else is dropped,
  not stored); `mvp`/`eta` go through `asText`: strings are kept (capped at
  4000 chars), numbers/booleans are stringified, objects/arrays are dropped
  outright — a JSON body can't persist `"[object Object]"` into `ideas.json`
  anymore. Required strings (`id`, `title`, `wish`, `text`, `status`) use
  `nonEmptyStr` (trimmed, non-blank).
- `/api/idea-build` and `/api/do` accept `dryRun` as `true` **or** the string
  `"true"` (`asBool`); `verify` defaults **true** (compile-verify) and only
  `false`/`"false"` turn it off (`notFalse`). String forms can't silently
  invert the flag.
- `/api/idea-build` pre-checks that `drive-app-builder` is registered with a
  port before answering `started:true` — but only for real builder builds:
  `dryRun` and ideas with `linkedActions` must not 400 over a missing builder.
- In-flight guard: a fresh live build marker (`build.phase` in
  `generating|verifying|executing`, `startedAt` within **45 min**) returns
  `409 {ok:false, message:"build already in flight (<phase>) — watch: belt idea show <id>"}`.
  A stale `building` status (crashed build) is retryable — only `built` is final.
- `/api/do` is **single-flight**: while a wish is routing (each one can spawn
  ~10 s of LLM calls), concurrent POSTs get `409 {ok:false, message:"a /api/do
  is already running — one wish at a time"}`. The guard is process-local to
  serve.mjs — CLI and MCP bypass it (documented residual); it clears in a
  `finally`, so a throwing `doWish` can't wedge it.
- `/api/logic-wish` has its **own** single-flight guard (`logicWishInflight`,
  serve.mjs:129, 296, 306): a `/api/do` and a progression are different work and
  must not block each other, but two progressions at once would interleave
  writes to one step graph. Same process-local caveat, same `finally`-clear.

### `GET /api/state` shape

```json
{
  "generatedAt": "2026-12-12T14:55:02.118Z",
  "backends": [
    { "id": "lmstudio", "label": "LM Studio", "url": "http://127.0.0.1:1234/v1/models", "up": true, "detail": "HTTP 200" },
    { "id": "ollama",   "label": "Ollama",   "url": "http://127.0.0.1:11434/api/tags",  "up": false, "detail": "ECONNREFUSED" }
  ],
  "tools": [
    { "id": "round-robin", "name": "Round Robin", "kind": "service",
      "status": "running", "port": 8766, "summary": "two-LLM dialogue (APL)",
      "running": true, "detail": "healthy", "canRun": true }
  ],
  "doctor": [ { "id": "aether-shunt", "ok": false, "issues": ["node_modules missing — run npm install there"] } ],
  "ideas": [ /* full idea objects, slimmed — see below */ ],
  "memory": [ /* last 15 memory.jsonl entries, oldest first */ ],
  "outputs": [ "health-probe.json", "idea-mxhjmlbz", "report-2026-12-10.md" ]
}
```

Notes:

- Concurrent `/api/state` requests share **one** in-flight probe pass
  (deduped `buildState()`), so the page's 5 s refresh never piles up probes.
- `tools[].running`/`detail` come from live port/health probes; `canRun` is
  whether the manifest has a run command (`run.argv`, or `run.cmd`).
- `doctor` issues matching `/already in use/` are suppressed **only** when the
  belt owns the port (live tracked pid in `runtime.json`); a foreign squatter
  keeps the conflict visible.
- Ideas are slimmed before they go on the wire: `build.response`,
  `build.savedTo` and `build.verification.folder` are stripped (multi-MB
  payloads and absolute local paths stay off the wire; the page only reads
  `build.phase` / `startedAt` / `verification.phase`).

### `POST /api/do` result shapes

`doWish(wish, {useLlm:true, autoBuild:false, dryRun})` — three terminal shapes:

```jsonc
// wish routed to drive-app-builder → an idea was created (not built yet)
{ "ok": true, "action": "idea-build", "ideaId": "idea-mxk1a2b3",
  "routed": { "tool": "drive-app-builder", "method": "llm", "model": "…", "why": "…", "ranked": [ … ] },
  "hint": "belt idea build <id> --async (build + compile-verify)",
  "message": "idea idea-mxk1a2b3 created — dispatch with: belt idea build idea-mxk1a2b3 --async" }

// routed to any other tool → harness acts via belt call
{ "ok": true, "action": "manual",
  "routed": { "tool": "prompt-enhancer", "method": "lexical-fallback", "llmNote": "…", "ranked": [ … ] },
  "hint": "belt call prompt-enhancer <METHOD> <path> --start — see: belt info prompt-enhancer" }

// nothing fits / dry-run
{ "ok": true, "action": "none", "routed": { "tool": null, "method": "llm-none", "ranked": [] },
  "message": "no belt tool fits this wish" }
```

`dryRun:true` routes only (no idea created) and adds `"dryRun": true`.
`routed.method` is one of `llm`, `llm-none`, `lexical`, `lexical-fallback`.

### `GET /logic` — the neon-bar page

The first face of the Logic layer: a second page (`buildLogicPage`,
ui/logic-page.mjs:10) served by the same dispatch and the same header set as `/`
(`HTML_HEADERS`, serve.mjs:378) — `text/html`, `Cache-Control: no-store`,
`X-Frame-Options: DENY`, and the nonce CSP. Like `/` it is **not** token-gated
(a browser navigates to it; the token gate covers `/api/*` only), but the Host
and Origin gates still run first (foreign `Host` → `403`), and its inline
`<script nonce="…">` carries the same per-startup nonce and embeds the same
token for its own fetches. Zero dependencies: inline CSS/JS, one neon accent on
a dark background, monospace, no external assets.

The flow (operator mock `store/outputs/final-ui.png`):

1. Wish in the search bar → the screen turns black.
2. A neon bar appears at the bottom and glides to the top-left.
3. While the wish is being researched the bar grows **requirement segments**.
4. When the answer lands, the step-by-step guide renders as a **checklist** and
   the bar stays top-left as the guide's rail — one segment per step, lit when
   the step is done or is the one you may tick now, dim when locked or
   invalidated.

Client rules (enforced in the page — the server never sees a tick):

- **Steps are not skippable.** Only the first step that is neither `done` nor
  invalidated gets a checkbox; every later `pending` step renders without one,
  with a `locked — finish step N first` note. Ticking is forward-only (a done
  step's checkbox comes back disabled) and **client-side only** — the frozen
  contract exposes no step-status route yet.
- `status: null` means *invalidated by replan*: struck-through, that note, no
  checkbox. `kind` renders as a `human`/`machine` badge, and `transcript[].stage`
  values render as a small stage trail in the meta line.
- **Mock path.** With no progression on record — or a reply carrying no steps —
  the page renders a built-in mock that mirrors the stub contract field for
  field, badged `mock`, so the guide is never blank.

### `POST /api/logic-wish` — wish → step-guide

Body `{wish}` (required string via `nonEmptyStr`, `400` on missing/blank),
answered by `runWishProgression(wish, {useLlm:true})` (`runWishProgression`,
serve.mjs:302) imported through the `lib.mjs` façade. The result is passed
through **verbatim** — this is the FROZEN Logic contract
(`lib/logic/progression.mjs`), so the page and any other consumer code against
the same shape:

```jsonc
{ "ok": true, "wishId": "stub-1", "method": "stub",
  "steps":     [ { "id": "s1", "title": "stub step", "kind": "human", "status": "pending" } ],
  "transcript": [ { "stage": "envision", "prompt": "…", "response": "…", "at": "…" } ] }
```

- `kind` ∈ `human` | `machine`; `status` ∈ `pending` | `done` | `null`
  (`null` = invalidated by replan); `message` is optional and carries failure
  detail. `test/logic-ui.test.mjs` pins this shape as it crosses HTTP — a real
  progression loop that changes it fails there, not in the UI.
- The HTTP status is **200 even when `ok:false`** — the request succeeded and the
  progression's own verdict rides in the body (same convention as `/api/do`).
- Until the real loop lands, the stub answers with the canned one-step plan
  above (`method:"stub"`) — which is exactly the page's mock path.
- **Single-flight**: a concurrent POST gets
  `409 {ok:false, message:"a /api/logic-wish is already running — one wish at a time"}`.
- `transcript` is not trimmed on the way out (unlike `/api/state`, which strips
  multi-MB build payloads) — a real progression's prompts go on the wire as-is.

### curl examples

In PowerShell `curl` is an alias for `Invoke-WebRequest` — call **`curl.exe`**
explicitly. The `'{\"key\":\"value\"}'` quoting below is the PowerShell-safe
form (in cmd.exe use `"{\"key\":\"value\"}"` instead). Every call — GET
included — **must** send `x-belt-token` matching `store\dashboard.token`
(401 otherwise), and every POST **must** send `Content-Type: application/json`
or it is rejected with 415. Load the token once per shell:

```powershell
$tok = (Get-Content store\dashboard.token).Trim()

# state (the only GET API route)
curl.exe http://127.0.0.1:4810/api/state -H "x-belt-token: $tok"

# start / stop one tool
curl.exe -X POST http://127.0.0.1:4810/api/start -H "Content-Type: application/json" -H "x-belt-token: $tok" -d '{\"id\":\"round-robin\"}'
curl.exe -X POST http://127.0.0.1:4810/api/stop  -H "Content-Type: application/json" -H "x-belt-token: $tok" -d '{\"id\":\"round-robin\"}'

# everything at once (empty body is fine — headers still required)
curl.exe -X POST http://127.0.0.1:4810/api/start-all -H "Content-Type: application/json" -H "x-belt-token: $tok"
curl.exe -X POST http://127.0.0.1:4810/api/stop-all  -H "Content-Type: application/json" -H "x-belt-token: $tok"

# ideas
curl.exe -X POST http://127.0.0.1:4810/api/idea -H "Content-Type: application/json" -H "x-belt-token: $tok" -d '{\"title\":\"do the thing\",\"complexity\":\"low\",\"eta\":\"30m\"}'
curl.exe -X POST http://127.0.0.1:4810/api/idea-status -H "Content-Type: application/json" -H "x-belt-token: $tok" -d '{\"id\":\"idea-mxh17fbp\",\"status\":\"built\"}'
curl.exe -X POST http://127.0.0.1:4810/api/idea-build  -H "Content-Type: application/json" -H "x-belt-token: $tok" -d '{\"id\":\"idea-mxh17fbp\"}'
curl.exe -X POST http://127.0.0.1:4810/api/idea-build  -H "Content-Type: application/json" -H "x-belt-token: $tok" -d '{\"id\":\"idea-mxh17fbp\",\"dryRun\":true}'

# wish box and memory
curl.exe -X POST http://127.0.0.1:4810/api/do       -H "Content-Type: application/json" -H "x-belt-token: $tok" -d '{\"wish\":\"a tiny coin-flip web app\"}'
curl.exe -X POST http://127.0.0.1:4810/api/remember -H "Content-Type: application/json" -H "x-belt-token: $tok" -d '{\"text\":\"dashboard smoke test\"}'

# Logic layer: the page (no token — it embeds its own) and the wish it posts
curl.exe http://127.0.0.1:4810/logic
curl.exe -X POST http://127.0.0.1:4810/api/logic-wish -H "Content-Type: application/json" -H "x-belt-token: $tok" -d '{\"wish\":\"run 4 miles, no stopping\"}'
```

PowerShell-native alternative (no quoting gymnastics):

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4810/api/start `
  -ContentType "application/json" -Headers @{ "x-belt-token" = $tok } -Body '{"id":"round-robin"}'
```

`/api/idea-build` is fire-and-forget: it returns `started:true` immediately and
the build (builder auto-start → generate → export → compile-verify, minutes)
runs in the background; progress surfaces on the next `/api/state` refresh via
`idea.build.phase`. Build errors go to the server console, never the response.

---

## Part 2 — Data stores (`store/`)

All paths resolve through `lib.mjs` and honor the test seams: `L4E_STORE_DIR`
redirects the whole store dir, `L4E_TOOLS_DIR` the registry, `L4E_P0_MEMORY`
the P0 mirror, `L4E_BACKUP_DIR` the backup root (see
[cli-reference.md](cli-reference.md) §env seams). JSON stores are written
atomically: tmp file + rename, with a brief retry for Windows `EPERM/EBUSY`
when another process holds the file open.

| File | Written by | Purpose |
|---|---|---|
| `store/ideas.json` | CLI, dashboard, MCP (all via `lib.mjs`, under lock) | creative-idea pipeline |
| `store/memory.jsonl` | `remember()` — CLI, dashboard, MCP, build outcomes | shared memory log (append-only, audit-chained) |
| `store/runtime.json` | `startTool`/`stopTool`/`pruneRuntime` | pid records of belt-started tools |
| `store/dashboard.token` | `serve.mjs` at boot | per-startup CSPRNG API token for the S1 gate (gitignored; see Part 1) |
| `store/outputs/` | `belt output save`, builder builds (`idea-<id>/`) | saved artifacts |
| `store/logs/` | belt-started tools, detached builds | captured stdout/stderr |
| `backups/belt-<stamp>/` | `belt backup` (`backupHub()` in lib.mjs) | snapshots |

### `store/ideas.json`

Top level: `{ "ideas": [ … ] }`. One array, every idea an object. Real sample
(the large `build.response` elided; see the failed-build variant below):

```json
{
  "ideas": [
    {
      "id": "idea-mxh0bh2s",
      "title": "Wire belt MCP into Aether bridge",
      "notes": "",
      "complexity": "low",
      "mvp": "add entry to mcp-servers.json",
      "eta": "10m",
      "linkedActions": [
        { "tool": "aether-bridge", "action": "mount", "linkedAt": "2026-12-10T04:05:17.896Z" }
      ],
      "status": "built",
      "createdAt": "2026-12-10T03:38:07.540Z",
      "updatedAt": "2026-12-10T04:05:17.834Z"
    }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `id` | string | `idea-` + `Date.now()` in base36 (8 chars, e.g. `idea-mxh0bh2s`). Same-millisecond collisions get a `-2`, `-3`… suffix — ids are unique but **not** always the bare 8-char shape |
| `title` | string | required |
| `notes` | string | `""` when unset |
| `complexity` | `"low"`\|`"med"`\|`"high"`\|`null` | the HTTP `/api/idea` route whitelists the three values; `ideaNext()` ranks `low < med/medium < high`, unknown/null last |
| `mvp` | string\|`null` | minimum-viable-scope line |
| `eta` | string\|`null` | free-form effort ("30m", "1 day") |
| `linkedActions` | array | `{tool, action, linkedAt}` entries (`belt idea link`). `action` starting with `/` = REST path POSTed with `{prompt}` at build time; anything else is manual guidance for the harness |
| `status` | enum | `new` \| `noted` \| `building` \| `built` \| `dropped`. Only `built` is final for rebuilds; `building` with no live marker means "retry me" |
| `createdAt` / `updatedAt` | ISO 8601 UTC | `updatedAt` absent until first mutation |
| `build` | object, optional | present once a build ran — variants below |

The `build` sub-object has three shapes, written by `buildIdea()`:

```jsonc
// live marker (drive-app-builder path): phase generating → verifying
{ "startedAt": "…", "builder": "drive-app-builder", "phase": "generating" }

// terminal (builder path) — phase: "verified" | "verify-failed" | "generated" | "failed"
{ "startedAt": "…", "builder": "drive-app-builder", "phase": "failed",
  "error": "builder returned 422: {\"error\":\"Sovereign validation gate failed…\"}",
  "failedAt": "2026-12-11T05:32:56.340Z" }
// on success also: builderStatus, appName, savedTo ("store\\outputs\\idea-<id>"),
// verification {jobId, phase, status, ok, folder, error?, logTail?},
// response = builder reply slimmed to files:[{path, bytes}] (contents live in outputs/)

// linkedActions path: live marker {startedAt, via:"linkedActions", phase:"executing"}
// (startedAt is re-stamped between actions as a heartbeat);
// terminal: {startedAt, via:"linkedActions", results:[{tool, action, ok, executed?, status?, response?}]}
```

The live-marker phases `generating|verifying|executing` with `startedAt` inside
45 min are what the dashboard and `/api/idea-build` treat as "in flight"
(409). A crashed build leaves the marker behind; `belt idea status <id> new`
(or `noted`) clears `build.phase`.

**Lock semantics — `ideas.json.lock/`.** Dashboard + CLI + MCP all
read-modify-write this file, and a stale-snapshot write silently clobbers
concurrent adds (verify-retry can't fix it — the clobberer's own write contains
its own id). So every mutation runs inside `withIdeasLock()` (the same
mechanism guards `runtime.json` via `withRuntimeLock()` — see that section):

- The lock is a **directory** `store/ideas.json.lock/` (`mkdir` is atomic
  across processes). It is transient — you only see it mid-write.
- Inside it, a `token` file holds an ownership token
  `<pid>-<random>` (round-10). A holder whose lock is older than the stale
  window — **10 s** (`LOCK_STALE_MS`, test seam `L4E_LOCK_STALE_MS`) — is
  considered crashed: the would-be stealer `rm -rf`s the lock and re-`mkdir`s
  **immediately** (mkdir is atomic, so two stealers can't both acquire — the
  loser gets `EEXIST` and keeps waiting), replacing the token. Each holder's
  cleanup only deletes the lock if the token still matches its own — a
  timed-out waiter can never delete a live holder's lock — and a post-`fn()`
  token re-check warns loudly (`warn: lock … was stolen while held`) when the
  lock was replaced mid-write, because that write may be a lost update.
- Waiters spin every 25 ms for the full stale window (400 attempts at the
  default 10 s) — the waiter budget equals the window **by construction**, so
  a waiter never gives up while a crashed holder's lock still blocks
  everyone else. After that they proceed **unlocked** (degraded) rather than
  wedge forever.

**Corruption handling**: a present-but-unparseable or mis-shaped
(`{}`, `[]`, non-object entries) `ideas.json` is quarantined to
`ideas.json.corrupt-<iso-stamp>` and the store restarts empty — loudly, on
stderr. Never silently overwritten.

### `store/memory.jsonl`

Append-only JSON Lines — one `remember()` entry per line, newest at the end.
Real lines (long ones truncated; the first two are pre-chain legacy lines,
legal only as a file prefix — see the audit chain below):

```json
{"at":"2026-12-10T03:38:07.661Z","by":"belt","text":"Belt boot: 8 tools registered, LM Studio up, Ollama down."}
{"at":"2026-12-12T20:20:28.118Z","by":"belt","text":"iteration-10 hardening landed (e0d7bff): ideas-lock ownership token…","tool":"belt","kind":"hardening"}
{"at":"2026-12-14T23:01:37.782Z","by":"belt","actor":"auto","text":"do: \"build me a habit tracker web app\" → drive-app-builder (lexical, dry-run)","kind":"do-dispatch","prev":"1919cfea8f3f9a4902b5c10c63acd14ff341b9186e6af478ebc76943650148b6"}
```

| Field | Always? | Notes |
|---|---|---|
| `at` | yes | ISO 8601 UTC |
| `by` | yes | writer: `belt` (CLI/lib default), `dashboard` (POST /api/remember), `mcp` |
| `actor` | yes (since Phase 3) | who triggered it: `cli` (`belt remember`), `mcp`, `dashboard`, `auto` (belt-internal events: `tool-start`, `kill`, `build-dispatch`, `build-outcome`, `do-dispatch`); defaults to `by` when the caller doesn't set it |
| `text` | yes | the note (single line — CLI strips newlines; capped at 8000 chars so one pathological line can't bloat the audit log) |
| `tool` | optional | tool the note is about (only written when non-null) |
| `kind` | optional | free-form label; seen in the wild: `learning`, `gotcha`, `decision`, `build-outcome`, `iteration`, `iteration-summary`, `hardening`, `tool-start`, `kill`, `build-dispatch`, `do-dispatch` |
| `prev` | chained entries | SHA-256 of the **previous raw line** — audit chain. Absent only on legacy lines written before the chain landed |

**Audit chain (Phase 3)**: every append runs under a small memory lock
(`memory.jsonl.lock/`, same mkdir mechanism as the other stores) and records
`prev` = SHA-256 of the previous raw line, so interleaved appends from
CLI/MCP/dashboard/builds can't fork the chain and an edit, delete or insert
anywhere breaks the next `prev` link. Genesis rule: the unchained legacy
lines are legal **only** as a file prefix — the chain verifies from the first
anchored line onward. `belt doctor` runs `verifyMemoryChain()` as a
first-class subject and reports `BROKEN at line N` when the chain is
tampered with. Security events (`tool-start`, `kill`, `build-dispatch`,
`do-dispatch`) are appended with `mirror:false` — they skip the P0 mirror so
a sleeping E: drive can never stall them; the hub-local chain is the audit
trail of record.

Reads go through `memoryTail(n, {tool})`: unparseable lines degrade to
`{text: "<raw line>"}` instead of throwing; `--tool` filters **before**
slicing so old matches survive. The dashboard shows the last 15.

**P0 mirror**: after appending locally, `remember()` also appends to
`E:\P0\memory.json` (`L4E_P0_MEMORY` overrides) — but only if that file exists
and contains an `activityLog` array, and only for calls that didn't pass
`mirror:false` (the security events above). The mirror entry shape is
`{timestamp, project:"live4ever-belt", action:"remember", text}` and the file's
`updated` field is re-stamped; a concurrent rewrite of the hub file between
read and write is detected (length check) and the append re-targets the fresh
copy. **E:-absent degradation**: the whole mirror is wrapped in try/catch — no
E: drive (or no hub file) simply means `mirrored:false` in the response and the
local `memory.jsonl` is the record. Nothing fails.

### `store/runtime.json`

pid records of belt-started tools. Currently empty on this machine:

```json
{ "running": {} }
```

Populated shape (one key per running tool):

```json
{
  "running": {
    "drive-app-builder": {
      "pid": 18204,
      "startedAt": "2026-12-11T22:19:04.512Z",
      "cmd": "cmd.exe /c npx.cmd tsx server.ts",
      "argv": ["cmd.exe", "/c", "npx.cmd", "tsx", "server.ts"],
      "cwd": "C:\\Dev\\Claude\\Projects\\remix_-drive-app-builder-3 (1)",
      "logPath": "…\\store\\logs\\drive-app-builder.log"
    }
  }
}
```

| Field | Notes |
|---|---|
| key | tool id |
| `pid` | spawned process id (detached, argv spawn with `shell:false`) |
| `startedAt` | ISO stamp |
| `cmd` / `argv` | recorded launch command — argv-era records carry the manifest `argv` array **and** `cmd` as the joined human-readable legacy field; legacy records carry only `cmd`. The identity probe compares the needles (every argv element, or the `cmd` string) against the live process command line (Windows CIM probe) so a recycled pid is never killed |
| `cwd` | resolved working dir |
| `logPath` | captured stdout/stderr file |

- **Kill path fails closed**: `stopTool` probes the pid's identity three ways
  (`match` / `mismatch` / `unprobeable`). A CIM probe that can't answer is
  **not** a blind taskkill — the stop is refused until the operator vouches
  for the pid (`belt stop --force`, MCP `belt_stop` with `force:true`). A
  `mismatch` (pid recycled) clears the record and never kills. The start /
  `ensureUp` paths keep the fail-open behavior (`pidMatchesRecord`), so a CIM
  hiccup never wedges a launch.
- **Auto-prune**: `pruneRuntime()` runs on every `statusAll()` (so every
  `belt status`, `belt watch`, and dashboard refresh) and drops records whose
  pid is dead — the store self-heals after crashes/reboots. Reused-pid records
  are handled by the identity guard in start/stop, not by prune.
- **Corruption**: an unreadable/mis-shaped `runtime.json` is quarantined to
  `runtime.json.corrupt-<iso-stamp>` before the fresh `{running:{}}` fallback
  (so the loss is recoverable — the next start would otherwise rewrite it from
  the empty base and orphan every tracked pid).
- **Lock**: every read-modify-write cycle runs under `withRuntimeLock()`
  (`runtime.json.lock/`, same mkdir-lock mechanism as ideas) — `startTool`,
  `dropRuntimeRecord`, and `pruneRuntime` each hold it across their
  read→save. The verify-reapply guards remain as defense-in-depth.

### `store/backends.json` + `store/backend-reg.key`

Both **gitignored**. `backends.json` is the external-LLM registry
(`{backends:[{id, name, baseUrl, key?, models[], state, addedAt, approvedAt?,
lastProbe, source?}]}` with `state` ∈ `pending|approved|disabled` and
`source:"scan"` on LAN-discovered entries); a registered server's
bearer token sits in `key`, which is why the file never enters git and why every
listing that leaves the process runs it through `redactBackend`. Writes go
through the store lock (`backends.json.lock/`, same pattern as ideas).
`backend-reg.key` is the 48-hex CSPRNG registration secret — hand it to whoever
runs a halogen server; rotate by deleting the file (a new one generates on next
use, silently invalidating old holders). Approved backends join the `llmChat`
ladder between LM Studio and Ollama.

### `store/outputs/`

Plain artifact directory — `listOutputs()` is just `readdirSync` (names only,
files and dirs mixed, unsorted). Current contents:

```
builder-model-pin-report.md   hardening-2026-12-11.md   health-probe.json
idea-mxhjmlbz/                ideas-export.json         report-2026-12-10.md
server-ts-split-plan.md
```

- `idea-<id>/` subdirectories are generated apps saved by `buildIdea`
  (builder `resp.files` written under `store/outputs/<idea-id>/`, with a path
  traversal guard and a filesystem-safe-id check).
- `belt output save <name> [file]` (`saveOutput`) refuses names that escape
  the dir and Windows reserved device names (`con`, `nul`, `com1`… with or
  without extension, trailing dots/spaces stripped).

### `store/logs/`

Captured stdout/stderr, append-mode, **never rotated** (`tailLog` reads only
the tail bytes for that reason):

| Name pattern | Written by |
|---|---|
| `<tool-id>.log` | every `belt start <id>` / dashboard start (id passed through `path.basename` — `../..` can't escape the dir) |
| `build-<idea-id>.log` | detached `belt idea build --async` runs |
| `__selftest__-spawn.log` | belt's own test suite |

Real listing: `__selftest__-spawn.log`, `build-idea-mxijdagz.log`,
`drive-app-builder.log`, `memory-hub.log`.

### `belt backup` (`backupHub()` in lib.mjs)

`belt backup` snapshots to `backups/belt-<ISO-stamp>/` (`L4E_BACKUP_DIR`
redirects the root). Included, when present: `tools/`, `docs/`, `scripts/`,
`mcp/`, `test/`, `lib/` (the split core — omitting it would back up only the
`lib.mjs` re-export stub), `belt.mjs`, `lib.mjs`, `serve.mjs`, `CLAUDE.md`,
`README.md` — plus **`store/` data files only** (`ideas.json`, `memory.jsonl`,
`runtime.json`; `logs/` noise, `outputs/` bulk and `dashboard.token` are
skipped). With the `L4E_*_DIR` seam active it captures the redirected dirs,
not the defaults.
Output: `backed up to <dest>\n  included: <items>`.

Prune nudge: when the backup root holds **more than 10** `belt-*` snapshots,
each backup prints `note: <root> holds N snapshots — oldest is <first>; prune
if you don't need them` (stderr). It never auto-deletes operator data.

---

## Part 3 — Helper scripts (`scripts/`)

All three are zero-dep Node ESM, run from the hub root.

### `scripts/belt-add.mjs` — manifest drafter (behind `belt add`)

```
node scripts/belt-add.mjs <path> [--id slug] [--port N] [--write]
```

**Read-only against the scanned project** — it never writes inside the target
dir; the only write is `tools/<id>.tool.json`, and only with `--write` (which
also refuses to overwrite an existing file). Without `--write` it prints a
header comment separating **INFERRED** (evidence-backed: `run.port` from
weighted port mining — config/launcher weight 3 vs docs weight 1, infra ports
1234/11434/4820 ignored outside configs) from **GUESSED / UNCERTAIN** items to
verify, then the draft manifest JSON to stdout.

- Infers `kind` (`web-app`|`service`|`suite`|`reference`), `run.argv`
  (drafts are born argv-native: `npm run dev`/`npm start`/`python app.py`/
  first `.bat` wrapped in `cmd.exe /c`… — an inferred argv containing shell
  metacharacters is refused at generation), `health` URL,
  `requires` (node_modules/venv/missing env templates), `docs`, `capabilities`,
  `tags`, `status`.
- `--id` must be a lowercase slug; `--port` a decimal 1–65535.
- Exit 1 on: id colliding with a registered tool, the directory already
  registered (case-insensitive path compare), the output file existing, bad
  args. Warns (no fail) when the inferred port is already used by another tool.

### `scripts/services-toml.mjs` — belt → APL service-discovery sync

```
node scripts/services-toml.mjs            # dry run — print TOML to stdout (default)
node scripts/services-toml.mjs --check    # diff generated vs existing; exit 1 on drift
node scripts/services-toml.mjs --write    # back up, then write atomically
node scripts/services-toml.mjs --out PATH # override target (testing)
```

Full contract in [../SERVICES-TOML.md](../SERVICES-TOML.md); essentials: the
belt registry is the source of truth, regenerated `[services]` maps the three
APL peers (`prompt_enhancer`, `round_robin`, `development`) to
`http://127.0.0.1:<run.port>`; target is `%LOCALAPPDATA%\swarm\services.toml`
(the `%APPDATA%` in APL docs is stale), overridable via `--out` or
`SWARM_SERVICES_TOML`. `[models]` (with its doc-comment block) is preserved
verbatim on `--write`; the previous file is backed up to
`services.toml.bak-<timestamp>-<pid>`; hand-written lines `--write` would drop
are listed as warnings. Exit codes: 0 in sync / wrote, 1 drift, 2 usage error
(including "no APL-registered tools found").

### `scripts/p0-synthesize.mjs` — P0 Resolution Synthesis → memory hub

```
node scripts/p0-synthesize.mjs [project-dir]    # default: E:\P0\p1Oldcomp
```

**Requires the memory-hub HTTP API up first**: `belt start memory-hub` (:4820)
— the script probes `GET /health` and exits 1 with exactly that hint if it
isn't reachable. Path/port come from the `memory-hub` manifest (env overrides:
`P0_CANON`, `P0_API`). Steps: run the canonical agent
(`<CANON>/src/synthesis/agent.js`, 120 s cap) against the target's `src/`;
refuse to push a `synthesis-result.json` older than the run (stale-verdict
guard); resolve the hub project by matching its `memoryPath` prefix
(boundary-aware: `p1Oldcomp` won't match a `p1Oldcomp_v2` registration); then
`POST /memory/<project>/log` (always) and `POST /memory/<project>/issues`
per issue, deduped by message. Prints
`pushed to hub project "<name>": log=ok new-issues=N (dupes skipped: M)`;
non-2xx pushes exit 1. E:-absent note: the default target and the hub both
live on E: — without the drive, nothing here can run (the belt's own
`memory.jsonl` mirror degrades gracefully instead, see Part 2).
