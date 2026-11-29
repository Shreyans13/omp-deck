/**
 * Unit tests for the draft auto-save pure store + helpers.
 * No DOM/localStorage — a minimal in-memory localStorage stub is installed
 * before each test.
 */
import { beforeEach, describe, expect, test } from "bun:test";

import {
	OPT_OUT_KEY,
	clearDraftStorage,
	createDraftAutoSaveStore,
	isAutoSaveEnabled,
	readPersistedDraft,
	restorePersistedDraft,
	rotateDraftOnCwdChange,
} from "./use-draft-autosave";

function installLocalStorageStub() {
	const data = new Map<string, string>();
	const stub = {
		getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
		setItem: (k: string, v: string) => void data.set(k, String(v)),
		removeItem: (k: string) => void data.delete(k),
		clear: () => data.clear(),
		get length() {
			return data.size;
		},
		key: (i: number) => [...data.keys()][i] ?? null,
		_data: data,
	};
	(globalThis as any).localStorage = stub;
	return stub;
}

let stub: ReturnType<typeof installLocalStorageStub>;

beforeEach(() => {
	stub = installLocalStorageStub();
});

describe("readPersistedDraft / clearDraftStorage", () => {
	test("returns null when nothing stored", () => {
		expect(readPersistedDraft("/repo")).toBeNull();
	});

	test("reads stored value and clears it", () => {
		stub.setItem("omp-deck:draft:/repo", "hello");
		expect(readPersistedDraft("/repo")).toBe("hello");
		clearDraftStorage("/repo");
		expect(readPersistedDraft("/repo")).toBeNull();
	});
});

describe("isAutoSaveEnabled", () => {
	test("defaults to enabled when flag absent", () => {
		expect(isAutoSaveEnabled()).toBe(true);
	});
	test("disabled when flag is 0", () => {
		stub.setItem(OPT_OUT_KEY, "0");
		expect(isAutoSaveEnabled()).toBe(false);
	});
	test("enabled when flag is anything else", () => {
		stub.setItem(OPT_OUT_KEY, "1");
		expect(isAutoSaveEnabled()).toBe(true);
		stub.setItem(OPT_OUT_KEY, "yes");
		expect(isAutoSaveEnabled()).toBe(true);
	});
});

describe("restorePersistedDraft", () => {
	test("restores persisted value when in-memory is empty and enabled", () => {
		stub.setItem("omp-deck:draft:/repo", "saved");
		expect(restorePersistedDraft("/repo", "", true)).toBe("saved");
	});
	test("keeps non-empty in-memory draft (never clobbers live text)", () => {
		stub.setItem("omp-deck:draft:/repo", "saved");
		expect(restorePersistedDraft("/repo", "live", true)).toBe("live");
	});
	test("returns in-memory draft when disabled", () => {
		stub.setItem("omp-deck:draft:/repo", "saved");
		expect(restorePersistedDraft("/repo", "", false)).toBe("");
	});
});

describe("createDraftAutoSaveStore", () => {
	test("setDraft writes immediately to localStorage", () => {
		const store = createDraftAutoSaveStore("/repo", { debounceMs: 10000 });
		store.setDraft("draft text");
		expect(readPersistedDraft("/repo")).toBe("draft text");
	});
	test("setDraft('') removes the storage key", () => {
		const store = createDraftAutoSaveStore("/repo", { debounceMs: 10000 });
		store.setDraft("text");
		store.setDraft("");
		expect(readPersistedDraft("/repo")).toBeNull();
	});
	test("setEnabled(false) writes opt-out flag and does not persist drafts", () => {
		stub.setItem(OPT_OUT_KEY, "1");
		const store = createDraftAutoSaveStore("/repo", { debounceMs: 10000 });
		store.setEnabled(false);
		expect(stub.getItem(OPT_OUT_KEY)).toBe("0");
		store.setDraft("should not persist");
		expect(readPersistedDraft("/repo")).toBeNull();
	});
	test("setEnabled(true) writes enabled flag", () => {
		stub.setItem(OPT_OUT_KEY, "0");
		const store = createDraftAutoSaveStore("/repo", { debounceMs: 10000 });
		store.setEnabled(true);
		expect(stub.getItem(OPT_OUT_KEY)).toBe("1");
	});
	test("debounced write flushes after debounceMs", async () => {
		const store = createDraftAutoSaveStore("/repo", { debounceMs: 5 });
		// Simulate: immediately write happens, then debounced write re-writes.
		store.setDraft("x");
		await new Promise((r) => setTimeout(r, 30));
		expect(readPersistedDraft("/repo")).toBe("x");
	});
	test("fail-open on localStorage throwing", () => {
		(globalThis as any).localStorage = {
			getItem: () => { throw new Error("blocked"); },
			setItem: () => { throw new Error("blocked"); },
			removeItem: () => { throw new Error("blocked"); },
			clear: () => {},
		};
		const store = createDraftAutoSaveStore("/repo", { debounceMs: 10000 });
		expect(() => store.setDraft("text")).not.toThrow();
		expect(readPersistedDraft("/repo")).toBeNull();
	});
});

describe("rotateDraftOnCwdChange", () => {
	test("same cwd: no flush, keeps live text", () => {
		const r = rotateDraftOnCwdChange("/repo", "/repo", "typed", true);
		expect(r.flush).toBeNull();
		expect(r.nextDraft).toBe("typed");
	});

	test("rotation flushes live text under the OLD cwd and restores the NEW session's persisted draft", () => {
		stub.setItem("omp-deck:draft:/new-cwd", "persisted-new");
		const r = rotateDraftOnCwdChange("/old-cwd", "/new-cwd", "typed", true);
		expect(r.flush).toEqual({ cwd: "/old-cwd", draft: "typed" });
		expect(r.nextDraft).toBe("persisted-new");
	});

	test("rotation restores empty draft when new cwd has nothing persisted", () => {
		const r = rotateDraftOnCwdChange("/old-cwd", "/new-cwd", "typed", true);
		expect(r.flush).toEqual({ cwd: "/old-cwd", draft: "typed" });
		expect(r.nextDraft).toBe("");
	});

	test("rotation with empty live draft does not flush", () => {
		const r = rotateDraftOnCwdChange("/old-cwd", "/new-cwd", "", true);
		expect(r.flush).toBeNull();
		expect(r.nextDraft).toBe("");
	});

	test("rotation with autosave disabled: no flush, live text kept in memory", () => {
		const r = rotateDraftOnCwdChange("/old-cwd", "/new-cwd", "typed", false);
		expect(r.flush).toBeNull();
		expect(r.nextDraft).toBe("typed");
	});

	test("rotation to undefined cwd keeps live text and still flushes to the old key", () => {
		const r = rotateDraftOnCwdChange("/old-cwd", undefined, "typed", true);
		expect(r.flush).toEqual({ cwd: "/old-cwd", draft: "typed" });
		expect(r.nextDraft).toBe("typed");
	});
});
