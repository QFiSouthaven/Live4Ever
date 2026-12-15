/**
 * test/ui-tools.test.mjs — the Tools tab's cards (W-tools package).
 *
 * Pins: the built page carries the tools acts + the hints-layer markup the tab
 * renders (hint-block, capabilities/notes/health/tags) with no literal "${"
 * surviving; the client source stays CSP-safe (no external hrefs, no
 * template-literal leakage); the client's render() actually works when executed
 * headlessly (running-first sort, tag pills, escaped hint content, health as
 * text not a link); the optimistic start/stop label swap restores on both the
 * resolve and the reject path; and /api/state really does carry the hints
 * fields for every registered tool.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPage } from "../ui/page.mjs";
import { tab } from "../ui/tabs/tools.mjs";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * Evaluate the tab's client script against stub L4E/document; returns {reg,
 * host}. `overrides` replaces L4E members (post/busy) for the action tests —
 * the client closes over whatever L4E it was handed, so the stub must go in
 * here rather than onto a global.
 */
function loadClient(overrides = {}) {
  const host = { innerHTML: "" };
  const doc = { getElementById: (id) => (id === "tools" ? host : null) };
  let reg = null;
  const L4E = {
    registerTab(r) { reg = r; },
    esc: (s) => String(s == null ? "" : s),
    post() { return Promise.resolve({ ok: true, message: "ok" }); },
    busy(el, p) { return p; },
    ...overrides,
  };
  new Function("L4E", "document", tab.client())(L4E, doc);
  assert.ok(reg && reg.id === "tools", "tools tab registered its client");
  return { reg, host };
}

