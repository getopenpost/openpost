/**
 * Compact serialization for camera-motion tracks (base64 quantized columns,
 * <= 13.4 bytes/frame with < 0.02 px round-trip error at 4K) and conservative
 * path simplification for HideArea paths (never shrinks the hidden box at any frame).
 */
import type {
	CameraMotionSample,
	CameraMotionTrack,
	CompactCameraMotionTrack,
	HideAreaSample,
	StoredCameraMotionTrack
} from './types';

const BYTES_PER_FRAME = 10;
const INT16_MAX = 32767;
const INT8_MAX = 127;
const MIN_TIME_SCALE = 0.0002; // 0.2 ms ticks -> <= 0.1 ms error on nominal cadence
const DEFAULT_HIDE_SIMPLIFY_TOLERANCE = 0.004;

const decodedCache = new WeakMap<CompactCameraMotionTrack, CameraMotionTrack>();

export function isCompactCameraMotionTrack(
	track: StoredCameraMotionTrack | undefined
): track is CompactCameraMotionTrack {
	return Boolean(track && track.version === 2 && typeof track.data === 'string');
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
	}
	return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
	const binary = atob(encoded);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

function quantizeI16(value: number, scale: number): number {
	if (scale <= 0 || !Number.isFinite(value)) return 0;
	return Math.max(-INT16_MAX, Math.min(INT16_MAX, Math.round(value / scale)));
}

function quantizeI8(value: number, scale: number): number {
	if (scale <= 0 || !Number.isFinite(value)) return 0;
	return Math.max(-INT8_MAX, Math.min(INT8_MAX, Math.round(value / scale)));
}

/**
 * Pack a CameraMotionTrack into 10-byte-per-frame quantized binary columns
 * encoded as one base64 string (~13.33 bytes/frame in JSON).
 * Adaptive per-track Int16 scales keep round-trip error well under 0.02 px at 4K.
 */
export function encodeCameraMotionTrack(track: CameraMotionTrack): CompactCameraMotionTrack {
	const samples = track.samples;
	const count = samples.length;
	const t0 = count > 0 ? samples[0]!.time : 0;
	const step =
		count > 1 ? (samples[count - 1]!.time - t0) / (count - 1) : 1 / Math.max(1, track.fps);

	let maxDx = 0;
	let maxDy = 0;
	let maxTheta = 0;
	let maxLogScale = 0;
	let maxTimeErr = 0;

	for (let i = 0; i < count; i++) {
		const s = samples[i]!;
		const adx = Math.abs(s.dx);
		const ady = Math.abs(s.dy);
		const ath = Math.abs(s.dTheta);
		const asc = Math.abs(s.dLogScale);
		const ate = Math.abs(s.time - (t0 + i * step));
		if (adx > maxDx) maxDx = adx;
		if (ady > maxDy) maxDy = ady;
		if (ath > maxTheta) maxTheta = ath;
		if (asc > maxLogScale) maxLogScale = asc;
		if (ate > maxTimeErr) maxTimeErr = ate;
	}

	const dxScale = maxDx > 0 ? maxDx / INT16_MAX : 1e-6;
	const dyScale = maxDy > 0 ? maxDy / INT16_MAX : 1e-6;
	const thetaScale = maxTheta > 0 ? maxTheta / INT16_MAX : 1e-6;
	const logScaleScale = maxLogScale > 0 ? maxLogScale / INT16_MAX : 1e-6;
	const timeScale = Math.max(MIN_TIME_SCALE, maxTimeErr / INT8_MAX);

	const bytes = new Uint8Array(count * BYTES_PER_FRAME);
	const view = new DataView(bytes.buffer);

	// Columnar layout: [dx:i16*N][dy:i16*N][dTheta:i16*N][dLogScale:i16*N][dtJitter:i8*N][flags:u8*N]
	const offDx = 0;
	const offDy = count * 2;
	const offTh = count * 4;
	const offSc = count * 6;
	const offDt = count * 8;
	const offFl = count * 9;

	for (let i = 0; i < count; i++) {
		const s = samples[i]!;
		view.setInt16(offDx + i * 2, quantizeI16(s.dx, dxScale), true);
		view.setInt16(offDy + i * 2, quantizeI16(s.dy, dyScale), true);
		view.setInt16(offTh + i * 2, quantizeI16(s.dTheta, thetaScale), true);
		view.setInt16(offSc + i * 2, quantizeI16(s.dLogScale, logScaleScale), true);
		view.setInt8(offDt + i, quantizeI8(s.time - (t0 + i * step), timeScale));
		const inliers = Math.max(0, Math.min(127, Math.round(s.inliers)));
		bytes[offFl + i] = (s.cut ? 0x80 : 0) | inliers;
	}

	const compact: CompactCameraMotionTrack = {
		version: 2,
		width: track.width,
		height: track.height,
		fps: Math.round(track.fps * 1000) / 1000,
		duration: Math.round(track.duration * 1000) / 1000,
		count,
		t0: Math.round(t0 * 10000) / 10000,
		step,
		scales: [dxScale, dyScale, thetaScale, logScaleScale, timeScale],
		data: bytesToBase64(bytes)
	};
	return compact;
}

