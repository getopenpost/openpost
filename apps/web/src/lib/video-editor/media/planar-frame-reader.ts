/**
 * Brings decoded frames into the kernel's memory: only the part that shows, and already at half or
 * a quarter of its size when it is drawn that small. With several workers the memory is what they
 * wait for, so a large frame is read in bands that stay in the processor's cache.
 */
import { frameColours } from './planar-colours';
import type { PlanarKernel } from './planar-kernel/kernel';
import type { KernelMemory } from './planar-kernel/kernel-memory';
import { blurHalvings, type Blur } from './planar-kernel/resample-filters';
import { planarByteLength, type PixelRect } from './planar-picture';

export interface Planes {
	address: number;
	width: number;
	height: number;
}

/** Address, width and height. The width is also the stride. */
export type PlaneAt = [number, number, number];

/** The planes of a tight I420 picture. */
export function planesOf({ address, width, height }: Planes): [PlaneAt, PlaneAt, PlaneAt] {
	const luma = width * height;
	return [
		[address, width, height],
		[address + luma, width >> 1, height >> 1],
		[address + (luma * 5) / 4, width >> 1, height >> 1]
	];
}

export function takePlanes(memory: KernelMemory, width: number, height: number): Planes {
	return { address: memory.take(planarByteLength(width, height)), width, height };
}

export interface FramePart {
	/**
	 * In pixels of the upright frame. Even once it is halved, so it may go a little over the far
	 * edges. What the frame shows there goes on.
	 */
	area: PixelRect;
	/** How many times it is halved. */
	halvings: number;
}

const BAND_BYTES = 768 * 1024;
const MIN_SIZE = 16;
/** Source samples the widest filter reads beyond what it shows, on each side. */
const FILTER_REACH = 8;

/** Whether the reader and the kernel can take this frame. */
export function canReadFrame({ format, visibleRect, colorSpace }: VideoFrame): boolean {
	return (
		(format === 'I420' || format === 'NV12') &&
		visibleRect !== null &&
		visibleRect.x % 2 === 0 &&
		visibleRect.y % 2 === 0 &&
		visibleRect.width % 2 === 0 &&
		visibleRect.height % 2 === 0 &&
		visibleRect.width >= MIN_SIZE &&
		visibleRect.height >= MIN_SIZE &&
		frameColours(colorSpace) !== undefined
	);
}

export function uprightSize(frame: VideoFrame, turns: number): { width: number; height: number } {
	const { width, height } = frame.visibleRect!;
	return turns % 2 === 0 ? { width, height } : { width: height, height: width };
}

/**
 * What has to be read of a source of this size to show `shown` of the picture, when all of it
 * would fill `media`. A blur needs less detail and more around it.
 */
export function neededPart(
	width: number,
	height: number,
	media: PixelRect,
	shown: PixelRect,
	blur: Blur | null
): FramePart {
	const stepX = width / media.width;
	const stepY = height / media.height;
	const enough = blur ? blurHalvings(blur) : 0;
	let halvings = 0;
	let unit = 2;
	const largest = Math.min(Math.abs(stepX), Math.abs(stepY)) + 1e-3;
	while (
		(2 ** (halvings + 1) <= largest || halvings < enough) &&
		width >= MIN_SIZE * unit &&
		height >= MIN_SIZE * unit
	) {
		halvings++;
		unit *= 2;
	}
	const span = (from: number, size: number, step: number, limit: number): [number, number] => {
		const ends = [from * step, (from + size) * step];
		const reach = FILTER_REACH * Math.max(1, Math.abs(step)) + (blur ? blur.reach + unit : 0);
		let start = Math.max(0, Math.floor((Math.min(...ends) - reach) / unit) * unit);
		const last = Math.ceil(limit / unit) * unit;
		let end = Math.min(last, Math.ceil((Math.max(...ends) + reach) / unit) * unit);
		const least = MIN_SIZE * (unit / 2);
		if (end - start < least) {
			start = Math.max(0, Math.min(start, last - least));
			end = start + least;
		}
		return [start, end - start];
	};
	const [x, partWidth] = span(shown.x - media.x, shown.width, stepX, width);
	const [y, partHeight] = span(shown.y - media.y, shown.height, stepY, height);
	return { area: { x, y, width: partWidth, height: partHeight }, halvings };
}

/** Reads a part of a frame into `target`, which has its size after halving and turning. */
export async function readFramePart(
	kernel: PlanarKernel,
	memory: KernelMemory,
	frame: VideoFrame,
	turns: number,
	{ area, halvings }: FramePart,
	target: Planes
): Promise<void> {
	const rect = inFrame(frame, turns, area);
	if (turns === 0) return readBands(kernel, memory, frame, rect, halvings, target);
	const lying = takePlanes(memory, rect.width >> halvings, rect.height >> halvings);
	try {
		await readBands(kernel, memory, frame, rect, halvings, lying);
		const to = planesOf(target);
		for (const [index, [address, width, height]] of planesOf(lying).entries())
			kernel.turnPlane(address, width, width, height, to[index]![0], to[index]![1], turns);
	} finally {
		memory.give(lying.address);
	}
}

