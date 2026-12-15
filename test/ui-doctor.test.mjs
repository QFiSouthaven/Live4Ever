/**
 * test/ui-doctor.test.mjs — the Doctor tab (#doctor).
 *
 * String pins on the built page (summary id, the hint-block wording, no literal
 * "${" surviving into the page) plus a stub-DOM run of the tab's client script
 * so the rendering contract is actually exercised: every tool shows (failures as
 * red cards with their issues, healthy tools as a muted green-dot list), the
 * "doctor: N/M ok" summary line stays, the badge is the failing count, and an
 * all-clear run stays quiet.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildPage } from "../ui/page.mjs";
import { tab } from "../ui/tabs/doctor.mjs";

const HINT = "same checks as belt doctor — manifests, paths, node_modules, ports, "
  + "memory audit chain; a port conflict is suppressed only when the belt owns the port";

test("doctor tab: summary id + hint-block in the built page, no literal dollar-brace", () => {
  const html = buildPage({ token: "f".repeat(64), nonce: "TESTNONCE" });
  assert.ok(html.includes('id="tab-doctor"'), "doctor section present");
  assert.ok(html.includes('id="doctor-summary"'), "doctor summary id present");
  assert.ok(html.includes('id="doctor-bad"'), "failing-cards host present");
  assert.ok(html.includes('id="doctor-ok"'), "healthy-list host present");
  assert.ok(html.includes('<div class="hint-block">' + HINT + "</div>"), "hint-block with the doctor check list");
  assert.ok(!html.includes("${"), 'literal "${" survived into the built page');
});

test("doctor tab: client is ES5 house style, css is scoped", () => {
  const js = tab.client();
  assert.ok(!js.includes("`"), "no backticks in client source");
  assert.ok(!js.includes("${"), 'no "${" in client source');
  assert.ok(js.includes("esc(t.id)"), "tool ids escaped before innerHTML");
  assert.ok(js.includes("esc(i)"), "issue text escaped before innerHTML");
  for (const block of tab.css().split("}").filter((b) => b.trim())) {
    const selectors = block.split("{")[0].split(",");
    for (const sel of selectors) {
      const s = sel.trim();
      assert.ok(s.startsWith("#tab-doctor") || s.startsWith(".doctor-"), `unscoped selector: ${s}`);
    }
  }
});

/** Run the tab's client script against a stub DOM; returns the elements + registration. */
function runClient() {
  const els = {};
  for (const id of ["doctor-summary", "doctor-bad", "doctor-ok"]) {
    els[id] = { id, innerHTML: "", textContent: "", className: "" };
  }
  const document = { getElementById: (id) => els[id] || null };
  let reg = null;
  const L4E = { registerTab: (r) => { reg = r; } };
  new Function("L4E", "document", tab.client())(L4E, document);
  return { els, reg };
}

test("doctor tab: all healthy stays quiet — summary line + muted green-dot list", () => {
  const { els, reg } = runClient();
  assert.equal(reg.id, "doctor");
  const state = { doctor: [
    { id: "prompt-enhancer", ok: true, issues: [], warnings: [] },
    { id: "memory-hub", ok: true, issues: [], warnings: [] },
  ] };
  reg.render(state);
  assert.equal(els["doctor-summary"].textContent, "doctor: 2/2 ok");
  assert.ok(!els["doctor-summary"].className.includes("bad"), "summary not styled as a failure");
  assert.equal(els["doctor-bad"].innerHTML, "", "no failure cards when all healthy");
  assert.equal((els["doctor-ok"].innerHTML.match(/dot up/g) || []).length, 2, "one green dot per healthy tool");
  assert.ok(els["doctor-ok"].innerHTML.includes("prompt-enhancer") && els["doctor-ok"].innerHTML.includes("memory-hub"),
    "every healthy tool is listed");
  assert.ok(!els["doctor-ok"].innerHTML.includes("dot down"), "no alarm markup in the healthy list");
  assert.equal(reg.badge(state), null, "badge hidden when nothing fails");
});

test("doctor tab: failures render as cards with their issues; healthy tools still listed", () => {
  const { els, reg } = runClient();
  const state = { doctor: [
    { id: "prompt-enhancer", ok: true, issues: [], warnings: ["run.shell=true — cmd.exe"] },
    { id: "foundry-player", ok: false, issues: ["port :8000 already in use (already running?)"], warnings: [] },
    { id: "evil", ok: false, issues: ['<script>alert(1)</script>'], warnings: [] },
  ] };
  reg.render(state);
  assert.equal(els["doctor-summary"].textContent, "doctor: 1/3 ok");
  const bad = els["doctor-bad"].innerHTML;
  assert.ok(bad.includes("foundry-player") && bad.includes("port :8000 already in use"), "failing tool + its issue");
  assert.ok((bad.match(/doctor-bad-card/g) || []).length === 2, "one card per failing tool");
  assert.ok(!bad.includes("<script>"), "issue text is escaped");
  assert.ok(bad.includes("&lt;script&gt;"), "escaped issue text present");
  assert.ok(!bad.includes("run.shell=true"), "a healthy tool's warning does not leak into the failure cards");
  const ok = els["doctor-ok"].innerHTML;
  assert.ok(ok.includes("prompt-enhancer"), "healthy tool still listed alongside the failures");
  assert.ok(ok.includes("1 warning"), "healthy line notes its warning count");
  assert.equal(reg.badge(state), 2, "badge = failing count");
});

test("doctor tab: no tools registered", () => {
  const { els, reg } = runClient();
  reg.render({});
  assert.equal(els["doctor-summary"].textContent, "doctor: no tools registered");
  assert.equal(els["doctor-bad"].innerHTML, "");
  assert.equal(els["doctor-ok"].innerHTML, "");
  assert.equal(reg.badge({}), null);
});
