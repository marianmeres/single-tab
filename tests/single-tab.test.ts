import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	createSingleTab,
	parseClaim,
	SIMULATED_TAB_ID,
	type SingleTab,
	type SingleTabState,
	type StorageLike,
} from "../src/index.ts";

const KEY = "app:active-tab";
const LAUNCH_KEY = `${KEY}:launched-at`;

class MemStorage implements StorageLike {
	map = new Map<string, string>();
	getItem(k: string) {
		return this.map.get(k) ?? null;
	}
	setItem(k: string, v: string) {
		this.map.set(k, String(v));
	}
}

class FakeDocument extends EventTarget {
	visibilityState = "visible";
}

/** A storage whose writes throw, like a blocked or full localStorage. */
const refusing: StorageLike = {
	getItem: () => null,
	setItem: () => {
		throw new Error("QuotaExceededError");
	},
};

/**
 * One browser: one localStorage and one clock for all its tabs; each tab gets its own
 * sessionStorage, window and document. A browser fires `storage` in every OTHER tab when
 * one writes the key; here a test fires it with `tab.storageEvent()`.
 */
function browser() {
	const local = new MemStorage();
	let clock = 1_000_000;
	const now = () => clock;
	const tick = (ms: number) => {
		clock += ms;
	};

	function tab(
		tabId: string,
		opts: { isLaunch?: boolean; session?: MemStorage; local?: StorageLike } = {},
	) {
		const session = opts.session ?? new MemStorage();
		const window = new EventTarget();
		const document = new FakeDocument();
		const api = createSingleTab({
			key: KEY,
			tabId,
			now,
			localStorage: opts.local ?? local,
			sessionStorage: session,
			window,
			document,
			...(opts.isLaunch === undefined ? {} : { isLaunch: opts.isLaunch }),
		});
		const storageEvent = (key: string | null = KEY) =>
			window.dispatchEvent(Object.assign(new Event("storage"), { key }));
		const show = () => {
			document.visibilityState = "visible";
			document.dispatchEvent(new Event("visibilitychange"));
		};
		const hide = () => {
			document.visibilityState = "hidden";
			document.dispatchEvent(new Event("visibilitychange"));
		};
		return { api, window, document, session, storageEvent, show, hide };
	}

	return { local, now, tick, tab, claim: () => parseClaim(local.getItem(KEY)) };
}

/** Records every value a subscriber gets. */
function record(t: SingleTab) {
	const log: SingleTabState[] = [];
	const unsubscribe = t.subscribe((s) => log.push(s));
	return { log, unsubscribe, statuses: () => log.map((s) => s.status) };
}

describe("claim", () => {
	test("starts idle, then active, and writes the claim", () => {
		const b = browser();
		const a = b.tab("A");
		const { statuses } = record(a.api);
		assert.deepEqual(a.api.get(), { status: "idle", by: null, via: null });

		const state = a.api.claim();

		assert.equal(state.status, "active");
		assert.deepEqual(statuses(), ["idle", "active"]);
		assert.deepEqual(b.claim(), {
			tabId: "A",
			launchedAt: a.api.launchedAt,
			at: b.now(),
		});
	});

	test("claiming again while active rewrites the claim without notifying", () => {
		const b = browser();
		const a = b.tab("A");
		const { statuses } = record(a.api);
		a.api.claim();
		b.tick(500);
		a.api.claim();
		assert.deepEqual(statuses(), ["idle", "active"]);
		assert.equal(b.claim()?.at, b.now());
	});

	test("is unavailable when localStorage refuses, and takes no part", () => {
		const b = browser();
		const a = b.tab("A", { local: refusing });
		const state = a.api.claim();
		assert.deepEqual(state, { status: "unavailable", by: null, via: null });
		a.storageEvent();
		a.api.simulateTakeover();
		assert.equal(a.api.get().status, "taken-over", "the simulation still works");
	});

	test("throws on a missing key", () => {
		assert.throws(() => createSingleTab({ key: "" }), TypeError);
		// @ts-expect-error: no options at all
		assert.throws(() => createSingleTab(), TypeError);
	});
});

