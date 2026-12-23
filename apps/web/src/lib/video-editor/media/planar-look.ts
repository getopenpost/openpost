/**
 * Colour effects as a table: what a chain of them makes of every colour, worked out once by the
 * GPU and looked up for each pixel after that. Which chains that is exact enough for is in
 * planar-look-limits.ts.
 */
import { LUMA_WEIGHTS, type FrameColours } from './planar-colours';
import type { PlanarKernel } from './planar-kernel/kernel';
import type { KernelMemory } from './planar-kernel/kernel-memory';
import { planesOf, type Planes } from './planar-frame-reader';

/** Runs the effects over opaque RGBA pixels. Null when the GPU cannot. */
export type ConvertColours = (pixels: ImageData) => Uint8ClampedArray | null;

/** 1 KiB of weights, then 2 KiB for each pair of the 64 steps of U and V. */
const TABLE_BYTES = 1024 + 64 * 64 * 2048;
/** 65 steps of each of Y, U and V, three 16-bit values in each. */
const SCRATCH_BYTES = 32 + 65 ** 3 * 6;
/** Steps of red, green and blue that the effects are asked about. 51 divides 255. */
const STEPS = 52;
const STEP = 255 / (STEPS - 1);
const WIDTH = 416;
const HEIGHT = STEPS ** 3 / WIDTH;

function everyColour(): ImageData {
	const pixels = new ImageData(WIDTH, HEIGHT);
	const { data } = pixels;
	let at = 0;
	for (let blue = 0; blue < STEPS; blue++)
		for (let green = 0; green < STEPS; green++)
			for (let red = 0; red < STEPS; red++) {
				data[at++] = red * STEP;
				data[at++] = green * STEP;
				data[at++] = blue * STEP;
				data[at++] = 255;
			}
	return pixels;
}

/**
 * The address of a table that takes these colours and gives BT.709 in limited range. The caller
 * gives it back. Null when the effects cannot run.
 */
export function bakeLook(
	kernel: PlanarKernel,
	memory: KernelMemory,
	{ matrix, fullRange }: FrameColours,
	convert: ConvertColours
): number | null {
	const converted = convert(everyColour());
	if (!converted) return null;
	const colours = memory.take(converted.length);
	const scratch = memory.take(SCRATCH_BYTES);
	const table = memory.take(TABLE_BYTES);
	memory.bytes.set(converted, colours);
	const [red, blue] = LUMA_WEIGHTS[matrix];
	kernel.bakeLattice(
		colours,
		STEPS,
		scratch,
		table,
		red,
		1 - red - blue,
		blue,
		fullRange ? 0 : 16,
		1 / (fullRange ? 255 : 219),
		1 / (fullRange ? 255 : 224)
	);
	memory.give(colours);
	memory.give(scratch);
	return table;
}

/** Change an area with even borders in place. */
export function applyLook(
	kernel: PlanarKernel,
	table: number,
	planes: Planes,
	{ left, top, right, bottom }: { left: number; top: number; right: number; bottom: number }
): void {
	const [[luma, stride], [u, chromaStride], [v]] = planesOf(planes);
	kernel.applyLook(
		table,
		...([luma, u, v, stride, chromaStride] as const),
		...([luma, u, v, stride, chromaStride] as const),
		left,
		top,
		right - left,
		bottom - top
	);
}
