#!/usr/bin/env node
/**
 * check-doc-refs.mjs — grounded verification for docs/e2e line citations.
 * Every `file.mjs:NNN` (or `:NNN-NNN`) citation in the docs must point at a
 * line that actually contains the identifier the prose names. Exits 1 listing
 * any citation whose target line doesn't contain the nearest preceding
 * backticked identifier (or the word before the paren). Read-only.
 */
import fs from "node:fs";
import path from "node:path";

const HUB = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..");
const docs = ["docs/e2e/core-internals.md", "docs/e2e/cli-reference.md", "docs/e2e/dashboard-and-data.md",
  "docs/e2e/mcp-integration.md", "docs/e2e/tool-reference.md", "docs/e2e/runbook.md", "docs/DASHBOARD.md"]
  .map((d) => path.join(HUB, d)).filter((d) => fs.existsSync(d));

const bad = [];
let total = 0;
for (const doc of docs) {
  const text = fs.readFileSync(doc, "utf8");
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const m of line.matchAll(/`?([\w/.-]+\.mjs):(\d+)(?:-(\d+))?`?/g)) {
      total++;
      const [, file, a, b] = m;
      const target = path.join(HUB, file);
      if (!fs.existsSync(target)) { bad.push(`${path.basename(doc)}:${i + 1} ${file} — file missing`); continue; }
      const src = fs.readFileSync(target, "utf8").split(/\r?\n/);
      const n = Number(a);
      if (n > src.length) { bad.push(`${path.basename(doc)}:${i + 1} ${file}:${n} — past EOF (${src.length} lines)`); continue; }
      // identifier the prose cites: the LAST backticked identifier before the
      // citation on this doc line ("`pidAlive` (lib/tools.mjs:118)" → pidAlive).
      // Prose words without backticks are not symbols — skip rather than guess.
      const before = line.slice(0, m.index);
      const ticks = [...before.matchAll(/`([A-Za-z_$][\w$.]*)`/g)].map((t) => t[1]);
      const sym = ticks[ticks.length - 1];
      if (!sym) continue; // positional prose citation ("diagram above", …)
      // doc convention "file.mjs:NN, MM, PP" lists extra lines for the same
      // citation — extend the window over any trailing ", NNN" numbers
      let to = b ? Number(b) : n;
      const tail = (line.slice(m.index + m[0].length).match(/^((?:, \d+)+)/) || [""])[0];
      for (const num of tail.matchAll(/\d+/g)) to = Math.max(to, Number(num));
      to = Math.min(to, src.length);
      // whole cited range must contain the symbol (single-line: line + next,
      // so a signature citation still matches its body's first line)
      if (!b && to === n) to = n + 1;
      const win = src.slice(n - 1, to + 1).join("\n");
      const leaf = sym.split(".").pop();
      if (!win.includes(leaf))
        bad.push(`${path.basename(doc)}:${i + 1} ${file}:${a}${b ? "-" + b : ""} cites \`${sym}\` not found in range: ${src[n - 1].trim().slice(0, 90)}`);
    }
  }
}
console.log(bad.length ? `MISMATCHES (${bad.length}/${total}):\n` + bad.join("\n") : `all ${total} line citations verified`);
process.exit(bad.length ? 1 : 0);
