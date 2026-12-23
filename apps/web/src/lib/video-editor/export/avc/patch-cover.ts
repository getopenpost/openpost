/** What is drawn on top of a picture, seen by the macroblock. */

import type { PicturePatch } from '../../media/planar-picture';
import { allocate, bytesAt, release, shortsAt, wordsAt } from './kernel/memory.ts';
import type { Planes } from './picture.ts';

/** A patch at macroblock size: which macroblocks it shows in. */
interface PatchMap {
	x: number;
	y: number;
	width: number;
	height: number;
	shows: Uint8Array;
}

function mapPatch(patch: PicturePatch): PatchMap {
	const x = patch.x >> 4;
	const y = patch.y >> 4;
	const width = ((patch.x + patch.width + 15) >> 4) - x;
	const height = ((patch.y + patch.height + 15) >> 4) - y;
	const shows = new Uint8Array(width * height);
	const alphas = patch.lumaAlpha;
	for (let mbY = 0; mbY < height; mbY++) {
		const top = Math.max(0, (y + mbY) * 16 - patch.y);
		const bottom = Math.min(patch.height, (y + mbY + 1) * 16 - patch.y);
		for (let mbX = 0; mbX < width; mbX++) {
			const left = Math.max(0, (x + mbX) * 16 - patch.x);
			const right = Math.min(patch.width, (x + mbX + 1) * 16 - patch.x);
			let any = 0;
			for (let row = top; row < bottom && any === 0; row++)
				for (let i = row * patch.width + left; i < row * patch.width + right; i++) any |= alphas[i];
			shows[mbY * width + mbX] = any === 0 ? 0 : 1;
		}
	}
	return { x, y, width, height, shows };
}

/** The same arithmetic as `blendPicturePatch`, for part of one plane. */
function blend(
	plane: Uint8Array,
	x: number,
	y: number,
	size: number,
	values: Uint16Array,
	alphas: Uint8Array,
	patchX: number,
	patchY: number,
	width: number,
	height: number
): void {
	const left = Math.max(x, patchX);
	const right = Math.min(x + size, patchX + width);
	const bottom = Math.min(y + size, patchY + height);
	for (let row = Math.max(y, patchY); row < bottom; row++) {
		let source = (row - patchY) * width + left - patchX;
		let target = (row - y) * size + left - x;
		const end = target + right - left;
		for (; target < end; target++, source++) {
			const alpha = alphas[source];
			if (alpha === 0) continue;
			const sum = plane[target] * (255 - alpha) + values[source] + 128;
			plane[target] = (sum + (sum >> 8)) >> 8;
		}
	}
}

const maps = new WeakMap<PicturePatch, PatchMap>();

/**
 * Mark the macroblocks of a picture that the patches show in, and return how many there are.
 * Patches must lie inside the picture.
 */
export function coverMacroblocks(
	patches: readonly PicturePatch[],
	mbWidth: number,
	cover: Uint8Array
): number {
	cover.fill(0);
	let count = 0;
	for (const patch of patches) {
		let map = maps.get(patch);
		if (map === undefined) maps.set(patch, (map = mapPatch(patch)));
		for (let y = 0; y < map.height; y++) {
			for (let x = 0; x < map.width; x++) {
				if (map.shows[y * map.width + x] === 0) continue;
				const mb = (map.y + y) * mbWidth + map.x + x;
				if (cover[mb] === 0) count++;
				cover[mb] = 1;
			}
		}
	}
	return count;
}

/** Draw the patches, bottom first, on the samples of one macroblock. */
export function blendMacroblock(
	patches: readonly PicturePatch[],
	mbX: number,
	mbY: number,
	samples: Planes
): void {
	const x = mbX * 16;
	const y = mbY * 16;
	for (const patch of patches) {
		if (patch.x >= x + 16 || patch.x + patch.width <= x) continue;
		if (patch.y >= y + 16 || patch.y + patch.height <= y) continue;
		const { luma, lumaAlpha, u, v, chromaAlpha, width, height } = patch;
		blend(samples.y, x, y, 16, luma, lumaAlpha, patch.x, patch.y, width, height);
		const left = patch.x >> 1;
		const top = patch.y >> 1;
		blend(samples.u, x >> 1, y >> 1, 8, u, chromaAlpha, left, top, width >> 1, height >> 1);
		blend(samples.v, x >> 1, y >> 1, 8, v, chromaAlpha, left, top, width >> 1, height >> 1);
	}
}

/** Where a patch lies in the kernel's memory. */
interface PatchBlock {
	address: number;
	bytes: number;
}

const PATCH_WORDS = 16;
const PATCH_LIST = 256;

/** Patches in the kernel's memory. Those of the last two pictures are kept, because most return. */
export class KernelPatches {
	/** A list of `count` addresses. */
	readonly address = allocate(PATCH_LIST * 4);
	count = 0;
	private readonly list = wordsAt(this.address, PATCH_LIST);
	private recent = new Map<PicturePatch, PatchBlock>();
	private older = new Map<PicturePatch, PatchBlock>();

	/** Make `patches` the current ones, bottom first. */
	set(patches: readonly PicturePatch[]): void {
		if (patches.length > PATCH_LIST) throw new Error('A picture has too many patches.');
		this.count = patches.length;
		const { older } = this;
		this.older = this.recent;
		this.recent = new Map();
		for (const [index, patch] of patches.entries()) {
			const block =
				this.recent.get(patch) ?? this.older.get(patch) ?? older.get(patch) ?? copyPatch(patch);
			this.older.delete(patch);
			older.delete(patch);
			this.recent.set(patch, block);
			this.list[index] = block.address;
		}
		for (const { address, bytes } of older.values()) release(address, bytes);
	}

	release(): void {
		for (const { address, bytes } of [...this.recent.values(), ...this.older.values()])
			release(address, bytes);
		release(this.address, PATCH_LIST * 4);
	}
}

function copyPatch(patch: PicturePatch): PatchBlock {
	const { x, y, width, height, luma, lumaAlpha, u, v, chromaAlpha } = patch;
	const samples = luma.length;
	const chroma = u.length;
	const bytes = PATCH_WORDS * 4 + samples * 3 + chroma * 5 + 32;
	const address = allocate(bytes);
	const at = address + PATCH_WORDS * 4;
	const places = [
		at,
		at + samples * 2 + chroma * 4,
		at + samples * 2,
		at + samples * 2 + chroma * 2,
		at + samples * 3 + chroma * 4
	];
	wordsAt(address, 9).set([x, y, width, height, ...places]);
	shortsAt(places[0], samples).set(luma);
	shortsAt(places[2], chroma).set(u);
	shortsAt(places[3], chroma).set(v);
	bytesAt(places[1], samples).set(lumaAlpha);
	bytesAt(places[4], chroma).set(chromaAlpha);
	return { address, bytes };
}
