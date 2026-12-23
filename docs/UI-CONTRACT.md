# UI contract — the tabbed dashboard (FROZEN after Phase 0)

The dashboard (`serve.mjs` → `GET /`) is a tabbed single page assembled at
startup by the `ui/` modules. This document is the **contract** between the
shell and the tab modules: shell/styles/page are frozen — a tab worker that
finds a gap here reports it, it does not patch the shell.

## 1. Module map

| file | owns | editable by |
|---|---|---|
| `ui/page.mjs` | assembly: nav, sections, script order, token/nonce interpolation | foundation only |
| `ui/shell.mjs` | `shellHtml` + `shellClient` — the L4E runtime, hash router, poll loop, click delegation, toast, stale-token banner, hints toggle | foundation only |
| `ui/styles.mjs` | design tokens (dark + light), base component classes, nav/badge/hint/strip classes | foundation + Phase-3 polish |
| `ui/tabs/<id>.mjs` | one tab: descriptor with css/markup/client | that tab's worker, exclusively |
| `ui/logic-page.mjs` | standalone `GET /logic` page (pinned by `test/logic-ui.test.mjs`) | logic worker |
| `ui/logic-view.mjs` | shared neon-bar view behind Logic tab + standalone page | logic worker |
| `serve.mjs` | gate, API, token/nonce — builds both pages via `buildPage`/`buildLogicPage` | foundation only |

## 2. Tab descriptor (server side)

```js
// ui/tabs/<id>.mjs
export const tab = {
  id: "tools",            // hash route #tools, section #tab-tools, nav order key
  title: "Tools",         // nav label + h2 text
  order: 20,              // nav order (home 5, overview 10, tools 20, ideas 30, logic 40,
                          // memory 50, outputs 60, backends 70, doctor 80)
  hint: "…",              // muted guidance line, visible only when hints are on
  poll: true,             // false → shell never calls render() on state updates
  bare: true,             // true → shell wraps markup() in <section>+<h2>+hint span
  css() { return "…" },   // scoped CSS: every selector must start with #tab-<id> or .<id>-
  markup() { return "…" },// section body (own h2 when bare:false)
  client() { return "…" },// own <script nonce> body; calls L4E.registerTab({...})
};
```

A new tab = drop `ui/tabs/<id>.mjs` + add one import + one array entry in
`ui/page.mjs` (foundation-owned, coordinated).

## 3. Client registration + the L4E runtime

Each tab client calls:

```js
L4E.registerTab({ id, render(state), onShow(state), onAction(act, el, state), badge(state) });
```

- `render(state)` — called on every `/api/state` arrival **for the active tab
  only** (badges update for all tabs). `poll:false` tabs never render.
- `onShow(state)` — called once per activation (hash change onto the tab).
- `onAction(act, el, state)` — one shell-level click listener routes every
  `button[data-act]` inside the tab's section here. Return a Promise and the
  shell handles the rest: `toast(j.message)` on resolve + `refreshNow()`,
  `toast(e.message)` on reject. Return nothing for local-only acts.
- `badge(state)` — nav badge text; return null/undefined/"" to hide.

Global reserved acts (shell-owned, never prefix them): `start-all`, `stop-all`,
`hints-toggle`. **Tab acts must be prefixed with the tab id** (`tools-start`,
`ideas-build`, `ov-wish`, `mem-add`, `be-scan`, …) — the shell routes by
section, but the prefix keeps markup greppable and collisions impossible.

`L4E` (shell-owned, frozen):

| member | behavior |
|---|---|
| `L4E.post(path, body)` / `L4E.get(path)` | token header attached, envelope unwrapped, throws `Error(j.message)` on `!ok`; **401 → stale-token banner + polling stops centrally** (tabs never see 401) |
| `L4E.toast(msg, ok)` | bottom-right toast, 4.2 s |
| `L4E.esc(s)` / `L4E.fmtTime(iso)` | escaping / time formatting |
| `L4E.refreshNow()` | debounced (250 ms) state refresh |
| `L4E.state` | last `/api/state` snapshot or null |
| `L4E.busy(el, promise)` | disables `el` until the promise settles (optimistic button primitive) |
| `L4E.go(hash)` | programmatic tab switch |
| `L4E.hintsOn()` | whether the hints layer is visible |

Poll loop: one 5 s interval, paused while `document.hidden`. The shell updates
`#updated`, all badges, and the active tab's `render()`.

## 4. `/api/state` shape (hints slice)

Unchanged except each `tools[]` entry now also carries manifest fields for the
hints layer: `capabilities[]`, `notes`, `tags[]`, `health` (URL string or
null). Nothing else was added — the payload stays small.

## 5. Hard rules (test-pinned — `test/ui.test.mjs`, `test/logic-ui.test.mjs`, `test/belt.test.mjs`)

1. **Interpolation**: only `ui/page.mjs`, `ui/shell.mjs`, `ui/logic-page.mjs`
   interpolate `${token}`/`${nonce}`. Tab modules never receive either value.
2. **Client JS is ES5 house style**: `var`, `function`, string concatenation —
   **no backticks and no `${` anywhere in client source** (a test asserts the
   built page contains no literal `"${"`). Constants cross the boundary via
   `JSON.stringify` interpolation in `markup()`/`client()` if needed.
3. **CSP**: every `<script>` carries the nonce (test asserts on the served
   page). No external assets — no `src`/`href` to `http(s):` anywhere
   (`default-src 'none'`). System font stack only.
4. **IDs**: tabbed-page ids are unique across the whole page; prefix anything
   generic with the tab id (`ov-wish`, `mem-note`, `logic-bar`). The
   standalone `/logic` page keeps its original unprefixed ids byte-identically
   (`wish`, `bar`, `guide`, `go`, `status`, `meta`, `toast`).
5. **`/logic` re-serves** the standalone page (never a redirect) and the
   dashboard keeps an `href="/logic"` link.
6. The dashboard never renders remote keys or absolute paths — the server
   already strips them; don't re-add them from other fields.
7. Zero npm dependencies. No build step — the page is one HTML string.

## 6. Visual system

Tokens live in `ui/styles.mjs` `:root` (dark) with a `prefers-color-scheme:
light` override — tabs consume tokens (`var(--panel)` etc.), never hardcode
colors (the Logic neon palette is the one scoped exception). Base classes
available to tabs: `chip/dot`, `grid/card`, `btn(.small/.danger)`, `pill
(.green/.blue/.amber)`, `table`, `cols`, `log`, `tag`, `files`, `empty`,
`note-row`, `strip/stat`, `toast`, `hidden`, `muted`. Hints: `.hint` (inline,
after a title) and `.hint-block` (boxed, under a control) — both hidden unless
`body.hints-on` (the shell persists the toggle in `localStorage["l4e.hints"]`).
