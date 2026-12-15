/**
 * test/ui-logic.test.mjs — the shared neon-bar view (ui/logic-view.mjs) as it
 * lands in BOTH hosts: the Logic tab of the tabbed dashboard (prefix "logic-")
 * and the standalone GET /logic page (prefix ""). Owned by worker W-logic,
 * fan-out 2026-12-15. Run: node --test test/ui-logic.test.mjs
 *
 * The standalone page's HTTP contract stays pinned, UNCHANGED, in
 * test/logic-ui.test.mjs — this file pins the same hooks at the builder level so
 * a refactor that breaks them fails here too, plus the tab-side rules from
 * docs/UI-CONTRACT.md (prefixed ids/acts, scoped CSS, no token in tab output,
 * no literal "${" surviving into a built page).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildPage } from "../ui/page.mjs";
import { buildLogicPage } from "../ui/logic-page.mjs";
import { logicView } from "../ui/logic-view.mjs";
import { tab as logicTab } from "../ui/tabs/logic.mjs";

const TOKEN = "a".repeat(64);
const NONCE = "TESTNONCE";
const PAGE = buildPage({ token: TOKEN, nonce: NONCE });
const LOGIC = buildLogicPage({ token: TOKEN, nonce: NONCE });

/** The Logic tab's section body, as the shell assembles it. */
function tabSection(html) {
  const start = html.indexOf('<section id="tab-logic"');
  assert.ok(start >= 0, "the dashboard has a #tab-logic section");
  const end = html.indexOf("</section>", start);
  return html.slice(start, end);
}

test("logicView prefixes every id and the wish action", () => {
  const standalone = logicView({ prefix: "", host: "page", post: "function post(){}", toast: "function toast(){}" });
  const tabbed = logicView({ prefix: "logic-", host: "tab" });
  for (const bare of ["wish", "bar", "guide", "go", "status", "meta", "stage"]) {
    assert.ok(standalone.markup().includes(`id="${bare}"`), `standalone keeps the unprefixed id="${bare}"`);
    assert.ok(tabbed.markup().includes(`id="logic-${bare}"`), `the tab uses id="logic-${bare}"`);
    assert.ok(!tabbed.markup().includes(`id="${bare}"`), `the tab must not emit the unprefixed id="${bare}"`);
  }
  assert.match(standalone.markup(), /data-act="wish"/, "standalone keeps data-act=\"wish\"");
  assert.match(tabbed.markup(), /data-act="logic-wish"/, "the tab prefixes its act");
  // one implementation: both hosts carry the same flow internals
  for (const src of [standalone.client(), tabbed.client()]) {
    for (const hook of ["SEG_W", "beginBar", "actionable", "invalidated by replan", "MOCK", "renderGuide"]) {
      assert.ok(src.includes(hook), `the shared client carries ${hook}`);
    }
  }
  assert.throws(() => logicView({ prefix: "", host: "page" }), /never sees the token/,
    "the page host must bring its own token-carrying post()");
});

test("dashboard page: the Logic tab embeds the prefixed view inline (no iframe)", () => {
  const sec = tabSection(PAGE);
  for (const id of ["logic-wish", "logic-bar", "logic-guide", "logic-status", "logic-meta", "logic-go"]) {
    assert.ok(sec.includes(`id="${id}"`), `the tab section contains ${id}`);
  }
  assert.ok(sec.includes('data-act="logic-wish"'), "the wish act is prefixed");
  assert.ok(sec.includes('href="/logic"'), "the tab keeps the full-screen escape hatch");
  assert.ok(!/<iframe/i.test(PAGE), "the view is embedded inline, not framed");
  // pinned by test/ui.test.mjs: the dashboard as a whole still links to /logic
  assert.ok(PAGE.includes('href="/logic"'));
  // the standalone's unprefixed ids must not leak into the tabbed page
  for (const bare of ['id="wish"', 'id="bar"', 'id="guide"', 'id="go"', 'data-act="wish"']) {
    assert.ok(!PAGE.includes(bare), `the tabbed page must not contain the standalone hook ${bare}`);
  }
});

test("tab client: L4E runtime only — no token, no nonce, no literal dollar-brace", () => {
  const client = logicTab.client();
  assert.ok(!client.includes(TOKEN) && !/x-belt-token/.test(client), "no token in tab client source");
  assert.ok(!client.includes(NONCE) && !/nonce/.test(client), "no nonce in tab client source");
  assert.ok(!client.includes("${") && !client.includes("`"), "ES5 house style: no template syntax");
  assert.ok(client.includes("L4E.post"), "the tab posts through the shell runtime");
  assert.ok(client.includes("L4E.toast"), "the tab toasts through the shell runtime");
  assert.ok(client.includes("L4E.registerTab"), "the tab registers with the shell");
  assert.ok(client.includes("onShow"), "onShow renders the guide on activation");
  assert.equal(logicTab.poll, false, "the Logic tab never polls");
});

test("tab CSS is scoped to #tab-logic (keyframes excepted)", () => {
  const css = logicTab.css().replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [...css.matchAll(/([^{}]+)\{/g)]
    .map((m) => m[1].trim().replace(/\s+/g, " "))
    .filter((s) => s && s !== "from" && s !== "to" && !s.startsWith("@keyframes"));
  assert.ok(selectors.length > 10, `found real selectors (${selectors.length})`);
  for (const sel of selectors) {
    for (const part of sel.split(",")) {
      assert.match(part.trim(), /^#tab-logic\b/, `unscoped tab selector: ${part.trim()}`);
    }
  }
});

test("standalone page: every hook pinned by test/logic-ui.test.mjs survives the refactor", () => {
  assert.match(LOGIC, /id="wish"/, "search bar input");
  assert.match(LOGIC, /data-act="wish"/, "wish button");
  assert.match(LOGIC, /id="bar"/, "the neon bar element");
  assert.match(LOGIC, /id="guide"/, "the step-guide container");
  assert.match(LOGIC, /invalidated by replan/, "stale steps render the replan note");
  assert.ok(LOGIC.includes(TOKEN), "the page embeds the per-startup token");
  assert.ok(LOGIC.includes(`<script nonce="${NONCE}">`), "the inline script carries the CSP nonce");
  assert.ok(!/<(?:script|link|img)[^>]+(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(LOGIC),
    "no external assets (CSP default-src 'none')");
  // the standalone keeps its own token-carrying post() and its own toast element
  assert.match(LOGIC, /x-belt-token/, "the standalone posts with the token header itself");
  assert.match(LOGIC, /id="toast"/, "the standalone owns its toast element");
  assert.ok(!LOGIC.includes("L4E."), "the standalone has no shell runtime to lean on");
  assert.ok(!LOGIC.includes('id="logic-'), "the standalone keeps unprefixed ids (the /api/logic-wish route is not an id)");
});

test("built pages: no literal dollar-brace, nonce on every script, no external assets", () => {
  for (const [name, html] of [["dashboard", PAGE], ["logic", LOGIC]]) {
    assert.ok(!html.includes("${"), `${name}: literal dollar-brace survived into the built page`);
    const scripts = html.match(/<script[^>]*>/g) || [];
    assert.ok(scripts.length >= 1, `${name}: has scripts`);
    for (const s of scripts) assert.ok(s.includes(`nonce="${NONCE}"`), `${name}: script without nonce: ${s}`);
    assert.ok(!/(src|href)="https?:/.test(html), `${name}: external asset reference`);
    assert.ok(html.includes(TOKEN), `${name}: token embedded`);
  }
});
