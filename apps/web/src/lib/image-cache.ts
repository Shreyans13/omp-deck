/**
 * Bounded viewport image cache.
 *
 * Images in omp-deck are data-URL base64 strings. Rendering a full-size image
 * every time it scrolls into view is wasteful; this cache decodes the image
 * once, resizes onto an offscreen canvas down to a `maxWidth` cap, re-encodes
 * as a webp/jpeg data URL, and memoizes the result in a small FIFO-bounded
 * cache. Any failure resolves to the original source URL (fail-open).
 */

export const DEFAULT_MAX_WIDTH = 640;
export const MAX_ENTRIES = 24;

const cache = new Map<string, string>();
let cachedPromises = new Map<string, Promise<string>>();
// Incremented on every clearCache() so in-flight decodeAndResize promises
// know their result must not be written back into the new cache.
let generation = 0;

export function cacheSize(): number {
	return cache.size;
}

export function clearCache(): void {
	cache.clear();
	cachedPromises = new Map();
	generation += 1;
}

function evictIfNeeded(): void {
	while (cache.size > MAX_ENTRIES) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
}

function encodeDataUrl(sourceUrl: string, width: number, height: number, canvas: HTMLCanvasElement): string {
	// canvas already contains the resized image; encode it.
	try {
		const url = canvas.toDataURL("image/webp");
		if (typeof url === "string" && url.length > 0) return url;
	} catch {
		// fall through to jpeg
	}
	try {
		const url = canvas.toDataURL("image/jpeg");
		if (typeof url === "string" && url.length > 0) return url;
	} catch {
		// fall through
	}
	return sourceUrl;
}

function decodeAndResize(sourceUrl: string, maxWidth: number): Promise<string> {
	return new Promise((resolve) => {
		let settled = false;
		const fail = () => {
			if (!settled) {
				settled = true;
				resolve(sourceUrl);
			}
		};
		let img: HTMLImageElement;
		try {
			if (typeof Image === "undefined" || typeof document === "undefined") return fail();
			img = new Image();
		} catch (_e) {
			return fail();
		}
		img.onload = () => {
			try {
				const w = img.naturalWidth || 0;
				const h = img.naturalHeight || 0;
				if (w > 0 && w <= maxWidth) {
					settled = true;
					resolve(sourceUrl);
					return;
				}
				if (w <= 0 || h <= 0) return fail();
				const scale = maxWidth / w;
				const newH = Math.max(1, Math.round(h * scale));
				const canvas = document.createElement("canvas");
				canvas.width = maxWidth;
				canvas.height = newH;
				const ctx = canvas.getContext("2d");
				if (!ctx) return fail();
				ctx.drawImage(img, 0, 0, maxWidth, newH);
				const out = encodeDataUrl(sourceUrl, maxWidth, newH, canvas);
				settled = true;
				resolve(out);
			} catch {
				return fail();
			}
		};
		img.onerror = () => fail();
		try {
			img.src = sourceUrl;
		} catch {
			return fail();
		}
	});
}

export function getCachedImageSrc(sourceUrl: string, maxWidth: number = DEFAULT_MAX_WIDTH): Promise<string> {
	if (typeof sourceUrl !== "string" || sourceUrl.length === 0) return Promise.resolve(sourceUrl);
	// Key on both source and maxWidth — the same URL at a different width is a
	// different resize.
	const key = `${sourceUrl}#${maxWidth}`;
	const cached = cache.get(key);
	if (cached !== undefined) return Promise.resolve(cached);
	const pending = cachedPromises.get(key);
	if (pending) return pending;
	const gen = generation;
	const promise = decodeAndResize(sourceUrl, maxWidth).then((out) => {
		// If clearCache() ran while this promise was in flight, the result must
		// not be written back into the new cache (or the fresh promise map).
		if (gen !== generation) return out;
		cachedPromises.delete(key);
		if (out !== sourceUrl) {
			// set before eviction so FIFO order reflects this insert
			cache.set(key, out);
			evictIfNeeded();
		}
		return out;
	});
	cachedPromises.set(key, promise);
	return promise;
}
