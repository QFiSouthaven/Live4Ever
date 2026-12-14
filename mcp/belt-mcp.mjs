#!/usr/bin/env node
/**
 * belt-mcp.mjs — MCP (Model Context Protocol) server for the Live4Ever tool belt.
 *
 * Zero dependencies, stdio transport (newline-delimited JSON-RPC 2.0).
 * Lets any MCP-capable harness (Claude Code, Aether Shunt's bridge, AnythingLLM…)
 * discover, launch and health-check every tool in the belt, and use the
 * shared idea / memory / output stores.
 *
 * Register in Claude Code (.mcp.json at hub root — already done) or in
 * Aether Shunt's bridge/mcp-servers.json.
 */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as lib from "../lib.mjs";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const PROTOCOL = "2024-11-05";
const SERVER_INFO = { name: "live4ever-belt", version: "1.0.0" };

const TOOLS = [
  { name: "belt_list", description: "List every tool in the Live4Ever belt with live running status.", inputSchema: { type: "object", properties: {} } },
  { name: "belt_info", description: "Full manifest for one tool: paths, capabilities, run command, docs, ports.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "belt_start", description: "Launch a tool (detached). Returns pid and any URL to open.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "belt_stop", description: "Stop a tool that was started via belt_start. Refuses when the pid's command line can't be verified (possible pid recycle) unless force:true vouches for it.", inputSchema: { type: "object", properties: { id: { type: "string" }, force: { type: "boolean" } }, required: ["id"] } },
  { name: "belt_status", description: "Health-check all LLM backends (LM Studio, Ollama) and all belt tools.", inputSchema: { type: "object", properties: {} } },
  { name: "belt_doctor", description: "Static checks per tool: paths exist, deps installed, ports free.", inputSchema: { type: "object", properties: {} } },
  { name: "idea_add", description: "Capture a creative idea with optional complexity/mvp/eta fields.", inputSchema: { type: "object", properties: { title: { type: "string" }, notes: { type: "string" }, complexity: { type: "string", enum: ["low", "med", "high"] }, mvp: { type: "string" }, eta: { type: "string" } }, required: ["title"] } },
  { name: "idea_list", description: "List captured ideas.", inputSchema: { type: "object", properties: {} } },
  { name: "idea_link", description: "Link an actionable step (tool + action) onto an idea — the belt's 'link able actions'.", inputSchema: { type: "object", properties: { id: { type: "string" }, tool: { type: "string" }, action: { type: "string" } }, required: ["id", "tool"] } },
  { name: "idea_status", description: "Set an idea's status: new|noted|building|built|dropped.", inputSchema: { type: "object", properties: { id: { type: "string" }, status: { type: "string" } }, required: ["id", "status"] } },
  { name: "remember", description: "Append a note to the shared memory log (mirrored to the P0 Root Memory Hub when E: is mounted). Optionally tag with tool (which belt tool the note is about) and kind (learning|gotcha|decision|build-outcome|…) so learnings are queryable via belt memory --tool <id>.", inputSchema: { type: "object", properties: { text: { type: "string" }, tool: { type: "string" }, kind: { type: "string" } }, required: ["text"] } },
  { name: "memory_tail", description: "Read the most recent memory-log entries.", inputSchema: { type: "object", properties: { n: { type: "number" } } } },
  { name: "output_save", description: "Save a text artifact into the belt's output store.", inputSchema: { type: "object", properties: { name: { type: "string" }, content: { type: "string" } }, required: ["name", "content"] } },
  { name: "output_list", description: "List saved outputs.", inputSchema: { type: "object", properties: {} } },
  { name: "belt_call", description: "Call any belt tool's REST API by id, without knowing its port. E.g. id=drive-app-builder, method=POST, path=/api/request, body={...}. Set autoStart=true to launch the tool and wait for its port if it is down.", inputSchema: { type: "object", properties: { id: { type: "string" }, method: { type: "string" }, path: { type: "string" }, body: { type: "object" }, autoStart: { type: "boolean" } }, required: ["id", "method", "path"] } },
  { name: "belt_route", description: "Route a free-form wish to the best belt tool (the diagram's 'tool selection'). LLM-assisted pick validated against the catalog, deterministic lexical fallback. Returns {tool, why, method, ranked}.", inputSchema: { type: "object", properties: { wish: { type: "string" }, useLlm: { type: "boolean" } }, required: ["wish"] } },
  { name: "belt_ensure_up", description: "Start a tool if it is down and wait until its port/health answers. The autonomy primitive — call before belt_call when unsure.", inputSchema: { type: "object", properties: { id: { type: "string" }, timeoutMs: { type: "number" } }, required: ["id"] } },
  { name: "belt_llm", description: "One-shot chat completion: tries a model ladder on LM Studio (:1234), falls back to Ollama (:11434); returns the text plus the backend that served it.", inputSchema: { type: "object", properties: { prompt: { type: "string" }, model: { type: "string" }, system: { type: "string" } }, required: ["prompt"] } },
  { name: "belt_logs", description: "Tail the captured log of a tool started via belt_start.", inputSchema: { type: "object", properties: { id: { type: "string" }, n: { type: "number" } }, required: ["id"] } },
  { name: "idea_next", description: "Pick the next actionable idea (status=new, lowest complexity first) with its linked actions.", inputSchema: { type: "object", properties: {} } },
  { name: "idea_build", description: "Hand an idea to the drive-app-builder (starts it if needed, POSTs to /api/request). Long-running; use dryRun=true to preview the prompt. By default the generated app is exported and compile-verified (npm install + npm run build via the builder's verify-build job) and only marked 'built' if verification passes; pass verify=false to skip.", inputSchema: { type: "object", properties: { id: { type: "string" }, dryRun: { type: "boolean" }, verify: { type: "boolean" } }, required: ["id"] } },
  { name: "belt_add", description: "Draft a tool manifest by scanning a project directory. Dry-run by default (returns draft + evidence, writes nothing); pass write=true to create tools/<id>.tool.json — it refuses id/file collisions and never overwrites, so registering a tool is safe to retry.", inputSchema: { type: "object", properties: { path: { type: "string" }, id: { type: "string" }, port: { type: "number" }, write: { type: "boolean" } }, required: ["path"] } },
  { name: "belt_do", description: "One-shot wish → action (the full diagram): routes the wish to the best tool; an app-builder wish creates an idea (autoBuild=true also runs build+compile-verify now — long). Other picks return the tool + why + a ready belt-call hint for the harness to execute.", inputSchema: { type: "object", properties: { wish: { type: "string" }, dryRun: { type: "boolean" }, autoBuild: { type: "boolean" } }, required: ["wish"] } },
];

