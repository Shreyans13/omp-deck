/**
 * Draft auto-save hook.
 *
 * Persists the composer draft per workspace cwd (key
 * `omp-deck:draft:<cwd>`), debounces writes by 400ms, and honors a global
 * opt-out flag (`omp-deck:draft-autosave`; "0" disables). Restore-on-mount
 * never clobbers a non-empty in-memory draft: when the hook is mounted with
 * live text, the in-memory draft wins and the persisted copy stays only as a
 * fallback for the next session.
 *
 * At a session boundary (`cwd` changes) the in-memory draft belongs to the
 * OLD session: it is flushed under the old cwd's key (when autosave is
 * enabled), any pending debounced write is cancelled (its closure would
 * otherwise land under the NEW key), and the composer restores the NEW
 * session's own persisted draft. With autosave off, the live text is kept
 * in memory but is never written anywhere.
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

/**
 * Rotation decision for a session boundary (`cwd` change). Pure and DOM-free
 * so unit tests can drive it directly.
 *
 * - Live text that belongs to the OLD session is flushed under the old cwd's
 *   key (`flush`) so it survives the switch and is not lost.
 * - The composer restores the NEW session's own persisted draft (`nextDraft`).
 * - With autosave off the live text is kept in memory but never written
 *   anywhere.
 * - Same-cwd (arg equality) returns `{ nextDraft: liveDraft, flush: null }`.
 * - A pending-draft injection (prevCwd undefined, nextCwd set) with an empty
 *   persisted slot keeps the live draft instead of discarding it.
 */
export function rotateDraftOnCwdChange(
	prevCwd: string | undefined,
	nextCwd: string | undefined,
	liveDraft: string,
	enabled: boolean,
): { nextDraft: string; flush: { cwd: string; draft: string } | null } {
	if (prevCwd === nextCwd) {
		return { nextDraft: liveDraft, flush: null };
	}
	const flush =
		enabled && prevCwd && liveDraft.length > 0
			? { cwd: prevCwd, draft: liveDraft }
			: null;
	// When the in-memory draft was injected pending-draft text (prevCwd is
	// undefined — no session was active before the switch), an empty persisted
	// slot must not clobber it: keep the live draft ("persisted || liveDraft").
	const restored = nextCwd ? restorePersistedDraft(nextCwd, "", true) : "";
	const nextDraft = !enabled
		? liveDraft
		: nextCwd
			? prevCwd === undefined
				? restored || liveDraft
				: restored
			: liveDraft;
	return { nextDraft, flush };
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
	const isEnabledRef = useRef<boolean>(isEnabled);
	isEnabledRef.current = isEnabled;
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		const prev = cwdRef.current;
		const { nextDraft, flush } = rotateDraftOnCwdChange(prev, cwd, currentRef.current, isEnabled);
		if (flush) writePersistedDraft(flush.cwd, flush.draft);
		if (prev !== cwd && debounceRef.current !== null) {
			// A pending debounced write from the OLD session must not fire
			// after the swap (its closure would land under the NEW key).
			clearTimeout(debounceRef.current);
			debounceRef.current = null;
		}
		cwdRef.current = cwd;
		currentRef.current = nextDraft;
		setCurrent(nextDraft);
	}, [cwd, isEnabled]);

	const schedulePersist = useCallback((value: string): void => {
		if (!cwdRef.current || !isEnabledRef.current) return;
		if (debounceRef.current !== null) clearTimeout(debounceRef.current);
		debounceRef.current = setTimeout(() => {
			debounceRef.current = null;
			// Read enabled at fire time, not the closure snapshot — a pending
			// debounced write must not fire after the user opted out.
			if (cwdRef.current && isEnabledRef.current) writePersistedDraft(cwdRef.current, value);
		}, PERSIST_DEBOUNCE_MS);
	}, []);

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
