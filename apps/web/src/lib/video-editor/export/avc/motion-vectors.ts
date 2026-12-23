/**
 * Motion vector prediction of P macroblocks (8.4.1.1 and 8.4.1.3).
 *
 * Vectors are returned packed in one integer, y in the upper and x in the lower 16 bits, so that
 * nothing is allocated. Blocks are named by `ras`, the 4x4 raster index in the macroblock.
 */
import { kernel } from './kernel/kernel.ts';
import type { PictureSyntax } from './picture.ts';

/** Bits of the neighbour flags: which neighbouring macroblocks are in the same slice. */
export const LEFT = 1;
export const TOP = 2;
export const TOP_RIGHT = 4;
export const TOP_LEFT = 8;

export const packVector = (x: number, y: number): number => (y << 16) | (x & 0xffff);
export const vectorX = (packed: number): number => (packed << 16) >> 16;
export const vectorY = (packed: number): number => packed >> 16;

/** Neighbour flags of a macroblock whose slice and earlier macroblocks are set in `picture`. */
export function neighbourFlags(picture: PictureSyntax, mb: number): number {
	const width = picture.mbWidth;
	const slice = picture.slice;
	const own = slice[mb]!;
	const column = mb % width;
	let flags = 0;
	if (column > 0 && slice[mb - 1]! === own) flags |= LEFT;
	if (mb >= width) {
		if (slice[mb - width]! === own) flags |= TOP;
		if (column < width - 1 && slice[mb - width + 1]! === own) flags |= TOP_RIGHT;
		if (column > 0 && slice[mb - width - 1]! === own) flags |= TOP_LEFT;
	}
	return flags;
}

/** The vector a P_SKIP macroblock has at this place (8.4.1.1). */
export function skipVector(picture: PictureSyntax, mb: number, flags: number): number {
	return kernel().skipVector(picture.address, mb, flags);
}
