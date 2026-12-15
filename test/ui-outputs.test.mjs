/**
 * test/ui-outputs.test.mjs — the Outputs tab (#outputs) pins: the out-copy act,
 * the count-line id, the kept empty state, the hint block, the clipboard guard,
 * and the page-wide interpolation/CSP rules as they apply to this tab's own
 * client/css/markup strings (docs/UI-CONTRACT.md §5).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildPage } from "../ui/page.mjs";
import { tab } from "../ui/tabs/outputs.mjs";

const TOKEN = "a".repeat(64);
const NONCE = "TESTNONCE";
const html = buildPage({ token: TOKEN, nonce: NONCE });
const client = tab.client();

test("outputs tab: out-copy act present, count id present, no literal dollar-brace", () => {
  assert.ok(html.includes('data-act="out-copy"'), "out-copy action missing from the built page");
  assert.ok(html.includes('id="out-count"'), "count line id #out-count missing from the built page");
  assert.ok(!html.includes("${"), 'literal "${" survived into the built page');
  for (const s of [tab.markup(), client, tab.css()]) {
    assert.ok(!s.includes("${"), "tab string contains a literal ${ (ES5 house style)");
  }
});

test("outputs tab: descriptor shape matches the frozen contract", () => {
  assert.equal(tab.id, "outputs");
  assert.equal(tab.order, 60);
  assert.equal(tab.poll, true);
  assert.equal(tab.bare, true);
  assert.ok(html.includes('id="tab-outputs"'), "section #tab-outputs missing");
  assert.match(html, /L4E\.registerTab\(\{\s*id: 'outputs'/, "outputs tab registers with the shell");
  // scoped CSS: every selector anchored on the tab section or an out- class
  const selectors = [...tab.css().matchAll(/([^{}]+)\{/g)]
    .flatMap((m) => m[1].split(",").map((s) => s.trim()).filter(Boolean));
  assert.ok(selectors.length >= 4, `parsed selectors: ${selectors.length}`);
  for (const sel of selectors) {
    assert.ok(sel.startsWith("#tab-outputs") || sel.startsWith(".out-"), `unscoped CSS selector: ${sel}`);
  }
});

test("outputs tab: empty state kept, hint block names both belt commands", () => {
  assert.ok(html.includes("nothing saved yet"), "empty state dropped");
  assert.ok(html.includes("belt output save"), "belt output save hint missing");
  assert.ok(html.includes("belt output list shows the same"), "hint block missing the belt output list line");
  assert.ok(html.includes('class="hint-block"'), "hint block is not a .hint-block (hidden unless hints are on)");
  assert.ok(html.includes("copy name"), "copy-name button label missing");
  assert.ok(html.includes("out-name"), "monospace name class missing");
});

test("outputs tab: clipboard is guarded and every path toasts", () => {
  assert.ok(client.includes("navigator.clipboard"), "no clipboard lookup — an unguarded read throws when absent");
  assert.ok(/typeof cb\.writeText/.test(client), "writeText presence is not checked");
  assert.ok(/try \{ p = cb\.writeText/.test(client), "writeText call is not wrapped in try/catch");
  assert.ok(client.includes("L4E.toast('clipboard unavailable"), "absent-clipboard fallback toast missing");
  assert.ok(client.includes("L4E.toast('clipboard refused"), "throwing-clipboard fallback toast missing");
  assert.ok(client.includes("L4E.toast('clipboard blocked"), "rejected-promise fallback toast missing");
  assert.ok(client.includes("L4E.toast('copied '"), "success toast missing");
  assert.ok(client.includes("esc(name)"), "file name is not escaped before innerHTML");
  assert.ok(!/L4E\.post\(/.test(client), "copy is local-only — no server round trip");
});

test("outputs tab: no external assets, every script nonce'd", () => {
  assert.ok(!/(src|href)="https?:/.test(html), "external asset reference (CSP default-src 'none')");
  const scripts = html.match(/<script[^>]*>/g) || [];
  assert.ok(scripts.length >= 9, `expected one script per tab + shell, got ${scripts.length}`);
  for (const s of scripts) assert.ok(s.includes(`nonce="${NONCE}"`), `script without nonce: ${s}`);
});
