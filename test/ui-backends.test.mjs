/**
 * test/ui-backends.test.mjs — the backends tab's pins (#backends).
 *
 * String tests against the built page: the four be-* acts, the Source column
 * header, the hint block, no literal "${" surviving into the page, and no
 * external assets in this tab's own css/markup/client. The second half runs
 * the tab's client script in a vm with a stub L4E + document, so the registry
 * rows, the pending badge, the scan busy-label and the remove confirm gate are
 * checked as behaviour, not as a grep.
 */
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { buildPage } from "../ui/page.mjs";
import { tab } from "../ui/tabs/backends.mjs";

const PAGE = buildPage({ token: "f".repeat(64), nonce: "TESTNONCE" });
const OWN = [tab.css(), tab.markup(), tab.client()].join("\n");

test("built page: backends acts + Source column + hint block", () => {
  for (const act of ["be-scan", "be-approve", "be-disable", "be-remove"]) {
    assert.ok(PAGE.includes(act), `action ${act} missing from the built page`);
  }
  assert.ok(PAGE.includes("<th>Source</th>"), "Source column header missing");
  assert.ok(PAGE.includes('id="backends"') && PAGE.includes('id="registry"'), "chip + registry hosts");
  assert.match(PAGE, /class="hint-block"[^]*?private \/24/, "hint block must explain the private-/24 probe");
  assert.match(PAGE, /class="hint-block"[^]*?approve[^]*?redacted/, "hint block: approval gate + server-side redaction");
});

test("backends tab: no literal dollar-brace, no backticks, no external assets", () => {
  assert.ok(!PAGE.includes("${"), 'literal "${" survived into the built page');
  assert.ok(!OWN.includes("${"), 'literal "${" in the backends tab source');
  assert.ok(!tab.client().includes("`"), "client JS is ES5 — no backticks");
  assert.ok(!/(src|href)="https?:/.test(PAGE), "external asset reference (CSP default-src 'none')");
  assert.ok(!/https?:\/\//.test(OWN), "backends tab markup/css/client must not reference any URL");
});

/** Minimal stub world for the tab's client IIFE. */
function loadClient({ confirmAnswer = true, fail = false } = {}) {
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) {
      els.set(id, {
        id, innerHTML: "", textContent: "", disabled: false, attrs: {},
        getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = v; },
      });
    }
    return els.get(id);
  };
  const posts = [];
  const reg = {};
  const ctx = {
    document: { getElementById: getEl },
    setTimeout, clearTimeout,
    L4E: {
      registerTab: (r) => { Object.assign(reg, r); },
      post: (path, body) => {
        posts.push({ path, body });
        return fail ? Promise.reject(new Error("a scan is already running")) : Promise.resolve({ ok: true, message: "ok" });
      },
      busy: (el, p) => { if (el) el.disabled = true; return p; },
      esc: (s) => String(s == null ? "" : s),
    },
  };
  ctx.window = { confirm: () => confirmAnswer };
  vm.runInNewContext(tab.client(), ctx, { filename: "backends-client.js" });
  return { reg, getEl, posts };
}

/** Objects built inside the vm have foreign prototypes — strip them to compare. */
const plain = (v) => JSON.parse(JSON.stringify(v));

const ROW = {
  id: "halogen-abc", name: "lan-192.168.1.5:1234", state: "pending", source: "scan",
  baseUrl: "http://192.168.1.5:1234/v1", models: ["a", "b"],
};

test("renderRegistry: Source column, scan vs manual, dimmed disabled rows", () => {
  const { reg, getEl } = loadClient();
  reg.render({
    backends: [{ label: "LM Studio", up: true, detail: "127.0.0.1:1234" }],
    registry: [ROW, { ...ROW, id: "halogen-def", name: "manual-one", state: "disabled", source: undefined }],
  });
  const html = getEl("registry").innerHTML;
  assert.match(html, /<th>Source<\/th>/, "Source header between URL and Models");
  assert.ok(html.indexOf("<th>URL</th>") < html.indexOf("<th>Source</th>"), "Source follows URL");
  assert.ok(html.indexOf("<th>Source</th>") < html.indexOf("<th>Models</th>"), "Source precedes Models");
  assert.match(html, /<td class="meta">scan<\/td>/, "scan-sourced row shows scan");
  assert.match(html, /<td class="meta">manual<\/td>/, "a row with no source reads manual");
  assert.equal((html.match(/<tr class="dim">/g) || []).length, 1, "only the disabled row is dimmed");
  assert.equal((html.match(/data-act="be-remove"/g) || []).length, 2, "a remove button per row");
  assert.match(html, /data-act="be-approve"[^>]*>approve/, "pending row still offers approve");
  assert.match(getEl("backends").innerHTML, /LM Studio/, "chips still render");
});

