/**
 * ui/page.mjs — buildPage({token, nonce}): assembles the tabbed dashboard from
 * the frozen shell + styles + the tab descriptors. This module and shell.mjs /
 * logic-page.mjs are the ONLY places that interpolate ${token}/${nonce}; tab
 * modules never see either value (their client JS ships in its own nonce'd
 * <script> and talks to the API through the shell's L4E runtime).
 *
 * See docs/UI-CONTRACT.md for the tab descriptor contract.
 */
import { CSS } from "./styles.mjs";
import { shellHtml, shellClient } from "./shell.mjs";
import { tab as home } from "./tabs/home.mjs";
import { tab as overview } from "./tabs/overview.mjs";
import { tab as tools } from "./tabs/tools.mjs";
import { tab as ideas } from "./tabs/ideas.mjs";
import { tab as logic } from "./tabs/logic.mjs";
import { tab as memory } from "./tabs/memory.mjs";
import { tab as outputs } from "./tabs/outputs.mjs";
import { tab as backends } from "./tabs/backends.mjs";
import { tab as doctor } from "./tabs/doctor.mjs";

const TABS = [home, overview, tools, ideas, logic, memory, outputs, backends, doctor].sort(
  (a, b) => a.order - b.order
);

export function buildPage({ token, nonce }) {
  const nav = TABS.map(
    (t) => `    <a href="#${t.id}" data-nav="${t.id}">${t.title}` +
      `<span class="nbadge hidden" id="nbadge-${t.id}"></span></a>`
  ).join("\n");
  const sections = TABS.map((t) => {
    const inner = t.bare
      ? `  <h2><span>${t.title}</span><span class="hint">${t.hint}</span></h2>\n  ${t.markup()}`
      : `  ${t.markup()}`;
    return `<section id="tab-${t.id}" data-tab="${t.id}" class="hidden">\n${inner}\n</section>`;
  }).join("\n");
  const style = CSS + "\n" + TABS.map((t) => (t.css ? t.css() : "")).join("\n");
  // shell client FIRST (defines window.L4E), then one nonce'd script per tab.
  const scripts =
    `<script nonce="${nonce}">\n${shellClient({ token })}\n</script>\n` +
    TABS.map((t) => `<script nonce="${nonce}">\n${t.client()}\n</script>`).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Live4Ever Belt</title>
<style>
${style}
</style>
</head>
<body>
${shellHtml({ nav, sections })}
${scripts}
</body>
</html>
`;
}
