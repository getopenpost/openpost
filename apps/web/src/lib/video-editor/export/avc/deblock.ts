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
	lists: ReferenceLists
): number {
	setParameters(pps);
	const { slices, identities } = kernelTables();
	// Equal pictures get equal numbers, whichever slice and index they have.
	const seen: unknown[] = [];
	for (let slice = 0; slice < headers.length; slice++) {
		const header = headers[slice];
		slices[slice * 4] = header.disableDeblocking;
		slices[slice * 4 + 1] = header.alphaOffset;
		slices[slice * 4 + 2] = header.betaOffset;
		const list = lists[slice] ?? [];
		for (let i = 0; i < list.length; i++) {
			let id = seen.indexOf(list[i]);
			if (id < 0) id = seen.push(list[i]) - 1;
			identities[slice * SLICE_REFS + i] = id;
		}
	}
	return scratchBlock('coded blocks', picture.mbCount * 2);
}

/**
 * Filter a picture in place. `lists` holds the reference pictures of each slice. With `area` or
 * `only` (one byte per macroblock) just those macroblocks' own edges are filtered; the samples around
 * them must then be in the state the filter expects, so take a margin of two macroblocks or ask
 * `requiredMacroblocks`.
 */
export function deblockPicture(
	picture: PictureSyntax,
	headers: readonly SliceHeader[],
	pps: PictureParameters,
	lists: ReferenceLists,
	planes: Planes,
	area?: MacroblockArea,
	only?: Uint8Array
): void {
	const scratch = prepare(picture, headers, pps, lists);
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
