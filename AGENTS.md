# @marianmeres/single-tab — Agent Guide

## Quick Reference

- **What**: one working tab of a web app per browser; the most recently launched tab
  wins, older tabs give way for good. A localStorage claim watched across tabs, exposed
  as a Svelte-compatible store. One factory, `createSingleTab`.
- **Stack**: TypeScript (erasable-only), Node LTS (`.node-version`), pnpm, `node:test`,
  Biome.
- **Runtime**: browsers (localStorage, sessionStorage, `storage` / `pageshow` /
  `visibilitychange` events). Inert elsewhere. Developed and tested on Node LTS with
  injected fakes.
- **Dependency**: [@marianmeres/store](https://www.npmjs.com/package/@marianmeres/store),
  which publishes the state to the subscribers.
- **Registry**: npm, public. Not on JSR.
- **Install**: `pnpm install` | **Test**: `pnpm test` | **Check all**: `pnpm run ci` |
  **Build**: `pnpm run build` | **Release**: human only

## Project Structure

```
src/index.ts              the only entry point (package.json "exports"); re-exports single-tab.ts
src/single-tab.ts         all implementation and types
tests/single-tab.test.ts  node:test suite on fake storages, events and clock; imports ../src/index.ts
dist/                     `tsc -p tsconfig.build.json` output; gitignored; the only code npm gets
tmp/                      scratch, gitignored
README.md, API.md         human docs: overview / complete reference
CHANGELOG.md              user-visible changes, newest first
```

## Public API

| Export                     | Kind      | Purpose                                                                                         |
| -------------------------- | --------- | ----------------------------------------------------------------------------------------------- |
| `createSingleTab(options)` | function  | Creates a `SingleTab`. `options.key` required                                                   |
| `SingleTab`                | interface | `StoreReadable<SingleTabState>` + `tabId`, `launchedAt`, `claim`, `simulateTakeover`, `destroy` |
| `SingleTabState`           | interface | `{ status, by, via }`                                                                           |
| `SingleTabStatus`          | type      | `"idle" \| "active" \| "taken-over" \| "unavailable"`                                           |
| `TakeoverVia`              | type      | `"create" \| "claim" \| "watch" \| "simulated"`                                                 |
| `TabClaim`                 | interface | `{ tabId, launchedAt, at }`, the JSON in the key                                                |
| `CreateSingleTabOptions`   | interface | `key`, `launchKey?`, `isLaunch?` + seams (`tabId`, `now`, storages, `window`, `document`)       |
| `StorageLike`              | type      | `Pick<Storage, "getItem" \| "setItem">`                                                         |
| `parseClaim(raw)`          | function  | Stored string → `TabClaim \| null`                                                              |
| `SIMULATED_TAB_ID`         | const     | `"simulated"`, the `by.tabId` of a simulated takeover                                           |

Signatures and examples: [API.md](./API.md).

## Key Behaviors

Each of these has a test. Changing one is a breaking change.

1. The newest **launch** wins, not the newest page load. Launch time lives in
   sessionStorage (`launchKey`, default `${key}:launched-at`): set to now on a launch,
   kept on any other load. Default launch = nothing stored yet; `isLaunch: true` forces one.
2. Another tab's claim beats this tab only with a strictly greater `launchedAt`. Equal
   = a reload or duplicate of this tab: the later page load claims.
3. At creation the key is read once: a newer launch there → starts `"taken-over"`,
   `via: "create"`. Otherwise `"idle"`.
4. `claim()`: newer launch in the key → `"taken-over"`, `via: "claim"`, nothing written.
   Write refused → `"unavailable"`. Else writes `{ tabId, launchedAt, at }`, goes
   `"active"` and starts watching. Re-claiming while active rewrites without notifying.
5. Only `"active"` watches: `storage` (key or `null`), `visibilitychange` (not hidden),
   `pageshow`. Any claim with another `tabId` → `"taken-over"`, `via: "watch"`, listeners
   removed.
6. `"taken-over"` is final. `claim()` and `simulateTakeover()` are then no-ops.
7. `simulateTakeover()` gives way with `SIMULATED_TAB_ID`, `via: "simulated"`, from any
   other state, and writes nothing.
8. `destroy()` removes listeners and makes `claim()` inert. The claim is never removed
   from the key by anything.
9. Outside a browser (no `window` / `document`) the storage globals are never read (Node
   26 warns on reading its `localStorage`): refusing stand-ins, so `claim()` →
   `"unavailable"`.
10. Subscribers get one synchronous call per change of status; the methods are closures
    without `this`.
11. The instance decides on its own `state` variable, which `get()` returns, never on
    what the store holds: the store queues a write made from inside a subscriber. So a
    method called from a subscriber returns the new state at once, and `"taken-over"`
    stays final there too.

## Critical Conventions

1. **Runtime policy** — Node at the keyboard, npm as the registry. No `Deno.*`, `Bun.*`,
   `bun:*`, `jsr:` or `npm:` specifiers, and no `node:*` in `src/`: the package runs in
   browsers. Nothing is built, tested or documented for Bun or Deno.
2. **Erasable TypeScript** — no `enum`, `namespace`, constructor parameter properties;
   `import type` for types; explicit `.ts` import extensions (rewritten to `.js` on emit).
   Node strips types and never checks them: `pnpm run typecheck` is the only type gate.
   `lib` includes `"dom"` (Storage, StorageEvent, Document types).
3. **Formatting** — tabs, 4 wide, 90 columns, double quotes (`biome.json`); manifests
   (`package.json`) at 2 spaces; YAML 2 spaces. `pnpm run format` before committing;
   `pnpm run lint` is the read-only check CI runs.
4. **Tests** — `node:test` + `node:assert/strict`. A "browser" is one shared in-memory
   localStorage and one clock; each "tab" gets its own sessionStorage, `EventTarget`
   window and fake document. A browser fires `storage` only in the OTHER tabs, so tests
   dispatch it themselves. No real timers, no sleeps.
5. **No `console.*` in `src/`.** The store state is the only output.
6. **No `engines` field**: the built package runs in browsers; `engines` would only warn
   consumers on an older Node. Node 24.12+ is needed only to run the `.ts` source, which
   `.node-version` covers.
7. **Publishing** — npm gets `dist` + `API.md` + `AGENTS.md` + `CHANGELOG.md` (`files`);
   `exports` with `types` first. `pnpm publish` runs `ci` then `build` via
   `prepublishOnly`. Releasing is a human action: `pnpm run rp` / `rpm` (patch / minor),
   or `pnpm run release major --before-push "pnpm publish"`. The manifest says `0.0.0`
   until the first release, which is the `major` form (→ 1.0.0): the release tool only
   bumps, it never releases the version the manifest already has.
8. **Changelog** — record every user-visible change under "Unreleased" in `CHANGELOG.md`.
9. **Public package** — no private project, company or package names in source, docs,
   comments or tests.

## Known Limits

- **One browser only**: tabs coordinate through localStorage. Another browser or device
  is invisible; refusing those is a server's job.
- **No release of a claim**: an older tab stays given way after the newer one closes,
  also across reloads. A new launch is the way back (a "Use here" button): a new
  instance with `isLaunch: true`, or a reload after the launch time was removed from
  sessionStorage. Deliberate: no heartbeat, no lock, and no option that lets `claim()`
  leave `"taken-over"`.

## Before Making Changes

- [ ] Read `src/single-tab.ts`: the whole implementation is one closure
- [ ] Add or extend a test in `tests/`, then run `pnpm run ci`
- [ ] Keep this file, `README.md`, `API.md` and `CHANGELOG.md` in step with the code

## Documentation Index

- [README.md](./README.md) — overview, install, usage
- [API.md](./API.md) — complete reference, behavior notes
- [CHANGELOG.md](./CHANGELOG.md) — version history, breaking changes
