/**
 * test/ui-ideas.test.mjs — the Ideas tab (#ideas). Two layers:
 *
 * 1. buildPage string pins — the acts (ideas-build / ideas-built / ideas-filter
 *    chips) survive into the built page, the 45-min stale-build comment survived
 *    the upgrade, the empty-state CLI hint is intact, no literal "${" anywhere.
 * 2. A tiny DOM/L4E stub runs the tab's real client, so the filter chips, the
 *    live-build row semantics and the POST payloads are exercised, not grepped.
 *
 * The tab's build/retry/mark-built behavior mirrors real belt behavior
 * (only "built" is final; a stale build marker must not lock the row forever),
 * so those pins are deliberate — change them only together with lib/ideas.mjs.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildPage } from "../ui/page.mjs";
import { tab } from "../ui/tabs/ideas.mjs";

const PAGE = buildPage({ token: "f".repeat(64), nonce: "TESTNONCE" });
const CLIENT = tab.client();
const FILTERS = ["all", "new", "building", "built"];

// ---------------------------------------------------------------- string pins

test("built page: no literal dollar-brace, no backticks in the ideas client", () => {
  assert.ok(!PAGE.includes("${"), 'literal "${" survived into the built page');
  assert.ok(!CLIENT.includes("`"), "ideas client must be backtick-free (ES5 house style)");
  assert.ok(!CLIENT.includes("${"), "ideas client must not interpolate");
  assert.ok(!/localStorage\s*\.\s*(getItem|setItem|removeItem)/.test(CLIENT), "the filter is a module var, never localStorage");
  assert.ok(PAGE.includes('id="tab-ideas"') && PAGE.includes('id="ideas-filters"'), "ideas section + chip row on the page");
});

test("ideas acts: build / built / filter chips present in the built page", () => {
  for (const act of ["ideas-build", "ideas-built", "ideas-filter"]) {
    assert.ok(PAGE.includes(`data-act="${act}"`), `action ${act} missing from the built page`);
  }
  assert.ok(PAGE.includes('data-act="ideas-filter"'), "filter chips are buttons with data-act");
  for (const f of FILTERS) {
    assert.match(CLIENT, new RegExp(`key: '${f}'`), `filter chip "${f}" not offered`);
  }
});

test("buildProgress: the 45-min stale-build guard and its comment survived", () => {
  assert.ok(PAGE.includes("anything older than 45 min"), "45-min comment gone");
  assert.ok(PAGE.includes("10-min build + 20-min verify + slack"), "stale-window rationale gone");
  assert.ok(PAGE.includes("45 * 60 * 1000"), "stale-window computation gone");
  assert.ok(PAGE.includes("missing/garbage startedAt = stale"), "garbage-startedAt comment gone");
});

test("ideas semantics kept verbatim: empty state, phases, retry, mark built", () => {
  assert.ok(PAGE.includes('no ideas yet — belt idea add &quot;…&quot; or POST /api/idea'), "empty-state CLI hint changed");
  for (const text of ["⏳ ", "generating code…", "verifying", "executing linked actions…", "retry build", "mark built", ">done<"]) {
    assert.ok(PAGE.includes(text), `lost client text: ${text}`);
  }
  assert.ok(PAGE.includes("linked actions: "), "linked-actions indicator missing");
  assert.match(CLIENT, /i\.status !== 'built'/, "badge must count open (not built) ideas");
});

test("ideas CSS is scoped to #tab-ideas / .ideas-", () => {
  const rules = tab.css().split("}").filter((r) => r.includes("{"));
  assert.ok(rules.length >= 3, "the tab ships its own scoped rules");
  for (const rule of rules) {
    for (const sel of rule.split("{")[0].split(",")) {
      const s = sel.trim();
      assert.ok(s.startsWith("#tab-ideas") || s.startsWith(".ideas-"), `unscoped selector: ${s}`);
    }
  }
});

// ------------------------------------------------------------- client harness

const NOW = new Date().toISOString();
const STALE = new Date(Date.now() - 60 * 60 * 1000).toISOString(); // > 45 min

function stateFixture() {
  return {
    ideas: [
      { id: "i1", title: "Fresh idea", status: "new", createdAt: NOW, complexity: "M", eta: "1h",
        linkedActions: [{ tool: "prompt-enhancer", action: "POST /enhance" }] },
      { id: "i2", title: "Live build", status: "new", createdAt: NOW, build: { phase: "generating", startedAt: NOW } },
      { id: "i3", title: "Crashed build", status: "building", createdAt: NOW, build: { phase: "verifying", startedAt: STALE } },
      { id: "i4", title: "Done deal", status: "built", createdAt: NOW },
      { id: "i5", title: "Noted thing", status: "noted", createdAt: NOW },
    ],
  };
}

/** Run the tab's real client against a stub DOM + L4E; returns the handles. */
function mount() {
  const hosts = new Map();
  const posts = [];
  const document = {
    getElementById(id) {
      if (!hosts.has(id)) hosts.set(id, { id, innerHTML: "" });
      return hosts.get(id);
    },
  };
  let reg = null;
  const L4E = {
    state: null,
    registerTab(r) { reg = r; },
    post(path, body) { posts.push({ path, body }); return Promise.resolve({ ok: true }); },
    busy(el, p) { return p; },
    esc: (s) => String(s == null ? "" : s),
  };
  new Function("L4E", "document", CLIENT)(L4E, document);
  assert.ok(reg && reg.id === "ideas", "the ideas tab registered");
  const el = (attrs) => ({ getAttribute: (k) => (k in attrs ? attrs[k] : null) });
  return { reg, hosts, posts, el, table: () => hosts.get("ideas").innerHTML, chips: () => hosts.get("ideas-filters").innerHTML };
}
const rowOf = (html, title) => html.split("<tr").find((r) => r.includes(title)) || "";

