# API

Everything is exported from the package root:

```ts
import {
	createSingleTab,
	parseClaim,
	SIMULATED_TAB_ID,
	type CreateSingleTabOptions,
	type SingleTab,
	type SingleTabState,
	type SingleTabStatus,
	type StorageLike,
	type TabClaim,
	type TakeoverVia,
} from "@marianmeres/single-tab";
```

- [Functions](#functions): [`createSingleTab`](#createsingletaboptions),
  [`parseClaim`](#parseclaimraw)
- [Types](#types): [`SingleTab`](#singletab), [`SingleTabState`](#singletabstate),
  [`SingleTabStatus`](#singletabstatus), [`TakeoverVia`](#takeovervia),
  [`TabClaim`](#tabclaim), [`CreateSingleTabOptions`](#createsingletaboptions-1),
  [`StorageLike`](#storagelike)
- [Constants](#constants): [`SIMULATED_TAB_ID`](#simulated_tab_id)
- [Behavior](#behavior): [states](#states), [launch time](#launch-time),
  [what a tab watches](#what-a-tab-watches), [storage](#storage),
  [outside a browser](#outside-a-browser), [cleaning up](#cleaning-up)

## Functions

### `createSingleTab(options)`

Creates this tab's handle. Create **one per page load**: its tab id is what tells this
tab from every other one, a reload of the same tab included.

At creation it resolves the tab's [launch time](#launch-time) and reads the claim once.
When a tab launched after this one holds it, the instance starts as `"taken-over"`
(`via: "create"`), before the app does any work. Otherwise it starts `"idle"`.

**Parameters:**

- `options` ([`CreateSingleTabOptions`](#createsingletaboptions-1))
    - `options.key` (`string`) — The localStorage key of the claim. Tabs that share a key
      compete; give each app on an origin its own.
    - `options.launchKey` (`string`, optional) — The sessionStorage key of the tab's launch
      time. Default: `` `${key}:launched-at` ``.
    - `options.isLaunch` (`boolean`, optional) — Whether this page load is a launch.
      Default: a launch exactly when the tab has no launch time stored yet. `true` makes it
      a launch whatever is stored; `false` is the default behavior.
    - `options.tabId` (`string`, optional) — This tab's id. Default: a random UUID.
    - `options.now` (`() => number`, optional) — The clock, epoch ms. Default: `Date.now`.
    - `options.localStorage`, `options.sessionStorage` ([`StorageLike`](#storagelike),
      optional) — Default: the global ones in a browser, a refusing stand-in elsewhere.
    - `options.window` (`EventTarget`, optional) — Receives `storage` and `pageshow`.
      Default: `globalThis.window`.
    - `options.document` (`EventTarget & { visibilityState?: string }`, optional) —
      Receives `visibilitychange`. Default: `globalThis.document`.

**Returns:** [`SingleTab`](#singletab)

**Throws:** `TypeError` when `key` is not a non-empty string.

**Example:**

```ts
const tab = createSingleTab({
	key: "my-app:active-tab",
	isLaunch: new URLSearchParams(location.search).has("launch"),
});

if (tab.get().status === "taken-over") {
	showNotice(); // an older launch: do not even start
} else {
	await signIn();
	tab.claim();
}
```

### `parseClaim(raw)`

Reads a claim as stored under the key. Anything malformed (not JSON, no non-empty string
`tabId`) is `null`; a missing or non-numeric `launchedAt` or `at` is `0`. Exported for
apps that inspect the key themselves, e.g. in a debug view.

**Parameters:**

- `raw` (`string | null | undefined`) — The stored string.

**Returns:** [`TabClaim`](#tabclaim) `| null`

**Example:**

```ts
parseClaim(localStorage.getItem("my-app:active-tab"));
// { tabId: "…", launchedAt: 1765700000000, at: 1765700004211 }
```

---

## Types

### `SingleTab`

The handle `createSingleTab` returns. A [store](https://github.com/marianmeres/store) of
[`SingleTabState`](#singletabstate) plus the methods. The methods are closures without
`this`, so they can be passed around detached.

```ts
interface SingleTab extends StoreReadable<SingleTabState> {
	// from StoreReadable
	subscribe: (callback: (state: SingleTabState) => void) => Unsubscribe;
	get: () => SingleTabState;
	// its own
	readonly tabId: string;
	readonly launchedAt: number;
	claim: () => SingleTabState;
	simulateTakeover: () => void;
	destroy: () => void;
}
```

`StoreReadable` and `Unsubscribe` come from `@marianmeres/store`. `subscribe` calls the
callback at once with the current state, then on every change; the `Unsubscribe` it
returns also works with `using`.

- `tabId` — This tab's id, as written into its claim.
- `launchedAt` — Epoch ms: this tab's [launch time](#launch-time).
- `claim()` — Makes this tab the working one and starts [watching](#what-a-tab-watches)
  the key. When a tab launched after this one holds the key, it gives way instead
  (`via: "claim"`) and writes nothing. When localStorage refuses the write, the state is
  `"unavailable"`. Returns the state it leads to. Calling it again while `"active"`
  writes the claim again (a new `at`) without notifying. Once `"taken-over"`, after
  `destroy()`, it changes nothing.
- `simulateTakeover()` — For development: gives way as if another tab had claimed, with
  [`SIMULATED_TAB_ID`](#simulated_tab_id) and `via: "simulated"`. Writes nothing, so no
  other tab is affected, and a reload brings the tab back. Works from any state but
  `"taken-over"`, where it is a no-op.
- `destroy()` — Stops watching. The claim stays in the key: a later tab replaces it, and
  a reload of this tab claims again.

### `SingleTabState`

The store value.

```ts
interface SingleTabState {
	status: SingleTabStatus;
	by: TabClaim | null; // the claim this tab gave way to, with "taken-over"
	via: TakeoverVia | null; // how the takeover was seen, with "taken-over"
}
```

`by` and `via` are `null` in every other status.

### `SingleTabStatus`

```ts
type SingleTabStatus = "idle" | "active" | "taken-over" | "unavailable";
```

- `"idle"` — not claimed yet.
- `"active"` — claimed: this tab is the working one, and it watches the key.
- `"taken-over"` — another tab is the working one. Final.
- `"unavailable"` — localStorage refused the claim, so this tab takes no part. A later
  `claim()` tries again.

### `TakeoverVia`

```ts
type TakeoverVia = "create" | "claim" | "watch" | "simulated";
```

- `"create"` — a newer launch held the key when the instance was created.
- `"claim"` — a newer launch held the key when this tab tried to claim (it got ready
  later than the newer one).
- `"watch"` — another tab claimed while this one was active.
- `"simulated"` — `simulateTakeover()`.

### `TabClaim`

What the key holds, as JSON.

```ts
interface TabClaim {
	tabId: string; // the claiming tab's id
	launchedAt: number; // epoch ms: when that tab was launched (0 when unknown)
	at: number; // epoch ms: when it wrote the claim
}
```

### `CreateSingleTabOptions`

The options of [`createSingleTab`](#createsingletaboptions), described there.

```ts
interface CreateSingleTabOptions {
	key: string;
	launchKey?: string;
	isLaunch?: boolean;
	tabId?: string;
	now?: () => number;
	localStorage?: StorageLike;
	sessionStorage?: StorageLike;
	window?: EventTarget;
	document?: EventTarget & { readonly visibilityState?: string };
}
```

The last five are seams for tests and unusual hosts; a browser app passes none of them.

### `StorageLike`

```ts
type StorageLike = Pick<Storage, "getItem" | "setItem">;
```

---

## Constants

### `SIMULATED_TAB_ID`

`"simulated"` — The `tabId` in `by` after `simulateTakeover()`.

---

## Behavior

### States

```
              claim() ok                         another tab claims
   "idle" ─────────────────────▶ "active" ──────────────────────────▶ "taken-over"
     │  │                                     (or simulateTakeover)       ▲  ▲
     │  └── claim(): a newer launch holds the key ────────────────────────┘  │
     │                                                                        │
     └── created while a newer launch holds the key ──────────────────────────┘
         (the instance starts here)

   claim() refused by localStorage ──▶ "unavailable" (a later claim() tries again)
```

Subscribers get one call per change of status. `"taken-over"` is final: nothing in the
instance leaves it, and a reload of an older launch arrives there again at creation.

A method called from inside a subscriber takes effect at once: what it returns, and
`get()`, are the new state. The subscribers are called with that state after the call in
flight is over, because the store holds back a write made from inside a subscriber.

### Launch time

"Newest" means the newest **launch**, not the newest page load. The launch time is kept
in the tab's sessionStorage under `launchKey`, which survives a reload and is copied by
the browser's "Duplicate tab":

- A launch (`isLaunch: true`, or no time stored yet) stores the current time.
- Any other load keeps the stored time.
- A claim from another tab yields this tab's place only when its `launchedAt` is
  **greater**. Equal times are a reload or a duplicate of this tab: the later page load
  claims, and the earlier one gives way.

That is what keeps an older tab from coming back: mobile browsers drop background tabs
from memory and reload them when the user switches to one. Such a reload keeps the old
launch time, finds the newer claim, and starts `"taken-over"`.

The way back for a tab that gave way is therefore a new launch of it, which is what a
"Use here" button does: a new instance with `isLaunch: true`, or a reload after the
stored launch time was removed from sessionStorage (a load that finds none is a launch).
No option lets `claim()` leave `"taken-over"`.

A tab with a `launchedAt` of `0` (unknown, e.g. a claim written by something else) is
older than any launch.

### What a tab watches

Only an `"active"` tab watches. It re-reads the key on:

- `storage` on `window`, for the key or for `key === null` (`localStorage.clear()` in
  another tab). The browser fires it in every other tab of the origin.
- `visibilitychange` on `document` when the document is not hidden, and `pageshow` on
  `window`. A tab the browser froze in the background, or kept in its back/forward cache,
  misses events; it catches up the moment it shows again.

When the key holds another tab's claim, the tab gives way (`via: "watch"`) and stops
watching. A claim of an older launch never reaches the key while a newer one is there
(`claim()` gives way instead of writing), so whatever the key holds is the tab to give
way to.

### Storage

- localStorage, `key`: the claim, `{ tabId, launchedAt, at }` as JSON. Written by
  `claim()` only, never removed.
- sessionStorage, `launchKey`: the tab's launch time, epoch ms as a string. Written at
  creation on a launch.

A read that throws counts as nothing stored. A launch time that cannot be written makes
the next load a launch again. A claim that cannot be written leads to `"unavailable"`.

### Outside a browser

Without `window` and `document` globals (Node, server-side rendering) the defaults are
inert stand-ins: nothing is read, `claim()` leads to `"unavailable"`, and the storage
globals are never touched (Node 26 warns on every read of its own `localStorage`). Pass
`localStorage`, `sessionStorage`, `window` and `document` to run it anywhere else, as the
tests do.

### Cleaning up

`destroy()` removes the event listeners. A tab that gave way has already removed them.
Neither removes the claim from the key: a claim is only ever replaced by a newer one.
