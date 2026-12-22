# Jiro

A fast, local-first Jira client: SvelteKit (SSR off) + nanostores, Jira's data cached in SQLite in the browser. Write
code, comments, docs and commit messages in English.

## Layout

Feature modules, as in the friendzone frontend:

```
src/lib/
  modules/<feature>/
    components/<name>/<name>.svelte + index.ts   # index.ts: export { default as Name } from './name.svelte'
    model/<name>.model.ts + index.ts             # index.ts: export * from './name.model.ts'
    pages/<name>.svelte + index.ts               # what a route renders
  shared/
    components/   # UI with no feature of its own: avatar, picker, editor…
    helpers/      # small pure helpers
    jira/         # the Jira client: api.ts (types and normalization), client.ts (requests), fields, ADF, wiki markup
    db/           # the SQLite cache (db.ts) and its worker
  server/         # server-only code (the session cookie)
src/routes/       # thin: a +page.svelte renders a module's page; api/ is the Jira proxy
tests/unit/       # bun test
tests/e2e/        # Playwright against the fake Jira in tests/e2e/jira.ts
```

- Files and folders are kebab-case; a component's name stays PascalCase in its `index.ts`.
- Model barrels re-export names (`export *`), not namespaces: Svelte's `$store` syntax needs a top-level identifier.
- Import through `#lib/…` with the full file name (`#lib/shared/components/avatar/index.ts`): package `imports` do not
  resolve directories. Files in the same folder import each other with `./`.

## Dependencies between models

`session` (who is signed in, `fail`) is the leaf. `issue` (issues, edits, the offline write queue) reads `session`.
`views` (views, boards, sync) reads `issue`. `app` (load from the cache, sign in and out, reset) reads them all.

- Models import sibling model files directly, never through a barrel. `issue.model.ts` and `queue.model.ts` import each
  other; keep that cycle to calls made at run time, never at module load.
- Components and pages import models through the barrels.
- `shared/` imports nothing from `modules/` except `modules/session/model` (`me`, for the site's URLs).

## State and cache

- nanostores atoms hold the state in memory; every write also goes to SQLite (`shared/db/db.ts`) row by row. `load()`
  in `app.model.ts` restores the atoms at start.
- Bump `SCHEMA` in `app.model.ts` when `Issue` gains fields: the delta sync never refetches an unchanged issue, so the
  cached issues have to go.
- Several Jira sites: a tab shows one. Its host is in every proxy URL (`rest()` in `shared/jira/client.ts`, never a bare
  `/api/jira/`), its rows in SQLite carry a `site` column, and switching reloads the page instead of resetting atoms.
- The service worker keeps every picture in the `jiro-files` cache; signing out deletes it.
- Per-browser conveniences (Filter and Display per view, panel widths, folded sections, the last site) are
  `kept(key, initial)` stores from `shared/helpers/ui.ts`: `@nanostores/persistent` JSON under `jiro.<key>`, the same in
  every tab. Not for anything that must reach Jira or another device: that goes to SQLite or Jira.

## Themes

- Colours are tokens in `src/app.css`, each `light-dark(light, dark)`; components use them (`bg-accent`,
  `text-link`, `var(--border)`), never a raw colour or `dark:`.
- The system's scheme by default; `<html data-theme="light|dark|<name>">` picks one. The script in `app.html` sets it
  before the first paint from `jiro.theme` (a `kept('theme', …)` store, so JSON). A new theme is a
  `:root[data-theme='<name>']` block with its `color-scheme` and the tokens it changes.

## Sizes

- Text and control sizes are tokens in `src/app.css` that grow to iOS sizes on a phone: `text-ui|small|tiny|control`, `text-title`, `size-icon|icon-sm` (lucide icons), radii (rounder on a phone), `glass` (a phone's floating toolbar buttons),
  `h-|size-|min-h-control|row|chip`. Use them instead of `text-[…rem]` or a `max-md:` size of a component's own.
- All sizes in `rem`, never `px`: `:root { font-size: 16px }` in `app.css` is the one knob that scales the whole UI
  (8px → `0.5rem`). Panel widths too (`Resizer` works in rem; `rem()` in `shared/helpers/ui.ts` gives 1rem in px).
  Stay in `px`: hairline borders and outlines (`1px`, `2px`), breakpoints, what measures the screen or a device
  (safe areas, Safari's toolbar, the 16px under which iOS zooms into a field) and coordinates from the DOM.

## Phone

- Under 768px the app is a phone's: the floating tab bar, the sidebar as a drawer, an issue over the list.
- What a button opens (a picker, a menu) goes through `Popover` (`shared/components/popover`): a popup at the button on
  a wide screen, a bottom sheet (`Sheet`) on a phone. `Picker` is built on it; don't place a `Popup` by hand for a menu.
- No hover and no right click there: what a hover reveals also shows under `pointer-coarse:`, and a finger held on a
  row or card opens its menu (`menuAt` in `row-actions.svelte.ts`), which is also how rows get marked.

## Checks

- `bun run check` (types), `bun test` (unit), `bun run test:e2e` (Playwright).
- Vite allows one dev server per project: with one already running, point e2e at it with `E2E_PORT=<its port>`.
- Mark a deliberate simplification with a `ponytail:` comment naming its ceiling and the upgrade path.
