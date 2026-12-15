/**
 * test/logic.test.mjs — Logic layer (lib/logic/*) test group (fan-out 2026-12-14).
 * Owned by worker W3. Run: node --test test/logic.test.mjs
 * House rules: temp-store seams (L4E_STORE_DIR etc.), never the real store/.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as lib from "../lib.mjs";

// ---- frozen contract smoke (scaffold) ----
test("logic façade exposes the frozen contract surface", () => {
  for (const fn of ["loadLogic", "saveLogic", "addWishProgression", "setStepStatus", "listSteps", "runWishProgression"])
    assert.equal(typeof lib[fn], "function", `${fn} missing from lib façade`);
});
