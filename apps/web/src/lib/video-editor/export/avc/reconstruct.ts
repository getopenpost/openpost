/**
 * From parsed macroblocks to samples: prediction plus residual, and the deblocking filter on top.
 *
 * The primitives work on one macroblock and write into any `Planes`. `createMacroblockPlanes` makes
 * one of a single macroblock, so an encoder can predict into 384 bytes instead of the picture.
 */

import { deblockPicture } from './deblock.ts';
import { AVAILABLE_LEFT, AVAILABLE_TOP, AVAILABLE_TOP_LEFT, AVAILABLE_TOP_RIGHT } from './intra.ts';
import { kernel, kernelTables } from './kernel/kernel.ts';
import { addressOf, heap, isShared, scratchBlock } from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import {
	BLK_TO_RAS,
	createPlanes,
	I_4X4,
	type PictureSyntax,
	type Planes,
	planesAddress
} from './picture.ts';
import type { PictureParameters, SliceHeader } from './stream-types.ts';

/** Which macroblocks of a picture to work on, one byte each. See `requiredMacroblocks`. */
export interface PictureWork {
	reconstruct: Uint8Array;
	filter: Uint8Array;
}

/** A one macroblock picture. */
export function createMacroblockPlanes(): Planes {
	return createPlanes(1, 1);
}

function usable(
	picture: PictureSyntax,
	constrained: boolean,
	mb: number,
	neighbour: number
): boolean {
	return (
		picture.slice[neighbour] === picture.slice[mb] &&
		(!constrained || picture.kind[neighbour] >= I_4X4)
	);
}

/** The AVAILABLE_* bits of a macroblock's neighbours for intra prediction. */
export function intraNeighbours(
	picture: PictureSyntax,
	pps: PictureParameters,
	mb: number
): number {
	const width = picture.mbWidth;
	const x = mb % width;
	const constrained = pps.constrainedIntraPred;
	let bits = 0;
	if (x > 0 && usable(picture, constrained, mb, mb - 1)) bits |= AVAILABLE_LEFT;
	if (mb < width) return bits;
	if (usable(picture, constrained, mb, mb - width)) bits |= AVAILABLE_TOP;
	if (x > 0 && usable(picture, constrained, mb, mb - width - 1)) bits |= AVAILABLE_TOP_LEFT;
	if (x + 1 < width && usable(picture, constrained, mb, mb - width + 1))
		bits |= AVAILABLE_TOP_RIGHT;
	return bits;
}

/** Availability for each 4x4 block, by macroblock neighbour bits * 16 + `ras`. */
export const BLOCK_NEIGHBOURS_4X4 = new Uint8Array(256);
for (let index = 0; index < 256; index++) {
	const bits = index >> 4;
	const x = index & 3;
	const y = (index >> 2) & 3;
	const at = (nx: number, ny: number): boolean => {
		if (ny < 0) {
			const above = nx < 0 ? AVAILABLE_TOP_LEFT : nx < 4 ? AVAILABLE_TOP : AVAILABLE_TOP_RIGHT;
			return (bits & above) !== 0;
		}
		if (nx < 0) return (bits & AVAILABLE_LEFT) !== 0;
		return nx < 4 && BLK_TO_RAS[ny * 4 + nx] < BLK_TO_RAS[y * 4 + x];
	};
	BLOCK_NEIGHBOURS_4X4[index] =
		(at(x - 1, y) ? AVAILABLE_LEFT : 0) |
		(at(x, y - 1) ? AVAILABLE_TOP : 0) |
		(at(x + 1, y - 1) ? AVAILABLE_TOP_RIGHT : 0) |
		(at(x - 1, y - 1) ? AVAILABLE_TOP_LEFT : 0);
}

/** Write one slice's reference list for the kernel. */
function setReferences(slice: number, refs: readonly Planes[]): void {
	const { references } = kernelTables();
	for (let i = 0; i < refs.length; i++) references[slice * 32 + i] = planesAddress(refs[i]);
}

/** Motion compensate a P macroblock (luma and chroma) to luma position (outX, outY) of `out`. */
export function predictInterMacroblock(
	picture: PictureSyntax,
	mb: number,
	refs: readonly Planes[],
	out: Planes,
	outX: number,
	outY: number
): void {
	setReferences(0, refs);
	kernel().predictInterMacroblock(
		picture.address,
		mb,
		kernelTables().lists,
		planesAddress(out),
		outX,
		outY
	);
}

/** Add the luma residual of any macroblock whose prediction does not depend on it. */
export function addLumaResidual(
	picture: PictureSyntax,
	mb: number,
	dst: Uint8Array,
	pos: number,
	stride: number
): void {
	kernel().addLumaResidual(picture.address, mb, addressOf(dst, pos), stride);
}

/** Add the residual of one chroma plane, 0 for Cb and 1 for Cr. */
export function addChromaResidual(
	picture: PictureSyntax,
	pps: PictureParameters,
	mb: number,
	plane: number,
	dst: Uint8Array,
	pos: number,
	stride: number
): void {
	setParameters(pps);
	kernel().addChromaResidual(picture.address, mb, plane, addressOf(dst, pos), stride);
}

/** Add the residual of an inter macroblock to its prediction, which is already in place. */
export function addResidual(
	picture: PictureSyntax,
	pps: PictureParameters,
	mb: number,
	out: Planes,
	mbX: number,
	mbY: number
): void {
	setParameters(pps);
	kernel().addResidual(picture.address, mb, planesAddress(out), mbX, mbY);
}

/** Write one macroblock's samples before deblocking. `refs` is its slice's reference list. */
export function reconstructMacroblock(
	picture: PictureSyntax,
	pps: PictureParameters,
	mb: number,
	refs: readonly Planes[],
	out: Planes
): void {
	setParameters(pps);
	setReferences(0, refs);
	kernel().reconstructMacroblock(picture.address, mb, kernelTables().lists, planesAddress(out));
}

/**
 * Write a picture's samples before deblocking. `lists` holds the reference pictures of each slice.
 * With `only`, the other macroblocks of `out` keep whatever was there.
 */
export function reconstructSamples(
	picture: PictureSyntax,
	pps: PictureParameters,
	lists: ReadonlyArray<readonly Planes[]>,
	out: Planes,
	only?: Uint8Array
): void {
	setParameters(pps);
	kernelTables().references[0] = 0;
	for (let slice = 0; slice < lists.length; slice++) setReferences(slice, lists[slice]);
	let mask = 0;
	if (only) {
		if (isShared(only)) mask = only.byteOffset;
		else {
			mask = scratchBlock('only', picture.mbCount);
			heap.set(only.subarray(0, picture.mbCount), mask);
		}
	}
	kernel().reconstructSamples(picture.address, planesAddress(out), mask);
}

/** Decode a parsed picture into `out`, all of it or just the macroblocks in `work`. */
export function reconstructPicture(
	picture: PictureSyntax,
	headers: readonly SliceHeader[],
	pps: PictureParameters,
	lists: ReadonlyArray<readonly Planes[]>,
	out: Planes,
	work?: PictureWork
): void {
	reconstructSamples(picture, pps, lists, out, work?.reconstruct);
	deblockPicture(picture, headers, pps, lists, out, undefined, work?.filter);
}