test("render: chips with counts, all chip shows every row", () => {
  const t = mount();
  t.reg.render(stateFixture());
  const chips = t.chips();
  assert.equal((chips.match(/data-act="ideas-filter"/g) || []).length, 4, "four filter chips");
  for (const f of FILTERS) assert.ok(chips.includes(`data-filter="${f}"`), `chip ${f} missing`);
  assert.ok(chips.includes('class="chip on"'), "the active chip is marked");
  // all 5 · new 2 (new + noted) · building 2 (live marker + stale building) · built 1
  assert.deepEqual((chips.match(/<span class="n">(\d+)<\/span>/g) || []).map((m) => Number(/\d+/.exec(m)[0])), [5, 2, 2, 1]);
  for (const title of ["Fresh idea", "Live build", "Crashed build", "Done deal", "Noted thing"]) {
    assert.ok(t.table().includes(title), `row ${title} missing under "all"`);
  }
});

test("filter chips are client-side, remembered across re-renders", () => {
  const t = mount();
  const s = stateFixture();
  t.reg.render(s);
  assert.equal(t.reg.onAction("ideas-filter", t.el({ "data-filter": "built" }), s), undefined, "local act: no promise");
  assert.equal(t.posts.length, 0, "filtering must not hit the API");
  assert.ok(t.table().includes("Done deal") && !t.table().includes("Fresh idea"), "built chip shows only built");
  t.reg.render(s); // the 5s poll re-renders — the pick must survive
  assert.ok(t.chips().includes('data-filter="built" aria-pressed="true"'), "chip still active after re-render");
  assert.ok(!t.table().includes("Fresh idea"), "filter re-applied after re-render");
  t.reg.onAction("ideas-filter", t.el({ "data-filter": "new" }), s);
  assert.ok(t.table().includes("Fresh idea") && t.table().includes("Noted thing"), "new chip groups new + noted");
  assert.ok(!t.table().includes("Done deal"), "new chip hides built");
});

test("building chip: live marker on a status-new idea, buttons stay off that row", () => {
  const t = mount();
  const s = stateFixture();
  t.reg.onAction("ideas-filter", t.el({ "data-filter": "building" }), s);
  const html = t.table();
  assert.ok(html.includes("Live build") && html.includes("Crashed build") && !html.includes("Fresh idea"), "building filter picks live + stale-building");
  const live = rowOf(html, "Live build");
  assert.ok(live.includes("⏳ generating code…"), "live row keeps the phase text");
  assert.ok(!live.includes("ideas-build") && !live.includes("ideas-built"), "live row exposes no buttons");
  assert.ok(rowOf(html, "Crashed build").includes("retry build"), "stale build gets retry");
});

test("linked-actions indicator + escaping in the row", () => {
  const t = mount();
  const s = stateFixture();
  s.ideas.push({ id: "i6", title: '<script>"x"</script>', status: "new", createdAt: NOW,
    linkedActions: [{ tool: "round-robin", action: "a" }, { tool: "aether-shunt", action: "b" }] });
  t.reg.render(s);
  const html = t.table();
  assert.ok(rowOf(html, "Fresh idea").includes('title="prompt-enhancer"'), "row title tooltip names the linked tool");
  assert.ok(rowOf(html, "Fresh idea").includes("linked actions: 1"), "count missing");
  assert.ok(rowOf(html, "script").includes("linked actions: 2"), "second count missing");
  assert.ok(!html.includes("<script>"), "idea titles are escaped before innerHTML");
  assert.ok(html.includes("&lt;script&gt;"), "escaped title present");
  assert.ok(!rowOf(html, "Done deal").includes("linked actions"), "no indicator without linked actions");
});

test("empty states: CLI hint with no ideas, show-all when the filter empties out", () => {
  const t = mount();
  t.reg.render({ ideas: [] });
  assert.ok(t.table().includes('no ideas yet — belt idea add &quot;…&quot; or POST /api/idea'), "CLI hint lost");
  const s = stateFixture();
  s.ideas = s.ideas.filter((i) => i.status !== "built");
  t.reg.onAction("ideas-filter", t.el({ "data-filter": "built" }), s);
  assert.ok(t.table().includes("show all") && t.table().includes('data-filter="all"'), "filtered-empty offers show-all");
  t.reg.onAction("ideas-filter", t.el({ "data-filter": "all" }), s);
  assert.ok(t.table().includes("Fresh idea"), "show-all restores the table");
});

test("acts: build / mark built POST the documented payloads", async () => {
  const t = mount();
  const s = stateFixture();
  t.reg.render(s);
  const build = t.reg.onAction("ideas-build", t.el({ "data-id": "i1" }), s);
  assert.ok(build && build.then, "ideas-build returns a promise (shell toasts + refreshes)");
  assert.equal((await build).message, "build started — this takes minutes");
  const built = t.reg.onAction("ideas-built", t.el({ "data-id": "i1" }), s);
  await built;
  assert.deepEqual(t.posts, [
    { path: "/api/idea-build", body: { id: "i1" } },
    { path: "/api/idea-status", body: { id: "i1", status: "built" } },
  ]);
});

test("badge counts open (not built) ideas", () => {
  const t = mount();
  assert.equal(t.reg.badge(stateFixture()), 4);
  assert.equal(t.reg.badge({ ideas: [{ id: "x", status: "built" }] }), null);
});
