/**
 * The H.264 deblocking filter (8.7) for I and P pictures.
 *
 * Macroblocks are filtered in raster order. The filter of a macroblock covers its own left and top
 * edges and its inner edges, so it also changes up to three samples of the left and top neighbours.
 */

import { heap, isShared, scratchBlock } from './kernel/memory.ts';
import { kernel, kernelTables } from './kernel/kernel.ts';
import { setParameters } from './kernel/parameters.ts';
import { planesAddress, type PictureSyntax, type Planes } from './picture.ts';
import type { PictureParameters, SliceHeader } from './stream-types.ts';

/** Reference pictures of each slice of a picture, in list 0 order. */
export type ReferenceLists = ReadonlyArray<readonly unknown[]>;

/** A rectangle of macroblocks. */
export interface MacroblockArea {
	x: number;
	y: number;
	width: number;
	height: number;
}

const SLICE_REFS = 32;

/** Pass on what the filter needs besides the picture, and return its scratch memory. */
function prepare(
	picture: PictureSyntax,
	headers: readonly SliceHeader[],
	pps: PictureParameters,
	lists: ReferenceLists,
	listsL1?: ReferenceLists
): number {
	setParameters(pps);
	const { slices, identities, identitiesL1, sliceTypes } = kernelTables();
	// Equal pictures get equal numbers, whichever slice, list and index they have.
	const seen = new Map<ReferenceLists[number][number], number>();
	for (let slice = 0; slice < headers.length; slice++) {
		const header = headers[slice]!;
		slices[slice * 4] = header.disableDeblocking;
		slices[slice * 4 + 1] = header.alphaOffset;
		slices[slice * 4 + 2] = header.betaOffset;
		sliceTypes[slice] = header.type;
		const list = lists[slice] ?? [];
		for (let i = 0; i < list.length; i++) {
			const ref = list[i];
			let id = seen.get(ref);
			if (id === undefined) {
				id = seen.size;
				seen.set(ref, id);
			}
			identities[slice * SLICE_REFS + i] = id;
		}
		const list1 = listsL1?.[slice];
		if (list1) {
			for (let i = 0; i < list1.length; i++) {
				const ref = list1[i];
				let id = seen.get(ref);
				if (id === undefined) {
					id = seen.size;
					seen.set(ref, id);
				}
				identitiesL1[slice * SLICE_REFS + i] = id;
			}
		}
	}
	return scratchBlock('coded blocks', picture.mbCount * 2);
}

/**
 * Filter a picture in place. `lists` holds the L0 reference pictures of each slice, optional
 * `listsL1` holds L1 references for B slices.
 */
export function deblockPicture(
	picture: PictureSyntax,
	headers: readonly SliceHeader[],
	pps: PictureParameters,
	lists: ReferenceLists,
	planes: Planes,
	area?: MacroblockArea,
	only?: Uint8Array,
	listsL1?: ReferenceLists
): void {
	const scratch = prepare(picture, headers, pps, lists, listsL1);
	const { mbWidth, mbHeight, mbCount } = picture;
	let mask = 0;
	if (only) {
		if (isShared(only)) mask = only.byteOffset;
		else {
			mask = scratchBlock('only', mbCount);
			heap.set(only.subarray(0, mbCount), mask);
		}
	}
	kernel().deblock(
		picture.address,
		planesAddress(planes),
		scratch,
		area ? Math.max(0, area.x) : 0,
		area ? Math.max(0, area.y) : 0,
		area ? Math.min(mbWidth, area.x + area.width) : mbWidth,
		area ? Math.min(mbHeight, area.y + area.height) : mbHeight,
		mask
	);
}

/**
 * Walk the filter backwards from the macroblocks whose filtered samples are needed (`needed`). Sets
 * `filter` for the macroblocks whose edges must be filtered and `reconstruct` for those whose
 * samples must exist before that. It follows 4x4 blocks through every edge that can change
 * something, so the needed samples come out exact.
 */
export function deblockingDependencies(
	picture: PictureSyntax,
	headers: readonly SliceHeader[],
	pps: PictureParameters,
	lists: ReferenceLists,
	needed: Uint8Array,
	reconstruct: Uint8Array,
	filter: Uint8Array
): void {
	const scratch = prepare(picture, headers, pps, lists);
	const { mbCount } = picture;
	const blocksAt = scratchBlock('needed blocks', mbCount * 2);
	const blocks = new Uint16Array(heap.buffer, blocksAt, mbCount);
	for (let mb = 0; mb < mbCount; mb++) blocks[mb] = needed[mb] !== 0 ? 0xffff : 0;
	kernel().dependencies(picture.address, scratch, blocksAt);
	for (let mb = 0; mb < mbCount; mb++) filter[mb] = reconstruct[mb] = blocks[mb] !== 0 ? 1 : 0;
}