describe("takeover", () => {
	test("an active tab gives way once when a later tab claims", () => {
		const b = browser();
		const a = b.tab("A");
		const { log } = record(a.api);
		a.api.claim();

		b.tick(5000);
		const c = b.tab("B");
		c.api.claim();
		a.storageEvent();
		a.storageEvent();

		assert.deepEqual(
			log.map((s) => s.status),
			["idle", "active", "taken-over"],
		);
		assert.deepEqual(a.api.get(), {
			status: "taken-over",
			by: { tabId: "B", launchedAt: c.api.launchedAt, at: b.now() },
			via: "watch",
		});
		assert.equal(c.api.get().status, "active");
	});

	test("a frozen tab missed the storage event: it catches up when it shows again", () => {
		const b = browser();
		const a = b.tab("A");
		a.api.claim();
		b.tick(1000);
		b.tab("B").api.claim();

		a.hide();
		assert.equal(a.api.get().status, "active", "nothing while hidden");
		a.show();
		assert.equal(a.api.get().status, "taken-over");
		assert.equal(a.api.get().via, "watch");
	});

	test("catches up on pageshow (back from the back/forward cache)", () => {
		const b = browser();
		const a = b.tab("A");
		a.api.claim();
		b.tick(1000);
		b.tab("B").api.claim();
		a.window.dispatchEvent(new Event("pageshow"));
		assert.equal(a.api.get().status, "taken-over");
	});

	test("ignores other keys, its own claim, and a cleared storage", () => {
		const b = browser();
		const a = b.tab("A");
		a.api.claim();

		b.local.setItem("other", "1");
		a.storageEvent("other");
		a.api.claim();
		a.storageEvent();
		b.local.map.clear();
		a.storageEvent(null);
		a.show();

		assert.equal(a.api.get().status, "active");
	});

	test("re-reads on clear() elsewhere (key null) and gives way to a claim found there", () => {
		const b = browser();
		const a = b.tab("A");
		a.api.claim();
		b.tick(1);
		b.tab("B").api.claim();
		a.storageEvent(null);
		assert.equal(a.api.get().status, "taken-over");
	});

	test("an idle tab is never taken over by a watch", () => {
		const b = browser();
		const a = b.tab("A");
		b.tick(1);
		b.tab("B").api.claim();
		a.storageEvent();
		a.show();
		assert.equal(a.api.get().status, "idle");
	});

	test("taken over is final: claim() changes nothing and writes nothing", () => {
		const b = browser();
		const a = b.tab("A");
		a.api.claim();
		b.tick(1);
		b.tab("B").api.claim();
		a.storageEvent();
		const after = a.api.claim();
		assert.equal(after.status, "taken-over");
		assert.equal(b.claim()?.tabId, "B");
	});

	test("destroy() stops watching and makes claim() inert", () => {
		const b = browser();
		const a = b.tab("A");
		a.api.claim();
		a.api.destroy();
		b.tick(1);
		b.tab("B").api.claim();
		a.storageEvent();
		a.show();
		assert.equal(a.api.get().status, "active");
		a.api.claim();
		assert.equal(b.claim()?.tabId, "B");
	});
});

