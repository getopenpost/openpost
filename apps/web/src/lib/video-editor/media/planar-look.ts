/**
 * Colour effects as a table: what a chain of them makes of every colour, worked out once by the
 * GPU and looked up for each pixel after that. Which chains that is exact enough for is in
 * planar-look-limits.ts.
 */
import type { GpuRenderEffect } from '../effects/gpu/compositor';
import { readNumber, readString } from '../effects/gpu/types';
import { LUMA_WEIGHTS, type FrameColours } from './planar-colours';
import type { PlanarKernel } from './planar-kernel/kernel';
import type { KernelMemory } from './planar-kernel/kernel-memory';
import { planesOf, type Planes } from './planar-frame-reader';
import { evaluateCpuLookCube } from './planar-look-cpu';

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

let cachedColourCube: Uint8ClampedArray<ArrayBuffer> | null = null;

function everyColour(): ImageData {
	if (!cachedColourCube) {
		const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
		let at = 0;
		for (let blue = 0; blue < STEPS; blue++)
			for (let green = 0; green < STEPS; green++)
				for (let red = 0; red < STEPS; red++) {
					data[at++] = red * STEP;
					data[at++] = green * STEP;
					data[at++] = blue * STEP;
					data[at++] = 255;
				}
		cachedColourCube = data;
	}
	return new ImageData(cachedColourCube.slice(), WIDTH, HEIGHT);
}

function bakeFromRgbCube(
	kernel: PlanarKernel,
	memory: KernelMemory,
	{ matrix, fullRange }: FrameColours,
	cube: Uint8Array | Uint8ClampedArray,
	steps: number
): number {
	const colours = memory.take(cube.length);
	const scratch = memory.take(SCRATCH_BYTES);
	const table = memory.take(TABLE_BYTES);
	memory.bytes.set(cube, colours);
	const [red, blue] = LUMA_WEIGHTS[matrix];
	kernel.bakeLattice(
		colours,
		steps,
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

const IDENTITY_CUBE_2 = new Uint8Array([
	0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0, 255, 0, 0, 255, 255, 255, 0, 255, 255,
	0, 255, 255, 255, 255, 255, 255, 255
]);

/**
 * Bake a standalone `gpu-lut` directly from its 3D RGBA8 cube without initializing WebGL2 or
 * running a 52^3 GPU pass. Returns null when the chain is not a standalone `gpu-lut`.
 */
export function bakeDirectLut(
	kernel: PlanarKernel,
	memory: KernelMemory,
	colours: FrameColours,
	effects: readonly GpuRenderEffect[]
): number | null {
	if (effects.length !== 1 || effects[0]!.effectId !== 'gpu-lut') return null;
	const { params } = effects[0]!;
	const intensity = Math.max(0, Math.min(1, readNumber(params, 'intensity', 1)));
	const size = Math.min(129, Math.max(2, Math.floor(readNumber(params, 'lutSize', 2))));
	const encoded = readString(params, 'lutData', '');
	if (encoded.length === 0 || intensity === 0) {
		return bakeFromRgbCube(kernel, memory, colours, IDENTITY_CUBE_2, 2);
	}
	let raw: Uint8Array;
	try {
		const binary = atob(encoded);
		raw = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) raw[i] = binary.charCodeAt(i);
	} catch {
		return bakeFromRgbCube(kernel, memory, colours, IDENTITY_CUBE_2, 2);
	}
	if (raw.length !== size * size * size * 4) {
		return bakeFromRgbCube(kernel, memory, colours, IDENTITY_CUBE_2, 2);
	}
	if (intensity < 1) {
		const step = 255 / (size - 1);
		let at = 0;
		for (let b = 0; b < size; b++) {
			const bi = b * step;
			for (let g = 0; g < size; g++) {
				const gi = g * step;
				for (let r = 0; r < size; r++) {
					const ri = r * step;
					raw[at] = Math.round(ri + (raw[at]! - ri) * intensity);
					raw[at + 1] = Math.round(gi + (raw[at + 1]! - gi) * intensity);
					raw[at + 2] = Math.round(bi + (raw[at + 2]! - bi) * intensity);
					raw[at + 3] = 255;
					at += 4;
				}
			}
		}
	}
	return bakeFromRgbCube(kernel, memory, colours, raw, size);
}

/**
 * Bake a per-pixel colour-effect chain directly on the CPU over the 52^3 RGB cube, avoiding
 * WebGL2 / SwiftShader initialization in export workers. Returns null for unsupported effects.
 */
export function bakeCpuLook(
	kernel: PlanarKernel,
	memory: KernelMemory,
	colours: FrameColours,
	effects: readonly GpuRenderEffect[]
): number | null {
	const converted = evaluateCpuLookCube(effects, STEPS);
	if (!converted) return null;
	return bakeFromRgbCube(kernel, memory, colours, converted, STEPS);
}

/**
 * The address of a table that takes these colours and gives BT.709 in limited range. The caller
 * gives it back. Null when the effects cannot run.
 */
export function bakeLook(
	kernel: PlanarKernel,
	memory: KernelMemory,
	colours: FrameColours,
	convert: ConvertColours
): number | null {
	const converted = convert(everyColour());
	if (!converted) return null;
	return bakeFromRgbCube(kernel, memory, colours, converted, STEPS);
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
