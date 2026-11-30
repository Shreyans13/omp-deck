import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { getCachedImageSrc } from "@/lib/image-cache";

interface LazyImageProps {
	src: string;
	alt: string;
	/** Wrapper sizing/chrome classes (e.g. "h-28 w-28 rounded border border-line"). */
	className?: string;
	/** Classes for the <img> itself. Defaults to filling the wrapper. */
	imgClassName?: string;
	/** Max width for the cached resize. */
	maxWidth?: number;
}

/**
 * Offscreen-released image.
 *
 * Renders a placeholder wrapper until it enters the viewport (IntersectionObserver),
 * then mounts the <img> and resolves the bounded cache (getCachedImageSrc, 640px cap,
 * 24-entry FIFO). When it leaves the viewport, the observer releases the src again and
 * shows the placeholder, keeping offscreen thumbnails from consuming memory.
 *
 * When IntersectionObserver is unavailable (SSR, jsdom tests) the guard short-circuits
 * and the image renders immediately with the original src.
 */
export function LazyImage({
	src,
	alt,
	className,
	imgClassName,
	maxWidth = 640,
}: LazyImageProps) {
	const ref = useRef<HTMLDivElement>(null);
	const hasIO = typeof IntersectionObserver !== "undefined";
	const [visible, setVisible] = useState(() => !hasIO);
	const [resolved, setResolved] = useState<string | null>(null);

	useEffect(() => {
		if (!hasIO) return;
		const el = ref.current;
		if (!el) {
			setVisible(true);
			return;
		}
		const obs = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) setVisible(entry.isIntersecting);
			},
			{ rootMargin: "200px 0px" },
		);
		obs.observe(el);
		return () => obs.disconnect();
	}, [hasIO]);

	useEffect(() => {
		if (!visible) {
			setResolved(null);
			return;
		}
		if (!hasIO) {
			// No-IO fallback: skip the cache and render the original src as-is.
			setResolved(null);
			return;
		}
		let cancelled = false;
		setResolved(null);
		getCachedImageSrc(src, maxWidth).then((s) => {
			if (!cancelled) setResolved(s);
		});
		return () => {
			cancelled = true;
		};
	}, [visible, src, maxWidth, hasIO]);

	if (!visible) {
		return <div ref={ref} aria-hidden="true" className={cn("bg-paper-3", className)} />;
	}
	const imgSrc = hasIO ? (resolved ?? undefined) : src;
	return (
		<div ref={ref} className={cn("bg-paper-3", className)}>
			{imgSrc ? (
				<img
					src={imgSrc}
					alt={alt}
					loading="lazy"
					decoding="async"
					className={imgClassName ?? "block h-full w-full object-cover"}
				/>
			) : null}
		</div>
	);
}
