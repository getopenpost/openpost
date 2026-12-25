/**
 * Macroblock damage mask helpers: mark changed pixel rectangles and partition a dirty macroblock
 * grid into a small set of disjoint, macroblock-aligned pixel regions for incremental compositing.
 */
import type { PixelRect } from './planar-picture';

/** Whole even-aligned region of the output picture. */
export interface DamageRegion {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

interface MbBox {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** Mark every macroblock overlapping `[left, right) x [top, bottom)` dirty. */
export function markRegionDirty(
	dirty: Uint8Array,
	mbWidth: number,
	mbHeight: number,
	left: number,
	top: number,
	right: number,
	bottom: number
): void {
	if (right <= left || bottom <= top) return;
	const x0 = Math.max(0, Math.floor(left / 16));
	const y0 = Math.max(0, Math.floor(top / 16));
	const x1 = Math.min(mbWidth, Math.ceil(right / 16));
	const y1 = Math.min(mbHeight, Math.ceil(bottom / 16));
	for (let y = y0; y < y1; y++) {
		const row = y * mbWidth;
		for (let x = x0; x < x1; x++) dirty[row + x] = 1;
	}
}

/** Mark every macroblock overlapping a `PixelRect` dirty. */
export function markPixelRectDirty(
	dirty: Uint8Array,
	mbWidth: number,
	mbHeight: number,
	rect: PixelRect
): void {
	if (rect.width <= 0 || rect.height <= 0) return;
	markRegionDirty(
		dirty,
		mbWidth,
		mbHeight,
		rect.x,
		rect.y,
		rect.x + rect.width,
		rect.y + rect.height
	);
}

/** Convert a dirty mask (1 = changed) into `FrameHints.unchanged` (1 = unchanged) and return count. */
export function dirtyToUnchanged(dirty: Uint8Array, unchanged: Uint8Array): number {
	let count = 0;
	for (let i = 0; i < dirty.length; i++) {
		const d = dirty[i]!;
		unchanged[i] = d === 0 ? 1 : 0;
		count += d;
	}
	return count;
}

/** Count dirty macroblocks in `dirty`. */
export function countDirtyMbs(dirty: Uint8Array): number {
	let count = 0;
	for (let i = 0; i < dirty.length; i++) count += dirty[i]!;
	return count;
}

function boxesOverlapOrTouch(a: MbBox, b: MbBox, gap: number): boolean {
	return a.x0 - gap <= b.x1 && b.x0 - gap <= a.x1 && a.y0 - gap <= b.y1 && b.y0 - gap <= a.y1;
}

function unionBox(a: MbBox, b: MbBox): MbBox {
	return {
		x0: Math.min(a.x0, b.x0),
		y0: Math.min(a.y0, b.y0),
		x1: Math.max(a.x1, b.x1),
		y1: Math.max(a.y1, b.y1)
	};
}

function boxArea(b: MbBox): number {
	return (b.x1 - b.x0) * (b.y1 - b.y0);
}

/** Merge any boxes that overlap (or are within `gap` MBs) until all remaining boxes are disjoint. */
function mergeOverlapping(boxes: MbBox[], gap: number): void {
	let merged = true;
	while (merged) {
		merged = false;
		outer: for (let i = 0; i < boxes.length; i++) {
			for (let j = i + 1; j < boxes.length; j++) {
				if (boxesOverlapOrTouch(boxes[i]!, boxes[j]!, gap)) {
					boxes[i] = unionBox(boxes[i]!, boxes[j]!);
					boxes.splice(j, 1);
					merged = true;
					break outer;
				}
			}
		}
	}
}

/**
 * Partition all dirty macroblocks into at most `maxRects` strictly disjoint, macroblock-aligned
 * pixel regions. Returns an empty array when nothing is dirty.
 */
export function dirtyRegions(
	dirty: Uint8Array,
	mbWidth: number,
	mbHeight: number,
	width: number,
	height: number,
	maxRects = 8
): DamageRegion[] {
	// Collect horizontal runs per row (bridging 1-MB gaps) and merge vertically overlapping runs.
	const boxes: MbBox[] = [];
	const prevRow: MbBox[] = [];
	const curRow: MbBox[] = [];

	for (let y = 0; y < mbHeight; y++) {
		curRow.length = 0;
		const row = y * mbWidth;
		let x = 0;
		while (x < mbWidth) {
			while (x < mbWidth && dirty[row + x] === 0) x++;
			if (x >= mbWidth) break;
			const start = x;
			while (x < mbWidth) {
				if (dirty[row + x] !== 0) {
					x++;
				} else if (x + 1 < mbWidth && dirty[row + x + 1] !== 0) {
					x += 2;
				} else {
					break;
				}
			}
			const run: MbBox = { x0: start, y0: y, x1: x, y1: y + 1 };
			let mergedInto: MbBox | null = null;
			for (let p = 0; p < prevRow.length; p++) {
				const prev = prevRow[p]!;
				if (prev.x0 - 1 <= run.x1 && run.x0 - 1 <= prev.x1) {
					if (!mergedInto) {
						prev.x0 = Math.min(prev.x0, run.x0);
						prev.x1 = Math.max(prev.x1, run.x1);
						prev.y1 = y + 1;
						mergedInto = prev;
					} else if (prev !== mergedInto) {
						mergedInto.x0 = Math.min(mergedInto.x0, prev.x0);
						mergedInto.y0 = Math.min(mergedInto.y0, prev.y0);
						mergedInto.x1 = Math.max(mergedInto.x1, prev.x1);
						mergedInto.y1 = Math.max(mergedInto.y1, prev.y1);
						const idx = boxes.indexOf(prev);
						if (idx >= 0) boxes.splice(idx, 1);
						for (let k = p; k < prevRow.length; k++) {
							if (prevRow[k] === prev) prevRow[k] = mergedInto;
						}
						const curIdx = curRow.indexOf(prev);
						if (curIdx >= 0) curRow.splice(curIdx, 1);
					}
				}
			}
			if (!mergedInto) {
				boxes.push(run);
				mergedInto = run;
			}
			if (!curRow.includes(mergedInto)) curRow.push(mergedInto);
		}
		prevRow.length = 0;
		for (const box of curRow) prevRow.push(box);
	}

	if (boxes.length === 0) return [];

	// Ensure strict disjointness (gap = 0 merges touching or overlapping boxes).
	mergeOverlapping(boxes, 0);

	// Cap rectangle count by merging the pair that wastes the least extra area.
	while (boxes.length > maxRects) {
		let bestI = 0;
		let bestJ = 1;
		let bestWaste = Infinity;
		for (let i = 0; i < boxes.length; i++) {
			for (let j = i + 1; j < boxes.length; j++) {
				const u = unionBox(boxes[i]!, boxes[j]!);
				const waste = boxArea(u) - boxArea(boxes[i]!) - boxArea(boxes[j]!);
				if (waste < bestWaste) {
					bestWaste = waste;
					bestI = i;
					bestJ = j;
				}
			}
		}
		boxes[bestI] = unionBox(boxes[bestI]!, boxes[bestJ]!);
		boxes.splice(bestJ, 1);
		mergeOverlapping(boxes, 0);
	}

	return boxes.map(({ x0, y0, x1, y1 }) => ({
		left: x0 * 16,
		top: y0 * 16,
		right: Math.min(width, x1 * 16),
		bottom: Math.min(height, y1 * 16)
	}));
}
