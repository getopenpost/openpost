/**
 * Visual screen-recording analyzer for whole-screen recordings and imported files
 * where pointer/click telemetry was not captured.
 *
 * Detects four things from raw frames alone:
 * 1. Moving pointer trajectory and clicks (pointer pauses followed by a local flash,
 *    UI change, or navigation transition).
 * 2. Areas that change and settle after a pause (menus, dialogs, toggles).
 * 3. Typing stretches (incremental small horizontal edits where the camera stays still).
 * 4. Per-frame visual activity for trimming dead time.
 */

import type { DemoPoint, DemoRegion, PointerSample } from '../project/types.ts';
import type { ActivityFrame, Suggestion } from './activity-detector.ts';

export interface DetectedScreenEvent {
	id: string;
	kind: 'click' | 'change' | 'typing';
	/** Representative source timestamp (e.g. click moment or start of change). */
	time: number;
	start: number;
	end: number;
	target: DemoPoint;
	region: DemoRegion;
	confidence: 'high' | 'medium';
	/** True when the camera should stay completely still (e.g. during typing). */
	still: boolean;
}

export interface FrameActivitySample {
	time: number;
	changedFraction: number;
	active: boolean;
}

export interface ScreenAnalysisResult {
	events: DetectedScreenEvent[];
	pointerSamples: PointerSample[];
	activity: FrameActivitySample[];
	suggestions: Suggestion[];
}

interface BlobBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
	pixels: number;
	/** Normalized bounding region. */
	region: DemoRegion;
	center: DemoPoint;
	/** Mean diff from frame t-2 inside this box (high = newly appeared, low = vanished ghost). */
	diffFromPrev2: number;
	/** Mean diff from frame t-2 vs diff from t-1 ratio: < 0.45 means reverted to prior state. */
	revertRatio: number;
}

interface PendingDwell {
	time: number;
	lastSeen: number;
	x: number;
	y: number;
	travelBefore: number;
	confirmed: boolean;
}

interface TypingRun {
	first: number;
	last: number;
	region: DemoRegion;
	lastX: number;
	lastY: number;
	steps: number;
	rightwardSteps: number;
}

interface ActiveBurst {
	first: number;
	last: number;
	region: DemoRegion;
	count: number;
	stable: boolean;
	/** True when pixels kept oscillating back to frame t-2 (blinking caret / spinner). */
	oscillatingCount: number;
	/** True when the bounding box grew incrementally across frames (typing). */
	growthCount: number;
	/** Min/max centroid X across non-oscillating small steps (tracks typing inside a fixed box). */
	minCentroidX: number;
	maxCentroidX: number;
	smallStepCount: number;
	initialWidth: number;
	initialHeight: number;
	maxStepArea: number;
}

const TILE = 8;
const FINE_CELL = 4;
const POINTER_MAX_W = 0.085;
const POINTER_MAX_H = 0.12;
const POINTER_MAX_AREA = 0.0085;
const POINTER_MIN_W = 0.003;
const POINTER_MIN_H = 0.004;

