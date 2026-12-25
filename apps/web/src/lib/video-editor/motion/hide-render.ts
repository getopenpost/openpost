/**
 * Shared Hide-area evaluation and pixel redaction for Canvas2D (Preview,
 * Canvas Export, Recorder) and in-memory I420 planes (PlanarCompositor).
 *
 * Fail-safe privacy invariant: every frame within an enabled area's inclusive
 * [start, end] range resolves to a non-empty box and is redacted cleanly.
 */
import type {
	HideArea,
	HideAreaSample,
	LostTimeRange,
	NormalizedBox,
	ResolvedHideArea
} from './types';
import { SAME_TIME } from '../media/render-plan';
import { planesOf, type Planes } from '../media/planar-frame-reader';
import type { PlanarKernel } from '../media/planar-kernel/kernel';
import type { KernelMemory } from '../media/planar-kernel/kernel-memory';

export interface PlanarHideAcceleration {
	kernel: PlanarKernel;
	memory: KernelMemory;
}

type RenderContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const DEFAULT_HIDE_STRENGTH = 0.65;
const DEFAULT_HIDE_COLOR = '#000000';

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function clampBox(box: NormalizedBox): NormalizedBox {
	const width = clamp(box.width, 0.005, 1);
	const height = clamp(box.height, 0.005, 1);
	const x = clamp(box.x, 0, 1 - width);
	const y = clamp(box.y, 0, 1 - height);
	return { x, y, width, height };
}

interface EvaluatedHideBox {
	box: NormalizedBox;
	lost: boolean;
}

function expandBox(box: NormalizedBox, grow: number): NormalizedBox {
	const cx = box.x + box.width * 0.5;
	const cy = box.y + box.height * 0.5;
	const nextW = Math.min(1, box.width * (1 + grow));
	const nextH = Math.min(1, box.height * (1 + grow));
	return clampBox({
		x: cx - nextW * 0.5,
		y: cy - nextH * 0.5,
		width: nextW,
		height: nextH
	});
}

/** Interpolate a following HideArea's box at `sourceSeconds`, never returning null. */
function boxOnPath(
	path: readonly HideAreaSample[] | undefined,
	fallback: NormalizedBox,
	sourceSeconds: number
): EvaluatedHideBox {
	if (!path || path.length === 0) {
		return { box: expandBox(clampBox(fallback), 0.24), lost: true };
	}
	const tolerance = Math.max(SAME_TIME, 1e-4);
	const first = path[0]!;
	if (sourceSeconds < first.time - tolerance) {
		const gap = first.time - sourceSeconds;
		const grow = first.lost ? 0.08 : Math.min(0.36, 0.16 + gap * 0.3);
		return { box: expandBox(clampBox(first), grow), lost: true };
	}
	if (sourceSeconds <= first.time) {
		return { box: clampBox(first), lost: Boolean(first.lost) };
	}
	const last = path.at(-1)!;
	if (sourceSeconds > last.time + tolerance) {
		const gap = sourceSeconds - last.time;
		const grow = last.lost ? 0.08 : Math.min(0.36, 0.16 + gap * 0.3);
		return { box: expandBox(clampBox(last), grow), lost: true };
	}
	if (sourceSeconds >= last.time) {
		return { box: clampBox(last), lost: Boolean(last.lost) };
	}
	let low = 0;
	let high = path.length - 1;
	while (low + 1 < high) {
		const mid = (low + high) >> 1;
		if (path[mid]!.time <= sourceSeconds) low = mid;
		else high = mid;
	}
	const a = path[low]!;
	const b = path[high]!;
	const knotEps = Math.max(tolerance, 2e-4);
	if (Math.abs(sourceSeconds - a.time) <= knotEps) {
		return { box: clampBox(a), lost: Boolean(a.lost) };
	}
	if (Math.abs(sourceSeconds - b.time) <= knotEps) {
		return { box: clampBox(b), lost: Boolean(b.lost) };
	}
	const span = b.time - a.time;
	const t = span > 1e-6 ? clamp((sourceSeconds - a.time) / span, 0, 1) : 0;
	// If either neighbouring sample was lost, take the outer union box so nothing peeks out.
	if (a.lost || b.lost) {
		const left = Math.min(a.x, b.x);
		const top = Math.min(a.y, b.y);
		const right = Math.max(a.x + a.width, b.x + b.width);
		const bottom = Math.max(a.y + a.height, b.y + b.height);
		return {
			box: clampBox({ x: left, y: top, width: right - left, height: bottom - top }),
			lost: true
		};
	}
	return {
		box: clampBox({
			x: a.x + (b.x - a.x) * t,
			y: a.y + (b.y - a.y) * t,
			width: a.width + (b.width - a.width) * t,
			height: a.height + (b.height - a.height) * t
		}),
		lost: false
	};
}

