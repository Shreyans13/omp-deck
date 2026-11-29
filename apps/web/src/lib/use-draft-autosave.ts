/**
 * Draft auto-save hook.
 *
 * Persists the composer draft per workspace cwd (key
 * `omp-deck:draft:<cwd>`), debounces writes by 400ms, and honors a global
 * opt-out flag (`omp-deck:draft-autosave`; "0" disables). Restore-on-mount
 * never clobbers a non-empty in-memory draft: when the hook is mounted with
 * live text, the in-memory draft wins and the persisted copy stays only as a
 * fallback for the next session.
 */
import { useCallback, useEffect, useRef, useState } from "react";

export const DRAFT_PREFIX = "omp-deck:draft:";
export const OPT_OUT_KEY = "omp-deck:draft-autosave";
export const PERSIST_DEBOUNCE_MS = 400;

function storageKey(cwd: string): string {
	return `${DRAFT_PREFIX}${cwd}`;
}

export function readPersistedDraft(cwd: string): string | null {
	if (typeof localStorage === "undefined") return null;
	try {
		const raw = localStorage.getItem(storageKey(cwd));
		if (raw === null) return null;
		return raw;
	} catch {
		return null;
	}
}

export function clearDraftStorage(cwd: string): void {
	if (typeof localStorage === "undefined") return;
	try {
		localStorage.removeItem(storageKey(cwd));
	} catch {
		// fail-open
	}
}

export function isAutoSaveEnabled(): boolean {
	if (typeof localStorage === "undefined") return true;
	try {
		return localStorage.getItem(OPT_OUT_KEY) !== "0";
	} catch {
		return true;
	}
}

function writePersistedDraft(cwd: string, draft: string): void {
	if (typeof localStorage === "undefined") return;
	try {
		if (draft.length === 0) {
			localStorage.removeItem(storageKey(cwd));
		} else {
			localStorage.setItem(storageKey(cwd), draft);
		}
	} catch {
		// Quota / disabled storage — silently degrade to in-memory only.
	}
}

/** Pure, DOM-free logic — used by the hook and directly by unit tests. */
export interface DraftAutoSaveStore {
	read(): string;
	setDraft(draft: string): void;
	setEnabled(enabled: boolean): void;
	enabled(): boolean;
}

export function createDraftAutoSaveStore(cwd: string, opts: { debounceMs?: number } = {}): DraftAutoSaveStore {
	const debounceMs = opts.debounceMs ?? PERSIST_DEBOUNCE_MS;
	const store = {
		draft: "",
		enabled: isAutoSaveEnabled(),
	};
	const persistTimer: { current: ReturnType<typeof setTimeout> | null } = { current: null };

	const flushPersist = (): void => {
		if (persistTimer.current !== null) {
			clearTimeout(persistTimer.current);
			persistTimer.current = null;
		}
		if (store.enabled) writePersistedDraft(cwd, store.draft);
	};

	const schedulePersist = (): void => {
		if (!store.enabled) return;
		if (persistTimer.current !== null) clearTimeout(persistTimer.current);
		persistTimer.current = setTimeout(() => {
			persistTimer.current = null;
			writePersistedDraft(cwd, store.draft);
		}, debounceMs);
	};

	return {
		read: () => store.draft,
		setDraft: (draft: string) => {
			store.draft = draft;
			// Immediate write, not just debounced — the send path reads this
			// synchronously. Debounced write remains as a safety net.
			if (store.enabled) writePersistedDraft(cwd, draft);
			schedulePersist();
		},
		setEnabled: (enabled: boolean) => {
			store.enabled = enabled;
			if (typeof localStorage !== "undefined") {
				try {
					localStorage.setItem(OPT_OUT_KEY, enabled ? "1" : "0");
				} catch {
					// fail-open
				}
			}
			if (enabled) schedulePersist();
		},
		enabled: () => store.enabled,
	};
}

/** Restore persisted draft for `cwd` when enabled and in-memory draft is empty. */
export function restorePersistedDraft(cwd: string, currentDraft: string, enabled: boolean): string {
	if (!enabled) return currentDraft;
	if (currentDraft.length > 0) return currentDraft; // never clobber live text
	const persisted = readPersistedDraft(cwd);
	if (persisted === null || persisted.length === 0) return currentDraft;
	return persisted;
}

export function useDraftAutoSave(
	cwd: string | undefined,
	draft: string,
	enabled: boolean | undefined = undefined,
): {
	draft: string;
	setDraft: (d: string | ((prev: string) => string)) => void;
	enabled: boolean;
	setEnabled: (b: boolean) => void;
} {
	const [current, setCurrent] = useState<string>(() => {
		if (!cwd) return draft;
		const enabledFlag = enabled ?? isAutoSaveEnabled();
		return restorePersistedDraft(cwd, draft, enabledFlag);
	});
	const currentRef = useRef(current);
	currentRef.current = current;
	const [isEnabled, setIsEnabled] = useState<boolean>(enabled ?? isAutoSaveEnabled());
	const cwdRef = useRef<string | undefined>(cwd);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		cwdRef.current = cwd;
		setCurrent((prev) => (cwd ? restorePersistedDraft(cwd, prev, isEnabled) : prev));
	}, [cwd, isEnabled]);

	const schedulePersist = useCallback((value: string): void => {
		if (!cwdRef.current || !isEnabled) return;
		if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		debounceRef.current = setTimeout(() => {
			debounceRef.current = null;
			if (cwdRef.current && isEnabled) writePersistedDraft(cwdRef.current, value);
		}, PERSIST_DEBOUNCE_MS);
	}, [isEnabled]);

	const setDraft = useCallback(
		(d: string | ((prev: string) => string)): void => {
			const next = typeof d === "function" ? d(currentRef.current) : d;
			currentRef.current = next;
			setCurrent(next);
			if (!cwdRef.current) return;
			if (isEnabled) {
				writePersistedDraft(cwdRef.current, next);
				schedulePersist(next);
			}
		},
		[isEnabled, schedulePersist],
	);

	const setEnabled = useCallback((b: boolean): void => {
		setIsEnabled(b);
		if (typeof localStorage !== "undefined") {
			try {
				localStorage.setItem(OPT_OUT_KEY, b ? "1" : "0");
			} catch {
				// fail-open
			}
		}
		if (b && cwdRef.current) {
			writePersistedDraft(cwdRef.current, current);
		}
	}, [current]);

	// Clean up pending debounced write on unmount.
	useEffect(() => {
		return () => {
			if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		};
	}, []);

	return {
		draft: current,
		setDraft,
		enabled: isEnabled,
		setEnabled,
	};
}