function clampUnit(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function median(hist: Uint32Array, count: number): number {
	let total = 0;
	const half = count / 2;
	for (let i = 0; i < hist.length; i++) {
		total += hist[i]!;
		if (total >= half) return i;
	}
	return 0;
}

function pixelDiff(
	a: Uint8Array | Uint8ClampedArray,
	b: Uint8Array | Uint8ClampedArray,
	index: number,
	rgba: boolean
): number {
	if (!rgba) return Math.abs(a[index]! - b[index]!);
	const j = index * 4;
	const dr = a[j]! - b[j]!;
	const dg = a[j + 1]! - b[j + 1]!;
	const db = a[j + 2]! - b[j + 2]!;
	return Math.max(
		Math.abs(0.299 * dr + 0.587 * dg + 0.114 * db),
		Math.abs(dr - dg) * 0.5,
		Math.abs(db - dg) * 0.5
	);
}

function computeDiff(a: ActivityFrame, b: ActivityFrame) {
	const n = a.width * a.height;
	const rgba = a.data.length === 4 * n;
	const diffs = new Uint8Array(n);
	const hist = new Uint32Array(256);
	for (let i = 0; i < n; i++) {
		const d = Math.min(255, Math.round(pixelDiff(a.data, b.data, i, rgba)));
		diffs[i] = d;
		hist[d]!++;
	}
	const mid = median(hist, n);
	const deviation = new Uint32Array(256);
	for (let i = 0; i < hist.length; i++) deviation[Math.abs(i - mid)]! += hist[i]!;
	const threshold = Math.max(12, mid + 4 * median(deviation, n));
	return { diffs, threshold, rgba };
}

function isScrolling(a: ActivityFrame, b: ActivityFrame, tiles: Uint8Array, cols: number): boolean {
	const { width: w, height: h } = a;
	const stride = a.data.length / (w * h);
	const votes = new Map<number, number>();
	let reliable = 0;
	for (let i = 0; i < tiles.length && reliable < 64; i++) {
		if (tiles[i]! < 4) continue;
		const x = (i % cols) * TILE;
		const y = Math.floor(i / cols) * TILE;
		if (x + TILE > w || y + TILE > h) continue;
		let low = 255;
		let high = 0;
		for (let j = 0; j < 64; j += 3) {
			const v = b.data[((y + (j >> 3)) * w + x + (j % 8)) * stride]!;
			if (v < low) low = v;
			if (v > high) high = v;
		}
		if (high - low < 28) continue;
		let zeroError = 0;
		for (let j = 0; j < 64; j += 3) {
			const k = ((y + (j >> 3)) * w + x + (j % 8)) * stride;
			zeroError += Math.abs(a.data[k]! - b.data[k]!);
		}
		let best = zeroError;
		let shift = 0;
		for (let d = -24; d <= 24; d++) {
			if (d === 0) continue;
			for (const dx of [0, d]) {
				const dy = dx ? 0 : d;
				if (x + dx < 0 || y + dy < 0 || x + dx + TILE > w || y + dy + TILE > h) continue;
				let error = 0;
				for (let j = 0; j < 64 && error < best; j += 3) {
					const k = ((y + (j >> 3)) * w + x + (j % 8)) * stride;
					error += Math.abs(a.data[k + (dy * w + dx) * stride]! - b.data[k]!);
				}
				if (error < best) {
					best = error;
					shift = dy * w + dx;
				}
			}
		}
		if (best > 22 * 10) continue;
		reliable++;
		if (shift && best < zeroError * 0.6) votes.set(shift, (votes.get(shift) ?? 0) + 1);
	}
	return reliable >= 4 && Math.max(0, ...votes.values()) >= reliable * 0.6;
}

function extractFineBlobs(
	diffs: Uint8Array,
	threshold: number,
	curr: ActivityFrame,
	prev2: ActivityFrame | undefined,
	rgba: boolean
): BlobBox[] {
	const { width: w, height: h } = curr;
	const cols = Math.ceil(w / FINE_CELL);
	const rows = Math.ceil(h / FINE_CELL);
	const cells = new Uint8Array(cols * rows);
	for (let y = 0; y < h; y++) {
		const rowOffset = y * w;
		const cellRow = Math.floor(y / FINE_CELL) * cols;
		for (let x = 0; x < w; x++) {
			if (diffs[rowOffset + x]! > threshold) {
				const idx = cellRow + Math.floor(x / FINE_CELL);
				if (cells[idx]! < 255) cells[idx]!++;
			}
		}
	}

	const blobs: BlobBox[] = [];
	for (let i = 0; i < cells.length; i++) {
		if (cells[i]! < 2) continue;
		const queue = [i];
		let pixels = cells[i]!;
		cells[i] = 0;
		let l = cols;
		let r = 0;
		let t = rows;
		let b = 0;
		while (queue.length) {
			const k = queue.pop()!;
			const cx = k % cols;
			const cy = Math.floor(k / cols);
			if (cx < l) l = cx;
			if (cx + 1 > r) r = cx + 1;
			if (cy < t) t = cy;
			if (cy + 1 > b) b = cy + 1;
			for (let dx = -1; dx <= 1; dx++) {
				const nx = cx + dx;
				if (nx < 0 || nx >= cols) continue;
				for (let dy = -1; dy <= 1; dy++) {
					const ny = cy + dy;
					if (ny < 0 || ny >= rows) continue;
					const j = ny * cols + nx;
					if (cells[j]! >= 2) {
						pixels += cells[j]!;
						cells[j] = 0;
						queue.push(j);
					}
				}
			}
		}
		const left = l * FINE_CELL;
		const top = t * FINE_CELL;
		const right = Math.min(w, r * FINE_CELL);
		const bottom = Math.min(h, b * FINE_CELL);

		// Compute exact changed-pixel centroid & diff against frame t-2 inside the box.
		let sumX = 0;
		let sumY = 0;
		let sumWeight = 0;
		let sumNewX = 0;
		let sumNewY = 0;
		let sumNewWeight = 0;
		let diffPrev2Total = 0;
		let diffPrev1Total = 0;
		let count = 0;
		for (let py = top; py < bottom; py++) {
			const rowOffset = py * w;
			for (let px = left; px < right; px++) {
				const idx = rowOffset + px;
				const d1 = diffs[idx]!;
				if (d1 <= threshold) continue;
				count++;
				sumX += px * d1;
				sumY += py * d1;
				sumWeight += d1;
				diffPrev1Total += d1;
				if (prev2) {
					const d2 = pixelDiff(prev2.data, curr.data, idx, rgba);
					diffPrev2Total += d2;
					if (d2 > threshold) {
						sumNewX += px * d2;
						sumNewY += py * d2;
						sumNewWeight += d2;
					}
				}
			}
		}
		if (count === 0) continue;
		const diffFromPrev2 = prev2 ? diffPrev2Total / count : diffPrev1Total / count;
		const diffFromPrev1 = diffPrev1Total / count;
		const revertRatio = diffFromPrev1 > 1 ? diffFromPrev2 / diffFromPrev1 : 1;
		// When a pointer overlaps its previous position, weight by newly appeared pixels.
		const cx =
			sumNewWeight > sumWeight * 0.25
				? sumNewX / sumNewWeight
				: sumWeight > 0
					? sumX / sumWeight
					: (left + right) / 2;
		const cy =
			sumNewWeight > sumWeight * 0.25
				? sumNewY / sumNewWeight
				: sumWeight > 0
					? sumY / sumWeight
					: (top + bottom) / 2;

		const rx = left / w;
		const ry = top / h;
		blobs.push({
			left,
			top,
			right,
			bottom,
			pixels,
			region: {
				x: rx,
				y: ry,
				width: Math.min(1, right / w) - rx,
				height: Math.min(1, bottom / h) - ry
			},
			center: { x: clampUnit(cx / w), y: clampUnit(cy / h) },
			diffFromPrev2,
			revertRatio
		});
	}
	return blobs;
}

function extractTileRegions(
	tiles: Uint8Array,
	cols: number,
	rows: number,
	w: number,
	h: number
): DemoRegion[] {
	const copy = tiles.slice();
	const regions: DemoRegion[] = [];
	for (let i = 0; i < copy.length; i++) {
		if (copy[i]! < 4) continue;
		const queue = [i];
		copy[i] = 0;
		let l = cols;
		let r = 0;
		let t = rows;
		let b = 0;
		while (queue.length) {
			const k = queue.pop()!;
			const x = k % cols;
			const y = Math.floor(k / cols);
			if (x < l) l = x;
			if (x + 1 > r) r = x + 1;
			if (y < t) t = y;
			if (y + 1 > b) b = y + 1;
			for (let dx = -1; dx <= 1; dx++) {
				for (let dy = -1; dy <= 1; dy++) {
					const nx = x + dx;
					const ny = y + dy;
					if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
					const j = ny * cols + nx;
					if (copy[j]! >= 4) {
						copy[j] = 0;
						queue.push(j);
					}
				}
			}
		}
		const x = (l * TILE) / w;
		const y = (t * TILE) / h;
		regions.push({
			x,
			y,
			width: Math.min(1, (r * TILE) / w) - x,
			height: Math.min(1, (b * TILE) / h) - y
		});
	}
	return regions;
}

function regionGap(a: DemoRegion, b: DemoRegion): number {
	return Math.hypot(
		Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width),
		Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height)
	);
}