/**
 * Resolve every active HideArea at `sourceSeconds` (inclusive bounds with tolerance).
 * Missing `start` or `end` means the area stays active as long as the clip is.
 * Never omits an area inside its active range.
 */
export function resolveHideAreasAtTime(
	areas: readonly HideArea[] | undefined,
	sourceSeconds: number
): ResolvedHideArea[] {
	if (!areas || areas.length === 0) return [];
	const tolerance = Math.max(SAME_TIME, 1e-4);
	const resolved: ResolvedHideArea[] = [];
	for (const area of areas) {
		if (area.enabled === false) continue;
		const hasBoth = area.start !== undefined && area.end !== undefined;
		const start = hasBoth ? Math.min(area.start!, area.end!) : (area.start ?? -Infinity);
		const end = hasBoth ? Math.max(area.start!, area.end!) : (area.end ?? Infinity);
		if (sourceSeconds < start - tolerance || sourceSeconds > end + tolerance) continue;
		const { box, lost } = area.follow
			? boxOnPath(area.path, area.box, sourceSeconds)
			: { box: clampBox(area.box), lost: false };
		resolved.push({
			id: area.id,
			mode: area.mode,
			shape: area.shape ?? 'rectangle',
			strength: clamp(area.strength ?? DEFAULT_HIDE_STRENGTH, 0.2, 1),
			color: area.color || DEFAULT_HIDE_COLOR,
			box,
			lost
		});
	}
	return resolved;
}

/**
 * Return every lost or untracked range for `area` within a clip's current span,
 * including overhangs when a clip with a followed area is extended past its tracked path.
 */
export function effectiveHideLostRanges(
	area: HideArea,
	spanStart: number,
	spanEnd: number
): LostTimeRange[] {
	if (area.enabled === false) return [];
	const hasBoth = area.start !== undefined && area.end !== undefined;
	const rawStart = hasBoth ? Math.min(area.start!, area.end!) : (area.start ?? spanStart);
	const rawEnd = hasBoth ? Math.max(area.start!, area.end!) : (area.end ?? spanEnd);
	const lo = Math.max(spanStart, rawStart);
	const hi = Math.min(spanEnd, rawEnd);
	if (hi <= lo + 1e-4) return [];

	const ranges: LostTimeRange[] = [];
	for (const range of area.lostRanges ?? []) {
		const start = Math.max(lo, range.start);
		const end = Math.min(hi, range.end);
		if (end >= start - 1e-4) ranges.push({ start, end: Math.max(start, end) });
	}
	if (area.follow) {
		const path = area.path;
		if (!path || path.length === 0) {
			return [{ start: lo, end: hi }];
		}
		const firstTime = path[0]!.time;
		const lastTime = path.at(-1)!.time;
		if (firstTime > lo + 0.05) {
			ranges.push({ start: lo, end: Math.min(hi, firstTime) });
		}
		if (lastTime < hi - 0.05) {
			ranges.push({ start: Math.max(lo, lastTime), end: hi });
		}
	}
	if (ranges.length <= 1) return ranges;
	ranges.sort((a, b) => a.start - b.start);
	const merged: LostTimeRange[] = [ranges[0]!];
	for (let i = 1; i < ranges.length; i++) {
		const next = ranges[i]!;
		const prev = merged.at(-1)!;
		if (next.start <= prev.end + 0.05) {
			prev.end = Math.max(prev.end, next.end);
		} else {
			merged.push({ ...next });
		}
	}
	return merged;
}

/** Compute pixel-aligned box bounds guaranteed to cover the full normalized area. */
function pixelBounds(box: NormalizedBox, width: number, height: number) {
	const x0 = Math.max(0, Math.floor(box.x * width));
	const y0 = Math.max(0, Math.floor(box.y * height));
	const x1 = Math.min(width, Math.ceil((box.x + box.width) * width));
	const y1 = Math.min(height, Math.ceil((box.y + box.height) * height));
	return { x0, y0, x1, y1, bw: Math.max(1, x1 - x0), bh: Math.max(1, y1 - y0) };
}