test("renderRegistry: dynamic strings are escaped", () => {
  const { reg, getEl } = loadClient();
  reg.render({ registry: [{ ...ROW, name: '<img src=x onerror=alert(1)>', baseUrl: 'http://x/"onmouseover="y' }] });
  const html = getEl("registry").innerHTML;
  assert.ok(!html.includes("<img"), "name must not inject markup");
  assert.ok(html.includes("&lt;img"), "name is entity-escaped");
  assert.ok(!/data-name="[^"]*"[^>]*onerror/.test(html), "data-name cannot break out of its attribute");
});

test("badge = pending registrations only", () => {
  const { reg } = loadClient();
  assert.equal(reg.badge({ registry: [{ state: "pending" }, { state: "approved" }, { state: "pending" }, { state: "disabled" }] }), 2);
  assert.equal(reg.badge({ registry: [{ state: "approved" }] }), null, "no pending → badge hidden");
  assert.equal(reg.badge({}), null);
});

test("be-scan: label swaps to scanning… and restores when the sweep settles", async () => {
  const { reg, getEl, posts } = loadClient();
  const btn = getEl("scan-btn");
  btn.textContent = "scan LAN";
  const p = reg.onAction("be-scan", btn);
  assert.equal(btn.disabled, true, "button pinned while the sweep runs");
  assert.equal(btn.textContent, "scanning…", "busy text swap");
  await p;
  assert.deepEqual(plain(posts), [{ path: "/api/backends-scan", body: {} }]);
  assert.equal(btn.textContent, "scan LAN", "label restored after success");
  assert.equal(btn.disabled, false, "button re-enabled after success");
});

test("be-scan: a rejected sweep (single-flight 409) still restores the button", async () => {
  const { reg, getEl } = loadClient({ fail: true });
  const btn = getEl("scan-btn");
  btn.textContent = "scan LAN";
  await assert.rejects(() => reg.onAction("be-scan", btn), /already running/, "rejection reaches the shell toast");
  assert.equal(btn.textContent, "scan LAN", "label restored after failure");
  assert.equal(btn.disabled, false, "button usable again after failure");
});

test("be-remove: confirm-gated POST /api/backends-remove {id}", async () => {
  const yes = loadClient({ confirmAnswer: true });
  const btn = yes.getEl("rm-btn");
  btn.attrs["data-id"] = ROW.id;
  btn.attrs["data-name"] = ROW.name;
  const r = yes.reg.onAction("be-remove", btn);
  assert.ok(r && r.then, "returns a Promise so the shell toasts + refreshes");
  await r;
  assert.deepEqual(plain(yes.posts), [{ path: "/api/backends-remove", body: { id: ROW.id } }]);

  const no = loadClient({ confirmAnswer: false });
  const btn2 = no.getEl("rm-btn-2");
  btn2.attrs["data-id"] = ROW.id;
  btn2.attrs["data-name"] = ROW.name;
  assert.equal(no.reg.onAction("be-remove", btn2), undefined, "cancelled confirm posts nothing");
  assert.equal(no.posts.length, 0);
});

test("approve/disable acts unchanged", async () => {
  const { reg, getEl, posts } = loadClient();
  const btn = getEl("ap");
  btn.attrs["data-id"] = ROW.id;
  await reg.onAction("be-approve", btn);
  await reg.onAction("be-disable", btn);
  assert.deepEqual(posts.map((p) => p.path), ["/api/backends-approve", "/api/backends-disable"]);
  assert.deepEqual(plain(posts.map((p) => p.body)), [{ id: ROW.id }, { id: ROW.id }]);
});
