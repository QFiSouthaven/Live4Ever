# Live4Ever Tool Belt — end-to-end documentation

The complete reference set for the belt: what it is, how every flow works
internally, and how to drive it from a terminal, an HTTP call, or an MCP
harness. Written against the code as of 2026-12-12; every claim cites
`file:line` where it matters.

## The docs

| Doc | What it answers |
|---|---|
| [runbook.md](runbook.md) | First-time setup, daily loop, health checks, testing, backup, troubleshooting (symptom → cause → fix) |
| [cli-reference.md](cli-reference.md) | Every `belt` command and flag, examples, exit codes, gotchas |
| [core-internals.md](core-internals.md) | How `lib.mjs` actually works: tool lifecycle, LLM ladder, wish routing, idea→build→verify pipeline, locks & stores |
| [tool-reference.md](tool-reference.md) | The eight registered tools: paths, ports, health, tests, REST examples, gotchas |
| [mcp-integration.md](mcp-integration.md) | The `live4ever-belt` MCP server: all 23 tools, protocol details, wiring into Claude Code / Aether Shunt / any MCP client |
| [dashboard-and-data.md](dashboard-and-data.md) | The :4810 dashboard's full HTTP API, on-disk store formats, and the helper scripts |

## Reading order

- **New to the belt** → runbook.md, then cli-reference.md.
- **Wiring a harness to it** → mcp-integration.md, then core-internals.md §2–5.
- **Changing the hub's code** → core-internals.md (it ends with a 10-step
  reading order through `lib.mjs`), then runbook.md §5 for the test levels.
- **Adding a tool** → tool-reference.md (manifest anatomy), then
  cli-reference.md `belt add`.

## Related docs (not duplicated here)

- [../ARCHITECTURE.md](../ARCHITECTURE.md) — the EmbedThis.png diagram, box by box
- [../DASHBOARD.md](../DASHBOARD.md) — dashboard page tour
- [../SERVICES-TOML.md](../SERVICES-TOML.md) — APL service-discovery sync
- [../MORNING-REPORT.md](../MORNING-REPORT.md) / [../EVENING-REPORT.md](../EVENING-REPORT.md) — point-in-time integration reports (2026-12-10)

## Hard rules (repeated everywhere for a reason)

- **Never load/pull/unload models on LM Studio** — model management is
  operator-only; read-only probing (`GET /v1/models`) is fine.
- Start/stop tools through the belt (`belt start`, `belt stop`), never by
  hand-launching, so pids stay tracked and stops stay safe.
- The hub is zero-dependency Node ESM — no npm deps, no `package.json`.