/**
 * Shared even pixelate block size so Canvas2D and PlanarCompositor match.
 * Scales with both frame size and the hidden area's short side (at most ~10
 * blocks across the area at default strength 0.65, 6 at full strength 1.0).
 */
export function hidePixelateBlockSize(
	width: number,
	height: number,
	strength: number,
	areaWidth = 0,
	areaHeight = 0
): number {
	const t = clamp((strength - 0.2) / 0.8, 0, 1);
	const blocksAcross = 15 - 9 * t;
	const frameBlock = Math.min(width, height) * (0.014 + strength * 0.042);
	const areaShort = Math.min(areaWidth, areaHeight);
	const areaBlock = areaShort > 0 ? areaShort / blocksAcross : 0;
	return Math.max(4, Math.ceil(Math.max(frameBlock, areaBlock) / 2) * 2);
}

/**
 * Shared blur half-width (in pixels) for 3-pass separable box blur.
 * Scales with both frame size and the hidden area's short side (at least ~1/8
 * of the area's short side at default strength 0.65).
 */
export function hideBlurRadius(
	width: number,
	height: number,
	strength: number,
	areaWidth = 0,
	areaHeight = 0
): number {
	const frameRadius = Math.min(width, height) * (0.01 + strength * 0.028);
	const areaShort = Math.min(areaWidth, areaHeight);
	const areaRadius = areaShort > 0 ? areaShort * (0.05 + 0.13 * strength) : 0;
	return Math.max(3, Math.round(Math.max(frameRadius, areaRadius)));
}

function insideShape(
	shape: ResolvedHideArea['shape'],
	px: number,
	py: number,
	x0: number,
	y0: number,
	bw: number,
	bh: number
): boolean {
	if (shape !== 'ellipse') return true;
	const rx = bw * 0.5;
	const ry = bh * 0.5;
	const dx = (px + 0.5 - (x0 + rx)) / Math.max(0.5, rx);
	const dy = (py + 0.5 - (y0 + ry)) / Math.max(0.5, ry);
	return dx * dx + dy * dy <= 1;
}

/** Fast 1D box blur pass over a single-channel Float32 buffer (clamped edges). */
function boxBlur1D(src: Float32Array, dst: Float32Array, length: number, radius: number): void {
	const r = Math.min(radius, Math.max(1, length - 1));
	const span = 2 * r + 1;
	const inv = 1 / span;
	let sum = src[0]! * (r + 1);
	for (let k = 1; k <= r; k++) sum += src[Math.min(length - 1, k)]!;
	for (let i = 0; i < length; i++) {
		dst[i] = sum * inv;
		const removeIdx = Math.max(0, i - r);
		const addIdx = Math.min(length - 1, i + r + 1);
		sum += src[addIdx]! - src[removeIdx]!;
	}
}

/** 3-pass separable box blur on a 2D Float32 region (converges closely to Gaussian). */
function separableBoxBlur2D(
	buf: Float32Array,
	width: number,
	height: number,
	radius: number
): void {
	if (radius <= 0 || width <= 1 || height <= 1) return;
	const maxLen = Math.max(width, height);
	const lineIn = new Float32Array(maxLen);
	const lineOut = new Float32Array(maxLen);
	const passes = 3;

	for (let pass = 0; pass < passes; pass++) {
		// Horizontal pass.
		for (let y = 0; y < height; y++) {
			const row = y * width;
			for (let x = 0; x < width; x++) lineIn[x] = buf[row + x]!;
			boxBlur1D(lineIn, lineOut, width, radius);
			for (let x = 0; x < width; x++) buf[row + x] = lineOut[x]!;
		}
		// Vertical pass.
		for (let x = 0; x < width; x++) {
			for (let y = 0; y < height; y++) lineIn[y] = buf[y * width + x]!;
			boxBlur1D(lineIn, lineOut, height, radius);
			for (let y = 0; y < height; y++) buf[y * width + x] = lineOut[y]!;
		}
	}
}