describe("the newest launch wins", () => {
	test("an older launch reloaded later starts taken over and never claims", () => {
		const b = browser();
		const aSession = new MemStorage();
		const a1 = b.tab("A1", { session: aSession });
		a1.api.claim();

		b.tick(60_000);
		const n = b.tab("N");
		n.api.claim();

		// the browser dropped A from memory and reloads it when the user switches to it
		b.tick(60_000);
		const a2 = b.tab("A2", { session: aSession });
		assert.equal(a2.api.launchedAt, a1.api.launchedAt);
		assert.equal(a2.api.get().status, "taken-over");
		assert.equal(a2.api.get().via, "create");
		assert.equal(a2.api.get().by?.tabId, "N");

		a2.api.claim();
		assert.equal(b.claim()?.tabId, "N");
	});

	test("a reload or a duplicate of the working tab (same launch) takes over", () => {
		const b = browser();
		const session = new MemStorage();
		const n1 = b.tab("N1", { session });
		n1.api.claim();
		b.tick(30_000);
		const n2 = b.tab("N2", { session });
		assert.equal(n2.api.get().status, "idle");
		assert.equal(n2.api.claim().status, "active");
		assert.equal(b.claim()?.tabId, "N2");
	});

	test("isLaunch: true makes a reused tab the newest, whatever its past", () => {
		const b = browser();
		const session = new MemStorage();
		b.tab("A", { session }).api.claim();
		b.tick(1000);
		b.tab("B").api.claim();
		b.tick(1000);
		const again = b.tab("A-relaunched", { session, isLaunch: true });
		assert.equal(again.api.get().status, "idle");
		assert.equal(again.api.claim().status, "active");
	});

	test("the way back: a tab that gave way, reloaded without its launch time, is the newest", () => {
		const b = browser();
		const session = new MemStorage();
		const a = b.tab("A", { session });
		a.api.claim();
		b.tick(1000);
		const n = b.tab("N");
		n.api.claim();
		a.storageEvent();
		assert.equal(a.api.get().status, "taken-over");

		// a "Use here" button: drop the stored launch time, then reload
		b.tick(1000);
		session.map.delete(LAUNCH_KEY);
		const again = b.tab("A2", { session });
		assert.equal(again.api.launchedAt, b.now());
		assert.equal(again.api.get().status, "idle");
		assert.equal(again.api.claim().status, "active");
		n.storageEvent();
		assert.equal(n.api.get().status, "taken-over");
		assert.equal(n.api.get().by?.tabId, "A2");
	});

	test("two tabs ready out of order: the newer launch keeps the key", () => {
		const b = browser();
		const older = b.tab("older");
		b.tick(1000);
		const newer = b.tab("newer");
		assert.equal(newer.api.claim().status, "active");
		const state = older.api.claim();
		assert.equal(state.status, "taken-over");
		assert.equal(state.via, "claim");
		assert.equal(state.by?.tabId, "newer");
		assert.equal(b.claim()?.tabId, "newer");
	});
});

describe("launch time", () => {
	test("the first load in a tab is a launch, stored for the reloads", () => {
		const b = browser();
		const session = new MemStorage();
		const t = b.tab("A", { session });
		assert.equal(t.api.launchedAt, b.now());
		assert.equal(session.getItem(LAUNCH_KEY), String(b.now()));
	});

	test("a later load keeps the stored time unless isLaunch says otherwise", () => {
		const b = browser();
		const session = new MemStorage();
		const first = b.tab("A", { session }).api.launchedAt;
		b.tick(1000);
		assert.equal(b.tab("A2", { session }).api.launchedAt, first);
		assert.equal(b.tab("A3", { session, isLaunch: false }).api.launchedAt, first);
		assert.equal(b.tab("A4", { session, isLaunch: true }).api.launchedAt, b.now());
	});

	test("a custom launchKey", () => {
		const session = new MemStorage();
		createSingleTab({
			key: KEY,
			launchKey: "custom",
			localStorage: new MemStorage(),
			sessionStorage: session,
			window: new EventTarget(),
			document: new FakeDocument(),
		});
		assert.ok(session.getItem("custom"));
		assert.equal(session.getItem(LAUNCH_KEY), null);
	});
});