// JSON from a harness is not type-safe: a string "false" is truthy, a missing
// required arg would flow through as the literal "undefined". These normalize
// before the lib call so declared schemas are actually enforced. The coercion
// guards live in lib/validate.mjs (serve.mjs and the CLI use the same ones);
// `need` stays here because MCP signals a missing arg by throwing.
const need = (v, name) => { if (v == null || (typeof v === "string" && !v.trim())) throw new Error(`${name} is required`); return typeof v === "string" ? v.trim() : v; };
const bool = lib.asBool;
const notFalse = lib.notFalse;

const handlers = {
  belt_list: async () => await lib.listToolsStatus(),
  belt_info: async ({ id }) => lib.findTool(need(id, "id")) ?? { error: `no tool "${id}"` },
  belt_start: async ({ id }) => await lib.startTool(need(id, "id")),
  belt_stop: async ({ id, force }) => await lib.stopTool(need(id, "id"), { force: !!force }),
  belt_status: async () => await lib.statusAll(),
  belt_doctor: async () => await lib.doctorAll(),
  idea_add: async (a) => {
    const title = need(a.title, "title");
    if (a.complexity != null && !lib.isIdeaComplexity(a.complexity))
      return { error: `complexity must be low|med|high, got "${a.complexity}"` };
    // non-string mvp/eta/notes used to persist verbatim (objects →
    // "[object Object]" in build prompts) — asText drops non-primitives,
    // identical to serve.mjs's coercion now that both use lib/validate
    return lib.addIdea({ ...a, title, mvp: lib.asText(a.mvp), eta: lib.asText(a.eta), notes: lib.asText(a.notes) });
  },
  idea_list: async () => lib.loadIdeas().ideas,
  idea_link: async ({ id, tool, action }) => lib.linkIdea(need(id, "id"), need(tool, "tool"), typeof action === "string" ? action : undefined) ?? { error: `no idea "${id}"` },
  idea_status: async ({ id, status }) => {
    // same enum the dashboard enforces (lib/validate) — a typo'd status strands
    // the idea (unknown pill, no build button) with no HTTP path left to fix it
    const cleanId = need(id, "id"); // use the trimmed value, not the raw arg
    if (!lib.isIdeaStatus(status)) return { error: `status must be one of: ${lib.IDEA_STATUSES.join(", ")}` };
    return lib.setIdeaStatus(cleanId, status) ?? { error: `no idea "${cleanId}"` };
  },
  remember: async ({ text, tool, kind }) => lib.remember(need(text, "text"), "mcp", { tool: tool ? String(tool) : null, kind: kind ? String(kind) : null, actor: "mcp" }),
  memory_tail: async ({ n }) => lib.memoryTail(n),
  output_save: async ({ name, content }) => {
    need(name, "name");
    if (typeof content !== "string") throw new Error("content must be a string");
    return { saved: lib.saveOutput(name, content) };
  },
  output_list: async () => lib.listOutputs(),
  belt_call: async ({ id, method, path: p, body, autoStart }) => {
    if (!lib.restCall) return { error: "belt_call not available in this lib build" };
    // schema declares all three required — enforce it, or a typo'd key
    // ("methd") silently degrades to GET /
    need(id, "id"); need(method, "method"); need(p, "path");
    // the CLI's "@file" body form is an undocumented local file-read primitive
    // over MCP — the schema declares body as an object, so hold the line
    if (typeof body === "string" && body.trimStart().startsWith("@"))
      return { error: 'body must be a JSON object over MCP (the CLI-only "@file" form is not accepted here)' };
    return await lib.restCall(id, method, p, body, { autoStart: bool(autoStart) });
  },
  belt_route: async ({ wish, useLlm }) => {
    if (!lib.routeWish) return { error: "routeWish not available in this lib build" };
    return await lib.routeWish(need(wish, "wish"), { useLlm: notFalse(useLlm) });
  },
  belt_ensure_up: async ({ id, timeoutMs }) => {
    if (!lib.ensureUp) return { error: "ensureUp not available in this lib build" };
    return await lib.ensureUp(need(id, "id"), { timeoutMs }); // lib coerces/clamps
  },
  belt_llm: async ({ prompt, model, system }) => {
    if (!lib.llmChat) return { error: "belt_llm not available in this lib build" };
    return await lib.llmChat(need(prompt, "prompt"), { model, system });
  },
  belt_logs: async ({ id, n }) => {
    if (!lib.tailLog) return { error: "belt_logs not available in this lib build" };
    return { log: await lib.tailLog(need(id, "id"), n || 40) }; // toolLogPath basenames the id — no traversal
  },
  idea_next: async () => lib.ideaNext ? lib.ideaNext() : { error: "idea_next not available in this lib build" },
  idea_build: async ({ id, dryRun, verify }) => {
    if (!lib.buildIdea) return { error: "buildIdea not available in this lib build" };
    return await lib.buildIdea(need(id, "id"), { dryRun: bool(dryRun), verify: notFalse(verify) });
  },
  belt_do: async ({ wish, dryRun, autoBuild }) => {
    if (!lib.doWish) return { error: "doWish not available in this lib build" };
    return await lib.doWish(need(wish, "wish"), { dryRun: bool(dryRun), autoBuild: bool(autoBuild) });
  },
  belt_add: ({ path: p, id, port, write }) => {
    const args = [path.join(HUB, "scripts", "belt-add.mjs"), need(p, "path")];
    if (id) args.push("--id", String(id));
    if (port) args.push("--port", String(port));
    if (bool(write)) args.push("--write");
    const r = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 60000 });
    return { exitCode: r.status, written: bool(write) && r.status === 0, draft: r.stdout, errors: (r.stderr || "").slice(0, 500) };
  },
};

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}
// client vanished mid-write: EPIPE on stdout must exit cleanly, not crash unhandled
process.stdout.on("error", () => process.exit(0));
function reply(id, result) { send({ jsonrpc: "2.0", id, result }); }
function replyErr(id, code, message) { send({ jsonrpc: "2.0", id, error: { code, message } }); }

