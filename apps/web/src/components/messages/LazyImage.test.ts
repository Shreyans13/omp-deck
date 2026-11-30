/**
 * LazyImage — the IntersectionObserver guard must no-throw and fall back to
 * rendering when IntersectionObserver is unavailable (bun test / jsdom).
 * With IntersectionObserver present, the component renders only a placeholder
 * (the <img> mounts once the observer reports visibility).
 */
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

import { LazyImage } from "./LazyImage";

describe("LazyImage", () => {
	test("renders the <img> immediately when IntersectionObserver is unavailable", () => {
		// bun test runs without a DOM: IntersectionObserver is undefined here.
		expect(typeof IntersectionObserver).toBe("undefined");
		const html = renderToString(
			createElement(LazyImage, {
				src: "data:image/png;base64,TESTSRC",
				alt: "test alt",
			}),
		);
		expect(html).toContain("<img");
		expect(html).toContain('alt="test alt"');
		expect(html).toContain("data:image/png;base64,TESTSRC");
		expect(html).toContain('loading="lazy"');
		expect(html).toContain('decoding="async"');
	});

	test("renders a placeholder (no <img>) when IntersectionObserver is available", () => {
		const previous = Reflect.get(globalThis, "IntersectionObserver");
		Object.assign(globalThis, {
			IntersectionObserver: class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		});
		try {
			const html = renderToString(
				createElement(LazyImage, {
					src: "data:image/png;base64,TESTSRC",
					alt: "test alt",
				}),
			);
			expect(html).not.toContain("<img");
		} finally {
			Object.assign(globalThis, { IntersectionObserver: previous });
		}
	});
});
