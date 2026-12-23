/**
 * test/ui-home.test.mjs — the cinematic front page (#home, the default tab).
 * String-level pins on the built page (scene/Begin/wish box exist, the wish POST
 * keeps the /api/do payload, no literal "${" survives), plus descriptor-level
 * pins (CSS scoped to #tab-home/.home-/home- keyframes, client ES5 house style,
 * reduced-motion guard on the ember canvas, no innerHTML).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildPage } from "../ui/page.mjs";
import { tab } from "../ui/tabs/home.mjs";

test("home page: scene, Begin control, wish box, glance line", () => {
  const html = buildPage({ token: "t", nonce: "n" });
  assert.ok(html.includes('id="home-scene"'), "scene #home-scene missing");
  assert.ok(html.includes('id="home-embers"'), "ember canvas #home-embers missing");
  assert.ok(html.includes('data-act="home-begin"'), "Begin action home-begin missing");
  assert.ok(html.includes('data-act="home-reset"'), "reset action home-reset missing");
  assert.ok(html.includes('id="home-wish"'), "wish input #home-wish missing");
  assert.ok(html.includes('data-act="home-wish"'), "wish action home-wish missing");
  assert.ok(html.includes('id="home-glance"'), "glance line #home-glance missing");
  assert.ok(!html.includes("${"), "literal ${ survived into the built page");
  // the wish POST payload matches the overview hero's contract (wish + dryRun)
  assert.match(html, /L4E\.post\('\/api\/do', \{ wish: wish, dryRun: dry \}/, "POST /api/do payload changed");
  // the scene carries the phase machine attribute the CSS keys on
  assert.ok(html.includes('data-phase="idle"'), "scene must start in the idle phase");
});

test("home descriptor: CSS scoped, client ES5 house style, motion guarded", () => {
  assert.equal(tab.id, "home");
  assert.equal(tab.order, 5, "Home sorts first in the nav");
  assert.equal(tab.bare, false, "the hero brings its own markup — no shell h2");
  // every selector is scoped: #tab-home, .home-, home- keyframes, or @media
  const css = tab.css().replace(/\/\*[\s\S]*?\*\//g, ""); // comments are not selectors
  for (const m of css.matchAll(/([^{}]+)\{/g)) {
    for (const sel of m[1].split(",")) {
      const s = sel.trim().replace(/\s+/g, " ");
      if (!s) continue;
      assert.ok(
        /^#tab-home\b|^\.home-|^@keyframes home-|^@media\b|^from$|^to$|^\d+%$/.test(s),
        `unscoped selector in the home tab: ${s}`
      );
    }
  }
  const client = tab.client();
  assert.ok(!client.includes("`"), "no backticks in client source");
  assert.ok(!client.includes("${"), "no ${ in client source");
  assert.ok(!/=>/.test(client), "no arrow functions in client source");
  assert.ok(/prefers-reduced-motion/.test(client), "ember field must respect reduced motion");
  assert.ok(/offsetParent/.test(client), "ember draw must idle while the tab is hidden");
  assert.ok(!client.includes("innerHTML"), "glance render must not use innerHTML");
  assert.match(client, /badge:\s*function\s*\(\)\s*\{\s*return null/, "landing tab never badges");
  // the reveal timing matches the CSS animation (520ms press-and-shift)
  assert.ok(client.includes("520"), "reveal timer must match the 520ms press animation");
});
