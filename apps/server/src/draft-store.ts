/**
 * Per-session draft persistence (opt-in, server side).
 *
 * One JSON file per session at `<dataDir>/drafts/<sessionId>.json`, where the
 * data dir mirrors the other server stores (the uploads root / db dir
 * convention — see `config.ts` and `routes-uploads.ts`). Drafts are written by
 * the deck UI when a user edits the composer; the server stores them so a
 * reloaded page can restore the draft.
 *
 * Optimistic concurrency: each draft carries a monotonically increasing
 * `revision`. `writeDraft` takes the caller's expected revision
 * (0/absent = create-or-overwrite); a non-zero mismatch throws
 * `DraftConflictError` (409-class). The store enforces:
 *   - max 5 images, each ≤ 20 MiB (`DraftValidationError`, 400-class)
 *   - sessionId must be a safe file token (400-class)
 *   - corrupt on-disk JSON is a typed `DraftStorageError` (503-class) —
 *     never a crash
 *
 * All filesystem operations are atomic within the per-session lock; the lock
 * serializes read-check-write sequences so concurrent writers cannot clobber
 * each other's revision.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";

export const MAX_DRAFT_IMAGES = 5;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,200}$/;

export interface DraftImage {
	name: string;
	mimeType: string;
	/** Base64-encoded image bytes. */
	data: string;
}

export interface Draft {
	text: string;
	images: DraftImage[];
	revision: number;
}

export class DraftStoreError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DraftStoreError";
	}
}
/** 400-class: caller supplied bad input (bad id, bad image, too many images, oversize). */
export class DraftValidationError extends DraftStoreError {}
/** 503-class: storage unreadable / corrupt / unwritable. */
export class DraftStorageError extends DraftStoreError {}
/** 409-class: caller's expected revision does not match the stored revision. */
export class DraftConflictError extends DraftStoreError {
	readonly expected: number;
	readonly current: number;
	constructor(expected: number, current: number) {
		super(`revision conflict: expected ${expected}, current ${current}`);
		this.expected = expected;
		this.current = current;
		this.name = "DraftConflictError";
	}
}

function assertSafeSessionId(sessionId: string): void {
	if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) {
		throw new DraftValidationError(`invalid session id: ${String(sessionId)}`);
	}
}

function draftPath(root: string, sessionId: string): string {
	return path.join(root, `${sessionId}.json`);
}

/** Serialize per-session read-check-write so concurrent writers cannot race revisions. */
const locks = new Map<string, Promise<void>>();

async function withLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
	const key = sessionId;
	const prev = locks.get(key) ?? Promise.resolve();
	const { promise: next, resolve: release } = Promise.withResolvers<void>();
	locks.set(key, next);
	await prev;
	try {
		return await fn();
	} finally {
		release();
		if (locks.get(key) === next) locks.delete(key);
	}
}

function validateImage(image: unknown, index: number): DraftImage {
	if (!image || typeof image !== "object") {
		throw new DraftValidationError(`image[${index}] must be an object`);
	}
	const { name, mimeType, data } = image as Record<string, unknown>;
	if (typeof name !== "string" || typeof mimeType !== "string") {
		throw new DraftValidationError(`image[${index}] requires name and mimeType strings`);
	}
	if (typeof data !== "string" || data.length === 0) {
		throw new DraftValidationError(`image[${index}] requires a base64 data string`);
	}
	// Strict base64 check so corrupt/invalid payloads are rejected at validation,
	// not silently decoded.
	if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
		throw new DraftValidationError(`image[${index}] data is not valid base64`);
	}
	const bytes = Buffer.from(data, "base64");
	if (bytes.byteLength > MAX_IMAGE_BYTES) {
		throw new DraftValidationError(
			`image[${index}] exceeds ${MAX_IMAGE_BYTES} bytes (got ${bytes.byteLength})`,
		);
	}
	return { name, mimeType, data };
}

function validateText(text: unknown): string {
	if (typeof text !== "string") {
		throw new DraftValidationError("text must be a string");
	}
	return text;
}