function pointRegionGap(p: DemoPoint, r: DemoRegion): number {
	return Math.hypot(
		Math.max(0, r.x - p.x, p.x - (r.x + r.width)),
		Math.max(0, r.y - p.y, p.y - (r.y + r.height))
	);
}

function combineRegions(a: DemoRegion, b: DemoRegion): DemoRegion {
	const x = Math.min(a.x, b.x);
	const y = Math.min(a.y, b.y);
	return {
		x,
		y,
		width: Math.max(a.x + a.width, b.x + b.width) - x,
		height: Math.max(a.y + a.height, b.y + b.height) - y
	};
}

function pointToRegion(p: DemoPoint, radius = 0.04): DemoRegion {
	const x = clampUnit(p.x - radius);
	const y = clampUnit(p.y - radius);
	return {
		x,
		y,
		width: Math.min(1, p.x + radius) - x,
		height: Math.min(1, p.y + radius) - y
	};
}

function isPointerSized(blob: BlobBox): boolean {
	const { width, height } = blob.region;
	return (
		width >= POINTER_MIN_W &&
		height >= POINTER_MIN_H &&
		width <= POINTER_MAX_W &&
		height <= POINTER_MAX_H &&
		width * height <= POINTER_MAX_AREA
	);
}

function isCornerRegion(r: DemoRegion): boolean {
	return (r.x < 0.08 || r.x + r.width > 0.92) && (r.y < 0.08 || r.y + r.height > 0.92);
}

