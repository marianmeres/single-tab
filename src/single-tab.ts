/**
 * One working tab of a web app per browser: the most recently launched tab wins.
 *
 * Every tab of the app on one origin shares one localStorage key, the **claim**. A tab
 * that works writes `{ tabId, launchedAt, at }` there; every tab that claimed before it
 * sees the key change and gives way, for good. Nothing is locked and nothing has to be
 * released: the newest launch overwrites the key, and a tab that crashed leaves nothing
 * that blocks anyone.
 *
 * "Newest" means the newest **launch**, not the newest page load. A launch is when the
 * tab was opened for a new session; its time is kept in the tab's sessionStorage, so a
 * reload keeps it. Mobile browsers reload a tab they dropped from memory the moment the
 * user switches to it, and an older tab coming back that way must not take over the
 * newer one.
 *
 * @module
 */
import { createStore, type StoreReadable } from "@marianmeres/store";

/** What the claim key holds. */
export interface TabClaim {
	/** The claiming tab's id, random per page load. */
	tabId: string;
	/** Epoch ms: when that tab was launched (0 when unknown). */
	launchedAt: number;
	/** Epoch ms: when that tab wrote the claim. */
	at: number;
}

/**
 * - `"idle"`: not claimed yet.
 * - `"active"`: claimed; this tab is the working one and watches the key.
 * - `"taken-over"`: another tab is the working one. Final.
 * - `"unavailable"`: localStorage refused the claim, so this tab takes no part.
 */
export type SingleTabStatus = "idle" | "active" | "taken-over" | "unavailable";

/**
 * How a takeover was seen:
 * - `"create"`: a newer launch held the key when the instance was created
 * - `"claim"`: a newer launch held the key when this tab tried to claim
 * - `"watch"`: another tab claimed while this one was active
 * - `"simulated"`: {@link SingleTab.simulateTakeover}
 */
export type TakeoverVia = "create" | "claim" | "watch" | "simulated";

/** The store value. */
export interface SingleTabState {
	status: SingleTabStatus;
	/** The claim this tab gave way to: set with `"taken-over"`, else `null`. */
	by: TabClaim | null;
	/** How the takeover was seen: set with `"taken-over"`, else `null`. */
	via: TakeoverVia | null;
}

/** The part of `Storage` that is used. */
export type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** Options of {@link createSingleTab}. */
export interface CreateSingleTabOptions {
	/**
	 * The localStorage key of the claim. Tabs that share it compete; give each app on
	 * an origin its own.
	 */
	key: string;
	/** The sessionStorage key of this tab's launch time. Default: `${key}:launched-at`. */
	launchKey?: string;
	/**
	 * Whether this page load is a launch. Default: a launch exactly when the tab has no
	 * launch time stored yet (its first load); a reload keeps the stored one. Pass
	 * `true` when the app has a better signal, e.g. a launch parameter in the URL.
	 */
	isLaunch?: boolean;
	/** This tab's id. Default: a random UUID per instance. */
	tabId?: string;
	/** The clock, epoch ms. Default: `Date.now`. */
	now?: () => number;
	/** Default: `globalThis.localStorage` in a browser; a refusing stand-in elsewhere. */
	localStorage?: StorageLike;
	/** Default: `globalThis.sessionStorage` in a browser; a refusing stand-in elsewhere. */
	sessionStorage?: StorageLike;
	/** Receives `storage` and `pageshow`. Default: `globalThis.window`. */
	window?: EventTarget;
	/** Receives `visibilitychange`. Default: `globalThis.document`. */
	document?: EventTarget & { readonly visibilityState?: string };
}

/** The instance {@link createSingleTab} returns. */
export interface SingleTab extends StoreReadable<SingleTabState> {
	/** This tab's id. */
	readonly tabId: string;
	/** Epoch ms: this tab's launch time. */
	readonly launchedAt: number;
	/**
	 * Makes this tab the working one, unless a newer launch holds the key, and starts
	 * watching the key. Returns the state it leads to. Calling it again while active
	 * writes the claim again; once taken over, after `destroy()` or outside a browser
	 * it changes nothing.
	 */
	claim: () => SingleTabState;
	/**
	 * For development: gives way as if another tab had claimed, with
	 * {@link SIMULATED_TAB_ID}. Writes nothing, so no other tab is affected; a reload
	 * brings the tab back. A no-op once taken over.
	 */
	simulateTakeover: () => void;
	/** Stops watching. The claim stays where it is: a later tab replaces it. */
	destroy: () => void;
}

/** The `tabId` of the claim a simulated takeover reports. */
export const SIMULATED_TAB_ID = "simulated";

const IDLE: SingleTabState = Object.freeze({ status: "idle", by: null, via: null });

/** Reads a claim; anything malformed is no claim. */
export function parseClaim(raw: string | null | undefined): TabClaim | null {
	if (!raw) return null;
	try {
		const v = JSON.parse(raw);
		if (!v || typeof v !== "object" || typeof v.tabId !== "string" || !v.tabId) {
			return null;
		}
		const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
		return { tabId: v.tabId, launchedAt: num(v.launchedAt), at: num(v.at) };
	} catch {
		return null;
	}
}

/** A random UUID; ten base-36 characters where `randomUUID` is missing (no secure context). */
function randomTabId(): string {
	try {
		return globalThis.crypto.randomUUID();
	} catch {
		return Math.random().toString(36).slice(2, 12);
	}
}

/**
 * A browser window. The storage globals are read only there: Node 26 has its own
 * `localStorage` global and warns on every read of it without `--localstorage-file`,
 * so server-side rendering would print a warning for nothing.
 */
const isBrowser = (): boolean =>
	typeof globalThis.window !== "undefined" &&
	typeof globalThis.document !== "undefined";

