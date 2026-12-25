import type {
	DemoCursor,
	DemoMotion,
	DemoPoint,
	DemoRegion,
	FocusZoom,
	PointerSample,
	PointerTrack
} from '../project/types.ts';
import { floorIndex } from './cursor-import.ts';
import { unit } from './focus-geometry.ts';
import type { DetectedScreenEvent } from './screen-activity.ts';

/** Cap-style dead-zone ratios as a fraction of the visible zoomed viewport. */
const CLUSTER_WIDTH_RATIO = 0.5;
const CLUSTER_HEIGHT_RATIO = 0.7;
export const DEFAULT_EDGE_SNAP_RATIO = 0.25;
/** Safe margin around the pointer as a fraction of the zoomed viewport. */
const POINTER_MARGIN_RATIO = 0.08;

export interface AutoCluster {
	startTime: number;
	x: number;
	y: number;
}

/** Remaps [r, 1-r] -> [0, 1], clamped, so cursor visits near edges cleanly reach the corners. */
export function edgeSnap(scalar: number, snapRatio = DEFAULT_EDGE_SNAP_RATIO) {
	if (!Number.isFinite(scalar)) return 0.5;
	if (!Number.isFinite(snapRatio) || snapRatio <= 0) return unit(scalar);
	const r = Math.min(0.45, Math.max(0, snapRatio));
	const hi = 1 - r + 1e-4;
	if (hi <= r) return 0.5;
	return unit((scalar - r) / (hi - r));
}

/**
 * Clamps normalized viewport center `aim` in [0, 1] so every point in `[minPos, maxPos]`
 * stays strictly inside the zoomed window `[windowStart, windowStart + windowFraction]`
 * with a pointer margin. Prevents edge-snap from ever cutting off the pointer.
 */
function clampAimForBounds(aim: number, minPos: number, maxPos: number, zoom: number): number {
	const w = 1 / Math.max(1, zoom);
	if (w >= 1 - 1e-9) return 0.5;
	const pad = Math.min(POINTER_MARGIN_RATIO * w, 0.06);
	const lowBound = unit((maxPos + pad - w) / (1 - w));
	const highBound = unit((minPos - pad) / (1 - w));
	if (lowBound <= highBound) {
		return Math.max(lowBound, Math.min(highBound, unit(aim)));
	}
	// If bounds exceed the padded window width, center directly on the midpoint.
	return unit(((minPos + maxPos) / 2 - w / 2) / (1 - w));
}

function mapToCropUV(x: number, y: number, crop: DemoRegion) {
	return {
		x: crop.width > 1e-9 ? (x - crop.x) / crop.width : 0.5,
		y: crop.height > 1e-9 ? (y - crop.y) / crop.height : 0.5
	};
}

/** Collects sorted finite pointer move samples from track + manual points (for auto-follow clustering). */
export function collectCursorSamples(
	cursor: DemoCursor | undefined,
	track: PointerTrack | undefined
): readonly PointerSample[] {
	const trackSamples = track?.samples ?? [];
	const manualPoints = cursor?.points ?? [];
	if (!manualPoints.length) return trackSamples;
	if (!trackSamples.length) {
		return [...manualPoints].sort((a, b) => a.time - b.time);
	}
	return [...trackSamples, ...manualPoints].sort((a, b) => a.time - b.time);
}

/**
 * Greedily clusters cursor moves within [startSec, endSec] into dead-zone boxes limited to
 * (0.5 / zoom) x (0.7 / zoom) in cropped content UV space.
 * Runs in O(log N + K) where K is samples inside the segment.
 */
