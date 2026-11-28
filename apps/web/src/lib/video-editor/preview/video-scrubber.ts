/**
 * Keep one decoder seek in flight. New pointer positions replace the queued
 * target, and the latest target is applied as soon as the current seek
 * settles, so a drag presents a continuous stream of decoded frames instead
 * of restarting a seek on every move.
 */
export function createVideoScrubber(
	video: Pick<
		HTMLMediaElement,
		'currentTime' | 'duration' | 'seeking' | 'addEventListener' | 'removeEventListener'
	>
) {
	let target: number | null = null;
	let disposed = false;
	function flush(): void {
		if (disposed || video.seeking || target === null) return;
		const next = target;
		target = null;
		if (video.currentTime !== next) video.currentTime = next;
	}
	video.addEventListener('seeked', flush);
	video.addEventListener('loadedmetadata', flush);
	return {
		get pending() {
			return target !== null || video.seeking;
		},
		seek(time: number) {
			if (disposed || !Number.isFinite(time)) return;
			target = Math.max(0, Math.min(time, Number.isFinite(video.duration) ? video.duration : time));
			flush();
		},
		/** Drop a queued target, e.g. when playback takes over the element. */
		cancel() {
			target = null;
		},
		destroy() {
			disposed = true;
			target = null;
			video.removeEventListener('seeked', flush);
			video.removeEventListener('loadedmetadata', flush);
		}
	};
}
