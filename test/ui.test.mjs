/**
 * test/ui.test.mjs — the tabbed dashboard's foundation contract (Phase 0).
 * Pins what every fan-out worker must not break: the interpolation rules (no
 * literal "${" survives into the built page — nested-template hell guard),
 * nonce on every script tag, no external assets (CSP default-src 'none'),
 * the 8 tab sections + nav + badges, the hints toggle, the href="/logic"
 * escape hatch, and the /api/state tools-slice fields the hints layer reads.
 *
 * The standalone /logic page has its own pins in test/logic-ui.test.mjs.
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
import { buildLogicPage } from "../ui/logic-page.mjs";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TAB_IDS = ["home", "overview", "tools", "ideas", "logic", "memory", "outputs", "backends", "doctor"];

test("built pages: nonce on every script, no literal dollar-brace, no external assets", () => {
  const token = "f".repeat(64);
  const nonce = "TESTNONCE";
  const pages = { dashboard: buildPage({ token, nonce }), logic: buildLogicPage({ token, nonce }) };
  for (const [name, html] of Object.entries(pages)) {
    const scripts = html.match(/<script[^>]*>/g) || [];
    assert.ok(scripts.length >= 1, `${name}: has scripts`);
    for (const s of scripts) assert.ok(s.includes(`nonce="${nonce}"`), `${name}: script without nonce: ${s}`);
    assert.ok(!html.includes("${"), `${name}: literal \${ survived into the built page`);
    assert.ok(!/(src|href)="https?:/.test(html), `${name}: external asset reference (CSP default-src 'none')`);
    assert.ok(html.includes(token), `${name}: per-startup token not embedded`);
  }
});

test("tabbed page: 9 sections, nav links, badge slots, hints toggle, logic link", () => {
  const html = buildPage({ token: "t", nonce: "n" });
  for (const id of TAB_IDS) {
    assert.ok(html.includes(`id="tab-${id}"`), `section #tab-${id} missing`);
    assert.ok(html.includes(`data-tab="${id}"`), `data-tab=${id} missing`);
    assert.ok(html.includes(`data-nav="${id}"`), `nav link for ${id} missing`);
    assert.ok(html.includes(`id="nbadge-${id}"`), `badge slot for ${id} missing`);
  }
  assert.equal((html.match(/L4E\.registerTab/g) || []).length, TAB_IDS.length, "every tab registers");
  assert.match(html, /id="hints-toggle"/, "hints toggle button");
  assert.match(html, /href="\/logic"/, "dashboard must link to the standalone /logic page");
  // prefixed tab actions (global acts start-all/stop-all/hints-toggle live in the shell)
  for (const act of ["ov-wish", "tools-start", "ideas-build", "ideas-built", "mem-add", "be-scan", "be-approve", "be-disable"]) {
    assert.ok(html.includes(act), `action ${act} missing from the built page`);
  }
});

test("serve: dashboard page headers + /api/state tools slice (isolated store)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "belt-ui-"));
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
    const res = await fetch(base + "/");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    const csp = res.headers.get("content-security-policy") || "";
    assert.match(csp, /default-src 'none'/);
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    assert.ok(nonce, "CSP carries the script nonce");
    const html = await res.text();
    assert.ok(html.includes(token), "page embeds the per-startup token");
    assert.ok(html.includes(`nonce="${nonce}"`), "served scripts use the CSP nonce");
    assert.equal((html.match(/<script /g) || []).length, (html.match(/<script nonce="/g) || []).length,
      "every script tag on the served page is nonce'd");
    // hints-layer slice: every tool carries manifest hints fields
    const st = await (await fetch(base + "/api/state", { headers: { "x-belt-token": token } })).json();
    assert.ok(Array.isArray(st.tools) && st.tools.length > 0, "state.tools non-empty");
    for (const t of st.tools) {
      assert.ok(Array.isArray(t.capabilities), `${t.id}: capabilities must be an array`);
      assert.equal(typeof t.notes, "string", `${t.id}: notes must be a string`);
      assert.ok(Array.isArray(t.tags), `${t.id}: tags must be an array`);
      assert.ok(t.health === null || typeof t.health === "string", `${t.id}: health is a URL string or null`);
      assert.equal(typeof t.canRun, "boolean", `${t.id}: canRun stays a boolean`);
    }
  } finally {
    serve.kill();
  }
});