export function buildAutoClusters(
	samples: readonly PointerSample[],
	startSec: number,
	endSec: number,
	zoom: number,
	crop: DemoRegion,
	edgeSnapRatio = DEFAULT_EDGE_SNAP_RATIO
): AutoCluster[] {
	if (!samples.length) return [];
	const safeZoom = Math.max(1, Number.isFinite(zoom) ? zoom : 1);
	const maxW = CLUSTER_WIDTH_RATIO / safeZoom;
	const maxH = CLUSTER_HEIGHT_RATIO / safeZoom;

	let idx = floorIndex(samples, startSec);
	if (idx < 0) idx = 0;
	while (idx < samples.length && samples[idx].time < startSec) idx++;

	// Fallback if no sample lies inside [startSec, endSec]: hold nearest cursor position.
	if (idx >= samples.length || samples[idx].time > endSec) {
		const fallbackIdx = Math.max(0, Math.min(samples.length - 1, floorIndex(samples, startSec)));
		const fallback = samples[fallbackIdx];
		if (!fallback || !Number.isFinite(fallback.x) || !Number.isFinite(fallback.y)) return [];
		const uv = mapToCropUV(fallback.x, fallback.y, crop);
		return [
			{
				startTime: startSec,
				x: clampAimForBounds(edgeSnap(uv.x, edgeSnapRatio), uv.x, uv.x, safeZoom),
				y: clampAimForBounds(edgeSnap(uv.y, edgeSnapRatio), uv.y, uv.y, safeZoom)
			}
		];
	}

	const clusters: AutoCluster[] = [];
	let minX = 0;
	let maxX = 0;
	let minY = 0;
	let maxY = 0;
	let clusterStart = startSec;
	let active = false;

	const emitCluster = () => {
		clusters.push({
			startTime: clusterStart,
			x: clampAimForBounds(edgeSnap((minX + maxX) / 2, edgeSnapRatio), minX, maxX, safeZoom),
			y: clampAimForBounds(edgeSnap((minY + maxY) / 2, edgeSnapRatio), minY, maxY, safeZoom)
		});
	};

	for (let i = idx; i < samples.length; i++) {
		const s = samples[i];
		if (s.time > endSec) break;
		if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.time)) continue;
		const uv = mapToCropUV(s.x, s.y, crop);
		if (!active) {
			minX = uv.x;
			maxX = uv.x;
			minY = uv.y;
			maxY = uv.y;
			clusterStart = s.time;
			active = true;
			continue;
		}
		const nextMinX = Math.min(minX, uv.x);
		const nextMaxX = Math.max(maxX, uv.x);
		const nextMinY = Math.min(minY, uv.y);
		const nextMaxY = Math.max(maxY, uv.y);
		if (nextMaxX - nextMinX <= maxW && nextMaxY - nextMinY <= maxH) {
			minX = nextMinX;
			maxX = nextMaxX;
			minY = nextMinY;
			maxY = nextMaxY;
		} else {
			emitCluster();
			minX = uv.x;
			maxX = uv.x;
			minY = uv.y;
			maxY = uv.y;
			clusterStart = s.time;
		}
	}

	if (active) emitCluster();
	return clusters;
}

export interface AutoZoomGenerationOptions {
	zoom?: number;
	motion?: DemoMotion | 'instant';
	edgeSnapRatio?: number;
	replace?: boolean;
}

const CLICK_LEAD_SECONDS = 0.35;
const CLICK_MIN_HOLD_SECONDS = 1.4;
const CLICK_TAIL_SECONDS = 1.1;
const CLICK_BURST_GAP_SECONDS = 2.2;
const CLICK_RESULT_SECONDS = 1.2;
const SAME_MOMENT_SECONDS = 0.15;
const RESTING_POINTER_SECONDS = 3;
const MAX_BURST_DURATION_SECONDS = 7.5;
const MERGE_GAP_SECONDS = 0.35;
const TYPING_STILL_MERGE_GAP = 1.6;