/**
 * Decode any stored track (compact v2 or legacy v1) into sample objects.
 * Compact tracks are decoded once and cached by object reference in a WeakMap.
 */
export function decodeCameraMotionTrack(track: StoredCameraMotionTrack): CameraMotionTrack {
	if (!isCompactCameraMotionTrack(track)) return track;
	const cached = decodedCache.get(track);
	if (cached) return cached;

	const bytes = base64ToBytes(track.data);
	const count = Math.min(track.count, Math.floor(bytes.byteLength / BYTES_PER_FRAME));
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const [dxScale, dyScale, thetaScale, logScaleScale, timeScale] = track.scales;

	const offDx = 0;
	const offDy = count * 2;
	const offTh = count * 4;
	const offSc = count * 6;
	const offDt = count * 8;
	const offFl = count * 9;

	const samples: CameraMotionSample[] = new Array<CameraMotionSample>(count);
	for (let i = 0; i < count; i++) {
		const flags = bytes[offFl + i]!;
		samples[i] = {
			time: track.t0 + i * track.step + view.getInt8(offDt + i) * timeScale,
			dx: view.getInt16(offDx + i * 2, true) * dxScale,
			dy: view.getInt16(offDy + i * 2, true) * dyScale,
			dTheta: view.getInt16(offTh + i * 2, true) * thetaScale,
			dLogScale: view.getInt16(offSc + i * 2, true) * logScaleScale,
			inliers: flags & 0x7f,
			cut: (flags & 0x80) !== 0
		};
	}

	const decoded: CameraMotionTrack = {
		version: 1,
		width: track.width,
		height: track.height,
		fps: track.fps,
		duration: track.duration,
		samples
	};
	decodedCache.set(track, decoded);
	return decoded;
}

function floor4(value: number): number {
	return Math.max(0, Math.floor(value * 10000) / 10000);
}

function ceil4(value: number): number {
	return Math.min(1, Math.ceil(value * 10000) / 10000);
}

function round4(value: number): number {
	return Math.round(value * 10000) / 10000;
}

interface EdgeBox {
	time: number;
	left: number;
	top: number;
	right: number;
	bottom: number;
	lost: boolean;
}

function toEdgeBox(sample: HideAreaSample): EdgeBox {
	return {
		time: sample.time,
		left: sample.x,
		top: sample.y,
		right: sample.x + sample.width,
		bottom: sample.y + sample.height,
		lost: Boolean(sample.lost)
	};
}

function rdpEdgeIndices(points: readonly EdgeBox[], tolerance: number): number[] {
	if (points.length <= 2) return points.map((_, i) => i);
	const keep = new Uint8Array(points.length);
	keep[0] = 1;
	keep[points.length - 1] = 1;
	const stack: Array<[number, number]> = [[0, points.length - 1]];

	while (stack.length > 0) {
		const [start, end] = stack.pop()!;
		if (end - start <= 1) continue;
		const a = points[start]!;
		const b = points[end]!;
		const dt = b.time - a.time;
		let maxDist = -1;
		let splitIdx = -1;

		for (let i = start + 1; i < end; i++) {
			const p = points[i]!;
			const t = dt > 1e-6 ? (p.time - a.time) / dt : 0;
			const dl = Math.abs(p.left - (a.left + (b.left - a.left) * t));
			const dtTop = Math.abs(p.top - (a.top + (b.top - a.top) * t));
			const dr = Math.abs(p.right - (a.right + (b.right - a.right) * t));
			const db = Math.abs(p.bottom - (a.bottom + (b.bottom - a.bottom) * t));
			const d = Math.max(dl, dtTop, dr, db);
			if (d > maxDist) {
				maxDist = d;
				splitIdx = i;
			}
		}

		if (maxDist > tolerance && splitIdx > start && splitIdx < end) {
			keep[splitIdx] = 1;
			stack.push([start, splitIdx], [splitIdx, end]);
		}
	}

	const indices: number[] = [];
	for (let i = 0; i < keep.length; i++) {
		if (keep[i]) indices.push(i);
	}
	return indices;
}

