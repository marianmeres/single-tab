# @marianmeres/single-tab

[![NPM](https://img.shields.io/npm/v/@marianmeres/single-tab)](https://www.npmjs.com/package/@marianmeres/single-tab)
[![License](https://img.shields.io/npm/l/@marianmeres/single-tab)](LICENSE)

Keeps one working tab of a web app per browser. When the app opens in a new tab, the
older tabs give way and can show a notice, the way a messaging web app says it is open
in another window. The most recently **launched** tab always wins.

It is meant for apps where two live instances in one browser fight each other: a voice or
video session whose audio would mix, a realtime connection the server allows once per
client, an editor whose two copies would overwrite each other's drafts. A typical case:
a native app opens the web app in a new browser tab on every tap, and the tabs left
behind keep running.

**Features:**

- The newest launch wins, older tabs give way for good; nothing blocks, nothing to release
- Launch, not page load: a reloaded older tab (mobile browsers reload tabs they dropped
  from memory) never takes over the newer one
- Tabs frozen in the background catch up as soon as they show again
- The state as a Svelte-compatible store (`subscribe`, plus `get`)
- `simulateTakeover()` to see the "taken over" screen without opening a second tab
- Safe outside a browser (server-side rendering): inert, no warnings
- TypeScript types, one dependency
  ([@marianmeres/store](https://github.com/marianmeres/store))

## Installation

```sh
npm install @marianmeres/single-tab
```

Plain ESM with type declarations. It runs in browsers; elsewhere it is inert.

## Usage

```ts
import { createSingleTab } from "@marianmeres/single-tab";

// once per page load; give each app on an origin its own key
const tab = createSingleTab({ key: "my-app:active-tab" });

tab.subscribe(({ status, by }) => {
	// "idle" → "active" → "taken-over" (final)
	if (status === "taken-over") {
		closeEverything(); // the realtime session, the mic, the timers…
		showNotice("The app is open in another tab.");
	}
});

// Claim once the tab really works, e.g. after sign-in: a launch that ends on an error
// screen should not take over a tab that works.
await signIn();
tab.claim();
```

A tab launched before the one holding the claim starts as `"taken-over"` right away, so
it can skip its startup work:

```ts
if (tab.get().status !== "taken-over") await startTheApp();
```

### In Svelte

```svelte
<script lang="ts">
	import { createSingleTab } from "@marianmeres/single-tab";

	const tab = createSingleTab({ key: "my-app:active-tab" });
	tab.claim(); // or later, once the app really works (after sign-in)
	let { children } = $props();
</script>

{#if $tab.status === "taken-over"}
	<p>The app is open in another tab. Continue there.</p>
{:else}
	<!-- unmounting the app here is what tears its session down -->
	{@render children()}
{/if}
```

### What counts as a launch

By default the first load in a tab is its launch, and every reload keeps that time (it
lives in the tab's sessionStorage). When the app knows better, it says so. For example,
a native app that opens `…?launch=<code>` on every tap, even into a tab it reuses:

```ts
const initialSearch = location.search; // read it before the app strips the param
const tab = createSingleTab({
	key: "my-app:active-tab",
	isLaunch: new URLSearchParams(initialSearch).has("launch"),
});
```

The app then has to take the parameter out of the URL (`history.replaceState`). While the
URL carries it, every reload of that tab is a launch again, the reload of a tab the
browser dropped from memory included, and that older tab would take over a newer one.

### A "Use here" button

A tab that gave way stays that way, also after the newer tab is closed. What brings the
app back into it is a new launch of that tab. The simplest one is a reload with the
stored launch time removed, because a load that finds none is a launch:

```ts
// the "Use here" button on the notice
useHereButton.onclick = () => {
	// the launchKey: `${key}:launched-at` unless the `launchKey` option says otherwise
	sessionStorage.removeItem("my-app:active-tab:launched-at");
	location.reload();
};
```

The reloaded tab is now the newest launch: it starts `"idle"`, and once it claims, the
tab that was working gives way.

Without a reload, replace the instance: `tab.destroy()`, then a new
`createSingleTab({ key, isLaunch: true })`, its subscribers, and `claim()`.

### Seeing it without a second tab

```ts
// e.g. behind a dev-only URL param
if (devMode && url.searchParams.has("simulateTakeover")) tab.simulateTakeover();
```

The tab gives way exactly as on a real takeover, but nothing is written to localStorage,
so the other tabs are not affected. A reload brings it back.

## Limits

- **One browser.** Tabs coordinate through localStorage, so another browser or another
  device is not seen. If a second session elsewhere must be refused too, the server has
  to do it.
- **An older tab stays given way** even after the newer one is closed, including on a
  reload: the claim of the newer launch stays in the key. A new launch is the way back:
  see [A "Use here" button](#a-use-here-button).

## API

See [API.md](API.md) for the complete reference: every option, the states and how one
leads to another, and what is read and written where.

## Development

Node LTS (`.node-version`), pnpm, Biome, `node:test`. The source is erasable-only
TypeScript that Node runs directly; `dist/` is built only for publishing.

| Command                             | Does                                                                |
| ----------------------------------- | ------------------------------------------------------------------- |
| `pnpm install`                      | installs the dev tooling                                            |
| `pnpm test` / `pnpm run test:watch` | `node --test` over `tests/**/*.test.ts`                             |
| `pnpm run typecheck`                | `tsc --noEmit` over `src` and `tests`                               |
| `pnpm run lint`                     | `biome check .`: format, lint and import order, read-only           |
| `pnpm run format`                   | `biome check --write .`: fixes all of the above                     |
| `pnpm run ci`                       | typecheck + lint + test, what CI runs                               |
| `pnpm run build`                    | `tsc -p tsconfig.build.json` → `dist/`                              |
| `pnpm run release`                  | `ci`, then bump, commit, tag, push (`@marianmeres/release` via npx) |
| `pnpm run rp` / `pnpm run rpm`      | patch / minor release: `ci`, tag, `pnpm publish`, then push         |

## License

[MIT](LICENSE)