/** The same area before the frame was turned clockwise. */
function inFrame(frame: VideoFrame, turns: number, area: PixelRect): PixelRect {
	const visible = frame.visibleRect!;
	const { x, y, width, height } = area;
	const right = visible.width - x - width;
	const bottom = visible.height - y - height;
	const lying = [
		area,
		{ x: y, y: visible.height - x - width, width: height, height: width },
		{ x: right, y: bottom, width, height },
		{ x: visible.width - y - height, y: x, width: height, height: width }
	][turns]!;
	return { ...lying, x: visible.x + lying.x, y: visible.y + lying.y };
}

async function readBands(
	kernel: PlanarKernel,
	memory: KernelMemory,
	frame: VideoFrame,
	rect: PixelRect,
	halvings: number,
	target: Planes
): Promise<void> {
	const { width, height } = rect;
	const visible = frame.visibleRect!;
	const left = Math.max(rect.x, visible.x);
	const right = Math.min(rect.x + width, visible.x + visible.width);
	const interleaved = frame.format === 'NV12';
	const to = planesOf(target);
	if (halvings === 0 && !interleaved) {
		await frame.copyTo(
			memory.bytes.subarray(target.address, target.address + planarByteLength(width, height)),
			{
				rect,
				layout: to.map(([address, stride]) => ({ offset: address - target.address, stride }))
			}
		);
		return;
	}
	const unit = 2 << halvings;
	const rows = Math.max(1, Math.floor(BAND_BYTES / (width * 1.5) / unit)) * unit;
	// The band as it is read, and its planes while they are split and halved.
	const band = memory.take(planarByteLength(width, rows));
	const work = memory.take(planarByteLength(width, rows));
	try {
		for (let top = 0; top < height; top += rows) {
			const count = Math.min(rows, height - top);
			const luma = width * count;
			const half = width / 2;
			const first = Math.max(rect.y + top, visible.y);
			const last = Math.min(rect.y + top + count, visible.y + visible.height);
			/** What the frame has of the band. */
			const inside = {
				left: left - rect.x,
				top: first - rect.y - top,
				right: right - rect.x,
				bottom: last - rect.y - top
			};
			const start = inside.top * width;
			const chroma = luma + (inside.top / 2) * (interleaved ? width : half);
			await frame.copyTo(memory.bytes.subarray(band, band + planarByteLength(width, count)), {
				rect: { x: left, y: first, width: right - left, height: last - first },
				layout: interleaved
					? [
							{ offset: start, stride: width },
							{ offset: chroma, stride: width }
						]
					: [
							{ offset: start, stride: width },
							{ offset: chroma, stride: half },
							{ offset: chroma + luma / 4, stride: half }
						]
			});
			let planes = planesOf({ address: band, width, height: count });
			if (interleaved) {
				const split = planesOf({ address: work, width, height: count });
				kernel.splitPlane(band + luma, width, split[1][0], split[2][0], half, half, count / 2);
				planes = [planes[0], split[1], split[2]];
			}
			for (const [index, plane] of planes.entries())
				extendEdges(memory.bytes, plane, inside, index === 0 ? 1 : 2);
			for (const [index, plane] of planes.entries()) {
				const [address, stride] = to[index]!;
				const shrink = index === 0 ? 1 : 2;
				const place = address + ((top / shrink) >> halvings) * stride;
				const from = plane[0];
				let [, across, down] = plane;
				if (halvings === 0) kernel.copyPlane(from, across, place, stride, across, down);
				for (let more = halvings; more > 0; more--) {
					across >>= 1;
					down >>= 1;
					// In place is safe: each row is written over ones that were already read.
					const next = more === 1 ? place : from;
					const nextStride = more === 1 ? stride : across;
					kernel.halvePlane(from, across * 2, next, nextStride, across, down);
				}
			}
		}
	} finally {
		memory.give(band);
		memory.give(work);
	}
}

/** Rows have what is inside at their start. Put it in place and fill the rest with the nearest samples. */
function extendEdges(
	bytes: Uint8Array,
	[address, width, height]: PlaneAt,
	inside: { left: number; top: number; right: number; bottom: number },
	shrink: number
): void {
	const left = inside.left / shrink;
	const top = inside.top / shrink;
	const right = inside.right / shrink;
	const bottom = inside.bottom / shrink;
	if (left > 0 || right < width)
		for (let y = top; y < bottom; y++) {
			const row = address + y * width;
			bytes.copyWithin(row + left, row, row + right - left);
			bytes.fill(bytes[row + left]!, row, row + left);
			bytes.fill(bytes[row + right - 1]!, row + right, row + width);
		}
	for (let y = 0; y < height; y++) {
		if (y >= top && y < bottom) continue;
		const from = address + (y < top ? top : bottom - 1) * width;
		bytes.copyWithin(address + y * width, from, from + width);
	}
}