/** The global storage, or a stand-in that reads nothing and refuses writes. */
function storageOrStub(name: "localStorage" | "sessionStorage"): StorageLike {
	if (isBrowser()) {
		try {
			// reading the property throws where storage is blocked for the origin
			const storage = globalThis[name] as Storage | undefined;
			if (storage) return storage;
		} catch {
			// fall through
		}
	}
	return {
		getItem: () => null,
		setItem: () => {
			throw new Error(`${name} is not available`);
		},
	};
}

/**
 * This tab's launch time: now on a launch, stored for the reloads to come; else the
 * stored one; now when nothing usable is stored.
 */
function resolveLaunchedAt(
	session: StorageLike,
	launchKey: string,
	isLaunch: boolean | undefined,
	now: number,
): number {
	if (isLaunch !== true) {
		try {
			const stored = Number(session.getItem(launchKey));
			if (Number.isFinite(stored) && stored > 0) return stored;
		} catch {
			// unreadable: treated as a first load
		}
	}
	try {
		session.setItem(launchKey, String(now));
	} catch {
		// unwritable: the next load counts as a launch too, nothing worse
	}
	return now;
}

/**
 * Creates this tab's claim handle. Create one per page load: its tab id is what tells
 * this tab from the others, a reload included.
 *
 * Reads the key once at creation: when a tab launched after this one holds it, the
 * instance starts as `"taken-over"` (`via: "create"`), before the app does any work.
 *
 * @throws {TypeError} when `key` is not a non-empty string
 */
export function createSingleTab(options: CreateSingleTabOptions): SingleTab {
	const { key, isLaunch } = options ?? ({} as CreateSingleTabOptions);
	if (typeof key !== "string" || !key) {
		throw new TypeError("createSingleTab: `key` must be a non-empty string");
	}
	const launchKey = options.launchKey || `${key}:launched-at`;
	const now = options.now ?? Date.now;
	const local = options.localStorage ?? storageOrStub("localStorage");
	const session = options.sessionStorage ?? storageOrStub("sessionStorage");
	const win: EventTarget = options.window ?? globalThis.window ?? new EventTarget();
	const doc: EventTarget & { readonly visibilityState?: string } =
		options.document ?? globalThis.document ?? new EventTarget();

	const tabId = options.tabId || randomTabId();
	const launchedAt = resolveLaunchedAt(session, launchKey, isLaunch, now());

	let destroyed = false;
	let unlisten: (() => void) | null = null;

	function read(): TabClaim | null {
		try {
			return parseClaim(local.getItem(key));
		} catch {
			return null;
		}
	}

	// A claim of another tab launched after this one. Equal launch times are no newer:
	// a reload or a duplicate of this tab carries this tab's own launch time.
	function newerLaunch(): TabClaim | null {
		const current = read();
		return current && current.tabId !== tabId && current.launchedAt > launchedAt
			? current
			: null;
	}

	const atCreate = newerLaunch();
	// What the instance decides on, and what `get()` returns. Never read back from the
	// store: a write made from inside a subscriber waits there until that subscriber
	// returns, so the store may still hold the state before it.
	let state: SingleTabState = atCreate
		? { status: "taken-over", by: atCreate, via: "create" }
		: IDLE;
	const store = createStore<SingleTabState>(state);

	function setState(next: SingleTabState): void {
		state = next;
		store.set(next);
	}

	function stopListening(): void {
		unlisten?.();
		unlisten = null;
	}

	function giveWay(by: TabClaim, via: TakeoverVia): void {
		if (state.status === "taken-over") return;
		stopListening();
		setState({ status: "taken-over", by, via });
	}

	// Any claim but this tab's, once this tab is active. A claim never comes from an
	// older launch (`claim` gives way to a newer one instead of writing), so the claim
	// in the key is always the one to give way to.
	function check(): void {
		if (state.status !== "active") return;
		const current = read();
		if (current && current.tabId !== tabId) giveWay(current, "watch");
	}

	function listen(): void {
		if (unlisten) return;
		// `key === null`: another tab called `localStorage.clear()`; re-read.
		const onStorage = (e: Event) => {
			const changed = (e as StorageEvent).key;
			if (changed === key || changed === null) check();
		};
		// A frozen background tab gets no events until it wakes: re-read when it shows.
		const onVisibility = () => {
			if (doc.visibilityState !== "hidden") check();
		};
		win.addEventListener("storage", onStorage);
		win.addEventListener("pageshow", check);
		doc.addEventListener("visibilitychange", onVisibility);
		unlisten = () => {
			win.removeEventListener("storage", onStorage);
			win.removeEventListener("pageshow", check);
			doc.removeEventListener("visibilitychange", onVisibility);
		};
	}

	function claim(): SingleTabState {
		if (destroyed || state.status === "taken-over") return state;
		const newer = newerLaunch();
		if (newer) {
			giveWay(newer, "claim");
			return state;
		}
		try {
			local.setItem(key, JSON.stringify({ tabId, launchedAt, at: now() }));
		} catch {
			if (state.status !== "unavailable") {
				stopListening();
				setState({ status: "unavailable", by: null, via: null });
			}
			return state;
		}
		if (state.status !== "active") {
			setState({ status: "active", by: null, via: null });
		}
		listen();
		return state;
	}

	function simulateTakeover(): void {
		const t = now();
		giveWay({ tabId: SIMULATED_TAB_ID, launchedAt: t, at: t }, "simulated");
	}

	function destroy(): void {
		destroyed = true;
		stopListening();
	}

	return {
		tabId,
		launchedAt,
		subscribe: store.subscribe,
		get: () => state,
		claim,
		simulateTakeover,
		destroy,
	};
}
