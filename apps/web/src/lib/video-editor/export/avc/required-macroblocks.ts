/**
 * Partial decoding: which macroblocks of each picture must be reconstructed so that some of them
 * come out exact. Works backwards through a group of pictures that starts with an IDR picture.
 *
 * The work happens in kernel/assembly/regions.as, on 4x4 blocks. Whole macroblocks would reach a
 * macroblock further with every picture, and soon mean all of it.
 */
import type { MacroblockArea } from './deblock.ts';
import { kernel, kernelTables } from './kernel/kernel.ts';
import { allocate, bytesAt, release, scratchBlock, shortsAt, wordsAt } from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import type { PictureSyntax } from './picture.ts';
import type { PictureWork } from './reconstruct.ts';
import type { PictureParameters, SliceHeader } from './stream-types.ts';

export interface ParsedPicture {
	picture: PictureSyntax;
	headers: readonly SliceHeader[];
	pps: PictureParameters;
	/** For each slice, its list 0 as positions in the array of pictures. */
	references: ReadonlyArray<readonly number[]>;
	/** For each slice, its list 1 as positions in the array of pictures (B slices). */
	referencesL1?: ReadonlyArray<readonly number[]>;
}

const SLICES = 256;
const SLICE_REFS = 32;
const PLAN_WORDS = 32;

/** What to decode of one picture. Lives in the kernel's memory. */
export class PicturePlan implements PictureWork {
	/** Input of `expectChanges`: the macroblocks that will be drawn over. */
	readonly cover: Uint8Array;
	/** Its result: the macroblocks that a decoder will probably show differently. */
	readonly changes: Uint8Array;
	/** Macroblocks that must come out exact. */
	readonly needed: Uint8Array;
	readonly reconstruct: Uint8Array;
	readonly filter: Uint8Array;
	/** The 4x4 blocks of each macroblock that end up exact, one bit per `ras`. */
	readonly known: Int16Array;
	/** Macroblocks whose samples the output starts with. */
	readonly drawn: Uint8Array;
	readonly address: number;
	private readonly words: Int32Array;
	private readonly bytes: number;

	constructor(mbCount: number) {
		this.bytes = PLAN_WORDS * 4 + mbCount * 24;
		this.address = allocate(this.bytes);
		this.words = wordsAt(this.address, PLAN_WORDS);
		const known = this.address + PLAN_WORDS * 4;
		const influence = known + mbCount * 2;
		const maps = influence + mbCount * 16;
		const [cover, changes, needed, reconstruct, filter, drawn] = [0, 1, 2, 3, 4, 5].map(
			(index) => maps + index * mbCount
		);
		// prettier-ignore
		this.words.set([
			cover, influence, changes, 0, 0, 0, 0, needed, reconstruct, filter, known, drawn
		]);
		this.cover = bytesAt(cover, mbCount);
		this.changes = bytesAt(changes, mbCount);
		this.needed = bytesAt(needed, mbCount);
		this.reconstruct = bytesAt(reconstruct, mbCount);
		this.filter = bytesAt(filter, mbCount);
		this.drawn = bytesAt(drawn, mbCount);
		this.known = shortsAt(known, mbCount);
	}

	/** The rectangle around `filter`. */
	get area(): MacroblockArea {
		const [x, y, right, bottom] = this.words.subarray(12, 16);
		return { x, y, width: right - x, height: bottom - y };
	}

	release(): void {
		release(this.address, this.bytes);
	}
}

/** Write a table of something for each reference picture, by slice and index. */
function table(
	name: string,
	lists: ReadonlyArray<readonly number[]>,
	address: (reference: number) => number
): number {
	const at = scratchBlock(name, SLICES * SLICE_REFS * 4);
	const words = wordsAt(at, lists.length * SLICE_REFS);
	for (const [slice, list] of lists.entries()) {
		words[slice * SLICE_REFS] = 0;
		for (const [index, reference] of list.entries())
			words[slice * SLICE_REFS + index] = address(reference);
	}
	return at;
}

/** Tell the kernel what the filter depends on besides the picture. */
function setSlices({ headers, pps, references, referencesL1 }: ParsedPicture): void {
	setParameters(pps);
	const { slices, identities, identitiesL1, sliceTypes } = kernelTables();
	for (const [slice, header] of headers.entries()) {
		slices[slice * 4] = header.disableDeblocking;
		slices[slice * 4 + 1] = header.alphaOffset;
		slices[slice * 4 + 2] = header.betaOffset;
		sliceTypes[slice] = header.type;
		for (const [index, reference] of references[slice]!.entries())
			identities[slice * SLICE_REFS + index] = reference & 0xff;
		const list1 = referencesL1?.[slice];
		if (list1) {
			for (const [index, reference] of list1.entries())
				identitiesL1[slice * SLICE_REFS + index] = reference & 0xff;
		}
	}
}

function followBackwards(
	pictures: readonly ParsedPicture[],
	plans: readonly PicturePlan[],
	margin: number
): void {
	for (const [index, { picture }] of pictures.entries())
		kernel().startPlan(picture.address, plans[index]!.address, margin);
	for (let index = pictures.length - 1; index >= 0; index--) {
		const parsed = pictures[index]!;
		const { address, mbCount } = parsed.picture;
		setSlices(parsed);
		const lists = table(
			'references',
			parsed.references,
			(reference) => plans[reference]!.known.byteOffset
		);
		const listsL1 = parsed.referencesL1
			? table(
					'referencesL1',
					parsed.referencesL1,
					(reference) => plans[reference]!.known.byteOffset
				)
			: 0;
		const blocks = scratchBlock('needed blocks', mbCount * 2);
		const scratch = scratchBlock('coded blocks', mbCount * 2);
		kernel().requireSamples(address, plans[index]!.address, lists, blocks, scratch, listsL1);
	}
}

/**
 * For each picture, the macroblocks to reconstruct and to filter so that every macroblock set in
 * `needed` (one byte each) ends up exactly as a full decode leaves it.
 */
export function requiredMacroblocks(
	pictures: readonly ParsedPicture[],
	needed: readonly Uint8Array[]
): PicturePlan[] {
	const plans = pictures.map(({ picture }) => new PicturePlan(picture.mbCount));
	for (const [index, map] of needed.entries()) plans[index]!.needed.set(map);
	followBackwards(pictures, plans, -1);
	return plans;
}

/**
 * Plan for the macroblocks in each plan's `cover` being replaced: guess what a decoder will show
 * differently because of it, and ask for that and `margin` macroblocks around it.
 */
export function planChanges(
	pictures: readonly ParsedPicture[],
	plans: readonly PicturePlan[],
	margin: number
): void {
	for (const [index, parsed] of pictures.entries()) {
		setSlices(parsed);
		const lists = table('references', parsed.references, (reference) => plans[reference]!.address);
		const listsL1 = parsed.referencesL1
			? table('referencesL1', parsed.referencesL1, (reference) => plans[reference]!.address)
			: 0;
		kernel().expectChanges(parsed.picture.address, plans[index]!.address, lists, listsL1);
	}
	followBackwards(pictures, plans, margin);
}