/** Finds contiguous stretches in a pointer track where the user is typing (text glyph). */
function findTextGlyphStretches(
	samples: readonly PointerSample[],
	clipStart: number,
	clipEnd: number
): Array<{ start: number; end: number; x: number; y: number }> {
	const stretches: Array<{ start: number; end: number; x: number; y: number }> = [];
	let current: { start: number; end: number; sumX: number; sumY: number; count: number } | null =
		null;
	for (let i = 0; i < samples.length; i++) {
		const s = samples[i]!;
		if (s.time < clipStart || s.time > clipEnd) continue;
		if (s.glyph === 'text') {
			if (current && s.time - current.end <= 3.0) {
				current.end = s.time;
				current.sumX += s.x;
				current.sumY += s.y;
				current.count += 1;
			} else {
				if (current && current.end - current.start >= 0.4) {
					stretches.push({
						start: current.start,
						end: current.end,
						x: current.sumX / current.count,
						y: current.sumY / current.count
					});
				}
				current = { start: s.time, end: s.time, sumX: s.x, sumY: s.y, count: 1 };
			}
		} else if (current) {
			if (current.end - current.start >= 0.4) {
				stretches.push({
					start: current.start,
					end: current.end,
					x: current.sumX / current.count,
					y: current.sumY / current.count
				});
			}
			current = null;
		}
	}
	if (current && current.end - current.start >= 0.4) {
		stretches.push({
			start: current.start,
			end: current.end,
			x: current.sumX / current.count,
			y: current.sumY / current.count
		});
	}
	return stretches;
}

/**
 * Generates Cap-style Auto-follow FocusZoom segments from primary clicks in cursor telemetry
 * (imported Cap/OpenPost sidecar buttons, Recorder captures, and manual click points).
 * Joins close clicks, eases in/out, keeps the pointer inside the frame, and stays still while typing.
 * Runs in O(C log C) where C is the number of clicks.
 */
