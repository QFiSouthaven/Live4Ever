# Frontend eye-candy research — deployable to the belt dashboard

Research pass (2026-12-15) on modern frontend eye-candy, filtered through what this
belt can actually deploy: zero npm deps, CSP `default-src 'none'; script-src 'nonce-…';
style-src 'unsafe-inline'; connect-src 'self'` (no external assets, no webfonts, no
icon CDNs), ES5 client house style (no backticks / `${` in client source), system
fonts, dark+light token system in `ui/styles.mjs`. That CSP is eye-candy-friendly:
all CSS and nonce'd inline JS is fair game — what's banned is fetching anything out
to the internet.

## Browser-support ground truth (Dec 2026)

| Technique | Support | Verdict here |
|---|---|---|
| Same-document View Transitions (`document.startViewTransition`) | Baseline — Chrome/Edge 111+, Safari 18+, Firefox 144 (Oct 2025) | safe, feature-detect |
| `oklch()` / `color-mix()` | Chrome 111 / FF 113 / Safari 15.4+ | safe |
| `light-dark()` + `color-scheme` | Baseline Mar 2024 | safe — collapses the dark/light token blocks |
| `@property` (animatable custom props → animated gradients) | Baseline mid-2024 | safe |
| `@starting-style` + `transition-behavior: allow-discrete` | Baseline 2025 | safe — enter animations from `display:none`, no JS |
| Native Popover API (`popovertarget`, `::backdrop`) | Baseline 2024 | safe, zero JS for basic use |
| `:has()`, container queries, `backdrop-filter`, individual `rotate/scale/translate` | all Baseline | safe |
| Scroll-driven animations (`animation-timeline: scroll()/view()`) | Chromium 115+, Safari 26+, Firefox unshipped | use behind `@supports (animation-timeline: view())` |
| `content-visibility: auto`, `dvh`, `accent-color`, `text-wrap: balance` | Baseline 2022–2024 | safe |
| `scrollbar-gutter` | Chrome/FF yes, Safari 18.2+ | guarded, harmless without |
| Cross-document View Transitions | shipping ~mid-2026, FF partial | N/A — the dashboard is an SPA |
| Houdini paint worklets | Chromium-only + needs a script URL (CSP friction) | skip |
| `field-sizing`, `interpolate-size`, `corner-shape`, `sibling-index()` | Chromium-only | skip / re-check later |

Motion-craft consensus: micro-interactions 100–200 ms, view transitions 250–400 ms,
ease-out for entrances / ease-in for exits, animate only `transform`/`opacity`
(compositor thread), always ship a `prefers-reduced-motion` kill-switch.

## Shortlist (impact/effort ranked)

| # | Item | Files | Status |
|---|---|---|---|
| 1 | Motion tokens (`--ease-out`, `--dur-fast/med`) + reduced-motion switch + hover/press micro-states + focus-visible ring + tabular-nums | `ui/styles.mjs` | **landed** |
| 2 | View Transitions tab switch + sliding nav pill (`view-transition-name` on the active-tab underline) | `ui/shell.mjs`, `ui/styles.mjs` | **landed** |
| 3 | `light-dark()` / `color-mix()` token refactor (halves the token file, makes every glow theme-aware) | `ui/styles.mjs` | **landed** (ccb13c1) |
| 4 | Ambient hero glow (blurred radial-gradient orbs) + glass nav (`backdrop-filter` + translucent `color-mix` bg) + pulsing running-tool dots | styles + overview/tools tabs | **landed** (ccb13c1) |
| 5 | `@property` animated conic-gradient ring on wish-hero focus + running-tool cards | styles + overview/tools | **landed** |
| 6 | `@starting-style` enters + `nth-child` staggered list rows + shimmer skeletons | styles + memory/ideas tabs | **deferred** — tabs re-render innerHTML on every poll/SSE refresh, so row enter animations would replay every 5 s; needs render-diffing first |
| 7 | Count-up stat strip (rAF, ES5), scroll shadows on long feeds (`background: local` trick) | overview/memory | **partial** — count-up landed (ticks on value change, seq-tokened); scroll shadows deferred (needs opaque scroller bg, modest payoff on a 380px feed) |
| 8 | Popover-API hints layer + `<dialog>` for destructive confirms | shell + backends tab | **deferred** — would re-cut the tested hints-toggle UX for modest gain |

Items 1–2 change how the dashboard *feels* for ~80 lines; 3 is the enabler for the
glow tier. None of them touch interpolation or fetch anything, so the
`test/ui.test.mjs` pins (nonce on every script, no literal `"${"`, no external
assets) stay green throughout.

## Sources

- MDN View Transitions — https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API
- View Transitions for SPAs (2026) — https://webperfclinic.com/article/view-transitions-api-spa-2026
- MDN scroll-driven timelines — https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations/Timelines
- caniuse animation-timeline — https://caniuse.com/mdn-css_properties_animation-timeline_scroll
- webstatus.dev scroll-driven — https://webstatus.dev/features/scroll-driven-animations
- caniuse oklch — https://caniuse.com/?search=oklch
- OKLCH in 2026 — https://calcsi.com/en-us/blog/oklch-oklab-css-color-2026
- MDN color-mix() — https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/color_value/color-mix
- CSS @property guide (2026) — https://cssawwwards.com/blog/css-property-guide-2026
- Glassmorphism dashboard guidance — https://superdesign.dev/styles/glassmorphism/dashboard
- Pure-CSS glass components — https://medium.com/@kaklotarrahul79/pure-css-glassmorphism-ui-8-components-without-a-single-line-of-js-a9e7919ec66d
- Animation principles for UX — https://www.ripplix.com/blog/ui-animation-principles
