#!/usr/bin/env node
/**
 * belt.mjs — Live4Ever Tool Belt CLI (thin layer over lib.mjs)
 *
 *   belt list [--json] | info <id> | start <id|--all> | stop <id|--all> | status [--json] | doctor
  belt watch [secs] :: live one-line status loop
  belt backup :: snapshot hub state to backups/belt-<timestamp>/
 *   belt logs <id> [n]
 *   belt call <tool-id> <METHOD> <path> [json-body|@file.json]
 *   belt llm "prompt" [--model name] [--system "..."] [--max-tokens N]
 *   belt idea add "title" [--complexity X] [--mvp "..."] [--eta X] [--notes "..."]
 *   belt idea list | next | show <id> | link <id> <tool> <action> | status <id> <state>
 *   belt idea build <id> [--dry-run] [--async] [--no-verify] | export [file] | import <file>
 *   belt template list | show <id> | run <id> [--seed "..."] [--dry-run]
 *   belt remember "text" [--tool id] [--kind label] | belt memory [n] [--grep text] [--tool id]
 *   belt output save <name> [file] | list | copy <name>
 *   belt orchestrate plan|run|status|collect [--queue f] [--jobs N] [--dry-run] [--run id]
 *   belt backends list|key|register|approve|disable|remove|probe  (external LLM backend registry)
 *   belt json
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import * as lib from "./lib.mjs";

const pad = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n));

function parseFlags(arr) {
  const out = {};
  for (let i = 0; i < arr.length; i++) {
    if (!arr[i].startsWith("--")) continue;
    const eq = arr[i].indexOf("=");
    // --flag=value form: value is everything after the first "=" (spaces ok when quoted)
    if (eq > 2) out[arr[i].slice(2, eq)] = arr[i].slice(eq + 1);
    else out[arr[i].slice(2)] = arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[++i] : true;
  }
  return out;
}

// Detached `belt idea build <id>` dispatch (shared by `idea build --async` and `belt do`).
function dispatchBuild(id, extraArgs = []) {
  fs.mkdirSync(lib.LOGS_DIR, { recursive: true });
  const logPath = path.join(lib.LOGS_DIR, `build-${path.basename(String(id))}.log`);
  const fd = fs.openSync(logPath, "a");
  const child = spawn(process.execPath, [path.join(lib.HUB, "belt.mjs"), "idea", "build", id, ...extraArgs],
    { cwd: lib.HUB, detached: true, stdio: ["ignore", fd, fd], windowsHide: true });
  child.unref(); fs.closeSync(fd);
  return child.pid;
}

const commands = {
  async list(args) {
    const rows = await lib.listToolsStatus();
    if (parseFlags(args || []).json) { console.log(JSON.stringify(rows, null, 2)); return; }
    console.log(`Live4Ever tool belt — ${rows.length} tools\n`);
    console.log(`${pad("ID", 18)} ${pad("STATUS", 10)} ${pad("PORT", 6)} ${pad("KIND", 10)} SUMMARY`);
    console.log("-".repeat(104));
    for (const r of rows)
      console.log(`${pad(r.id, 18)} ${pad(r.status, 10)} ${pad(String(r.port ?? "-"), 6)} ${pad(r.kind || "-", 10)} ${r.summary || ""}`);
  },
  info([id]) {
    const t = lib.findTool(id);
    if (!t) { console.error(`no tool with id "${id}". Try: belt list`); process.exitCode = 1; return; }
    console.log(JSON.stringify(t, null, 2));
  },
  async start([id]) {
    if (id === "--all") {
      const rs = await lib.startAll();
      for (const r of rs) console.log(`${r.ok ? "[ok]  " : "[skip]"} ${r.id}: ${r.message}`);
      if (rs.some((r) => !r.ok)) process.exitCode = 1; // an all-failed --all must not exit 0
      return;
    }
    const r = await lib.startTool(id);
    console.log(r.message);
    if (r.open) console.log(`open: ${r.open}`);
    if (!r.ok) process.exitCode = 1;
  },
  async stop(args) {
    // --force vouches for the pid when the CIM identity probe can't answer
    // (S4: the kill path fails closed without it)
    const force = args.includes("--force");
    const id = args.find((a) => a !== "--force");
    if (id === "--all") {
      const rs = await lib.stopAll({ force });
      if (!rs.length) { console.log("nothing tracked as running"); return; }
      if (rs.some((r) => !r.ok)) process.exitCode = 1; // failed stops must not exit 0
      for (const r of rs) console.log(`${r.ok ? "[ok]  " : "[!!]  " } ${r.id}: ${r.message}`);
      return;
    }
    const r = await lib.stopTool(id, { force });
    console.log(r.message);
    if (!r.ok) process.exitCode = 1;
  },
  async open([id]) {
    const t = lib.findTool(id);
    if (!t) { console.error(`no tool "${id}"`); process.exitCode = 1; return; }
    const url = t.run?.open || (t.run?.port ? `http://127.0.0.1:${t.run.port}` : t.health);
    if (!url) { console.error(`tool "${id}" has no URL to open`); process.exitCode = 1; return; }
    if (t.run?.port && !(await lib.portOpen(t.run.port))) {
      console.log(`:${t.run.port} is closed — starting ${id} first`);
      // ensureUp starts if needed and waits for the port (and adopts a rival
      // already launching it) — the old manual loop only waited on our own start
      const s = await lib.ensureUp(id, { timeoutMs: 60000 });
      if (!s.ok) { console.error(`${s.message} — opening anyway`); process.exitCode = 1; }
      else {
        // ensureUp reports ok for a tracked live pid that hasn't bound its port
        // yet — poll before opening so the browser doesn't land on refused
        for (let i = 0; i < 60 && !(await lib.portOpen(t.run.port)); i++) await new Promise((r) => setTimeout(r, 1000));
        if (!(await lib.portOpen(t.run.port))) { console.error(`${id} is running but :${t.run.port} never opened — opening anyway`); process.exitCode = 1; }
      }
    }
    // S2: no shell — validate the scheme, then hand the URL to the platform's
    // opener directly (the `start` builtin needed a cmd.exe; explorer.exe doesn't).
    // On posix the opener is xdg-open; a missing one must surface as a message,
    // not an unhandled 'error' event on the spawned child.
    if (!/^https?:\/\//i.test(url)) { console.error(`refusing to open non-http(s) url: ${url}`); process.exitCode = 1; return; }
    const opener = process.platform === "win32" ? "explorer.exe"
      : process.platform === "darwin" ? "open" : "xdg-open";
    spawn(opener, [url], { stdio: "ignore", windowsHide: true })
      .on("error", (e) => console.error(`could not open ${url} via ${opener}: ${e.message}`));
    console.log(`opened ${url}`);
  },
  backup() {
    const { dest, copied } = lib.backupHub();
    console.log(`backed up to ${dest}\n  included: ${copied.join(", ")}`);
  },
  // Premade capsule chains (store/templates.json). `run` plans and records; it
  // does not invoke the tools — see lib/templates.mjs for why.
  template(args) {
    const sub = args[0];
    const opt = parseFlags(args.slice(1));
    if (sub === "list") {
      const rows = lib.listTemplates();
      if (opt.json) { console.log(JSON.stringify({ templates: rows, errors: lib.validateTemplates({ version: 1, templates: rows }) }, null, 2)); return; }
      if (!rows.length) { console.log("no templates yet — author one in store/templates.json"); return; }
      console.log(`Live4Ever templates — ${rows.length} chain${rows.length === 1 ? "" : "s"} over the capsule registry\n`);
      console.log(`${pad("ID", 18)} ${pad("CADENCE", 9)} ${pad("STEPS", 6)} NAME`);
      console.log("-".repeat(88));
      for (const t of rows)
        console.log(`${pad(t.id, 18)} ${pad(String(t.cadence || "-"), 9)} ${pad(String(Array.isArray(t.steps) ? t.steps.length : 0), 6)} ${t.name || ""}`);
      // a broken template still lists — but say which and why, so a template
      // that cannot run never looks like one that simply has not been run yet
      for (const e of lib.validateTemplates({ version: 1, templates: rows })) console.error(`  invalid: ${e}`);
      return;
    }
    if (sub === "show") {
      if (!args[1] || args[1].startsWith("--")) { console.error("usage: belt template show <id>"); process.exitCode = 1; return; }
      const t = lib.getTemplate(args[1]);
      if (!t) { console.error(`no template "${args[1]}"`); process.exitCode = 1; return; }
      console.log(JSON.stringify(t, null, 2));
      return;
    }
    if (sub === "run") {
      if (!args[1] || args[1].startsWith("--")) { console.error('usage: belt template run <id> [--seed "..."] [--dry-run]'); process.exitCode = 1; return; }
      const r = lib.runTemplate(args[1], { seed: typeof opt.seed === "string" ? opt.seed : null, dryRun: opt["dry-run"] === true });
      if (!r.ok) { console.error(r.message); process.exitCode = 1; return; }
      console.log(`${r.template.name} — ${r.steps.length} step${r.steps.length === 1 ? "" : "s"}` +
        (r.wishId ? `, wish ${r.wishId}` : " (dry run — nothing written)"));
      for (const s of r.steps) {
        console.log(`  ${pad(s.id, 4)} ${pad(s.capsule, 19)} ${s.title}`);
        if (s.call) console.log(`       ${pad(s.via, 5)} ${s.call}`);
      }
      return;
    }
    console.error('usage: belt template list | show <id> | run <id> [--seed "..."] [--dry-run]');
    process.exitCode = 1;
  },
  async watch(args) {
    const secs = Math.max(2, Number(args[0]) || 5);
    console.log(`watching every ${secs}s — Ctrl+C to stop\n`);
    for (;;) {
      const s = await lib.statusAll();
      const line = (b) => `${b.up ? "▲" : "▾"}${b.label}`;
      const tools = s.tools.map((t) => `${t.running ? "●" : "○"}${t.id}`).join(" ");
      const ts = new Date().toLocaleTimeString();
      console.log(`[${ts}] ${s.backends.map(line).join("  ")}  |  ${tools}`);
      await new Promise((r) => setTimeout(r, secs * 1000));
    }
  },
  async status(args) {
    const s = await lib.statusAll();
    if (parseFlags(args || []).json) { console.log(JSON.stringify(s, null, 2)); return; }
    console.log("LLM backends:");
    for (const b of s.backends)
      console.log(`  ${b.up ? "[up]  " : "[down]"} ${b.label} ${b.url}${b.up ? "" : " — " + b.detail}`);
    console.log("\nTools:");
    for (const t of s.tools)
      console.log(`  ${t.running ? "[run]" : "[off]"} ${pad(t.id, 18)} ${t.detail ?? ""}`);
  },
  async doctor(args) {
    const results = await lib.doctorAll();
    // Phase 3: the memory audit chain is a first-class doctor subject —
    // a broken prev link means memory.jsonl was edited/deleted outside remember()
    const chain = lib.verifyMemoryChain();
    const seams = ["L4E_TOOLS_DIR", "L4E_STORE_DIR", "L4E_P0_MEMORY", "L4E_BACKUP_DIR", "L4E_LMSTUDIO_BASE", "L4E_OLLAMA_BASE", "L4E_LOCK_STALE_MS"]
      .filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]}`);
    if (args.includes("--json") || args.some((a) => a.startsWith("--json="))) {
      const problems = results.filter((r) => !r.ok).length + (chain.ok ? 0 : 1);
      console.log(JSON.stringify({ checked: results.length, problems, chain, seams, results }, null, 2));
      // same contract as the human path: any issue (tool OR chain) exits 1 —
      // scripts parsing --json must not need a second signal for "doctor failed"
      if (problems) process.exitCode = 1;
      return;
    }
    let problems = 0;
    console.log(`doctor: checking ${results.length} tools\n`);
    for (const r of results) {
      // warnings (e.g. shell-opt-in manifests) print but never count as issues
      if (r.ok && !(r.warnings || []).length) { console.log(`  [ok] ${r.id}`); continue; }
      problems += r.issues.length;
      console.log(`  ${r.ok ? "[~] " : "[!] "} ${r.id}`);
      for (const i of r.issues) console.log(`      - ${i}`);
      for (const w of r.warnings || []) console.log(`      ~ ${w}`);
    }
    if (chain.ok) console.log(`  [ok] memory chain (${chain.entries} entries, ${chain.anchored} chained)`);
    else { problems++; console.log(`  [!] memory chain\n      - BROKEN at line ${chain.brokenAt} — memory.jsonl was edited, deleted or inserted outside remember()`); }
    if (seams.length) console.log(`  seams active: ${seams.join("  ")}`);
    console.log(`\ndoctor: ${problems} issue(s) found`);
    if (problems) process.exitCode = 1;
  },
  async idea(args) {
    const sub = args[0];
    if (sub === "add") {
      const opt = parseFlags(args.slice(2));
      if (!args[1] || args[1].startsWith("--")) { console.error('usage: belt idea add "title" [--complexity low|med|high] [--mvp "..."] [--eta "2h"]'); process.exitCode = 1; return; }
      // same enum the dashboard and MCP enforce (lib/validate) — a typo'd
      // complexity sorts wrong in idea next and never surfaces
      if (opt.complexity && !lib.isIdeaComplexity(opt.complexity)) {
        console.error(`complexity must be one of: ${lib.IDEA_COMPLEXITIES.join(", ")}`); process.exitCode = 1; return;
      }
      const i = lib.addIdea({ title: args[1], ...opt });
      console.log(`saved ${i.id}: ${i.title}`);
    } else if (sub === "list") {
      const ideas = lib.loadIdeas().ideas;
      if (!ideas.length) { console.log('no ideas yet — belt idea add "..."'); return; }
      for (const i of ideas)
        console.log(`${pad(i.id, 14)} [${pad(i.status, 8)}] ${i.title}${i.complexity ? `  (cx:${i.complexity}${i.eta ? `, eta:${i.eta})` : ")"}` : ""}`);
    } else if (sub === "next") {
      const i = lib.ideaNext();
      if (!i) { console.log('no ideas with status "new" — belt idea add "..."'); return; }
      console.log(`${i.id}  [${i.status}]  ${i.title}`);
      console.log(`  complexity: ${i.complexity ?? "?"}${i.eta ? `   eta: ${i.eta}` : ""}`);
      if (i.mvp) console.log(`  mvp: ${i.mvp}`);
      if (i.notes) console.log(`  notes: ${i.notes}`);
      const acts = i.linkedActions || [];
      if (!acts.length) console.log("  linked actions: (none)");
      else {
        console.log("  linked actions:");
        for (const a of acts) console.log(`    - ${a.tool}:${a.action} (${a.linkedAt})`);
      }
    } else if (sub === "show") {
      const i = lib.loadIdeas().ideas.find((x) => x.id === args[1]);
      if (!i) { console.error("no such idea"); process.exitCode = 1; return; }
      console.log(JSON.stringify(i, null, 2));
    } else if (sub === "link") {
      if (!args[1] || !args[2]) { console.error("usage: belt idea link <idea-id> <tool-id> [action]"); process.exitCode = 1; return; }
      const i = lib.linkIdea(args[1], args[2], args[3] || "use");
      if (!i) { console.error("usage: belt idea link <idea-id> <tool-id> <action>"); process.exitCode = 1; return; }
      console.log(`linked ${args[2]}:${args[3] || "use"} -> ${i.id}`);
    } else if (sub === "build") {
      // a flag in the id slot would be dispatched as the id: `idea build --async`
      // (no id) re-spawns itself detached, forever — reject flags here
      if (!args[1] || args[1].startsWith("--")) { console.error("usage: belt idea build <idea-id> [--dry-run] [--async] [--no-verify]"); process.exitCode = 1; return; }
      const dryRun = args.includes("--dry-run");
      const noVerify = args.includes("--no-verify");
      // same live-marker guard the dashboard enforces — two terminals (or CLI +
      // dashboard) must not run concurrent builds of one idea and interleave
      // marker writes (last writer wins on contradictory evidence)
      const cur = lib.loadIdeas().ideas.find((x) => x.id === args[1]);
      const bp = cur?.build;
      if (!dryRun && bp && ["generating", "verifying", "executing"].includes(bp.phase)
        && Date.now() - Date.parse(bp.startedAt || 0) < 45 * 60 * 1000) {
        console.error(`a build is already in flight (${bp.phase}, started ${bp.startedAt}) — if that build crashed, reset with: belt idea status ${args[1]} new (note: reset does not cancel a genuinely running build)`);
        process.exitCode = 1; return;
      }
      if (args.includes("--async") && !dryRun) {
        const pid = dispatchBuild(args[1], noVerify ? ["--no-verify"] : []);
        console.log(`build dispatched (pid ${pid}) — watch: belt idea show ${args[1]} | type: belt logs build-${args[1]} 100`);
        return;
      }
      if (!dryRun) console.log(`handing to drive-app-builder (full local build${noVerify ? "" : " + compile verification"} — minutes; Ctrl+C leaves a stale marker — clear with: belt idea status ${args[1]} new)…`);
      const r = await lib.buildIdea(args[1], { dryRun, verify: !noVerify, onLog: (m) => console.log(m) });
      if (!r.ok) { console.error(r.message); process.exitCode = 1; return; }
      if (r.dryRun && r.via === "linkedActions") {
        console.log(`dry run — would execute ${r.actions.length} linked action(s):\n--- prompt ---\n${r.prompt}\n--------------`);
        for (const a of r.actions) console.log(`  ${a.tool} : ${a.action}${a.rest ? "  [REST POST]" : "  [manual]"}`);
      } else if (r.dryRun) {
        console.log(`dry run — would POST to ${r.target ?? "drive-app-builder (NOT registered — nothing to POST to)"}:\n--- prompt ---\n${r.prompt}\n--------------`);
      } else {
        console.log(r.message);
        if (r.response) console.log(JSON.stringify(r.response, null, 2).slice(0, 2000));
      }
    } else if (sub === "export") {
      if (args[1] && args[1].startsWith("--")) { console.error("usage: belt idea export [dest.json]"); process.exitCode = 1; return; }
      const dest = args[1] || path.join(lib.OUTPUTS_DIR, "ideas-export.json");
      fs.mkdirSync(path.dirname(path.resolve(dest)), { recursive: true });
      fs.writeFileSync(dest, JSON.stringify(lib.loadIdeas(), null, 2) + "\n");
      console.log(`exported ${lib.loadIdeas().ideas.length} ideas -> ${dest}`);
    } else if (sub === "import") {
      if (!args[1] || !fs.existsSync(args[1])) { console.error("usage: belt idea import <file.json>"); process.exitCode = 1; return; }
      let incoming;
      try { incoming = JSON.parse(fs.readFileSync(args[1], "utf8")); }
      catch { console.error(`${args[1]} is not valid JSON`); process.exitCode = 1; return; }
      if (!Array.isArray(incoming.ideas)) { console.error("file has no ideas[] array"); process.exitCode = 1; return; }
      // S3: linkedActions are executable routes (idea build POSTs to them) —
      // an imported file is untrusted, so actions are quarantined (stripped)
      // unless --trust, and even then each action's tool must exist in the
      // registry. The strip count is printed — no silent round-trip loss.
      const trust = args.includes("--trust");
      const knownTools = trust ? new Set(lib.loadTools().map((t) => t.id)) : null;
      // RMW under the same cross-process lock addIdea uses — a concurrent
      // `belt idea add` mid-import would otherwise be silently clobbered
      const { added, skipped, stripped, invalid } = lib.withIdeasLock(() => {
        const store = lib.loadIdeas();
        const have = new Set(store.ideas.map((i) => i.id));
        let added = 0, skipped = 0, stripped = 0, invalid = 0;
        for (const i of incoming.ideas) {
          // Entries without a string id brick `belt idea list` (pad(i.id)) and
          // make linkIdea/setIdeaStatus find() the wrong idea — refuse them.
          if (!i || typeof i.id !== "string") { skipped++; continue; }
          if (typeof i.title !== "string") i.title = "";
          // a non-string/unknown status bricks `idea list` (padEnd), and an
          // imported build marker (esp. future startedAt) wedges the in-flight
          // guard forever — import is idea content, not live build state
          if (typeof i.status !== "string" || !["new", "noted", "building", "built", "dropped"].includes(i.status)) i.status = "new";
          // the build marker is stripped below, so "building" would strand the
          // idea in a state with no live build behind it
          if (i.status === "building") i.status = "new";
          // a non-array linkedActions crashes linkIdea (push is not a function)
          if (!Array.isArray(i.linkedActions)) i.linkedActions = [];
          if (!trust) {
            stripped += i.linkedActions.length;
            i.linkedActions = [];
          } else {
            const kept = i.linkedActions.filter((a) => a && typeof a.tool === "string" && knownTools.has(a.tool));
            invalid += i.linkedActions.length - kept.length;
            i.linkedActions = kept;
          }
          delete i.build;
          if (!have.has(i.id)) { store.ideas.push(i); added++; have.add(i.id); } // in-file dupes too
        }
        lib.writeJson(lib.IDEAS_FILE, store);
        return { added, skipped, stripped, invalid };
      });
      const notes = [
        `${incoming.ideas.length - added - skipped} already present`,
        skipped ? `${skipped} skipped: missing id` : "",
        stripped ? `${stripped} linkedActions stripped (untrusted import — re-import with --trust to keep)` : "",
        invalid ? `${invalid} linkedActions dropped: unknown tool` : "",
      ].filter(Boolean).join(", ");
      console.log(`imported ${added} new idea(s) (${notes})`);
    } else if (sub === "status") {
      if (!args[2]) { console.error("usage: belt idea status <idea-id> <new-status>"); process.exitCode = 1; return; }
      const st = args[2];
      // same enum the dashboard and MCP enforce (lib/validate) — a typo'd
      // status strands the idea with no path left to fix it
      if (!lib.isIdeaStatus(st)) {
        console.error(`status must be one of: ${lib.IDEA_STATUSES.join(", ")}`); process.exitCode = 1; return;
      }
      const i = lib.setIdeaStatus(args[1], st);
      if (!i) { console.error("usage: belt idea status <idea-id> <new-status>"); process.exitCode = 1; return; }
      console.log(`${i.id} -> ${i.status}`);
    } else { console.error("usage: belt idea add|list|next|show|link|status ..."); process.exitCode = 1; }
  },
  async logs([id, n]) {
    if (!id) { console.error("usage: belt logs <id> [n]"); process.exitCode = 1; return; }
    const p = lib.toolLogPath(id);
    if (!fs.existsSync(p)) { console.log(`no log yet for "${id}" (${p}) — start it with: belt start ${id}`); return; }
    const tail = await lib.tailLog(id, Number(n) || 40);
    if (!tail) { console.log(`log exists but is empty: ${p}`); return; }
    const lines = tail.split("\n");
    console.log(`# ${p} — last ${lines.length} line(s)\n`);
    for (const l of lines) console.log(l);
  },
  async route(args) {
    const noLlm = args.includes("--no-llm");
    const wish = args.filter((a) => !a.startsWith("--")).join(" ");
    if (!wish) { console.error('usage: belt route "what I want to do" [--no-llm]'); process.exitCode = 1; return; }
    const r = await lib.routeWish(wish, { useLlm: !noLlm });
    console.log(`pick: ${r.tool ?? "(none)"}  [${r.method}${r.model ? ` via ${r.model}` : ""}]`);
    if (r.why) console.log(`why:  ${r.why}`);
    if (r.llmNote) console.log(`note: ${r.llmNote}`);
    if (r.alternatives?.length) console.log(`alts: ${r.alternatives.join(", ")}`);
    if (r.ranked?.length) {
      console.log("\nlexical ranking:");
      for (const x of r.ranked.slice(0, 5)) console.log(`  ${String(x.score).padStart(3)}  ${pad(x.id, 18)} ${x.hits.join(",")}`);
    }
    if (!r.tool) { console.error("no tool matched — belt list to see the catalog"); process.exitCode = 1; }
  },
  async do(args) {
    const dryRun = args.includes("--dry-run");
    const wish = args.filter((a) => !a.startsWith("--")).join(" ");
    if (!wish) { console.error('usage: belt do "what I want" [--dry-run] [--no-llm] [--no-build]'); process.exitCode = 1; return; }
    let r;
    try { r = await lib.doWish(wish, { useLlm: !args.includes("--no-llm"), dryRun }); }
    catch (e) { console.error(`do failed: ${e.message || e}`); process.exitCode = 1; return; } // e.g. EPERM on the ideas store — clean error, not a stack dump
    console.log(`wish: "${wish}"`);
    console.log(`pick: ${r.routed.tool ?? "(none)"}  [${r.routed.method}${r.routed.model ? ` via ${r.routed.model}` : ""}]`);
    if (r.routed.why) console.log(`why:  ${r.routed.why}`);
    if (r.action === "none") { console.error("nothing fits this wish — belt list to see the catalog"); process.exitCode = 1; return; }
    if (dryRun) { console.log(`dry run — plan: ${r.action} — ${r.hint}`); return; }
    if (r.action === "idea-build") {
      if (args.includes("--no-build")) { console.log(`idea ${r.ideaId} created (not built) — ${r.hint}`); return; }
      const pid = dispatchBuild(r.ideaId);
      console.log(`idea ${r.ideaId} created; build dispatched (pid ${pid}) — watch: belt idea show ${r.ideaId} | type: belt logs build-${r.ideaId} 100`);
    } else console.log(`manual: ${r.hint}`);
  },
  async call(raw) {
    let autoStart = false, save = null, allowAnyFile = false;
    const args = [];
    for (let i = 0; i < raw.length; i++) {
      const a = raw[i];
      if (a === "--start") { autoStart = true; continue; }
      if (a === "--allow-any-file") { allowAnyFile = true; continue; } // Phase 3: @file is hub-contained unless waived
      if (a === "--save" || a.startsWith("--save=")) {
        save = a.startsWith("--save=") ? a.slice(7)
          : raw[i + 1] && !raw[i + 1].startsWith("--") ? raw[++i] : true;
        continue;
      }
      args.push(a);
    }
    const [id, method, p, body] = args;
    if (!id || !method) { console.error("usage: belt call <tool-id> <METHOD> <path> [json-body|@file.json] [--start] [--save [name]] [--allow-any-file]"); process.exitCode = 1; return; }
    const r = await lib.restCall(id, method, p ?? "/", body, { autoStart, allowAnyFile });
    if (r.status == null) { console.error(r.message); process.exitCode = 1; return; }
    console.log(`${r.method} ${r.url} -> ${r.status} ${r.statusText}`.trimEnd());
    if (r.body != null && r.body !== "")
      console.log(typeof r.body === "string" ? r.body : JSON.stringify(r.body, null, 2));
    if (save && r.body != null && r.body !== "") {
      const rawName = typeof save === "string" ? save
        : `call-${id}-${String(method).toLowerCase()}${p || "/"}-${lib.nowIso().slice(0, 19).replace(/[:T]/g, "-")}.json`;
      // Query strings/paths can carry Windows-invalid chars (?, *, ", |…) —
      // they must not reach writeFileSync via saveOutput.
      const name = rawName.replace(/[<>:"|?*\\/]/g, "-");
      try {
        if (fs.existsSync(path.resolve(lib.OUTPUTS_DIR, name))) console.error(`warn: overwriting existing output "${name}"`);
        console.log("saved -> " + lib.saveOutput(name, typeof r.body === "string" ? r.body : JSON.stringify(r.body, null, 2)));
      }
      catch (e) { console.error(`could not save: ${e.message}`); process.exitCode = 1; }
    }
    if (r.status >= 400) process.exitCode = 1;
  },
  async llm(args) {
    const prompt = args[0];
    if (!prompt || prompt.startsWith("--")) { console.error('usage: belt llm "prompt" [--model name] [--system "..."] [--max-tokens N]  (prompt comes first)'); process.exitCode = 1; return; }
    const opt = parseFlags(args.slice(1));
    const r = await lib.llmChat(prompt, {
      model: typeof opt.model === "string" ? opt.model : undefined,
      system: typeof opt.system === "string" ? opt.system : undefined,
      maxTokens: opt["max-tokens"] ? Number(opt["max-tokens"]) : undefined,
    });
    if (!r.ok) { console.error(r.message); process.exitCode = 1; return; }
    console.log(r.text);
  },
  remember(args) {
    // accepts "--tool x" and "--tool=x" (parseFlags parity) — the = form used
    // to land inside the remembered text with no tag at all
    const flag = (name) => {
      const i = args.findIndex((a) => a === name || a.startsWith(name + "="));
      if (i < 0) return null;
      if (args[i].length > name.length + 1) return { drop: [i], v: args[i].slice(name.length + 1) };
      return args[i + 1] && !args[i + 1].startsWith("--") ? { drop: [i, i + 1], v: args[i + 1] } : null;
    };
    const t = flag("--tool"), k = flag("--kind");
    const drop = new Set([...(t ? t.drop : []), ...(k ? k.drop : [])]);
    const text = args.filter((_, i) => !drop.has(i)).join(" ");
    if (!text) { console.error('usage: belt remember "text" [--tool id] [--kind label]'); process.exitCode = 1; return; }
    const r = lib.remember(text, "belt", { tool: t?.v || null, kind: k?.v || null, actor: "cli" });
    console.log(`remembered${t?.v ? ` [tool:${t.v}]` : ""}${k?.v ? ` [kind:${k.v}]` : ""}${r.mirrored ? " (mirrored to P0 memory hub)" : ""}.`);
  },
  memory(args) {
    const flag = (name) => {
      const i = args.findIndex((a) => a === name || a.startsWith(name + "="));
      if (i < 0) return null;
      if (args[i].length > name.length + 1) return { drop: [i], v: args[i].slice(name.length + 1) };
      return args[i + 1] && !args[i + 1].startsWith("--") ? { drop: [i, i + 1], v: args[i + 1] } : null;
    };
    const g = flag("--grep"), t = flag("--tool");
    const skip = new Set();
    for (const f of [g, t]) if (f) for (const i of f.drop) skip.add(i);
    const n = Number(args.filter((a, i) => !skip.has(i))[0]) || (g || t ? 1000 : 20);
    let entries = lib.memoryTail(n, { tool: t?.v || null });
    if (g) entries = entries.filter((e) => String(e.text || "").toLowerCase().includes(g.v.toLowerCase()));
    if (!entries.length) { console.log(g || t ? `no memory entries matching filters` : "memory log is empty"); return; }
    for (const e of entries) console.log(`[${e.at}]${e.tool ? ` [${e.tool}]` : ""}${e.kind ? ` (${e.kind})` : ""} ${e.text}`);
  },
  output(args) {
    const sub = args[0];
    if (sub === "save") {
      if (!args[1]) { console.error("usage: belt output save <name> [source-file]"); process.exitCode = 1; return; }
      let content = args.slice(2).join(" ") + "\n";
      if (args[2] && fs.existsSync(args[2])) content = fs.readFileSync(args[2], "utf8");
      try { console.log("saved -> " + lib.saveOutput(args[1], content)); }
      catch (e) { console.error(`could not save: ${e.message}`); process.exitCode = 1; }
    } else if (sub === "list") {
      const files = lib.listOutputs();
      if (!files.length) { console.log("no outputs yet"); return; }
      for (const f of files) console.log("  " + f);
    } else if (sub === "copy") {
      if (!args[1]) { console.error("usage: belt output copy <name>"); process.exitCode = 1; return; }
      // same containment guard saveOutput enforces — don't be a path oracle
      const src = path.resolve(lib.OUTPUTS_DIR, args[1]);
      if (!src.startsWith(lib.OUTPUTS_DIR + path.sep)) { console.error("output name escapes the store"); process.exitCode = 1; return; }
      if (!fs.existsSync(src)) { console.error("no such output"); process.exitCode = 1; return; }
      console.log(src);
    } else { console.error("usage: belt output save|list|copy ..."); process.exitCode = 1; }
  },
  add(args) {
    const r = spawnSync(process.execPath, [path.join(lib.HUB, "scripts", "belt-add.mjs"), ...args], { stdio: "inherit" });
    process.exitCode = r.status ?? 1;
  },
  orchestrate(args) {
    // thin passthrough (belt_add precedent): the pool lives in scripts/orchestrate.mjs
    const r = spawnSync(process.execPath, [path.join(lib.HUB, "scripts", "orchestrate.mjs"), ...args], { stdio: "inherit" });
    process.exitCode = r.status ?? 1;
  },
  serve() {
    // foreground dashboard — Ctrl+C to stop
    const r = spawnSync(process.execPath, [path.join(lib.HUB, "serve.mjs")], { stdio: "inherit" });
    process.exitCode = r.status ?? 1;
  },
  async backends(args) {
    const [sub, ...rest] = args;
    if (sub === "key") { console.log(lib.registrationKey()); return; }
    if (!sub || sub === "list") {
      const bs = lib.loadBackends().backends.map(lib.redactBackend);
      if (!bs.length) { console.log("no registered backends — connection point: POST /connect/backend with x-belt-register key (belt backends key)"); return; }
      for (const b of bs)
        console.log(`${b.id}  [${b.state}]  ${b.name}  ${b.baseUrl}  models=${(b.models || []).length}` +
          (b.lastProbe && b.lastProbe.ok === false ? `  lastProbe FAILED: ${b.lastProbe.error}` : ""));
      return;
    }
    if (sub === "approve" || sub === "disable") {
      const b = sub === "approve" ? lib.approveBackend(rest[0]) : lib.disableBackend(rest[0]);
      if (!b) { console.error(`no backend "${rest[0] || "?"}"`); process.exitCode = 1; return; }
      console.log(`${b.id} -> ${b.state}`);
      // security-relevant state change: an approved backend may receive prompts
      lib.remember(`backend ${b.id} (${b.name} ${b.baseUrl}) ${b.state === "approved" ? "APPROVED — joins llmChat ladder" : "disabled"}`, "cli", { actor: "cli", kind: "security" });
      return;
    }
    if (sub === "remove") {
      const b = lib.removeBackend(rest[0]);
      if (!b) { console.error(`no backend "${rest[0] || "?"}"`); process.exitCode = 1; return; }
      console.log(`removed ${b.id}`);
      return;
    }
    if (sub === "probe") {
      const r = await lib.probeBackendById(rest[0]);
      console.log(r.ok ? `${rest[0]}: ok — ${r.models.join(", ") || "(no models)"}` : `${rest[0]}: ${r.message || r.error}`);
      if (!r.ok) process.exitCode = 1;
      return;
    }
    if (sub === "register") {
      // operator-side registration — same validation/probe as /connect/backend,
      // just no key needed (you already own the machine)
      const r = await lib.registerBackend({ name: rest[0], baseUrl: rest[1], key: rest[2] });
      console.log(r.ok ? r.note : `refused: ${r.message}`);
      if (!r.ok) process.exitCode = 1;
      return;
    }
    if (sub === "scan") {
      // auto-config: read-only LAN sweep for OpenAI-compatible endpoints.
      // --approve auto-trusts ONLY private/Tailscale hits; everything else waits.
      const subnets = args.filter((a) => a.startsWith("--subnet=")).map((a) => a.slice(9));
      const portsArg = args.find((a) => a.startsWith("--ports="));
      const ports = portsArg ? portsArg.slice(8).split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536) : undefined;
      if (portsArg && !ports.length) { console.error("no valid ports in --ports="); process.exitCode = 1; return; }
      const r = await lib.scanNetwork({ subnets, ports, approve: args.includes("--approve") });
      if (!r.ok) { console.error(`scan refused: ${r.message}`); process.exitCode = 1; return; }
      console.log(`scanned ${r.scanned} endpoints (${r.subnets.join(", ")}) — ${r.results.length} LLM server(s) found`);
      for (const b of r.results)
        console.log(`  ${b.updated ? "updated" : "new"} ${b.id}  [${b.state}]  ${b.baseUrl}  models=${(b.models || []).length}${b.state === "pending" ? "  (approve: belt backends approve " + b.id + ")" : ""}`);
      if (r.results.some((b) => b.state === "pending"))
        console.log("pending hits are inert until approved — approve is operator-only by design");
      return;
    }
    console.error("usage: belt backends list|key|register <name> <baseUrl> [key]|approve <id>|disable <id>|remove <id>|probe <id>|scan [--subnet ip|cidr] [--ports a,b] [--approve]");
    process.exitCode = 1;
  },
  async test([id]) {
    // S2: test.argv (shell:false) is preferred; test.cmd survives only behind
    // test.shell:true opt-in, same contract as run
    const runTest = (t, cwd, { inherit }) => {
      const stdio = inherit ? "inherit" : "pipe";
      if (Array.isArray(t.test.argv) && t.test.argv.length) {
        const [exe, ...rest] = lib.resolveSpawnArgv(t.test.argv, cwd);
        return spawnSync(exe, rest, { cwd, stdio, encoding: inherit ? null : "utf8", timeout: 600000, env: { ...process.env, ...(t.test.env || {}) } });
      }
      if (t.test.shell === true && t.test.cmd)
        return spawnSync(t.test.cmd, { cwd, shell: true, stdio, encoding: inherit ? null : "utf8", timeout: 600000 });
      return null;
    };
    const hasTest = (t) => (Array.isArray(t.test?.argv) && t.test.argv.length) || (t.test?.shell === true && t.test?.cmd);
    if (id === "--all") {
      const tools = lib.loadTools().filter(hasTest);
      console.log(`running ${tools.length} tool suites (this can take minutes)…\n`);
      const results = [];
      for (const t of tools) {
        const cwd = path.resolve(lib.HUB, t.path, t.test.cwd || ".");
        // bounded: a hung tool suite used to hang `belt test --all` forever
        // (the timeout kills the direct child — the suite's own child
        // may still be orphaned, but the belt no longer waits on it)
        const r = runTest(t, cwd, { inherit: false });
        const timedOut = r.error?.code === "ETIMEDOUT";
        const tail = timedOut ? "TIMED OUT after 10 min" : (r.stdout || r.stderr || "").trim().split(/\r?\n/).slice(-1)[0] || "";
        results.push({ id: t.id, ok: !timedOut && r.status === 0, tail });
        console.log(`${r.status === 0 ? "✅" : "❌"} ${t.id}: ${tail}`);
      }
      const bad = results.filter((x) => !x.ok).length;
      console.log(`\n${results.length - bad}/${results.length} suites green`);
      lib.writeJson(path.join(lib.STORE, "test-results.json"), { at: lib.nowIso(), green: results.length - bad, total: results.length, results });
      process.exitCode = bad ? 1 : 0;
      return;
    }
    if (id) {
      const t = lib.findTool(id);
      if (!t) { console.error(`no tool "${id}"`); process.exitCode = 1; return; }
      if (!hasTest(t)) { console.error(`tool "${id}" has no test.argv (or test.cmd with test.shell:true) — add one to ${t.__file}`); process.exitCode = 1; return; }
      const cwd = path.resolve(lib.HUB, t.path, t.test.cwd || ".");
      console.log(`running ${id} tests: ${(t.test.argv || [t.test.cmd]).join(" ")}  (cwd: ${cwd})\n`);
      const r = runTest(t, cwd, { inherit: true });
      if (r.error?.code === "ETIMEDOUT") {
        console.error(`\n${id} tests timed out after 10 min — killed (the suite's own child may still be running orphaned)`);
        process.exitCode = 1;
        return;
      }
      console.log(`\n${id} tests exit ${r.status}`);
      process.exitCode = r.status ?? 1;
      return;
    }
    const r = spawnSync(process.execPath, ["--test", path.join(lib.HUB, "test", "belt.test.mjs")], { stdio: "inherit" });
    process.exitCode = r.status ?? 1;
  },
  async report() {
    const s = await lib.statusAll();
    const d = await lib.doctorAll();
    const ideas = lib.loadIdeas().ideas;
    const lines = [
      `# Belt report — ${new Date().toLocaleString()}`,
      ``,
      `## Backends`,
      ...s.backends.map((b) => `- ${b.up ? "UP" : "DOWN"} ${b.label} (${b.detail})`),
      ``,
      `## Tools`,
      ...s.tools.map((t) => `- ${t.running ? "running" : "off"} ${t.id}${t.detail ? ` — ${t.detail}` : ""}`),
      ``,
      `## Doctor`,
      ...d.map((r) => r.ok ? `- ok ${r.id}` : `- **${r.id}**: ${r.issues.join("; ")}`),
      ``,
      ...(fs.existsSync(path.join(lib.STORE, "test-results.json"))
        ? (() => {
            const tr = lib.readJson(path.join(lib.STORE, "test-results.json"));
            if (!tr?.results) return [`## Tool suites (last run unreadable — rerun: belt test --all)`, ``];
            return [`## Tool suites (last run ${tr.at})`, ...tr.results.map((r) => `- ${r.ok ? "✅" : "❌"} ${r.id}: ${r.tail}`), ``];
          })()
        : []),
      `## Ideas (${ideas.filter((i) => i.status === "new").length} new / ${ideas.length} total)`,
      ...ideas.map((i) => `- [${i.status}] ${i.title}${i.complexity ? ` (${i.complexity}, ${i.eta || "?"})` : ""}`),
      ``,
      `## Recent memory`,
      ...lib.memoryTail(5).map((e) => `- ${e.at}: ${e.text}`),
      ``,
    ];
    const dest = lib.saveOutput(`report-${lib.nowIso().slice(0, 10)}.md`, lines.join("\n"));
    console.log(dest);
  },
  json() {
    console.log(JSON.stringify({
      generatedAt: lib.nowIso(),
      tools: lib.loadTools(),
      ideas: lib.loadIdeas().ideas,
      backends: lib.BACKENDS,
    }, null, 2));
  },
};

const [cmd, ...rest] = process.argv.slice(2);
if (Object.prototype.hasOwnProperty.call(commands, cmd)) {
  try { await commands[cmd](rest); }
  catch (e) { console.error(`belt ${cmd}: ${(e && e.message) || e}`); process.exitCode = 1; } // clean line, not a stack dump (EPERM stores, EISDIR dests, …)
} else { console.log(`belt — Live4Ever tool belt

usage:
  belt list [--json] | info <id> | start <id|--all> | stop <id|--all> | status [--json] | doctor
  belt watch [secs] :: live one-line status loop
  belt backup :: snapshot hub state to backups/belt-<timestamp>/
  belt logs <id> [n]
  belt call <tool-id> <METHOD> <path> [json-body|@file.json] [--start] [--save [name]]
  belt route "what I want to do" [--no-llm]   :: wish -> best tool (LLM-assisted, lexical fallback)
  belt do "what I want" [--dry-run] [--no-llm] [--no-build]  :: wish -> route -> idea + detached build (app-builder) or call hint
  belt llm "prompt" [--model name] [--system "..."] [--max-tokens N]
  belt idea add "title" [--complexity X] [--mvp "..."] [--eta X]
  belt idea list | next | show <id> | link <id> <tool> <action> | status <id> <state> | build <id> [--dry-run] [--async] [--no-verify] | export [file] | import <file>
  belt remember "text" [--tool id] [--kind label] | belt memory [n] [--grep text] [--tool id]
  belt output save <name> [file] | list | copy <name>
  belt add <path> [--id slug] [--port N] [--write]  :: draft a manifest for a new project
  belt orchestrate plan|run|status|collect [--queue f] [--jobs N] [--dry-run] [--run id]  :: queue-driven worker pool
  belt backends list|key|register <name> <url> [key]|approve <id>|disable <id>|remove <id>|probe <id>  :: external LLM backend registry
  belt serve   :: web dashboard on :4810 (foreground)
  belt test [<id>|--all] :: self-test, one tool's suite, or all suites
  belt json`); process.exitCode = 1; } // unknown command is an error, not a success