function parseHexRgb(hex: string): [number, number, number] {
	const match = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(hex.trim());
	if (!match) return [0, 0, 0];
	return [parseInt(match[1]!, 16), parseInt(match[2]!, 16), parseInt(match[3]!, 16)];
}

function rgbToLimitedBt709(r: number, g: number, b: number): [number, number, number] {
	return [
		Math.round((11966 * r + 40254 * g + 4064 * b) / 65536 + 16),
		Math.round((-6596 * r - 22188 * g + 28784 * b) / 65536 + 128),
		Math.round((28784 * r - 26145 * g - 2639 * b) / 65536 + 128)
	];
}

/**
 * Apply resolved HideAreas directly onto a Canvas2D context that already holds
 * the source picture (`width x height`).
 * Uses identical box-blur, block-mean pixelate, and solid cover math as
 * `applyHideAreasToPlanes` so Canvas Export, Preview, Recorder, and Memory
 * Compositor produce matching pixels.
 */
export function applyHideAreasToCanvas(
	ctx: RenderContext,
	width: number,
	height: number,
	areas: readonly ResolvedHideArea[]
): void {
	if (areas.length === 0 || width <= 0 || height <= 0) return;

	for (const area of areas) {
		const { x0, y0, bw, bh } = pixelBounds(area.box, width, height);
		if (bw <= 0 || bh <= 0) continue;

		if (area.mode === 'cover') {
			ctx.save();
			ctx.fillStyle = area.color;
			ctx.globalAlpha = 1;
			ctx.globalCompositeOperation = 'source-over';
			ctx.beginPath();
			if (area.shape === 'ellipse') {
				ctx.ellipse(x0 + bw * 0.5, y0 + bh * 0.5, bw * 0.5, bh * 0.5, 0, 0, Math.PI * 2);
			} else {
				ctx.rect(x0, y0, bw, bh);
			}
			ctx.fill();
			ctx.restore();
			continue;
		}

		const imageData = ctx.getImageData(x0, y0, bw, bh);
		const data = imageData.data;

		if (area.mode === 'pixelate') {
			const block = hidePixelateBlockSize(width, height, area.strength, bw, bh);
			for (let by = 0; by < bh; by += block) {
				const maxY = Math.min(bh, by + block);
				for (let bx = 0; bx < bw; bx += block) {
					const maxX = Math.min(bw, bx + block);
					let rSum = 0;
					let gSum = 0;
					let bSum = 0;
					let count = 0;
					for (let y = by; y < maxY; y++) {
						const row = y * bw;
						for (let x = bx; x < maxX; x++) {
							const at = (row + x) * 4;
							rSum += data[at]!;
							gSum += data[at + 1]!;
							bSum += data[at + 2]!;
							count++;
						}
					}
					const mr = Math.round(rSum / count);
					const mg = Math.round(gSum / count);
					const mb = Math.round(bSum / count);
					for (let y = by; y < maxY; y++) {
						const row = y * bw;
						for (let x = bx; x < maxX; x++) {
							if (!insideShape(area.shape, x0 + x, y0 + y, x0, y0, bw, bh)) continue;
							const at = (row + x) * 4;
							data[at] = mr;
							data[at + 1] = mg;
							data[at + 2] = mb;
						}
					}
				}
			}
			ctx.putImageData(imageData, x0, y0);
			continue;
		}

		// Blur mode: 3-pass separable box blur per RGB channel on the box region.
		const radius = hideBlurRadius(width, height, area.strength, bw, bh);
		const count = bw * bh;
		const rCh = new Float32Array(count);
		const gCh = new Float32Array(count);
		const bCh = new Float32Array(count);
		for (let i = 0, at = 0; i < count; i++, at += 4) {
			rCh[i] = data[at]!;
			gCh[i] = data[at + 1]!;
			bCh[i] = data[at + 2]!;
		}
		separableBoxBlur2D(rCh, bw, bh, radius);
		separableBoxBlur2D(gCh, bw, bh, radius);
		separableBoxBlur2D(bCh, bw, bh, radius);
		for (let y = 0; y < bh; y++) {
			const row = y * bw;
			for (let x = 0; x < bw; x++) {
				if (!insideShape(area.shape, x0 + x, y0 + y, x0, y0, bw, bh)) continue;
				const i = row + x;
				const at = i * 4;
				data[at] = Math.round(clamp(rCh[i]!, 0, 255));
				data[at + 1] = Math.round(clamp(gCh[i]!, 0, 255));
				data[at + 2] = Math.round(clamp(bCh[i]!, 0, 255));
			}
		}
		ctx.putImageData(imageData, x0, y0);
	}
}

