# Architecture — EmbedThis.png, implemented

The diagram (`EmbedThis.png`) describes a personal creative loop. This hub is
its working skeleton; every box maps to something concrete.

```
 Start ──> "what do I want to do?" ──> Tool selection ──> use tool
                │                            │                │
   view built ideas <── continue        think about tool   [the 8 tools]
                │                       capabilities         │
                │                            ▼                ▼
                │              think about creative     belt start/status
                │              ideas using selected     (manifests carry the
                │                    │                  capabilities + run cmd)
                │                    ▼
                │              creative idea ──> think about complexity
                │                    │       ──> think about mvp
                │                    │       ──> think about how long to build
                │                    ▼
                └────────────  Output: save / delete / copy / send
                                   │
              Data Store: link able actions + create   ←→   memory
```

## Box-by-box mapping

| diagram box | implementation |
|---|---|
| Tool selection / use tool | `belt list` + `belt start <id>`; manifests in `tools/*.tool.json` |
| Think about tool capabilities | each manifest's `capabilities[]` + `belt info <id>` |
| Think about creative ideas using selected tool | `belt idea add` + `belt idea link <id> <tool> <action>` |
| think about complexity / mvp / how long to build | `--complexity`, `--mvp`, `--eta` fields on every idea |
| Data Store: create / link able actions | `store/ideas.json` (`linkedActions[]`), `belt idea link` |
| Output: save / copy / send | `belt output save/list/copy`; "send" = hand to a tool (e.g. appbuilder `/api/request`) |
| Built ideas / view built ideas | `belt idea status <id> built` + `drive-app-builder/generated-apps/` (a dozen apps already built) |
| memory | `store/memory.jsonl` ⇄ `E:\P0\memory.json` (P0 Root Memory Hub) |
| Build from / Experiment | start any tool, or `belt idea` a new build and link the tool that will build it |

## Integration seams (how the tools actually talk)

1. **LM Studio :1234** — shared LLM backend for APL, Aether Shunt, app-builder,
   Foundry. Ollama :11434 is the fallback. `belt status` checks both;
   `belt llm "..."` is a one-shot chat shortcut.
2. **Aether bridge :4805** — MCP hub mounting stdio servers from
   `bridge/mcp-servers.json`. Mounted there: `live4ever-belt` (23 tools),
   `foundry-harness` (9), `foundry-conductor` (4), `appbuilder` (7),
   `agent-tools` (5), `test` (2) — 6 servers / 50 tools visible to Aether Shunt.
3. **MCP everywhere** — `mcp/belt-mcp.mjs` (this hub), Foundry's two Python MCP
   servers, appbuilder's `module.json` consumed by the bridge. Any MCP-capable
   harness can equip all of them.
4. **P0 memory hub** — file contract (`E:\P0\memory.json` + per-project
   `memory/` folders) AND an HTTP API (`belt start memory-hub` → :4820,
   `E:\P0\memory-api.js`). `belt remember` mirrors into the hub activityLog.
5. **HTTP REST** — service tools expose a health endpoint (`/api/health` on
   most; aether-bridge answers at root); `belt call <id>
   <METHOD> <path>` routes any REST call through the registry (loopback-only).
6. **APL service discovery** — `scripts/services-toml.mjs` syncs the belt
   registry into `%LOCALAPPDATA%\swarm\services.toml` (belt = source of truth).
7. **Dashboard** — `serve.mjs` (:4810) renders the same state the MCP server
   exposes; humans click what harnesses call.

## Design rules

- **Manifests, not magic**: a tool is in the belt iff it has a `*.tool.json`.
  Paths/ports live there, never hardcoded in scripts.
- **Additive integration**: the belt wraps projects; it never rewrites them.
  Project-specific rules (each project's CLAUDE.md/AGENTS.md) still govern edits
  inside those trees.
- **Degrade gracefully**: E: absent → memory mirror skipped; backend down →
  `belt status` says so; tool not installed → `belt doctor` explains the fix.
