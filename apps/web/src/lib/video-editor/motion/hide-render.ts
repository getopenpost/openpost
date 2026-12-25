/**
 * Shared Hide-area evaluation and pixel redaction for Canvas2D (Preview,
 * Canvas Export, Recorder) and in-memory I420 planes (PlanarCompositor).
 *
 * Fail-safe privacy invariant: every frame within an enabled area's inclusive
 * [start, end] range resolves to a non-empty box and is redacted cleanly.
 */
import type { HideArea, HideAreaSample, NormalizedBox, ResolvedHideArea } from './types';
import { SAME_TIME } from '../media/render-plan';
import { planesOf, type Planes } from '../media/planar-frame-reader';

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

/** Interpolate a following HideArea's box at `sourceSeconds`, never returning null. */
function boxOnPath(
	path: readonly HideAreaSample[] | undefined,
	fallback: NormalizedBox,
	sourceSeconds: number
): EvaluatedHideBox {
	if (!path || path.length === 0) return { box: clampBox(fallback), lost: false };
	if (sourceSeconds <= path[0]!.time) {
		const first = path[0]!;
		return { box: clampBox(first), lost: Boolean(first.lost) };
	}
	const last = path.at(-1)!;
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
		const start = Math.min(area.start, area.end);
		const end = Math.max(area.start, area.end);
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

/** Trim/clip hide areas to a new source time span `[start, end]` after clip split/trim. */
export function trimHideAreas(
	areas: readonly HideArea[] | undefined,
	start: number,
	end: number
): HideArea[] | undefined {
	if (!areas || areas.length === 0) return undefined;
	const kept: HideArea[] = [];
	for (const area of areas) {
		const nextStart = Math.max(start, area.start);
		const nextEnd = Math.min(end, area.end);
		if (nextEnd <= nextStart + 1e-5) continue;
		const path = area.path?.filter(
			(sample) => sample.time >= nextStart - 0.1 && sample.time <= nextEnd + 0.1
		);
		const lostRanges = area.lostRanges
			?.map((range) => ({
				start: Math.max(nextStart, range.start),
				end: Math.min(nextEnd, range.end)
			}))
			.filter((range) => range.end >= range.start);
		kept.push({
			...area,
			start: nextStart,
			end: nextEnd,
			path: path?.length ? path : area.path,
			lostRanges
		});
	}
	return kept.length > 0 ? kept : undefined;
}

/** Compute pixel-aligned box bounds guaranteed to cover the full normalized area. */
function pixelBounds(box: NormalizedBox, width: number, height: number) {
	const x0 = Math.max(0, Math.floor(box.x * width));
	const y0 = Math.max(0, Math.floor(box.y * height));
	const x1 = Math.min(width, Math.ceil((box.x + box.width) * width));
	const y1 = Math.min(height, Math.ceil((box.y + box.height) * height));
	return { x0, y0, x1, y1, bw: Math.max(1, x1 - x0), bh: Math.max(1, y1 - y0) };
}

/** Shared even pixelate block size so Canvas2D and PlanarCompositor match. */
export function hidePixelateBlockSize(width: number, height: number, strength: number): number {
	const raw = Math.min(width, height) * (0.014 + strength * 0.042);
	return Math.max(4, Math.round(raw / 2) * 2);
}

/** Shared blur half-width (in pixels) for 3-pass separable box blur. */
export function hideBlurRadius(width: number, height: number, strength: number): number {
	return Math.max(3, Math.round(Math.min(width, height) * (0.01 + strength * 0.028)));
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
			const block = hidePixelateBlockSize(width, height, area.strength);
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
		const radius = hideBlurRadius(width, height, area.strength);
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
 */
export function applyHideAreasToPlanes(
	bytes: Uint8Array,
	planes: Planes,
	areas: readonly ResolvedHideArea[]
): void {
	if (areas.length === 0) return;
	const { width, height } = planes;
	const allPlanes = planesOf(planes);

	for (const area of areas) {
		const { x0, y0, x1, y1, bw, bh } = pixelBounds(area.box, width, height);
		if (bw <= 0 || bh <= 0) continue;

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
				for (let y = py0; y < py1; y++) {
					const row = address + y * pW;
					for (let x = px0; x < px1; x++) {
						if (!insideShape(area.shape, x * shrink, y * shrink, x0, y0, bw, bh)) continue;
						bytes[row + x] = val;
					}
				}
			}
			continue;
		}

		if (area.mode === 'pixelate') {
			const block = hidePixelateBlockSize(width, height, area.strength);
			for (let p = 0; p < 3; p++) {
				const shrink = p === 0 ? 1 : 2;
				const [address, pW, pH] = allPlanes[p]!;
				const pBlock = Math.max(2, block / shrink);
				const px0 = Math.floor(x0 / shrink);
				const py0 = Math.floor(y0 / shrink);
				const px1 = Math.min(pW, Math.ceil(x1 / shrink));
				const py1 = Math.min(pH, Math.ceil(y1 / shrink));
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
		const lumaRadius = hideBlurRadius(width, height, area.strength);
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
			const buf = new Float32Array(rw * rh);
			for (let y = 0; y < rh; y++) {
				const row = address + (py0 + y) * pW + px0;
				const dst = y * rw;
				for (let x = 0; x < rw; x++) buf[dst + x] = bytes[row + x]!;
			}
			separableBoxBlur2D(buf, rw, rh, Math.max(1, Math.round(lumaRadius / shrink)));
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