function dist(a: DemoPoint, b: DemoPoint): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

export function screenActivityDetector(fps = 10) {
	const frameStep = 1 / fps;
	let prev1: ActivityFrame | undefined;
	let prev2: ActivityFrame | undefined;
	let index = 0;
	let start = 0;
	let end = 0;
	let settleUntil = -1;

	const activity: FrameActivitySample[] = [];
	const pointerSamples: PointerSample[] = [];
	const bursts: ActiveBurst[] = [];
	const clicks: DetectedScreenEvent[] = [];
	const typingRuns: TypingRun[] = [];

	// Pointer tracker state.
	let lastPointer: { time: number; x: number; y: number } | null = null;
	let travelSinceClick = 0;
	let moveStreak = 0;
	let pendingDwell: PendingDwell | null = null;
	let lastClickTime = -Infinity;
	let lastClickPos: DemoPoint | null = null;

	function recordClick(
		time: number,
		target: DemoPoint,
		region: DemoRegion,
		confidence: 'high' | 'medium'
	) {
		// Suppress duplicate detections of the same click within 0.45 s at the same spot.
		if (time - lastClickTime < 0.45 && lastClickPos && dist(target, lastClickPos) < 0.09) {
			const latest = clicks[clicks.length - 1];
			if (latest) {
				latest.region = combineRegions(latest.region, region);
				latest.end = Math.max(latest.end, time + 0.8);
			}
			return;
		}
		lastClickTime = time;
		lastClickPos = target;
		clicks.push({
			id: `click-${clicks.length}`,
			kind: 'click',
			time,
			start: Math.max(start, time - 0.3),
			end: time + 1.2,
			target,
			region,
			confidence,
			still: false
		});
	}

	function push(frame: ActivityFrame) {
		const time = frame.time ?? index * frameStep;
		index++;
		end = time + frameStep;
		const a = prev1;
		const prior2 = prev2;
		prev2 = prev1;
		prev1 = frame;
		if (!a) {
			start = time;
			activity.push({ time, changedFraction: 0, active: false });
			return;
		}

		const { width: w, height: h } = frame;
		const { diffs, threshold, rgba } = computeDiff(a, frame);
		const cols = Math.ceil(w / TILE);
		const rows = Math.ceil(h / TILE);
		const tiles = new Uint8Array(cols * rows);
		let changed = 0;
		let activeTiles = 0;
		for (let i = 0; i < diffs.length; i++) {
			if (diffs[i]! <= threshold) continue;
			changed++;
			const tileIdx = Math.floor(i / (w * TILE)) * cols + Math.floor((i % w) / TILE);
			if (++tiles[tileIdx]! === 4) activeTiles++;
		}

		const changedFraction = changed / (w * h);
		const isFrameActive = changed >= Math.max(4, Math.floor(w * h * 0.00008));
		activity.push({ time, changedFraction, active: isFrameActive });

		const scrollingFrame =
			changed > w * h * 0.03 && activeTiles >= 4 && isScrolling(a, frame, tiles, cols);
		const largeTransition = changed > w * h * 0.35 || activeTiles > tiles.length * 0.6;

		if (scrollingFrame) {
			settleUntil = time + 0.33;
			pendingDwell = null;
			return;
		}

		if (largeTransition) {
			// A full-screen navigation right after a pointer pause confirms a navigation click.
			if (
				pendingDwell &&
				!pendingDwell.confirmed &&
				time - pendingDwell.lastSeen <= 0.65 &&
				pendingDwell.travelBefore >= 0.03
			) {
				pendingDwell.confirmed = true;
				recordClick(
					pendingDwell.time,
					{ x: pendingDwell.x, y: pendingDwell.y },
					pointToRegion({ x: pendingDwell.x, y: pendingDwell.y }, 0.08),
					'high'
				);
				travelSinceClick = 0;
			}
			settleUntil = time + 0.33;
			pendingDwell = null;
			return;
		}

		if (time < settleUntil) return;

		// 1. Track moving pointer from fine-grid compact blobs.
		const fineBlobs = changed > 0 ? extractFineBlobs(diffs, threshold, frame, prior2, rgba) : [];
		const pointerCandidates = fineBlobs.filter(isPointerSized);

		let trackedPointerThisFrame = false;
		let pointerBlob: BlobBox | undefined;

		if (pointerCandidates.length > 0 && pointerCandidates.length <= 6) {
			// A moving pointer leaves vanished pixels behind it (either a separate low-revertRatio
			// ghost blob, or an overlapped blob whose revertRatio < 0.90). Purely additive blobs
			// (typed characters) have revertRatio ~ 1.0 with no vanishing ghost.
			const vanishingGhosts = pointerCandidates.filter((b) => b.revertRatio < 0.55);
			const fresh = pointerCandidates.filter((b) => b.revertRatio >= 0.45);
			const pool = fresh.length > 0 ? fresh : pointerCandidates;

			if (lastPointer && time - lastPointer.time <= 0.8) {
				const hasPointerGhost =
					vanishingGhosts.some((g) => dist(g.center, lastPointer!) <= 0.08) ||
					pool.some((b) => dist(b.center, lastPointer!) <= 0.045 && b.revertRatio < 0.9);
				if (hasPointerGhost) {
					let best: BlobBox | undefined;
					let bestScore = Infinity;
					for (const candidate of pool) {
						const d = dist(candidate.center, lastPointer);
						if (d > 0.45) continue;
						const score = d < 0.005 && pool.length > 1 ? d + 0.2 : d;
						if (score < bestScore) {
							bestScore = score;
							best = candidate;
						}
					}
					pointerBlob = best;
				}
			} else {
				if (vanishingGhosts.length > 0 && fresh.length > 0) {
					// Pair a vanishing ghost with its nearest fresh blob so a corner webcam bubble
					// changing every frame never blocks pointer tracking from starting.
					let bestPairDist = 0.25;
					let bestFresh: BlobBox | undefined;
					for (const ghost of vanishingGhosts) {
						if (isCornerRegion(ghost.region)) continue;
						for (const candidate of fresh) {
							if (isCornerRegion(candidate.region) && dist(candidate.center, ghost.center) > 0.12)
								continue;
							const d = dist(candidate.center, ghost.center);
							if (d > 0.005 && d < bestPairDist) {
								bestPairDist = d;
								bestFresh = candidate;
							}
						}
					}
					pointerBlob = bestFresh;
				}
				if (!pointerBlob && !prior2 && pool.length === 1 && !isCornerRegion(pool[0]!.region)) {
					pointerBlob = pool[0];
				}
				if (!pointerBlob) {
					const overlapped = pool.find((b) => !isCornerRegion(b.region) && b.revertRatio < 0.9);
					if (overlapped) pointerBlob = overlapped;
				}
			}
		}

		// Detect pointer motion vs pause/click flash.
		if (pointerBlob) {
			const pos = pointerBlob.center;
			const stepDist = lastPointer ? dist(pos, lastPointer) : 0;
			const isOscillatingInPlace =
				stepDist < 0.012 && pointerBlob.revertRatio < 0.45 && pointerBlob.region.width <= 0.018;

			if (!isOscillatingInPlace) {
				if (lastPointer && stepDist >= 0.01 && stepDist <= 0.45) {
					travelSinceClick += stepDist;
					moveStreak++;
					trackedPointerThisFrame = true;
					lastPointer = { time, x: pos.x, y: pos.y };
					if (moveStreak >= 2 || travelSinceClick >= 0.03) {
						pointerSamples.push({ time, x: pos.x, y: pos.y });
					}
					// Moving away closes any prior dwell.
					if (pendingDwell && dist(pos, pendingDwell) > 0.035) {
						pendingDwell = null;
					}
				} else if (!lastPointer) {
					lastPointer = { time, x: pos.x, y: pos.y };
					moveStreak = 1;
				} else if (stepDist < 0.01) {
					// Small change right at the stationary pointer: could be a click flash / ring / hover!
					const nearDwell =
						pendingDwell && dist(pos, pendingDwell) <= 0.045
							? pendingDwell
							: travelSinceClick >= 0.025
								? {
										time,
										lastSeen: time,
										x: lastPointer.x,
										y: lastPointer.y,
										travelBefore: travelSinceClick,
										confirmed: false
									}
								: null;
					if (nearDwell && !nearDwell.confirmed && pointerBlob.revertRatio >= 0.35) {
						// A visible click flash/highlight centered on the paused pointer.
						nearDwell.confirmed = true;
						pendingDwell = nearDwell;
						recordClick(
							time,
							{ x: nearDwell.x, y: nearDwell.y },
							combineRegions(pointToRegion(nearDwell, 0.045), pointerBlob.region),
							'high'
						);
						travelSinceClick = 0;
						pointerSamples.push({ time, x: nearDwell.x, y: nearDwell.y });
					}
				}
			}
		} else if (lastPointer && travelSinceClick >= 0.03 && time - lastPointer.time >= frameStep) {
			// Pointer stopped moving after traveling -> open or refresh dwell.
			if (!pendingDwell || dist(lastPointer, pendingDwell) > 0.035) {
				pendingDwell = {
					time: lastPointer.time,
					lastSeen: time,
					x: lastPointer.x,
					y: lastPointer.y,
					travelBefore: travelSinceClick,
					confirmed: false
				};
			} else {
				pendingDwell.lastSeen = time;
			}
		}

		// 2. Check non-pointer visual changes (click rings, UI reactions, menus, typing).
		const nonPointerBlobs = fineBlobs.filter((blob) => {
			if (blob === pointerBlob && trackedPointerThisFrame) return false;
			// Ignore the vanishing ghost blob of the moving pointer.
			if (trackedPointerThisFrame && isPointerSized(blob) && blob.revertRatio < 0.45) return false;
			return true;
		});

		// Confirm a pending pointer dwell when a local click ring or UI change appears nearby.
		if (pendingDwell && !pendingDwell.confirmed && time - pendingDwell.time <= 0.65) {
			const matching = nonPointerBlobs.find(
				(blob) =>
					pointRegionGap(pendingDwell!, blob.region) <= 0.14 &&
					blob.region.width * blob.region.height <= 0.45 &&
					blob.revertRatio >= 0.3
			);
			if (matching) {
				pendingDwell.confirmed = true;
				const combined = combineRegions(pointToRegion(pendingDwell, 0.04), matching.region);
				// Keep the click target on the pointer when the opened region is nearby, or centered cleanly.
				const nearPointer = matching.region.width < 0.16 && matching.region.height < 0.16;
				const target = nearPointer
					? { x: pendingDwell.x, y: pendingDwell.y }
					: {
							x: clampUnit(combined.x + combined.width / 2),
							y: clampUnit(combined.y + combined.height / 2)
						};
				recordClick(pendingDwell.time, target, combined, 'high');
				travelSinceClick = 0;
			}
		}

		// 2b. Track typing from fine-grid small additive blobs (characters appearing along a line).
		if (!trackedPointerThisFrame) {
			for (const blob of nonPointerBlobs) {
				const area = blob.region.width * blob.region.height;
				if (
					blob.revertRatio < 0.85 ||
					area > 0.012 ||
					blob.region.width > 0.12 ||
					blob.region.height > 0.1 ||
					isCornerRegion(blob.region)
				) {
					continue;
				}
				const bx = blob.center.x;
				const by = blob.center.y;
				const match = typingRuns.findLast((run) => {
					if (time - run.last > 0.75) return false;
					const dy = Math.abs(by - run.lastY);
					const dx = bx - run.lastX;
					// Same line progressing rightward (or slight backspace), or wrapping to next line below.
					const sameLine = dy <= 0.045 && dx >= -0.04 && dx <= 0.1;
					const nextLine = by > run.lastY && by - run.lastY <= 0.08 && bx <= run.lastX;
					return sameLine || nextLine;
				});
				if (match) {
					if (bx > match.lastX + 0.004) match.rightwardSteps++;
					match.last = time;
					match.lastX = bx;
					match.lastY = by;
					match.steps++;
					match.region = combineRegions(match.region, blob.region);
				} else {
					typingRuns.push({
						first: time,
						last: time,
						region: { ...blob.region },
						lastX: bx,
						lastY: by,
						steps: 1,
						rightwardSteps: 0
					});
				}
			}
		}

		// 3. Tile-level bursts for pause-then-change detection.
		const tileRegions = extractTileRegions(tiles, cols, rows, w, h);
		for (const burst of bursts) {
			if (
				time > burst.last &&
				time - burst.last < 0.55 &&
				!tileRegions.some((r) => regionGap(r, burst.region) < 0.06)
			) {
				burst.stable = true;
			}
		}

		for (const region of tileRegions) {
			// Skip the moving pointer's own tiny trail from tile bursts.
			if (
				trackedPointerThisFrame &&
				pointerBlob &&
				region.width <= POINTER_MAX_W * 1.4 &&
				region.height <= POINTER_MAX_H * 1.4 &&
				pointRegionGap(pointerBlob.center, region) <= 0.04
			) {
				continue;
			}
			const area = region.width * region.height;
			if (area < 0.0005 || region.width > 0.85 || region.height > 0.9) continue;

			// Estimate whether this tile region reverted to frame t-2 (oscillating caret/spinner).
			const overlappingBlobs = nonPointerBlobs.filter((b) => regionGap(b.region, region) < 0.02);
			const meanRevert =
				overlappingBlobs.length > 0
					? overlappingBlobs.reduce((sum, b) => sum + b.revertRatio, 0) / overlappingBlobs.length
					: 1;
			const oscillating = meanRevert < 0.45;
			const centroidX = region.x + region.width / 2;
			const isSmallStep = area <= 0.025 && !oscillating;

			// Keep small typing steps separate from a larger initial input-box highlight burst.
			const prior = bursts.findLast(
				(b) =>
					time - b.last <= 0.7 &&
					regionGap(region, b.region) < 0.075 &&
					(!isSmallStep || b.maxStepArea <= 0.025)
			);
			if (prior) {
				const prevWidth = prior.region.width;
				const prevHeight = prior.region.height;
				const nextRegion = combineRegions(prior.region, region);
				const grew = nextRegion.width > prevWidth + 0.004 || nextRegion.height > prevHeight + 0.004;
				prior.last = time;
				prior.count++;
				prior.region = nextRegion;
				prior.maxStepArea = Math.max(prior.maxStepArea, area);
				if (oscillating) prior.oscillatingCount++;
				if (grew && !oscillating) prior.growthCount++;
				if (isSmallStep) {
					prior.smallStepCount++;
					prior.minCentroidX = Math.min(prior.minCentroidX, centroidX);
					prior.maxCentroidX = Math.max(prior.maxCentroidX, centroidX);
				}
			} else {
				bursts.push({
					first: time,
					last: time,
					region,
					count: 1,
					stable: false,
					oscillatingCount: oscillating ? 1 : 0,
					growthCount: 0,
					minCentroidX: centroidX,
					maxCentroidX: centroidX,
					smallStepCount: isSmallStep ? 1 : 0,
					initialWidth: region.width,
					initialHeight: region.height,
					maxStepArea: area
				});
			}
		}
	}

	function finish(limit = end): ScreenAnalysisResult {
		const events: DetectedScreenEvent[] = [...clicks];

		// Emit confirmed typing runs (characters growing along a line without pointer motion).
		const confirmedTyping: DetectedScreenEvent[] = [];
		for (const run of typingRuns) {
			if (
				run.steps < 4 ||
				run.rightwardSteps < 3 ||
				run.last - run.first < 0.4 ||
				run.region.width > 0.65 ||
				run.region.height > 0.28
			) {
				continue;
			}
			const from = Math.max(start, run.first - 0.25);
			const to = Math.min(limit, run.last + 0.65);
			if (to - from < 0.8) continue;
			const ev: DetectedScreenEvent = {
				id: `typing-${confirmedTyping.length}`,
				kind: 'typing',
				time: run.first,
				start: from,
				end: to,
				target: {
					x: clampUnit(run.region.x + run.region.width / 2),
					y: clampUnit(run.region.y + run.region.height / 2)
				},
				region: run.region,
				confidence: 'high',
				still: true
			};
			confirmedTyping.push(ev);
			events.push(ev);
		}

		for (const burst of bursts) {
			const { region: r, first, last, count, stable } = burst;
			const area = r.width * r.height;
			const corner = isCornerRegion(r);

			// Check for a persistent UI change after a pause (menus, dialogs, toggles).
			if (
				!stable ||
				burst.oscillatingCount > count * 0.4 ||
				count >= (corner ? 3 : 5) ||
				last - first > 2.8 ||
				(count > 1 && last - first < 0.2) ||
				area < 0.001 ||
				area > 0.42
			) {
				continue;
			}
			// Reject repeating events in the same spot (animations/blinkers).
			if (
				bursts.some(
					(b) => b !== burst && Math.abs(b.first - first) < 2 && regionGap(r, b.region) === 0
				)
			) {
				continue;
			}
			// Reject small changes caused by the pointer starting to move from its resting spot.
			if (
				r.width <= POINTER_MAX_W * 1.6 &&
				r.height <= POINTER_MAX_H * 1.6 &&
				pointerSamples.some((p) => Math.abs(p.time - first) <= 0.35 && pointRegionGap(p, r) <= 0.08)
			) {
				continue;
			}
			// Skip if already explained by a pointer-confirmed click (same moment or nearby reaction).
			const coveredByClick = clicks.some(
				(c) =>
					Math.abs(c.time - first) <= 0.45 ||
					(Math.abs(c.time - first) <= 0.8 && regionGap(c.region, r) < 0.14)
			);
			if (coveredByClick) continue;
			// Skip if inside a confirmed typing stretch.
			const coveredByTyping = confirmedTyping.some(
				(t) => first >= t.start - 0.3 && first <= t.end + 0.3 && regionGap(t.region, r) < 0.12
			);
			if (coveredByTyping) continue;

			const from = Math.max(start, Math.min(first - 0.25, limit - 1.2));
			const to = Math.min(limit, from + 4, Math.max(from + 1.2, last + 0.6));
			if (to - from < 1.199) continue;

			events.push({
				id: `change-${events.length}`,
				kind: 'change',
				time: first,
				start: from,
				end: to,
				target: {
					x: clampUnit(r.x + r.width / 2),
					y: clampUnit(r.y + r.height / 2)
				},
				region: r,
				confidence: count === 1 && area > 0.01 ? 'high' : 'medium',
				still: false
			});
		}

		// Sort chronologically and clamp ends to limit.
		events.sort((a, b) => a.time - b.time || a.start - b.start);
		const finalized: DetectedScreenEvent[] = events.map((event, idx) => ({
			...event,
			id: String(idx),
			start: Math.max(start, Math.min(limit, event.start)),
			end: Math.max(start, Math.min(limit, event.end))
		}));

		// Also build legacy Suggestion[] for the existing Review activity sheet.
		const suggestions: Suggestion[] = [];
		for (const event of finalized) {
			const from = Math.max(start, Math.min(event.start, limit - 1.2));
			const to = Math.min(limit, Math.max(from + 1.2, event.end));
			if (to - from < 1.199) continue;
			if (suggestions.length && from < suggestions[suggestions.length - 1]!.end) continue;
			suggestions.push({
				id: String(suggestions.length),
				start: from,
				end: to,
				region: event.region,
				confidence: event.confidence,
				reason: event.kind === 'typing' ? 'cluster' : 'persistent'
			});
		}

		return {
			events: finalized,
			pointerSamples,
			activity,
			suggestions
		};
	}

	return { push, finish };
}

export function analyzeScreenFrames(
	frames: Iterable<ActivityFrame>,
	fps = 10
): ScreenAnalysisResult {
	const detector = screenActivityDetector(fps);
	for (const frame of frames) detector.push(frame);
	return detector.finish();
}