export function generateClickAutoZooms(
	cursor: DemoCursor | undefined,
	track: PointerTrack | undefined,
	clipStart: number,
	clipEnd: number,
	existing: readonly FocusZoom[] = [],
	options: AutoZoomGenerationOptions = {}
): FocusZoom[] {
	const zoom = Math.min(4, Math.max(1.1, options.zoom ?? 2));
	const motion = options.motion ?? 'smooth';
	const snap = options.edgeSnapRatio ?? DEFAULT_EDGE_SNAP_RATIO;

	const clicks: Array<{ time: number; x: number; y: number; text?: boolean }> = [];
	if (track) {
		for (let i = 0; i < track.buttons.length; i++) {
			const b = track.buttons[i];
			if (b.down && b.button === 0 && b.time >= clipStart && b.time <= clipEnd) {
				clicks.push({ time: b.time, x: b.x, y: b.y, text: b.glyph === 'text' });
			}
		}
	}
	if (cursor?.points) {
		for (let i = 0; i < cursor.points.length; i++) {
			const p = cursor.points[i];
			if (p.click && p.time >= clipStart && p.time <= clipEnd) {
				clicks.push({ time: p.time, x: p.x, y: p.y, text: p.glyph === 'text' });
			}
		}
	}
	if (!clicks.length) return [];
	clicks.sort((a, b) => a.time - b.time);

	const samples = collectCursorSamples(cursor, track);
	const typingStretches = findTextGlyphStretches(samples, clipStart, clipEnd);

	interface Window {
		start: number;
		end: number;
		sumX: number;
		sumY: number;
		minX: number;
		maxX: number;
		minY: number;
		maxY: number;
		count: number;
		firstClick: number;
		lastClick: number;
		still: boolean;
	}

	const windows: Window[] = [];
	for (let i = 0; i < clicks.length; i++) {
		const c = clicks[i];
		const typing = typingStretches.find(
			(s) => s.start >= c.time - 0.3 && s.start <= c.time + TYPING_STILL_MERGE_GAP
		);
		const prev = windows[windows.length - 1];
		const start = Math.max(clipStart, c.time - CLICK_LEAD_SECONDS);
		const end = Math.min(
			clipEnd,
			typing
				? Math.max(c.time + CLICK_MIN_HOLD_SECONDS, typing.end + 0.6)
				: c.time + CLICK_MIN_HOLD_SECONDS
		);
		const isStill = Boolean(c.text || typing);
		const canMergeTime =
			prev &&
			!prev.still &&
			!isStill &&
			c.time - prev.lastClick <= CLICK_BURST_GAP_SECONDS &&
			Math.min(clipEnd, c.time + CLICK_TAIL_SECONDS) - prev.start <= MAX_BURST_DURATION_SECONDS;

		if (canMergeTime && prev) {
			prev.lastClick = c.time;
			prev.end = Math.min(clipEnd, Math.max(prev.end, c.time + CLICK_TAIL_SECONDS));
			prev.sumX += c.x;
			prev.sumY += c.y;
			prev.minX = Math.min(prev.minX, c.x);
			prev.maxX = Math.max(prev.maxX, c.x);
			prev.minY = Math.min(prev.minY, c.y);
			prev.maxY = Math.max(prev.maxY, c.y);
			prev.count += 1;
		} else {
			windows.push({
				start,
				end,
				sumX: c.x,
				sumY: c.y,
				minX: c.x,
				maxX: c.x,
				minY: c.y,
				maxY: c.y,
				count: 1,
				firstClick: c.time,
				lastClick: typing ? typing.end : c.time,
				still: isStill
			});
		}
	}

	// Merge tiny gaps or butt adjacent windows cleanly without overlap.
	const normalized: Window[] = [];
	for (let i = 0; i < windows.length; i++) {
		const w = windows[i];
		const prev = normalized[normalized.length - 1];
		if (!prev) {
			normalized.push(w);
			continue;
		}
		if (
			!prev.still &&
			!w.still &&
			w.start - prev.end <= MERGE_GAP_SECONDS &&
			w.end - prev.start <= MAX_BURST_DURATION_SECONDS + 1
		) {
			prev.end = Math.max(prev.end, w.end);
			prev.sumX += w.sumX;
			prev.sumY += w.sumY;
			prev.minX = Math.min(prev.minX, w.minX);
			prev.maxX = Math.max(prev.maxX, w.maxX);
			prev.minY = Math.min(prev.minY, w.minY);
			prev.maxY = Math.max(prev.maxY, w.maxY);
			prev.count += w.count;
			prev.lastClick = w.lastClick;
		} else {
			if (w.start < prev.end) w.start = prev.end;
			if (w.end > w.start + 0.1) normalized.push(w);
		}
	}

	const kept = options.replace ? [] : existing;
	const generated: FocusZoom[] = [];
	for (let i = 0; i < normalized.length; i++) {
		const w = normalized[i];
		if (w.end <= w.start + 0.1) continue;
		const overlapsAuthored = kept.some((z) => z.end > w.start + 1e-8 && z.start < w.end - 1e-8);
		if (overlapsAuthored) continue;
		generated.push({
			id: crypto.randomUUID(),
			start: w.start,
			end: w.end,
			target: { x: unit(w.sumX / w.count), y: unit(w.sumY / w.count) },
			zoom,
			motion,
			mode: w.still ? 'manual' : 'auto',
			edgeSnapRatio: snap
		});
	}
	return generated;
}

export interface FittedFocusBounds {
	target: DemoPoint;
	zoom: number;
}

/**
 * Computes a zoom level and target that guarantees every point in `points` and `region`
 * fits inside the zoomed viewport with a pointer-safe margin.
 */
export function fitFocusToBounds(
	region: DemoRegion,
	points: readonly DemoPoint[],
	preferredZoom: number
): FittedFocusBounds {
	let minX = region.x;
	let maxX = region.x + region.width;
	let minY = region.y;
	let maxY = region.y + region.height;
	for (const p of points) {
		if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
		if (p.x < minX) minX = p.x;
		if (p.x > maxX) maxX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.y > maxY) maxY = p.y;
	}
	const spanX = Math.max(0.01, maxX - minX);
	const spanY = Math.max(0.01, maxY - minY);
	const safeFraction = 1 - POINTER_MARGIN_RATIO * 2.5; // keep >= 10% margin on each side
	const maxSafeZoom = Math.min(safeFraction / spanX, safeFraction / spanY);
	const zoom = Math.min(4, Math.max(1.15, Math.min(preferredZoom, maxSafeZoom)));
	return {
		target: { x: unit((minX + maxX) / 2), y: unit((minY + maxY) / 2) },
		zoom: Math.round(zoom * 100) / 100
	};
}

