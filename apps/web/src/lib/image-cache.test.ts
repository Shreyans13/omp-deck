/**
 * Unit tests for the bounded image cache. Image decode/canvas are stubbed —
 * no real decoding or DOM is required.
 */
import { beforeEach, describe, expect, test } from "bun:test";

import { cacheSize, clearCache, getCachedImageSrc } from "./image-cache";

let lastDrawnWidth: number | null = null;

function installImageStub(naturalWidth = 1000, naturalHeight = 500) {
	(globalThis as any).document = {
		createElement: () => ({
			width: 0,
			height: 0,
			getContext: () => ({
				drawImage: (_img: any, _x: number, _y: number, w: number, _h: number) => {
					lastDrawnWidth = w;
				},
			}),
			toDataURL: (_mime: string) => "data:image/webp;base64,AQID",
		}),
	};
	(globalThis as any).Image = class {
		naturalWidth = naturalWidth;
		naturalHeight = naturalHeight;
		onload: (() => void) | null = null;
		onerror: (() => void) | null = null;
		private _src = "";
		set src(v: string) {
			this._src = v;
			queueMicrotask(() => this.onload && this.onload());
		}
		get src() { return this._src; }
	};
}

beforeEach(() => {
	clearCache();
	lastDrawnWidth = null;
	installImageStub(1000, 500);
});

describe("getCachedImageSrc", () => {
	test("returns source unchanged for images already small (width <= maxWidth)", async () => {
		installImageStub(100, 50);
		const out = await getCachedImageSrc("data:image/png;base64,xxxx", 640);
		expect(out).toBe("data:image/png;base64,xxxx");
	});

	test("resizes large images and re-encodes", async () => {
		const out = await getCachedImageSrc("data:image/png;base64,xxxx", 640);
		expect(out).toBe("data:image/webp;base64,AQID");
		expect(lastDrawnWidth).toBe(640);
	});

	test("caches by sourceUrl — second call does not re-decode", async () => {
		const a = await getCachedImageSrc("data:image/png;base64,xxxx", 640);
		const b = await getCachedImageSrc("data:image/png;base64,xxxx", 640);
		expect(a).toBe(b);
		expect(cacheSize()).toBe(1);
	});

	test("evicts oldest entries beyond MAX_ENTRIES (FIFO)", async () => {
		for (let i = 0; i < 26; i++) {
			await getCachedImageSrc(`data:image/png;base64,img${i}`, 640);
		}
		expect(cacheSize()).toBe(24);
	});

	test("fail-open: failed decode resolves to original source", async () => {
		(globalThis as any).Image = class {
			naturalWidth = 0; naturalHeight = 0;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			set src(_v: string) {
				queueMicrotask(() => this.onerror && this.onerror());
			}
		};
		const out = await getCachedImageSrc("data:image/png;base64,broken", 640);
		expect(out).toBe("data:image/png;base64,broken");
	});

	test("returns source for empty input", async () => {
		expect(await getCachedImageSrc("")).toBe("");
	});
});