/**
 * Apply resolved HideAreas directly onto I420 planes inside `PlanarCompositor`
 * memory. Matches `applyHideAreasToCanvas` for cover, pixelate, and blur.
 * When `accel` is provided, blur and mosaic run in the WASM SIMD planar kernel.
 */
export function applyHideAreasToPlanes(
	bytes: Uint8Array,
	planes: Planes,
	areas: readonly ResolvedHideArea[],
	accel?: PlanarHideAcceleration
): void {
	if (areas.length === 0) return;
	const { width, height } = planes;
	const allPlanes = planesOf(planes);

	for (const area of areas) {
		const { x0, y0, x1, y1, bw, bh } = pixelBounds(area.box, width, height);
		if (bw <= 0 || bh <= 0) continue;
		const isEllipse = area.shape === 'ellipse';

		if (area.mode === 'cover') {
			const [r, g, b] = parseHexRgb(area.color);
			const yuv = rgbToLimitedBt709(r, g, b);
			for (let p = 0; p < 3; p++) {
				const shrink = p === 0 ? 1 : 2;
				const [address, pW, pH] = allPlanes[p]!;
				const val = yuv[p]!;
				const px0 = Math.floor(x0 / shrink);
				const py0 = Math.floor(y0 / shrink);
				const px1 = Math.min(pW, Math.ceil(x1 / shrink));
				const py1 = Math.min(pH, Math.ceil(y1 / shrink));
				if (accel && !isEllipse) {
					accel.kernel.fillPlane(
						address + py0 * pW + px0,
						pW,
						Math.max(0, px1 - px0),
						Math.max(0, py1 - py0),
						val
					);
					continue;
				}
				const target = accel ? accel.memory.bytes : bytes;
				for (let y = py0; y < py1; y++) {
					const row = address + y * pW;
					for (let x = px0; x < px1; x++) {
						if (!insideShape(area.shape, x * shrink, y * shrink, x0, y0, bw, bh)) continue;
						target[row + x] = val;
					}
				}
			}
			continue;
		}

		if (area.mode === 'pixelate') {
			const block = hidePixelateBlockSize(width, height, area.strength, bw, bh);
			for (let p = 0; p < 3; p++) {
				const shrink = p === 0 ? 1 : 2;
				const [address, pW, pH] = allPlanes[p]!;
				const pBlock = Math.max(2, Math.round(block / shrink));
				const px0 = Math.floor(x0 / shrink);
				const py0 = Math.floor(y0 / shrink);
				const px1 = Math.min(pW, Math.ceil(x1 / shrink));
				const py1 = Math.min(pH, Math.ceil(y1 / shrink));
				const rw = px1 - px0;
				const rh = py1 - py0;
				if (rw <= 0 || rh <= 0) continue;
				if (accel) {
					accel.kernel.pixelateRegion(address, pW, px0, py0, rw, rh, pBlock, isEllipse ? 1 : 0);
					continue;
				}
				for (let by = py0; by < py1; by += pBlock) {
					const maxY = Math.min(py1, by + pBlock);
					for (let bx = px0; bx < px1; bx += pBlock) {
						const maxX = Math.min(px1, bx + pBlock);
						let sum = 0;
						let count = 0;
						for (let y = by; y < maxY; y++) {
							const row = address + y * pW;
							for (let x = bx; x < maxX; x++) {
								sum += bytes[row + x]!;
								count++;
							}
						}
						const mean = Math.round(sum / Math.max(1, count));
						for (let y = by; y < maxY; y++) {
							const row = address + y * pW;
							for (let x = bx; x < maxX; x++) {
								if (!insideShape(area.shape, x * shrink, y * shrink, x0, y0, bw, bh)) continue;
								bytes[row + x] = mean;
							}
						}
					}
				}
			}
			continue;
		}

		// Blur mode: 3-pass separable box blur per Y, U, V plane on the region.
		const lumaRadius = hideBlurRadius(width, height, area.strength, bw, bh);
		for (let p = 0; p < 3; p++) {
			const shrink = p === 0 ? 1 : 2;
			const [address, pW, pH] = allPlanes[p]!;
			const px0 = Math.floor(x0 / shrink);
			const py0 = Math.floor(y0 / shrink);
			const px1 = Math.min(pW, Math.ceil(x1 / shrink));
			const py1 = Math.min(pH, Math.ceil(y1 / shrink));
			const rw = px1 - px0;
			const rh = py1 - py0;
			if (rw <= 0 || rh <= 0) continue;
			const radius = Math.max(1, Math.round(lumaRadius / shrink));
			if (accel) {
				// Large blur radii carry no high frequencies: halving before the 3-pass
				// box blur and upsampling back stays indistinguishable and cuts work 4x.
				if (radius >= 8 && rw >= 32 && rh >= 32) {
					const hw = rw >> 1;
					const hh = rh >> 1;
					const halfSize = (hw * hh + 15) & ~15;
					const fullSize = isEllipse ? (rw * rh + 15) & ~15 : 0;
					const blurScratchSize = halfSize * 2 + hw * 4 + 64;
					const blockAddr = accel.memory.take(halfSize + fullSize + blurScratchSize + 64);
					try {
						const halfBuf = blockAddr;
						const blurScratch = halfBuf + halfSize;
						const upBuf = blurScratch + blurScratchSize;
						accel.kernel.halvePlane(address + py0 * pW + px0, pW, halfBuf, hw, hw, hh);
						accel.kernel.boxBlurRegion(
							halfBuf,
							hw,
							0,
							0,
							hw,
							hh,
							Math.max(1, Math.round(radius * 0.5)),
							0,
							blurScratch
						);
						const maxU = Math.max(0, (hw - 1) * 65536 - 1);
						const maxV = Math.max(0, (hh - 1) * 65536 - 1);
						const duDx = Math.floor(maxU / Math.max(1, rw - 1));
						const dvDy = Math.floor(maxV / Math.max(1, rh - 1));
						const u0 = 0;
						const v0 = 0;
						if (!isEllipse) {
							accel.kernel.resampleAffine(
								halfBuf,
								hw,
								hw,
								hh,
								address + py0 * pW + px0,
								pW,
								rw,
								rh,
								u0,
								v0,
								duDx,
								0,
								0,
								dvDy
							);
						} else {
							accel.kernel.resampleAffine(
								halfBuf,
								hw,
								hw,
								hh,
								upBuf,
								rw,
								rw,
								rh,
								u0,
								v0,
								duDx,
								0,
								0,
								dvDy
							);
							const memBytes = accel.memory.bytes;
							for (let y = 0; y < rh; y++) {
								const dstRow = address + (py0 + y) * pW + px0;
								const srcRow = upBuf + y * rw;
								for (let x = 0; x < rw; x++) {
									if (
										!insideShape(area.shape, (px0 + x) * shrink, (py0 + y) * shrink, x0, y0, bw, bh)
									)
										continue;
									memBytes[dstRow + x] = memBytes[srcRow + x]!;
								}
							}
						}
					} finally {
						accel.memory.give(blockAddr);
					}
					continue;
				}
				const aligned = (rw * rh + 15) & ~15;
				const scratch = accel.memory.take(aligned * 2 + rw * 4 + 64);
				try {
					accel.kernel.boxBlurRegion(
						address,
						pW,
						px0,
						py0,
						rw,
						rh,
						radius,
						isEllipse ? 1 : 0,
						scratch
					);
				} finally {
					accel.memory.give(scratch);
				}
				continue;
			}
			const buf = new Float32Array(rw * rh);
			for (let y = 0; y < rh; y++) {
				const row = address + (py0 + y) * pW + px0;
				const dst = y * rw;
				for (let x = 0; x < rw; x++) buf[dst + x] = bytes[row + x]!;
			}
			separableBoxBlur2D(buf, rw, rh, radius);
			for (let y = 0; y < rh; y++) {
				const row = address + (py0 + y) * pW + px0;
				const src = y * rw;
				for (let x = 0; x < rw; x++) {
					if (!insideShape(area.shape, (px0 + x) * shrink, (py0 + y) * shrink, x0, y0, bw, bh))
						continue;
					bytes[row + x] = Math.round(clamp(buf[src + x]!, 0, 255));
				}
			}
		}
	}
}
