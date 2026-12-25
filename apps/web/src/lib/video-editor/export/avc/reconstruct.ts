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

/** Write one slice's L0 reference list for the kernel. */
function setReferences(slice: number, refs: readonly Planes[]): void {
	const { references } = kernelTables();
	for (let i = 0; i < refs.length; i++) references[slice * 32 + i] = planesAddress(refs[i]);
}

/** Write one slice's L1 reference list for the kernel. */
function setReferencesL1(slice: number, refs: readonly Planes[]): void {
	const { referencesL1 } = kernelTables();
	for (let i = 0; i < refs.length; i++) referencesL1[slice * 32 + i] = planesAddress(refs[i]);
}

/** H.264 8.4.2.3.2 implicit bipred L0 weight `w0` (`w1 = 64 - w0`), or 32 for equal average. */
export function implicitBipredWeight0(
	curPoc: number,
	pocL0: number,
	pocL1: number,
	longTerm0: boolean,
	longTerm1: boolean
): number {
	if (longTerm0 || longTerm1) return 32;
	const td = Math.max(-128, Math.min(127, pocL1 - pocL0));
	if (td === 0) return 32;
	const tb = Math.max(-128, Math.min(127, curPoc - pocL0));
	const tx = Math.trunc((16384 + Math.abs(Math.trunc(td / 2))) / td);
	const distScale = Math.max(-1024, Math.min(1023, (tb * tx + 32) >> 6));
	const w1 = distScale >> 2;
	if (w1 < -64 || w1 > 128) return 32;
	return 64 - w1;
}

/** Configure slice types and implicit biprediction weights on kernel tables before reconstruction. */
export function setSliceBipredContext(
	headers: readonly SliceHeader[],
	pps: PictureParameters,
	curPoc = 0,
	refPocsL0?: ReadonlyArray<readonly number[]>,
	refPocsL1?: ReadonlyArray<readonly number[]>,
	refLongTermL0?: ReadonlyArray<readonly boolean[]>,
	refLongTermL1?: ReadonlyArray<readonly boolean[]>
): void {
	const { sliceTypes, bipredWeights } = kernelTables();
	for (let slice = 0; slice < headers.length; slice++) {
		const header = headers[slice]!;
		sliceTypes[slice] = header.type;
		if (header.type !== 1) continue;
		const base = slice * 256;
		const implicit =
			pps.weightedBipredIdc === 2 && refPocsL0 !== undefined && refPocsL1 !== undefined;
		if (!implicit) {
			bipredWeights.fill(32, base, base + 256);
			continue;
		}
		const p0 = refPocsL0[slice] ?? [];
		const p1 = refPocsL1[slice] ?? [];
		const lt0 = refLongTermL0?.[slice];
		const lt1 = refLongTermL1?.[slice];
		bipredWeights.fill(32, base, base + 256);
		const n0 = Math.min(16, p0.length);
		const n1 = Math.min(16, p1.length);
		for (let r0 = 0; r0 < n0; r0++) {
			for (let r1 = 0; r1 < n1; r1++) {
				bipredWeights[base + r0 * 16 + r1] = implicitBipredWeight0(
					curPoc,
					p0[r0]!,
					p1[r1]!,
					lt0?.[r0] ?? false,
					lt1?.[r1] ?? false
				);
			}
		}
	}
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
	kernelTables().sliceTypes[picture.slice[mb]!] = 0;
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
	kernelTables().sliceTypes[picture.slice[mb]!] = 0;
	setReferences(0, refs);
	kernel().reconstructMacroblock(picture.address, mb, kernelTables().lists, planesAddress(out));
}

/**
 * Write a picture's samples before deblocking. `lists` holds the L0 reference pictures of each slice,
 * optional `listsL1` holds L1 references for B slices. With `only`, other macroblocks stay as they are.
 */
export function reconstructSamples(
	picture: PictureSyntax,
	pps: PictureParameters,
	lists: ReadonlyArray<readonly Planes[]>,
	out: Planes,
	only?: Uint8Array,
	listsL1?: ReadonlyArray<readonly Planes[]>,
	headers?: readonly SliceHeader[]
): void {
	setParameters(pps);
	const tables = kernelTables();
	tables.references[0] = 0;
	if (!headers) tables.sliceTypes.fill(0, 0, Math.max(1, lists.length));
	else {
		for (let slice = 0; slice < headers.length; slice++) {
			tables.sliceTypes[slice] = headers[slice]!.type;
		}
	}
	for (let slice = 0; slice < lists.length; slice++) setReferences(slice, lists[slice]!);
	if (listsL1) {
		for (let slice = 0; slice < listsL1.length; slice++) setReferencesL1(slice, listsL1[slice]!);
	}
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
	work?: PictureWork,
	listsL1?: ReadonlyArray<readonly Planes[]>
): void {
	reconstructSamples(picture, pps, lists, out, work?.reconstruct, listsL1, headers);
	deblockPicture(picture, headers, pps, lists, out, undefined, work?.filter, listsL1);
}
