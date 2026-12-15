/**
 * test/ui-overview.test.mjs — the wish-first Overview tab (#overview).
 * String-level pins on the built page (the wish hero keeps its id/act and its
 * /api/do payload, the status strip exists with the shared `stat` class, every
 * `data-go` jump target is a real tab id, and no literal "${" survives), plus
 * descriptor-level pins on the module itself (badge() stays null, the tab's CSS
 * stays scoped, the client stays ES5-house-style).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildPage } from "../ui/page.mjs";
import { tab } from "../ui/tabs/overview.mjs";

const TAB_IDS = ["overview", "tools", "ideas", "logic", "memory", "outputs", "backends", "doctor"];

test("overview page: wish hero, status strip, quick jumps, no literal dollar-brace", () => {
  const html = buildPage({ token: "t", nonce: "n" });
  assert.ok(html.includes('id="ov-wish"'), "wish input #ov-wish missing");
  assert.ok(html.includes('data-act="ov-wish"'), "wish action ov-wish missing");
  assert.ok(html.includes('id="ov-strip"'), "status strip #ov-strip missing");
  assert.ok(html.includes('data-act="ov-goto"'), "strip/jump action ov-goto missing");
  assert.ok(html.includes('class="stat"'), "stat cards use the shared .stat class");
  assert.ok(!html.includes("${"), "literal ${ survived into the built page");
  // the wish POST payload is unchanged from Phase 0
  assert.match(html, /L4E\.post\('\/api\/do', \{ wish: wish, dryRun: false \}/, "POST /api/do payload changed");
  // quick actions: the standalone /logic escape hatch is on the landing tab too
  assert.match(html, /href="\/logic"/, "quick-actions link to /logic missing");
  // the Phase-0 hint-block text is kept verbatim
  assert.ok(html.includes("the wish router picks the tool (LLM-assisted, lexical fallback)"),
    "wish hint-block text must be kept");
  assert.ok(html.includes("click a card to jump to its tab"), "strip hint-block missing");
});

test("overview strip: every stat card is a delegated button and every data-go is a real tab", () => {
  const html = buildPage({ token: "t", nonce: "n" });
  const targets = [...html.matchAll(/data-go="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(targets.length >= 6, `expected at least 6 data-go targets, got ${targets.length}`);
  for (const t of targets) {
    assert.ok(TAB_IDS.includes(t), `data-go target is not a tab id: ${t}`);
    assert.notEqual(t, "overview", "no point jumping to the tab you are on");
  }
  // the shell only routes button[data-act] clicks — a div card would be inert
  const cards = [...html.matchAll(/<button[^>]*data-act="ov-goto"[^>]*data-go="([^"]*)"[^>]*>/g)]
    .map((m) => m[1]);
  assert.ok(cards.length >= 6, `expected >=6 clickable stat/jump buttons, got ${cards.length}`);
  for (const key of ["tools", "backends", "doctor", "pending", "ideas", "memory"]) {
    assert.ok(html.includes(`id="ov-stat-${key}"`), `stat slot #ov-stat-${key} missing`);
    assert.ok(html.includes(`id="ov-card-${key}"`), `stat card #ov-card-${key} missing`);
  }
  // the six strip cards cover the six briefed metrics
  for (const label of ["tools running", "llm backends up", "doctor ok", "backends pending", "open ideas", "memory entries"]) {
    assert.ok(html.includes(`<span>${label}</span>`), `strip card label missing: ${label}`);
  }
});

test("overview descriptor: badge stays null, CSS stays scoped, client stays ES5 house style", () => {
  assert.equal(tab.id, "overview");
  assert.equal(tab.poll, true, "the strip needs state updates");
  // badge() lives in the client registration (the descriptor is server-side)
  assert.match(tab.client(), /badge:\s*function\s*\(\)\s*\{\s*return null/,
    "Overview is the default tab — badge() must return null");
  for (const m of tab.css().matchAll(/([^{}]+)\{/g)) {
    for (const sel of m[1].split(",")) {
      const s = sel.trim().replace(/\s+/g, " ");
      if (!s) continue;
      assert.ok(/^#tab-overview\b|^\.ov-/.test(s), `unscoped selector in the overview tab: ${s}`);
    }
  }
  const client = tab.client();
  assert.ok(!client.includes("`"), "no backticks in client source");
  assert.ok(!client.includes("${"), "no ${ in client source");
  assert.ok(!/=>/.test(client), "no arrow functions in client source");
  assert.ok(/setInterval\(/.test(client), "placeholder rotation runs on a timer");
  assert.equal((client.match(/example:/g) || []).length, 3, "three rotating example wishes");
  // render() writes textContent only — nothing from /api/state reaches innerHTML
  assert.ok(!client.includes("innerHTML"), "overview render must not use innerHTML");
  // countUp's digit regex must survive the template literal as /^\d+/ (one
  // backslash). Written as /^d+/ it silently matches a literal "d" and the
  // count-up never fires — the exact bug this pins against.
  assert.ok(/match\(\/\^\\d\+\//.test(client), "countUp digit regex must emit as /^\\d+/");
});
