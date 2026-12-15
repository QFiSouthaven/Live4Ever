/**
 * test/ui-memory.test.mjs — Memory tab pins (worker W-memory). The remember
 * box + its act, the client-side filter-chip act, the count-line id, the kind
 * pill, the newest-first feed, the SHA-256 hint block, and the foundation rule
 * that no literal "${" survives into the built page.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildPage } from "../ui/page.mjs";
import { tab } from "../ui/tabs/memory.mjs";

test("memory tab: remember box + mem-add act", () => {
  const html = buildPage({ token: "t", nonce: "n" });
  assert.ok(html.includes('id="mem-note"'), "remember input #mem-note missing");
  assert.ok(html.includes('data-act="mem-add"'), "mem-add action missing from the built page");
  assert.ok(html.includes('/api/remember'), "mem-add must POST /api/remember");
  assert.ok(html.includes('data-act="mem-add"'), "mem-add act present");
  // the duplicate-entry guard: the button is disabled until the POST settles
  assert.match(html, /L4E\.busy\(el, L4E\.post\('\/api\/remember'/, "mem-add stays behind L4E.busy");
});

test("memory tab: filter chips use the mem-filter act", () => {
  const html = buildPage({ token: "t", nonce: "n" });
  assert.ok(html.includes('id="mem-filters"'), "filter-chip host #mem-filters missing");
  assert.ok(html.includes('data-act="mem-filter"'), "mem-filter action missing from the built page");
  assert.ok(html.includes("data-actor="), "chips must carry their actor in data-actor");
});

test("memory tab: count line has its own id", () => {
  const html = buildPage({ token: "t", nonce: "n" });
  assert.ok(html.includes('id="mem-count"'), "count line #mem-count missing");
  assert.ok(html.includes("showing "), "count line text ('showing N of M') missing");
});

test("memory tab: kind pill, newest-first feed, SHA-256 hint block", () => {
  const html = buildPage({ token: "t", nonce: "n" });
  assert.ok(html.includes('class="pill mem-kind"'), "kind pill (rendered only when e.kind is present) missing");
  assert.ok(html.includes(".slice().reverse()"), "feed must be newest-first");
  assert.match(html, /never hand-edit store\/memory\.jsonl \(SHA-256 chain\)/, "hint block text");
  assert.match(html, /mirrors to the P0 hub when E: is present/, "hint block mirror note");
});

test("memory tab: no literal dollar-brace, no external assets, prefixed acts only", () => {
  const html = buildPage({ token: "t", nonce: "n" });
  assert.ok(!html.includes("${"), 'literal "${" survived into the built page');
  assert.ok(!/(src|href)="https?:/.test(html), "external asset reference (CSP default-src 'none')");
  const client = tab.client();
  assert.ok(!client.includes("`"), "client source must not contain backticks");
  // every act this tab emits is prefixed
  const acts = [...client.matchAll(/data-act="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(acts)].sort(), ["mem-add", "mem-filter"], "unexpected act in the memory client");
  // CSS is scoped to the tab
  for (const sel of tab.css().split(/\n/).filter(Boolean)) {
    assert.ok(/^#tab-memory\s|^body\.hints-on #tab-memory/.test(sel), `unscoped CSS selector: ${sel}`);
  }
});