function validateImages(images: unknown): DraftImage[] {
	if (images === undefined) return [];
	if (!Array.isArray(images)) {
		throw new DraftValidationError("images must be an array");
	}
	if (images.length > MAX_DRAFT_IMAGES) {
		throw new DraftValidationError(`too many images: max ${MAX_DRAFT_IMAGES} (got ${images.length})`);
	}
	return images.map((img, i) => validateImage(img, i));
}

function parseStored(raw: string, filePath: string): Draft {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new DraftStorageError(`corrupt draft file: ${path.basename(filePath)}`);
	}
	if (!parsed || typeof parsed !== "object") {
		throw new DraftStorageError(`corrupt draft file: ${path.basename(filePath)}`);
	}
	const { text, images, revision } = parsed as Record<string, unknown>;
	if (typeof text !== "string" || typeof revision !== "number" || !Array.isArray(images)) {
		throw new DraftStorageError(`corrupt draft file: ${path.basename(filePath)}`);
	}
	if (!Number.isInteger(revision) || revision < 0) {
		throw new DraftStorageError(`corrupt draft file: ${path.basename(filePath)}`);
	}
	if (images.length > MAX_DRAFT_IMAGES) {
		throw new DraftStorageError(`corrupt draft file: ${path.basename(filePath)}`);
	}
	try {
		const validImages = images.map((img, i) => validateImage(img, i));
		return { text, images: validImages, revision };
	} catch (err) {
		if (err instanceof DraftValidationError) {
			throw new DraftStorageError(`corrupt draft file: ${path.basename(filePath)}`);
		}
		throw err;
	}
}

async function readStored(root: string, sessionId: string): Promise<Draft | null> {
	const filePath = draftPath(root, sessionId);
	let raw: string;
	try {
		raw = await fs.readFile(filePath, "utf8");
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return null;
		throw new DraftStorageError(`unreadable draft file: ${path.basename(filePath)}`);
	}
	return parseStored(raw, filePath);
}

export async function readDraft(root: string, sessionId: string): Promise<Draft | null> {
	assertSafeSessionId(sessionId);
	return readStored(root, sessionId);
}

export async function writeDraft(
	root: string,
	sessionId: string,
	text: string,
	images: unknown[],
	expectedRevision?: number,
): Promise<number> {
	assertSafeSessionId(sessionId);
	const cleanText = validateText(text);
	const cleanImages = validateImages(images);
	if (expectedRevision !== undefined && (!Number.isInteger(expectedRevision) || expectedRevision < 0)) {
		throw new DraftValidationError("expectedRevision must be a non-negative integer");
	}
	return withLock(sessionId, async () => {
		const existing = await readStored(root, sessionId);
		const cur = existing?.revision ?? 0;
		if (expectedRevision !== undefined && expectedRevision !== 0 && expectedRevision !== cur) {
			throw new DraftConflictError(expectedRevision, cur);
		}
		const nextRevision = cur + 1;
		const draft: Draft = { text: cleanText, images: cleanImages, revision: nextRevision };
		const filePath = draftPath(root, sessionId);
		await fs.mkdir(root, { recursive: true }).catch(() => {});
		const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
		try {
			await fs.writeFile(tmp, JSON.stringify(draft, null, 2), "utf8");
			await fs.rename(tmp, filePath);
		} catch (err) {
			try { await fs.unlink(tmp); } catch { /* ignore */ }
			throw new DraftStorageError(`cannot write draft: ${path.basename(filePath)}: ${String(err)}`);
		}
		return nextRevision;
	});
}

export async function clearDraft(root: string, sessionId: string): Promise<void> {
	assertSafeSessionId(sessionId);
	const filePath = draftPath(root, sessionId);
	await withLock(sessionId, async () => {
		try {
			await fs.unlink(filePath);
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code === "ENOENT") return; // already absent — fine
			throw new DraftStorageError(`cannot clear draft: ${path.basename(filePath)}`);
		}
	});
}