test("built page: tools acts + hints-layer markup, no literal dollar-brace", () => {
  const token = "a".repeat(64);
  const html = buildPage({ token, nonce: "TESTNONCE" });
  assert.ok(html.includes('data-act="tools-start"'), "tools-start act present");
  assert.ok(html.includes("hint-block"), "hint-block class present in the built page");
  for (const field of ["capabilities", "notes", "health", "tags"]) {
    assert.ok(html.includes(field), `client source never references state field ${field}`);
  }
  assert.ok(!html.includes("${"), "literal ${ survived into the built page");
  assert.ok(html.includes('id="tab-tools"') && html.includes('id="nbadge-tools"'), "tools section + badge slot");
  // scoped CSS only (UI-CONTRACT §3/#6): every tools rule is anchored on the section
  const css = tab.css().replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = css.split("}").map((r) => r.trim()).filter((r) => r.includes("{"));
  assert.ok(rules.length >= 6, `tools css has scoped rules (found ${rules.length})`);
  for (const rule of rules) {
    assert.match(rule, /^#tab-tools\s/, `unscoped tools css selector: ${rule}`);
  }
});

test("tools client source: ES5 house style, CSP-safe, health never a link", () => {
  const src = tab.client();
  assert.ok(!src.includes("`"), "client source contains a backtick");
  assert.ok(!src.includes("${"), "client source contains a template interpolation");
  assert.ok(!/href\s*=/.test(src), "client builds an href — CSP default-src 'none' forbids navigating out");
  assert.ok(!/https?:\/\//.test(src), "no literal external URL in client source");
  assert.ok(/L4E\.busy\(/.test(src), "start/stop stays on the L4E.busy optimistic primitive");
  assert.ok(/starting/.test(src) && /stopping/.test(src), "in-flight button label swap");
});

test("tools render(): running-first sort, tag pills, escaped hint block, health as text", () => {
  const { reg, host } = loadClient();
  reg.render({
    tools: [
      { id: "bravo", name: "Bravo", running: false, canRun: true, status: "stopped", summary: "b",
        tags: ["apl", " llm "], capabilities: ["does <b>things</b>", "  "], notes: "gotcha & caution",
        health: "http://127.0.0.1:8766/health" },
      { id: "alpha", name: "Alpha", running: true, canRun: true, status: "running", summary: "a",
        tags: [], capabilities: [], notes: "", health: null },
    ],
  });
  const html = host.innerHTML;
  assert.ok(html.indexOf("alpha") < html.indexOf("bravo"), "running tools sort before stopped ones");
  assert.ok(html.includes('class="tools-tags"'), "tag pill row rendered");
  assert.ok(html.includes('<span class="pill tools-tag">apl</span>'), "tag rendered as a small pill");
  assert.ok(html.includes('class="hint-block"'), "hint-block rendered for the tool with hints");
  assert.ok(html.includes("<li>does &lt;b&gt;things&lt;/b&gt;</li>"), "capabilities rendered as escaped bullets");
  assert.ok(html.includes("gotcha &amp; caution"), "notes line rendered escaped");
  assert.ok(html.includes("http://127.0.0.1:8766/health"), "health URL present");
  assert.ok(!/<a[\s>]/.test(html), "health is muted text, never a clickable external link");
  assert.ok(!html.includes("<b>things</b>"), "manifest strings are escaped before innerHTML");
  // the hint-free tool renders no empty hint-block, and the badge counts running
  assert.equal(html.split('class="hint-block"').length - 1, 1, "only the tool with hints gets a hint-block");
  assert.equal(reg.badge({ tools: [{ running: true }, { running: false }] }), 1, "badge = running count");
  assert.equal(reg.badge({ tools: [{ running: false }] }), null, "badge hidden at zero");
  // empty registry keeps the empty-state line
  reg.render({ tools: [] });
  assert.match(host.innerHTML, /no tools registered/);
});

test("tools start/stop: label swaps while in flight and restores on settle", async () => {
  const calls = [];
  let settle = null;
  const { reg } = loadClient({
    post(path, body) {
      calls.push([path, body]);
      return new Promise((resolve, reject) => { settle = { resolve, reject }; });
    },
    busy(el, p) {
      el.disabled = true;
      return p.then((j) => { el.disabled = false; return j; },
                    (e) => { el.disabled = false; throw e; });
    },
  });
  const el = {
    disabled: false, textContent: "Start",
    getAttribute(a) { return a === "data-toggle" ? "start" : "prompt-enhancer"; },
  };
  const p = reg.onAction("tools-start", el, {});
  assert.equal(el.textContent, "starting…", "start shows starting… while in flight");
  assert.equal(el.disabled, true, "button pinned by L4E.busy");
  settle.resolve({ ok: true, message: "started" });
  assert.equal((await p).message, "started", "the envelope reaches the shell toast");
  assert.equal(el.textContent, "Start", "label restored after settle");
  assert.equal(el.disabled, false, "button released after settle");
  assert.deepEqual(calls, [["/api/start", { id: "prompt-enhancer" }]], "start posts to /api/start");

  const el2 = {
    disabled: false, textContent: "Stop",
    getAttribute(a) { return a === "data-toggle" ? "stop" : "prompt-enhancer"; },
  };
  const p2 = reg.onAction("tools-start", el2, {});
  assert.equal(el2.textContent, "stopping…", "stop shows stopping… while in flight");
  settle.reject(new Error("port already in use"));
  await assert.rejects(() => p2, /port already in use/, "rejection still reaches the shell toast");
  assert.equal(el2.textContent, "Stop", "label restored after a failure too");
  assert.equal(el2.disabled, false, "button released after a failure");
  assert.deepEqual(calls[1], ["/api/stop", { id: "prompt-enhancer" }], "stop posts to /api/stop");
  assert.equal(reg.onAction("tools-nope", el2, {}), undefined, "foreign acts are ignored");
});

test("serve: /api/state carries the hints slice for every tool (isolated store)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-ui-tools-"));
  const storeDir = path.join(dir, "store");
  fs.mkdirSync(storeDir);
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const serve = spawn(process.execPath, [path.join(HUB, "serve.mjs")], {
    env: { ...process.env, PORT: String(port), L4E_STORE_DIR: storeDir }, stdio: "ignore",
  });
  try {
    const up = async () => {
      for (let i = 0; i < 50; i++) {
        try {
          await new Promise((res, rej) => { const s = net.connect(port, "127.0.0.1", () => { s.end(); res(); }); s.on("error", rej); });
          return true;
        } catch { await new Promise((r) => setTimeout(r, 100)); }
      }
      return false;
    };
    assert.ok(await up(), "serve did not come up on the reserved port");
    const base = `http://127.0.0.1:${port}`;
    const token = fs.readFileSync(path.join(storeDir, "dashboard.token"), "utf8").trim();
    const st = await (await fetch(base + "/api/state", { headers: { "x-belt-token": token } })).json();
    assert.ok(Array.isArray(st.tools) && st.tools.length > 0, "state.tools non-empty");
    for (const t of st.tools) {
      assert.ok(Array.isArray(t.capabilities), `${t.id}: capabilities must be an array`);
      assert.equal(typeof t.notes, "string", `${t.id}: notes must be a string`);
      assert.ok(Array.isArray(t.tags), `${t.id}: tags must be an array`);
      assert.ok(t.health === null || typeof t.health === "string", `${t.id}: health is a URL string or null`);
    }
    assert.ok(st.tools.some((t) => t.capabilities.length > 0), "at least one tool ships capabilities");
    assert.ok(st.tools.some((t) => t.tags.length > 0), "at least one tool ships tags");
  } finally {
    serve.kill();
  }
});
