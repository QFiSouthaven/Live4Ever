# MCP Integration — the `live4ever-belt` server

The belt exposes itself to AI harnesses through **`mcp/belt-mcp.mjs`**, a
zero-dependency Model Context Protocol server. One stdio process gives any
MCP-capable client (Claude Code, Aether Shunt's bridge, AnythingLLM, …) the full
belt: tool discovery/launch, REST proxying, wish routing, the LLM ladder, and
the shared idea / memory / output stores.

- **Server file:** `mcp/belt-mcp.mjs` (imports only `node:path`,
  `node:child_process`, `node:url` and `../lib.mjs` — no npm packages, no
  `package.json`, nothing to install; Node on `PATH` is the only requirement).
- **Server identity:** `live4ever-belt` v1.0.0, protocol version `2024-11-05`,
  capability set: `tools` only (no resources, no prompts).
- **Tool count:** 23 (the `TOOLS` array in `mcp/belt-mcp.mjs` is the single
  source of truth; README and CLAUDE.md both claim 23 and match it).
- The server resolves the hub root from its **own file location**, so an
  absolute-path config works no matter what cwd the client launches it from.

CLI equivalents for everything below live in [cli-reference.md](cli-reference.md);
the `lib.mjs` functions each tool wraps are covered in
[core-internals.md](core-internals.md); per-tool manifests in
[tool-reference.md](tool-reference.md).

---

## Protocol & transport

Newline-delimited JSON-RPC 2.0 over **stdio** (one JSON object per line in, one
per line out). Handled methods:

| Method | Behavior |
|---|---|
| `initialize` | replies `protocolVersion: "2024-11-05"`, `capabilities: { tools: {} }`, `serverInfo: { name: "live4ever-belt", version: "1.0.0" }` |
| `notifications/initialized`, `notifications/cancelled` | accepted silently; rejected with `-32600` if a client wrongly sends them *with* an id |
| `ping` | replies `{}` |
| `tools/list` | replies the full `TOOLS` array (names, descriptions, input schemas) |
| `tools/call` | dispatches `params.name` against the handler table; unknown name → JSON-RPC error `-32602` |

Behavioral details worth knowing when integrating:

- **Tool errors are not JSON-RPC errors.** A failing tool (bad id, missing arg,
  tool down) comes back as a normal result with
  `content: [{ type: "text", text: "error: …" }]` and `isError: true`. JSON-RPC
  error codes are reserved for protocol problems: `-32700` parse error,
  `-32600` invalid request (including `id: null` on a request), `-32601`
  unknown method, `-32602` unknown tool, `-32603` internal.
- **JSON-RPC batch arrays are supported** — each element is answered
  individually.
- **Results are JSON text.** Every successful tool result is
  `JSON.stringify(result, null, 2)` inside a single text content block.
- **Input normalization:** the server does not trust harness JSON. Required
  string args are trimmed and non-blank-checked (`"  "` is rejected as missing).
  The coercion guards themselves live in `lib/validate.mjs` (`asBool`,
  `notFalse`, the idea status/complexity enums, `asText`) — the **same**
  functions `serve.mjs` and the CLI use, so all three front-ends coerce
  identically (they used to be hand-rolled per surface and drifted). Boolean
  flags accept `true`/`"true"`, and default-true flags (`verify`, `useLlm`)
  are disabled only by `false`/`"false"`.
- **Lifecycle:** the process exits cleanly when stdin closes and all in-flight
  requests have drained, and on stdout EPIPE (client vanished). Requests run
  concurrently — a long `idea_build` does not block other calls.

---

## Tool catalog (24 tools)

Required params in **bold**; everything else is optional. Behaviors verified
against the `TOOLS` array and the `lib.mjs` functions each handler calls.

### Discovery & lifecycle

| Tool | Params | Behavior |
|---|---|---|
| `belt_list` | — | Every registered tool with live running status. |
| `belt_info` | **`id`** | Full manifest for one tool: paths, capabilities, run command, ports, docs. Returns `{ error }` for an unknown id. |
| `belt_start` | **`id`** | Launch a tool detached; returns pid and any URL to open. |
| `belt_stop` | **`id`**, `force` (bool) | Stop a tool (verifies the kill landed; never kills a recycled pid). The kill path **fails closed**: when the CIM probe can't verify the pid's command line, the stop is refused — `force: true` vouches for the pid and overrides. |
| `belt_status` | — | Health-check both LLM backends (LM Studio :1234, Ollama :11434) and every tool (health URL or port probe). Also prunes dead runtime records. |
| `belt_doctor` | — | Static per-tool checks: paths exist, deps installed, ports free. |
| `belt_logs` | **`id`**, `n` (default 40) | Tail the captured stdout/stderr log of a belt-started tool. |
| `belt_add` | **`path`**, `id`, `port`, `write` | Draft a tool manifest by scanning a project dir. **Dry-run by default** — returns draft + evidence, writes nothing; `write: true` creates `tools/<id>.tool.json`, refusing collisions and never overwriting. |

### REST proxy & autonomy

| Tool | Params | Behavior |
|---|---|---|
| `belt_call` | **`id`**, **`method`**, **`path`**, `body` (object), `autoStart` (bool) | Call any tool's REST API by id — the registry resolves the port; traffic only ever goes to `127.0.0.1`. `path` must be a path (`/api/health`), not a full URL. `body` must be a JSON object — the CLI's `"@file"` body form is deliberately rejected here (and on the CLI, `restCall` now confines `@file` to files inside the hub unless `--allow-any-file` waives it). `autoStart: true` launches the tool and waits up to 90 s for its port before sending. |
| `belt_ensure_up` | **`id`**, `timeoutMs` (default 60 000, clamped to ≤ 600 000) | Start the tool if down and poll until its port/health answers. A live-but-recycled pid doesn't count as "up". The autonomy primitive — see below. |

### Wish routing (the diagram's "tool selection")

| Tool | Params | Behavior |
|---|---|---|
| `belt_route` | **`wish`**, `useLlm` (default true) | Route a free-form wish to the best tool. LLM-assisted pick validated against the catalog; deterministic lexical scoring is the fallback (and what `useLlm: false` forces). Returns `{ tool, why, method, ranked }` where `method` is `llm` / `lexical` / `lexical-fallback` / `llm-none`. Never throws. |
| `belt_do` | **`wish`**, `dryRun`, `autoBuild` | One-shot wish → route → act. A `drive-app-builder` pick creates an idea (`autoBuild: true` also runs build + compile-verify now — long); any other pick returns the tool + why + a ready `belt call` hint for the harness to execute. `dryRun` previews without acting. |

### Orchestrator pool

| Tool | Params | Behavior |
|---|---|---|
| `belt_orchestrate` | **`action`** (`plan`\|`run`\|`status`\|`collect`), `queue` (path to queue JSON), `runId`, `jobs`, `dryRun` | Queue-driven worker pool: spawn N headless `claude -p` workers from a queue file. `plan` validates + prints the resolved argv (spawns nothing); `run` validates the queue synchronously, then hands the pool to a **detached supervisor** and returns `{ runId }` promptly — workers keep running for minutes-to-hours; watch with `status`. `collect` gathers the verification inputs (per-task state, exit, report tail, `git diff --stat`). `dryRun: true` previews without spawning. Same surface as `belt orchestrate`. |

### LLM

| Tool | Params | Behavior |
|---|---|---|
| `belt_llm` | **`prompt`**, `model`, `system` | One-shot chat completion. Tries up to 3 loaded models on LM Studio (`:1234`, OpenAI-compatible), then falls back to Ollama (`:11434`); returns the text plus the backend and model that served it. A named `model` must actually be loaded — the ladder skips (rather than guess) otherwise. Overall ladder budget 90 s. **Never loads or pulls models** — model management is operator-only on this machine. |

### Idea pipeline

| Tool | Params | Behavior |
|---|---|---|
| `idea_add` | **`title`**, `notes`, `complexity` (`low`\|`med`\|`high`), `mvp`, `eta` | Capture an idea; `complexity` outside the enum is rejected. `mvp`/`eta`/`notes` go through `asText` (lib/validate): strings kept (4000-char cap), numbers/booleans stringified, **non-primitives dropped** — objects no longer persist as `"[object Object]"` into the stores. |
| `idea_list` | — | All captured ideas. |
| `idea_link` | **`id`**, **`tool`**, `action` (default `"use"`) | Attach an actionable step (tool + action) to an idea. An action starting with `/` is treated as a REST path at build time; anything else is a manual step the harness performs. |
| `idea_status` | **`id`**, **`status`** | Set status; must be one of `new`, `noted`, `building`, `built`, `dropped` (typos rejected — a bad status strands the idea in the dashboard). |
| `idea_next` | — | Next actionable idea: status `new`, lowest complexity first (unknown last), oldest first on ties, with its linked actions. |
| `idea_build` | **`id`**, `dryRun`, `verify` (default **true**) | Execute an idea. Linked-action ideas POST each REST action (tools auto-started, prompt included). Otherwise the default path hands the idea to `drive-app-builder` (started if needed, `POST /api/request`). **Verify default:** the generated app is exported and compile-verified (`npm install` + `npm run build` via the builder's verify job) and only marked `built` if verification passes; `verify: false` trusts the builder. Builds can run ~30 min; a concurrent in-flight build is refused. `dryRun` previews the prompt without calling anything. |

### Memory & outputs

| Tool | Params | Behavior |
|---|---|---|
| `remember` | **`text`**, `tool`, `kind` | Append to the shared memory log (`store/memory.jsonl`), tagged `by: "mcp"` and `actor: "mcp"` (entries also carry `prev` — the SHA-256 audit chain, see [dashboard-and-data.md](dashboard-and-data.md)); `tool`/`kind` (e.g. `learning`, `gotcha`, `decision`, `build-outcome`) make entries queryable. Mirrors to the P0 hub (`E:\P0\memory.json`) when E: is mounted; returns `{ ok, mirrored }`. |
| `memory_tail` | `n` (default 20) | Most recent memory entries (min 1; malformed lines survive as raw text). |
| `output_save` | **`name`**, **`content`** (string) | Save a text artifact into `store/outputs/`. Names that escape the store or hit a Windows reserved device name are rejected. |
| `output_list` | — | List saved outputs. |

---

## The autonomy pattern

The belt is designed so a harness never has to babysit start/poll loops:

1. **Unsure whether a tool is up?** Call `belt_ensure_up` first. It starts the
   tool if needed and waits for the port to actually bind (cold starts take tens
   of seconds), returning `{ ok, running, wasRunning }`.
2. **Or skip the check:** `belt_call` with `autoStart: true` does the same
   ensure-up inline (90 s wait) before sending the request — one round trip
   instead of two.
3. **Don't know which tool you need?** That's the diagram's first question, and
   `belt_route` (pick only) / `belt_do` (pick and act) are the wish-level entry
   points. `belt_do` with a non-builder pick hands back a ready `belt call`
   hint; with a builder pick it creates the idea and (with `autoBuild`) runs the
   verified build.
4. **Long work:** `idea_build` is the only tool expected to run for many
   minutes; everything else is sub-second to tens of seconds. Re-check progress
   with `idea_list` / `belt_logs`.

Typical autonomous sequence: `belt_status` (what's alive?) → `belt_ensure_up`
or `belt_call` + `autoStart` → act → `remember` what was learned.

---

## Wiring recipes

### (a) Claude Code — project scope (already in place)

`.mcp.json` at the hub root auto-equips the belt whenever Claude Code is opened
**in** `C:\Users\Falki\Documents\Live4Ever`:

```json
{
  "mcpServers": {
    "live4ever-belt": {
      "command": "node",
      "args": ["mcp/belt-mcp.mjs"]
    }
  }
}
```

The relative path resolves against the project root, so this file is portable
if the hub moves. `CLAUDE.md` loads the belt context alongside it.

### (b) Claude Code — user scope (done: the belt is visible everywhere)

Project scope only equips the belt inside the hub folder. The server is **also
registered at user scope** (verified in `~/.claude.json` 2026-12-14), so all 23
tools are visible from **every** project. If it ever needs re-registering, run
this yourself (it edits `~/.claude.json`, which agent sessions deliberately do
not touch):

```bat
claude mcp add --scope user live4ever-belt -- node "C:\Users\Falki\Documents\Live4Ever\mcp\belt-mcp.mjs"
```

The absolute path is what makes this work from any cwd (the server self-locates
its hub root). Verify with `claude mcp list`; remove with
`claude mcp remove --scope user live4ever-belt`.

### (c) Aether Shunt — bridge mount

Aether Shunt reaches the belt through its MCP daemon's mount file,
`C:\Dev\Claude\Projects\aether-shunt-version-3\bridge\mcp-servers.json`:

```json
"live4ever-belt": {
  "command": "node",
  "args": ["C:\\Users\\Falki\\Documents\\Live4Ever\\mcp\\belt-mcp.mjs"]
}
```

The bridge mounts stdio MCP servers and serves them to the Shunt; with the
belt mounted alongside `test`, `agent-tools`, `appbuilder`, `foundry-harness`
and `foundry-conductor`, the bridge fronts 6 servers / 51 tools to Aether (see
the README's Harness integration section for the current tally). Note the
double-backslash JSON escaping and that no `cwd` is needed — the absolute path
plus the server's self-location covers it.

### (d) Generic MCP client

Any client that speaks stdio MCP takes the same shape:

```json
{
  "mcpServers": {
    "live4ever-belt": {
      "command": "node",
      "args": ["C:\\Users\\Falki\\Documents\\Live4Ever\\mcp\\belt-mcp.mjs"]
    }
  }
}
```

Swap the wrapper for your client's config format (AnythingLLM, Cursor, Codex,
custom SDK clients…); the payload is always `command: "node"` + the absolute
path as the sole arg. No env vars are required. To smoke-test by hand, pipe
newline-delimited JSON-RPC into the process:

```
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
```

---

## Gotchas

- **stdout is sacred.** The server writes JSON-RPC to stdout through exactly one
  function; every diagnostic (e.g. the >16 MB input warning, backup prune
  nudges) goes to `console.error` → stderr. A stray `console.log` anywhere in
  the server or `lib.mjs` corrupts the stream and breaks the client. If you
  fork or extend the server, log to stderr only.
- **Zero-dependency constraint.** The hub (belt, lib, MCP server) uses Node
  built-ins only — no `package.json`, nothing to install. Keep it that way;
  tools carry their own dependencies, the belt never does.
- **E: drive absent → memory mirror degrades silently.** `remember` wraps the
  P0 mirror (`E:\P0\memory.json`) in a try/catch and returns
  `{ ok: true, mirrored: false }` when the drive isn't mounted. The local
  `store/memory.jsonl` is always the source of truth; `memory_tail` never
  touches E:.
- **Never load or pull models.** `belt_llm` only uses models already loaded in
  LM Studio, and the Ollama fallback refuses model names Ollama doesn't have
  (Ollama auto-pulls unknown names — multi-GB downloads). If no model is
  loaded, the tool reports it and stops; loading is the operator's job.
- **`belt_call` body form differs from the CLI.** Over MCP the body must be a
  JSON object; the CLI's `"@file"` string form is rejected on purpose (it is a
  local file-read primitive). Even on the CLI, `restCall` now confines `@file`
  bodies to files inside the hub — a harness-driven call can't slurp arbitrary
  local files into tool POSTs; `belt call --allow-any-file` waives that.
  Paths are paths, never full URLs — the call is pinned to
  `127.0.0.1:<run.port>`.
- **Default-true flags invert on strings.** `verify` and `useLlm` stay true
  unless the value is exactly `false` or `"false"`; conversely `autoStart`,
  `dryRun`, `autoBuild`, `write` turn on only for `true`/`"true"`.
- **`idea_build` is long and single-flight.** A build already in flight
  (generating/verifying/executing, < 45 min old) is refused; a crashed build is
  unstuck by setting the idea's status back to `new`.
- **Input cap.** More than 16 MB arriving without a newline drops the partial
  buffer (with a stderr note) rather than OOM-ing — legitimate large requests
  that contain newlines are unaffected.
- **Unknown tools answer `-32602`, not a fake success** — the handler lookup is
  own-property-only, so `constructor`/`toString` style names can't resolve.

---

## See also

- [cli-reference.md](cli-reference.md) — the `belt` CLI surface each tool mirrors
- [core-internals.md](core-internals.md) — `lib.mjs`: `ensureUp`, `restCall`, `llmChat`, `buildIdea`, stores
- [tool-reference.md](tool-reference.md) — per-tool manifests, ports, capabilities
- [dashboard-and-data.md](dashboard-and-data.md) — the HTTP dashboard and store formats
- [runbook.md](runbook.md) — day-to-day operations and troubleshooting
