/**
 * Playhead signals.
 *
 * The playhead changes 30-60 times per second during playback. Only the
 * surfaces that must move at frame rate (playhead line, timecode, ruler,
 * program preview and its audio layers) read `frame`. Everything else reads
 * the parked frame through `timelineStore.currentFrame`, which notifies at
 * most every PARKED_INTERVAL_MS while playing and immediately on pause, seek
 * and scrub.
 *
 * Reading the parked frame always returns the exact playhead, so imperative
 * reads (split at playhead, step one frame) stay exact mid-playback; only its
 * reactive notifications are throttled.
 */

export const PARKED_INTERVAL_MS = 250;

let fastFrame = $state(0);
let parkedRevision = $state(0);
let parkCount = 0;
let exactFrame = 0;
let parkedFrame = 0;
let lastParkedAt = Number.NEGATIVE_INFINITY;

function publishParked(now: number): void {
	lastParkedAt = now;
	if (parkedFrame === exactFrame) return;
	parkedFrame = exactFrame;
	// Assign without reading so callers inside effects do not subscribe to it.
	parkedRevision = ++parkCount;
}

export const playhead = {
	/** Frame-rate signal. Read only from the playhead line, timecode, ruler and preview. */
	get frame(): number {
		return fastFrame;
	},
	/** Exact playhead; notifies at the parked rate while playing. */
	get parkedFrame(): number {
		void parkedRevision;
		return exactFrame;
	},
	/**
	 * Move the playhead. `playing` throttles parked notifications; any other
	 * write (pause, seek, scrub, project load) parks immediately.
	 */
	set(frame: number, playing = false, now = performance.now()): void {
		const next = Math.max(0, Math.round(frame));
		exactFrame = next;
		fastFrame = next;
		if (!playing || now - lastParkedAt >= PARKED_INTERVAL_MS) publishParked(now);
	},
	/** Publish the exact frame to parked readers (on pause or playback end). */
	park(now = performance.now()): void {
		publishParked(now);
	}
};
