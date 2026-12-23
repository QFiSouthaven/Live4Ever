/**
 * test/templates.test.mjs — premade capsule chains (lib/templates.mjs and
 * lib/capsules.mjs) test group. Run: node --test test/templates.test.mjs
 *
 * House rules: temp-store seams (L4E_STORE_DIR), never the real store/. The
 * pure validator runs in-process against a small fake registry, so the rules are
 * pinned without the tests silently changing meaning whenever a real capsule is
 * edited; anything that reads or writes a store runs in a child process pointed
 * at a temp dir (the logic.test.mjs helper, copied so the two files stay
 * independent).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as lib from "../lib.mjs";

const HUB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIB_HREF = pathToFileURL(path.join(HUB, "lib.mjs")).href;

// Run a lib script in a child process against an isolated store dir — the real
// store/ is never touched. The script must print its result as JSON on the last
// stdout line.
function inStore(label, files, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `l4e-${label}-`));
  try {
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
    }
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script(dir)], {
      encoding: "utf8",
      env: {
        ...process.env, L4E_STORE_DIR: dir,
        // remember() mirrors to E:\P0 — point the mirror seam at a nonexistent
        // temp file so children NEVER touch the real hub
        L4E_P0_MEMORY: path.join(dir, "p0-absent.json"),
        NODE_TEST_CONTEXT: "1", // suppress the import-time seam warning
      }, timeout: 60000,
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split("\n").pop());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const hubFile = (f) => fs.readFileSync(path.join(HUB, "store", f), "utf8");
const SHIPPED = { "capsules.json": hubFile("capsules.json"), "templates.json": hubFile("templates.json") };

// The two shipped stores must agree with each other. This is the test that
// catches the drift the registry exists to prevent: a template step naming a
// capsule that does not exist, or pairing ports that cannot join.
test("the shipped templates validate against the shipped capsule registry", () => {
  assert.deepEqual(lib.validateTemplates(JSON.parse(SHIPPED["templates.json"]), JSON.parse(SHIPPED["capsules.json"])), []);
});

// A tiny registry covering every port pairing the validator cares about, so the
// rules stay pinned even as the eight real capsules evolve.
const REG = {
  capsules: [
    { id: "alpha", ports: { input: "text", output: "text" }, invoke: { via: "rest", call: "GET /a" } },
    { id: "beta", ports: { input: "text", output: "app" }, invoke: { via: "rest", call: "POST /b", body: { task: "{input}" } } },
    { id: "gamma", ports: { input: "shell", output: "text" }, invoke: { via: "rest", call: "POST /g", body: { command: "{input}" } } },
    { id: "zeta", ports: { input: "text", output: "none" }, invoke: { via: "rest", call: "GET /z" } },
    { id: "orphan", ports: { input: "text", output: "text" }, invoke: { via: "none", call: null, gap: "no route documented" } },
  ],
};

const tpl = (over = {}) => ({
  version: 1,
  templates: [{
    id: "t-one", name: "One", summary: "a chain", cadence: "adhoc",
    seed: { port: "text", label: "the input" },
    steps: [{ id: "s1", title: "do a", capsule: "alpha", from: "seed" }], ...over,
  }],
});

test("a chain that matches the registry produces no errors", () => {
  assert.deepEqual(lib.validateTemplates(tpl(), REG), []);
  assert.deepEqual(lib.validateTemplates(tpl({ steps: [
    { id: "s1", title: "do a", capsule: "alpha", from: "seed" },
    { id: "s2", title: "do b", capsule: "beta", from: "s1" },
  ] }), REG), []);
});

test("every rule the registry states is enforced", () => {
  const at = (over) => lib.validateTemplates(tpl(over), REG).join("\n");
  assert.match(at({ steps: [{ id: "s1", title: "x", capsule: "nosuch", from: "seed" }] }), /capsule "nosuch" is not registered/);
  // a capsule with no documented route cannot be a step — the registry records
  // that as a gap, and a template must not plan work that has no way to happen
  assert.match(at({ steps: [{ id: "s1", title: "x", capsule: "orphan", from: "seed" }] }), /orphan documents no route/);
  assert.match(at({ steps: [
    { id: "s1", title: "x", capsule: "beta", from: "seed" }, // text in, app out
    { id: "s2", title: "y", capsule: "gamma", from: "s1" },   // app cannot feed a shell input
  ] }), /app cannot feed gamma, which takes shell/);
  assert.match(at({ steps: [{ id: "s1", title: "x", capsule: "alpha", from: "s2" }] }), /input comes from "s2", which is not an earlier step/);
  assert.match(at({ steps: [
    { id: "s1", title: "x", capsule: "zeta", from: "seed" }, // produces nothing…
    { id: "s2", title: "y", capsule: "alpha", from: "s1" },  // …so it cannot be mid-chain
  ] }), /zeta produces "none" but is not the last step/);
  assert.match(at({ cadence: "hourly" }), /cadence must be one of/);
  assert.match(at({ id: "T-One" }), /id must be lowercase kebab-case/);
  assert.match(at({ seed: { port: "vibes", label: "x" } }), /seed\.port must be one of/);
  assert.match(at({ seed: { port: "text" } }), /seed\.label required/);
  assert.match(at({ name: "", }), /name required/);
  assert.match(lib.validateTemplates({ version: 2, templates: [] }, REG).join("\n"), /version must be 1/);
  assert.match(lib.validateTemplates({ version: 1, templates: [tpl().templates[0], tpl().templates[0]] }, REG).join("\n"), /duplicate template id/);
});

// Validation runs before the lock and the write, so a rejected save cannot touch
// any store — the store is never written with a shape the validator rejects.
test("saveTemplates refuses a store it would have to save broken", () => {
  assert.throws(() => lib.saveTemplates({ version: 1, templates: [{ id: "t", name: "n" }] }), /saveTemplates/);
});

test("loadTemplates reads a seeded store", () => {
  const ids = inStore("load", SHIPPED, () =>
    `const m = await import(${JSON.stringify(LIB_HREF)});
     console.log(JSON.stringify(m.loadTemplates().templates.map((t) => t.id)));`);
  assert.deepEqual(ids, ["daily-amplify", "prompt-to-app", "shell-to-note"]);
});

test("a mis-shaped templates.json is moved aside, not silently replaced", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "l4e-corrupt-"));
  fs.writeFileSync(path.join(dir, "templates.json"), "{not json");
  const r = spawnSync(process.execPath, ["--input-type=module", "-e",
    `const m = await import(${JSON.stringify(LIB_HREF)});
     console.log(JSON.stringify(m.loadTemplates()));`],
    { encoding: "utf8", env: { ...process.env, L4E_STORE_DIR: dir, NODE_TEST_CONTEXT: "1" }, timeout: 60000 });
  const left = fs.readdirSync(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim().split("\n").pop()), { version: 1, templates: [] });
  assert.ok(left.some((f) => f.startsWith("templates.json.corrupt-")), `expected a quarantine file, saw ${left}`);
});

test("planTemplate renders each step's call from its own capsule's invoke", () => {
  const plan = inStore("plan", SHIPPED, () =>
    `const m = await import(${JSON.stringify(LIB_HREF)});
     console.log(JSON.stringify(m.planTemplate("prompt-to-app", { seed: "a todo app" })));`);
  assert.equal(plan.ok, true);
  // the seed lands where the capsule's documented call puts {input}…
  assert.equal(plan.steps[0].call, 'enhancer enhance "a todo app"');
  // …and a later step names the step it reads from, because that step's output
  // is not knowable until someone actually runs it
  assert.equal(plan.steps[1].call, 'POST /api/build-task {"task":"<s1:output>"}');
  assert.equal(plan.steps[1].output, "app");
});

test("runTemplate writes nothing on a dry run, and a wish plus a memory line when run", () => {
  const r = inStore("run", SHIPPED, (dir) => `
    const m = await import(${JSON.stringify(LIB_HREF)});
    const fs = await import("node:fs");
    const dir = ${JSON.stringify(dir)};
    const dry = m.runTemplate("prompt-to-app", { seed: "a todo app", dryRun: true });
    const wroteOnDryRun = fs.existsSync(dir + "/logic.json");
    const run = m.runTemplate("prompt-to-app", { seed: "a todo app" });
    const logic = JSON.parse(fs.readFileSync(dir + "/logic.json", "utf8"));
    const mem = fs.readFileSync(dir + "/memory.jsonl", "utf8").trim().split("\\n").map((l) => JSON.parse(l));
    console.log(JSON.stringify({
      dryWish: dry.wishId ?? null, wroteOnDryRun, wishId: run.wishId,
      steps: logic.wishes[0].steps.map((s) => [s.id, s.tool, s.status]),
      wishText: logic.wishes[0].wish,
      memKind: mem[0].kind, memTool: mem[0].tool, memText: mem[0].text,
      noSeed: m.runTemplate("prompt-to-app", {}).message ?? null,
      unknown: m.runTemplate("nope", {}).message ?? null,
    }));`);
  assert.equal(r.dryWish, null, "a dry run must not report a wish");
  assert.equal(r.wroteOnDryRun, false, "a dry run must not write logic.json");
  assert.match(r.wishId, /^wish-/);
  assert.deepEqual(r.steps, [["s1", "prompt-enhancer", "pending"], ["s2", "drive-app-builder", "pending"]]);
  assert.equal(r.wishText, "Enhance, then build — template prompt-to-app");
  assert.equal(r.memKind, "template");
  assert.equal(r.memTool, "prompt-enhancer");
  assert.match(r.memText, new RegExp(`ran template prompt-to-app → wish ${r.wishId} \\(2 steps\\)`));
  assert.match(r.noSeed, /needs --seed/);
  assert.match(r.unknown, /no template "nope"/);
});