/**
 * Several areas that change at once are one new page, most often opened by a
 * click the picture alone could not show. Aim at the resting pointer, or leave
 * the page unzoomed when there is none.
 */
function joinScreenChanges(
	events: readonly DetectedScreenEvent[],
	pointerSamples: readonly PointerSample[]
): DetectedScreenEvent[] {
	const together = (a: DetectedScreenEvent, b: DetectedScreenEvent) =>
		a.kind === 'change' && b.kind === 'change' && Math.abs(a.time - b.time) < SAME_MOMENT_SECONDS;
	return events.flatMap((event, index) => {
		const size = events.filter((other) => together(event, other)).length;
		if (size < 2) return [event];
		const previous = events[index - 1];
		if (previous && together(previous, event)) return [];
		const pointer = pointerSamples.findLast((sample) => sample.time <= event.time);
		if (!pointer || event.time - pointer.time > RESTING_POINTER_SECONDS) return [];
		const region = {
			x: unit(pointer.x - 0.05),
			y: unit(pointer.y - 0.05),
			width: 0.1,
			height: 0.1
		};
		return [{ ...event, kind: 'click', target: { x: pointer.x, y: pointer.y }, region }];
	});
}

export interface GeneratedScreenZoom {
	zoom: FocusZoom;
	confidence: 'high' | 'medium';
	kind: DetectedScreenEvent['kind'];
}

/**
 * Generates ordinary FocusZoom keyframes (plus per-zoom confidence) from visually
 * detected screen events (pointer clicks, pause-then-change regions, and typing stretches).
 *
 * Guarantees:
 * - Close clicks join cleanly (merged when close in space, back-to-back pan when far).
 * - Clicks immediately followed by typing merge into one steady, motionless zoom.
 * - Tracked pointer positions during every zoom stay strictly inside the zoomed viewport.
 * - Eases in and out (`motion: 'smooth'` by default).
 */
