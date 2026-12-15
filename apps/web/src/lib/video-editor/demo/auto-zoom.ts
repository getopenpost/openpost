import type {
	DemoCursor,
	DemoMotion,
	DemoRegion,
	FocusZoom,
	PointerSample,
	PointerTrack
} from '../project/types.ts';
import { floorIndex } from './cursor-import.ts';
import { unit } from './focus-geometry.ts';

/** Cap-style dead-zone ratios as a fraction of the visible zoomed viewport. */
const CLUSTER_WIDTH_RATIO = 0.5;
const CLUSTER_HEIGHT_RATIO = 0.7;
export const DEFAULT_EDGE_SNAP_RATIO = 0.25;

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
				x: edgeSnap(uv.x, edgeSnapRatio),
				y: edgeSnap(uv.y, edgeSnapRatio)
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
			clusters.push({
				startTime: clusterStart,
				x: edgeSnap((minX + maxX) / 2, edgeSnapRatio),
				y: edgeSnap((minY + maxY) / 2, edgeSnapRatio)
			});
			minX = uv.x;
			maxX = uv.x;
			minY = uv.y;
			maxY = uv.y;
			clusterStart = s.time;
		}
	}

	if (active) {
		clusters.push({
			startTime: clusterStart,
			x: edgeSnap((minX + maxX) / 2, edgeSnapRatio),
			y: edgeSnap((minY + maxY) / 2, edgeSnapRatio)
		});
	}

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
const MAX_BURST_DURATION_SECONDS = 7.5;
const MERGE_GAP_SECONDS = 0.35;

/**
 * Generates Cap-style Auto-follow FocusZoom segments from primary clicks in cursor telemetry
 * (imported Cap/OpenPost sidecar buttons + manual click points).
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

	const clicks: Array<{ time: number; x: number; y: number }> = [];
	if (track) {
		for (let i = 0; i < track.buttons.length; i++) {
			const b = track.buttons[i];
			if (b.down && b.button === 0 && b.time >= clipStart && b.time <= clipEnd) {
				clicks.push({ time: b.time, x: b.x, y: b.y });
			}
		}
	}
	if (cursor?.points) {
		for (let i = 0; i < cursor.points.length; i++) {
			const p = cursor.points[i];
			if (p.click && p.time >= clipStart && p.time <= clipEnd) {
				clicks.push({ time: p.time, x: p.x, y: p.y });
			}
		}
	}
	if (!clicks.length) return [];
	clicks.sort((a, b) => a.time - b.time);

	interface Window {
		start: number;
		end: number;
		sumX: number;
		sumY: number;
		count: number;
		firstClick: number;
		lastClick: number;
	}

	const windows: Window[] = [];
	for (let i = 0; i < clicks.length; i++) {
		const c = clicks[i];
		const prev = windows[windows.length - 1];
		const start = Math.max(clipStart, c.time - CLICK_LEAD_SECONDS);
		const end = Math.min(clipEnd, c.time + CLICK_MIN_HOLD_SECONDS);
		if (
			prev &&
			c.time - prev.lastClick <= CLICK_BURST_GAP_SECONDS &&
			Math.min(clipEnd, c.time + CLICK_TAIL_SECONDS) - prev.start <= MAX_BURST_DURATION_SECONDS
		) {
			prev.lastClick = c.time;
			prev.end = Math.min(clipEnd, Math.max(prev.end, c.time + CLICK_TAIL_SECONDS));
			prev.sumX += c.x;
			prev.sumY += c.y;
			prev.count += 1;
		} else {
			windows.push({
				start,
				end,
				sumX: c.x,
				sumY: c.y,
				count: 1,
				firstClick: c.time,
				lastClick: c.time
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
			w.start - prev.end <= MERGE_GAP_SECONDS &&
			w.end - prev.start <= MAX_BURST_DURATION_SECONDS + 1
		) {
			prev.end = Math.max(prev.end, w.end);
			prev.sumX += w.sumX;
			prev.sumY += w.sumY;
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
			mode: 'auto',
			edgeSnapRatio: snap
		});
	}
	return generated;
}