let pending = 0, stdinClosed = false;
const maybeExit = () => { if (stdinClosed && pending === 0) process.exit(0); };

async function handle(req) {
  const isRequest = req.id !== undefined && req.id !== null;
  if (isRequest) pending++;
  try { await dispatch(req); }
  finally { if (isRequest) { pending--; maybeExit(); } }
}

async function dispatch(req) {
  const { id, method, params } = req;
  const isRequest = id !== undefined && id !== null;
  switch (method) {
    case "initialize":
      if (isRequest) reply(id, {
        protocolVersion: PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      return;
    case "notifications/initialized":
    case "notifications/cancelled":
      if (isRequest) return replyErr(id, -32600, "notification method must not carry an id");
      return; // notifications need no response
    case "ping":
      if (isRequest) reply(id, {});
      return;
    case "tools/list":
      if (isRequest) reply(id, { tools: TOOLS });
      return;
    case "tools/call": {
      if (!isRequest) return; // a tools/call notification must not execute-and-respond
      const name = params?.name;
      // own-property only: handlers["constructor"] would otherwise resolve to
      // Object() and answer a bogus success (same guard belt.mjs dispatch has)
      const fn = Object.hasOwn(handlers, name) ? handlers[name] : null;
      if (!fn) return replyErr(id, -32602, `unknown tool: ${name}`);
      try {
        const result = await fn(params?.arguments || {});
        reply(id, { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
      } catch (e) {
        reply(id, { content: [{ type: "text", text: `error: ${e.message}` }], isError: true });
      }
      return;
    }
    default:
      if (isRequest) replyErr(id, -32601, `method not found: ${method}`);
  }
}

// bounded line accumulator instead of readline: readline buffers one line
// without limit — a client streaming without \n grows a single string until
// the server OOMs. 16 MB is far past any legitimate belt request.
let stdinBuf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  stdinBuf += chunk;
  let i;
  while ((i = stdinBuf.indexOf("\n")) >= 0) {
    const line = stdinBuf.slice(0, i).trim();
    stdinBuf = stdinBuf.slice(i + 1);
    if (line) handleLine(line);
  }
  // cap the residual PARTIAL line only — a legitimate large request arriving in
  // chunks must not be nuked just because the buffer crossed 16 MB mid-stream
  if (stdinBuf.length > 16 * 1024 * 1024) {
    console.error("mcp: >16 MB received without a newline — dropping partial input");
    stdinBuf = "";
  }
});
process.stdin.on("end", () => { stdinClosed = true; maybeExit(); });

function handleLine(line) {
  let msg;
  try { msg = JSON.parse(line); }
  catch { replyErr(null, -32700, "parse error"); return; }
  if (msg === null || typeof msg !== "object") { replyErr(null, -32600, "invalid request"); return; }
  if (Array.isArray(msg)) {
    // JSON-RPC batch: answer per element, not with one blanket error
    if (!msg.length) { replyErr(null, -32600, "empty batch"); return; }
    for (const m of msg) {
      if (m === null || typeof m !== "object" || Array.isArray(m)) { replyErr(null, -32600, "invalid request"); continue; }
      // same null-id guard as the single path — id:null + method in a batch
      // would otherwise get no response and hang the client awaiting it
      if (m.id === null && m.method) { replyErr(null, -32600, "request id must not be null"); continue; }
      handle(m).catch((e) => replyErr(m.id ?? null, -32603, e.message));
    }
    return;
  }
  // null id on a request is reserved for error responses — answering nothing
  // here would hang a client waiting on it
  if (msg.id === null && msg.method) { replyErr(null, -32600, "request id must not be null"); return; }
  handle(msg).catch((e) => replyErr(msg.id ?? null, -32603, e.message));
}