export function generateScreenAutoZoomsWithConfidence(
	events: readonly DetectedScreenEvent[],
	pointerSamples: readonly PointerSample[],
	clipStart: number,
	clipEnd: number,
	existing: readonly FocusZoom[] = [],
	options: AutoZoomGenerationOptions = {}
): GeneratedScreenZoom[] {
	if (!events.length) return [];
	const preferredZoom = Math.min(4, Math.max(1.15, options.zoom ?? 2));
	const motion = options.motion ?? 'smooth';

	const sorted = joinScreenChanges(
		events
			.filter((e) => e.end > clipStart && e.start < clipEnd)
			.toSorted((a, b) => a.time - b.time || a.start - b.start),
		pointerSamples
	);
	if (!sorted.length) return [];

	interface Segment {
		start: number;
		end: number;
		region: DemoRegion;
		points: DemoPoint[];
		still: boolean;
		lastEventTime: number;
		confidence: 'high' | 'medium';
		kind: DetectedScreenEvent['kind'];
	}

	const segments: Segment[] = [];
	const maxMergedSpan = (1 - POINTER_MARGIN_RATIO * 2.5) / preferredZoom;

	for (const ev of sorted) {
		const evStart = Math.max(clipStart, ev.start);
		const evEnd = Math.min(clipEnd, Math.max(evStart + 0.8, ev.end));
		const prev = segments[segments.length - 1];

		if (prev) {
			const gap = evStart - prev.end;
			const timeGap = ev.time - prev.lastEventTime;

			// Click followed closely by typing -> merge into one calm still zoom covering both.
			if (ev.still && !prev.still && timeGap <= TYPING_STILL_MERGE_GAP) {
				const minX = Math.min(prev.region.x, ev.region.x);
				const minY = Math.min(prev.region.y, ev.region.y);
				const maxX = Math.max(prev.region.x + prev.region.width, ev.region.x + ev.region.width);
				const maxY = Math.max(prev.region.y + prev.region.height, ev.region.y + ev.region.height);
				prev.end = Math.max(prev.end, evEnd);
				prev.region = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
				prev.points.push(ev.target);
				prev.still = true;
				prev.lastEventTime = ev.end;
				if (ev.confidence === 'high') prev.confidence = 'high';
				continue;
			}

			// Close events in time AND space -> merge into one steady zoom.
			if (gap <= CLICK_BURST_GAP_SECONDS && evEnd - prev.start <= MAX_BURST_DURATION_SECONDS) {
				const minX = Math.min(prev.region.x, ev.region.x);
				const minY = Math.min(prev.region.y, ev.region.y);
				const maxX = Math.max(prev.region.x + prev.region.width, ev.region.x + ev.region.width);
				const maxY = Math.max(prev.region.y + prev.region.height, ev.region.y + ev.region.height);
				if (maxX - minX <= maxMergedSpan && maxY - minY <= maxMergedSpan) {
					prev.end = Math.max(prev.end, evEnd);
					prev.region = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
					prev.points.push(ev.target);
					prev.still = prev.still || ev.still;
					prev.lastEventTime = Math.max(prev.lastEventTime, ev.time);
					if (ev.confidence === 'high') prev.confidence = 'high';
					continue;
				}

				// What a click opened elsewhere is its result, so the camera stays on the click.
				if (
					ev.kind === 'change' &&
					prev.kind === 'click' &&
					ev.time - prev.lastEventTime <= CLICK_RESULT_SECONDS
				)
					continue;

				// Close in time but far in space: join back-to-back so the camera pans smoothly
				// without zooming out and never cuts off either target.
				const splitAt =
					evStart < prev.end
						? Math.max(prev.start + 0.3, Math.min(ev.time - 0.15, (prev.end + evStart) / 2))
						: (prev.end + evStart) / 2;
				prev.end = splitAt;
				segments.push({
					start: splitAt,
					end: evEnd,
					region: { ...ev.region },
					points: [ev.target],
					still: ev.still,
					lastEventTime: ev.time,
					confidence: ev.confidence,
					kind: ev.kind
				});
				continue;
			}
		}

		segments.push({
			start: evStart,
			end: evEnd,
			region: { ...ev.region },
			points: [ev.target],
			still: ev.still,
			lastEventTime: ev.time,
			confidence: ev.confidence,
			kind: ev.kind
		});
	}

	// Ensure strict non-overlap and pointer safety for every generated FocusZoom.
	const kept = options.replace ? [] : existing;
	const generated: GeneratedScreenZoom[] = [];
	for (let i = 0; i < segments.length; i++) {
		const seg = segments[i]!;
		const prev = generated[generated.length - 1]?.zoom;
		const start = prev && seg.start < prev.end ? prev.end : seg.start;
		const end = seg.end;
		if (end <= start + 0.1) continue;

		const overlapsAuthored = kept.some((z) => z.end > start + 1e-8 && z.start < end - 1e-8);
		if (overlapsAuthored) continue;

		// Include tracked pointer samples that occur during this zoom so the pointer is never cut off.
		const activePointerPoints: DemoPoint[] = [...seg.points];
		if (!seg.still && pointerSamples.length > 0) {
			for (const sample of pointerSamples) {
				if (sample.time >= start && sample.time <= end) {
					activePointerPoints.push({ x: sample.x, y: sample.y });
				}
			}
		}

		const fitted = fitFocusToBounds(seg.region, activePointerPoints, preferredZoom);
		generated.push({
			zoom: {
				id: crypto.randomUUID(),
				start,
				end,
				target: fitted.target,
				zoom: fitted.zoom,
				motion,
				mode: 'manual'
			},
			confidence: seg.confidence,
			kind: seg.kind
		});
	}

	return generated;
}

export function generateScreenAutoZooms(
	events: readonly DetectedScreenEvent[],
	pointerSamples: readonly PointerSample[],
	clipStart: number,
	clipEnd: number,
	existing: readonly FocusZoom[] = [],
	options: AutoZoomGenerationOptions = {}
): FocusZoom[] {
	return generateScreenAutoZoomsWithConfidence(
		events,
		pointerSamples,
		clipStart,
		clipEnd,
		existing,
		options
	).map((entry) => entry.zoom);
}