/**
 * Simplify straight stretches in a HideArea path while guaranteeing that linear
 * interpolation between kept knots NEVER makes the hidden box smaller than the
 * original tracked box at any frame (each segment's knots expand outward by the
 * exact worst-case deviation across skipped samples, plus outward rounding).
 * Preserves lost/non-lost boundaries exactly.
 */
export function simplifySafeHidePath(
	path: readonly HideAreaSample[],
	tolerance = DEFAULT_HIDE_SIMPLIFY_TOLERANCE
): HideAreaSample[] {
	if (path.length === 0) return [];

	// Split into contiguous runs with the same `lost` flag so lost ranges stay exact.
	const runs: EdgeBox[][] = [];
	for (const sample of path) {
		const edge = toEdgeBox(sample);
		const lastRun = runs.at(-1);
		if (!lastRun || lastRun[0]!.lost !== edge.lost) {
			runs.push([edge]);
		} else {
			lastRun.push(edge);
		}
	}

	const out: HideAreaSample[] = [];
	for (const run of runs) {
		const indices = rdpEdgeIndices(run, tolerance);
		const knots: EdgeBox[] = indices.map((idx) => ({ ...run[idx]! }));

		const knotTimes = knots.map((knot) => round4(knot.time));

		// Compute worst-case outward padding per segment using the rounded knot times
		// so no sample (including segment endpoints at unrounded timestamps) ever
		// pokes outside the linearly interpolated box on any of the 4 sides.
		const padLeft = new Float64Array(knots.length);
		const padTop = new Float64Array(knots.length);
		const padRight = new Float64Array(knots.length);
		const padBottom = new Float64Array(knots.length);

		for (let k = 0; k < indices.length - 1; k++) {
			const i0 = indices[k]!;
			const i1 = indices[k + 1]!;
			const a = run[i0]!;
			const b = run[i1]!;
			const tA = knotTimes[k]!;
			const tB = knotTimes[k + 1]!;
			const dt = tB - tA;
			let ml = 0;
			let mt = 0;
			let mr = 0;
			let mb = 0;
			for (let i = i0; i <= i1; i++) {
				const p = run[i]!;
				const t = dt > 1e-6 ? Math.max(0, Math.min(1, (p.time - tA) / dt)) : 0;
				const il = a.left + (b.left - a.left) * t;
				const it = a.top + (b.top - a.top) * t;
				const ir = a.right + (b.right - a.right) * t;
				const ib = a.bottom + (b.bottom - a.bottom) * t;
				if (il - p.left > ml) ml = il - p.left;
				if (it - p.top > mt) mt = it - p.top;
				if (p.right - ir > mr) mr = p.right - ir;
				if (p.bottom - ib > mb) mb = p.bottom - ib;
			}
			// Expanding both endpoints outward by (ml, mt, mr, mb) guarantees the
			// linear interpolation is expanded by at least (ml, mt, mr, mb) for all t in [0, 1].
			if (ml > padLeft[k]!) padLeft[k] = ml;
			if (ml > padLeft[k + 1]!) padLeft[k + 1] = ml;
			if (mt > padTop[k]!) padTop[k] = mt;
			if (mt > padTop[k + 1]!) padTop[k + 1] = mt;
			if (mr > padRight[k]!) padRight[k] = mr;
			if (mr > padRight[k + 1]!) padRight[k + 1] = mr;
			if (mb > padBottom[k]!) padBottom[k] = mb;
			if (mb > padBottom[k + 1]!) padBottom[k + 1] = mb;
		}

		for (let k = 0; k < knots.length; k++) {
			const knot = knots[k]!;
			const left = floor4(knot.left - padLeft[k]!);
			const top = floor4(knot.top - padTop[k]!);
			const right = ceil4(knot.right + padRight[k]!);
			const bottom = ceil4(knot.bottom + padBottom[k]!);
			const width = Math.max(0.005, Math.min(1 - left, Math.round((right - left) * 10000) / 10000));
			const height = Math.max(0.005, Math.min(1 - top, Math.round((bottom - top) * 10000) / 10000));
			const entry: HideAreaSample = {
				time: knotTimes[k]!,
				x: left,
				y: top,
				width,
				height
			};
			if (knot.lost) entry.lost = true;
			out.push(entry);
		}
	}

	return out;
}
