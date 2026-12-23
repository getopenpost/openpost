export interface ScrubbableMediaElement {
	currentTime: number;
	readonly duration: number;
	readonly seeking: boolean;
	readonly readyState?: number;
	addEventListener(type: 'seeked' | 'loadedmetadata', listener: () => void): void;
	removeEventListener(type: 'seeked' | 'loadedmetadata', listener: () => void): void;
}

/**
 * Keep one decoder seek in flight. New pointer positions replace the queued
 * target, and the latest target is applied as soon as the current seek
 * settles, so a drag presents a continuous stream of decoded frames instead
 * of restarting a seek on every move.
 */
export function createVideoScrubber(video: ScrubbableMediaElement) {
	let target: number | null = null;
	let disposed = false;
	let flushRaf: number | null = null;
	let flushTimer: ReturnType<typeof setTimeout> | null = null;
	function clamped(time: number): number {
		return Math.max(0, Math.min(time, Number.isFinite(video.duration) ? video.duration : time));
	}
	function clearScheduledFlush(): void {
		if (flushRaf !== null) {
			globalThis.cancelAnimationFrame?.(flushRaf);
		}
		flushRaf = null;
		if (flushTimer !== null) {
			clearTimeout(flushTimer);
			flushTimer = null;
		}
	}
	function flush(): void {
		clearScheduledFlush();
		if (disposed || video.seeking || target === null) return;
		// Wait for metadata before consuming the queued target; setting currentTime
		// while HAVE_NOTHING can be dropped before duration is known.
		if (video.readyState !== undefined && video.readyState < 1) return;
		const next = clamped(target);
		target = null;
		if (Math.abs(video.currentTime - next) > 0.0005) video.currentTime = next;
	}
	function onSeeked(): void {
		if (disposed || target === null) return;
		// Let the browser paint the just-decoded frame (and notify later seeked
		// listeners while readyState >= 2) before starting the next scrub seek.
		const scheduleFrame = globalThis.requestAnimationFrame;
		if (!scheduleFrame) {
			flush();
			return;
		}
		if (flushRaf !== null || flushTimer !== null) return;
		flushRaf = scheduleFrame(() => {
			flushRaf = null;
			if (disposed || target === null) return;
			flushTimer = setTimeout(() => {
				flushTimer = null;
				flush();
			}, 0);
		});
	}
	video.addEventListener('seeked', onSeeked);
	video.addEventListener('loadedmetadata', flush);
	return {
		get pending() {
			return target !== null || video.seeking || flushRaf !== null || flushTimer !== null;
		},
		seek(time: number) {
			if (disposed || !Number.isFinite(time)) return;
			target = clamped(time);
			if (flushRaf === null && flushTimer === null) flush();
		},
		/** Drop a queued target, e.g. when playback takes over the element. */
		cancel() {
			target = null;
			clearScheduledFlush();
		},
		destroy() {
			disposed = true;
			target = null;
			clearScheduledFlush();
			video.removeEventListener('seeked', onSeeked);
			video.removeEventListener('loadedmetadata', flush);
		}
	};
}