describe("simulateTakeover", () => {
	test("gives way once with the simulated id and writes nothing", () => {
		const b = browser();
		const a = b.tab("A");
		const { statuses } = record(a.api);
		a.api.claim();
		const before = b.local.getItem(KEY);

		a.api.simulateTakeover();
		a.api.simulateTakeover();

		assert.deepEqual(statuses(), ["idle", "active", "taken-over"]);
		assert.equal(a.api.get().by?.tabId, SIMULATED_TAB_ID);
		assert.equal(a.api.get().via, "simulated");
		assert.equal(b.local.getItem(KEY), before);
	});

	test("works from idle too", () => {
		const b = browser();
		const a = b.tab("A");
		a.api.simulateTakeover();
		assert.equal(a.api.get().status, "taken-over");
		assert.equal(b.claim(), null);
	});
});

// The store holds back a write made from inside a subscriber until that subscriber
// returns, so the instance must not decide on what the store holds.
describe("from inside a subscriber", () => {
	test("claim() returns the state it led to, and get() shows it at once", () => {
		const b = browser();
		const a = b.tab("A");
		const seen: string[] = [];
		let returned: SingleTabState | undefined;
		let got: SingleTabState | undefined;
		a.api.subscribe((s) => {
			seen.push(s.status);
			if (s.status === "idle") {
				returned = a.api.claim();
				got = a.api.get();
			}
		});
		assert.equal(returned?.status, "active");
		assert.equal(got?.status, "active");
		assert.deepEqual(seen, ["idle", "active"]);
		assert.equal(b.claim()?.tabId, "A");
	});

	test("claim() reports the newer launch it found in the key", () => {
		const b = browser();
		const older = b.tab("older");
		b.tick(1000);
		b.tab("newer").api.claim();
		const seen: string[] = [];
		let returned: SingleTabState | undefined;
		older.api.subscribe((s) => {
			seen.push(s.status);
			if (s.status === "idle") returned = older.api.claim();
		});
		assert.equal(returned?.status, "taken-over");
		assert.equal(returned?.via, "claim");
		assert.deepEqual(seen, ["idle", "taken-over"]);
	});

	test("taken over stays final: a claim() right after it writes nothing", () => {
		const b = browser();
		const a = b.tab("A");
		const seen: string[] = [];
		a.api.subscribe((s) => {
			seen.push(s.status);
			if (s.status === "idle") {
				a.api.simulateTakeover();
				a.api.claim();
			}
		});
		assert.deepEqual(seen, ["idle", "taken-over"]);
		assert.equal(a.api.get().status, "taken-over");
		assert.equal(b.claim(), null);
	});
});

describe("the methods", () => {
	test("are closures: they work detached from the instance", () => {
		const b = browser();
		const { claim, get, subscribe, simulateTakeover, destroy } = b.tab("A").api;
		const seen: string[] = [];
		const unsubscribe = subscribe((s) => seen.push(s.status));
		assert.equal(claim().status, "active");
		simulateTakeover();
		assert.equal(get().status, "taken-over");
		unsubscribe();
		destroy();
		assert.deepEqual(seen, ["idle", "active", "taken-over"]);
	});
});

describe("outside a browser", () => {
	test("defaults to inert stand-ins: idle, and unavailable on claim", () => {
		const t = createSingleTab({ key: KEY });
		assert.equal(t.get().status, "idle");
		assert.equal(t.claim().status, "unavailable");
		assert.match(t.tabId, /\S/);
		t.destroy();
	});
});

describe("parseClaim", () => {
	test("malformed is no claim; missing numbers are 0", () => {
		assert.equal(parseClaim(null), null);
		assert.equal(parseClaim("not json"), null);
		assert.equal(parseClaim("null"), null);
		assert.equal(parseClaim('{"tabId":""}'), null);
		assert.equal(parseClaim('{"tabId":5}'), null);
		assert.deepEqual(parseClaim('{"tabId":"x"}'), {
			tabId: "x",
			launchedAt: 0,
			at: 0,
		});
		assert.deepEqual(parseClaim('{"tabId":"x","launchedAt":"1","at":2}'), {
			tabId: "x",
			launchedAt: 0,
			at: 2,
		});
	});
});
