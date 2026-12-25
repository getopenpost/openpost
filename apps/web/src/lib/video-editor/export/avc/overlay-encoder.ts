/**
 * The TypeScript side of kernel/assembly/overlay.as, which goes through a parsed picture and encodes
 * again what has to look different.
 */
import type { MacroblockArea } from './deblock.ts';
import { kernel } from './kernel/kernel.ts';
import { allocate, bytesAt, release, wordsAt } from './kernel/memory.ts';
import { setParameters } from './kernel/parameters.ts';
import type { KernelPatches } from './patch-cover.ts';
import { P_16X16, P_SKIP, planesAddress, type PictureSyntax, type Planes } from './picture.ts';
import type { PicturePlan } from './required-macroblocks.ts';
import type { PictureParameters } from './stream-types.ts';

/** Macroblocks encoded again get the source's QP inside these limits, at least MIN_QP if covered. */
const MIN_QP = 12;
const MAX_QP = 20;

const SLICES = 256;
const SLICE_REFS = 32;
const FRAME_WORDS = 16;
const JOB_WORDS = 32;

/** Say that a macroblock codes nothing but its mb_qp_delta: chroma levels follow, all zero. */
export function carryQp(picture: PictureSyntax, mb: number): void {
	if (picture.kind[mb] === P_SKIP) picture.kind[mb] = P_16X16;
	if (picture.coefStart[mb] < 0) picture.allocateCoefs(mb, 0);
	picture.cbp[mb] = 16;
}

/** The samples of a shown picture, as the source and as our packets decode. */
export class Frame {
	source!: Planes;
	/** The same as `source` while nothing differs. Otherwise `complete` it before reading it all. */
	output!: Planes;
	/** Where `output` differs. The other macroblocks of `output` are filled when something reads them. */
	private readonly filledAt: number;
	private readonly changedAt: number;
	private readonly words: Int32Array;
	readonly address: number;
	private readonly bytes: number;
	/** The plan of the source picture, or null when it was decoded whole. */
	plan: PicturePlan | null = null;

	constructor(mbCount: number) {
		this.bytes = FRAME_WORDS * 4 + mbCount * 3;
		this.address = allocate(this.bytes);
		this.words = wordsAt(this.address, FRAME_WORDS);
		this.changedAt = this.address + FRAME_WORDS * 4;
		this.filledAt = this.changedAt + mbCount * 2;
	}

	/** Start with an output that is the source's, or one that will be drawn on. */
	start(source: Planes, output: Planes, plan: PicturePlan | null): void {
		const { words } = this;
		this.source = source;
		this.output = output;
		this.plan = plan;
		const same = source === output;
		words[0] = planesAddress(source);
		words[1] = planesAddress(output);
		words[2] = same ? 0 : this.filledAt;
		words[3] = same ? 0 : this.changedAt;
		words[4] = plan === null ? 0 : plan.known.byteOffset;
	}

	/** Take over what the kernel found out. */
	finish(): void {
		if (this.words[3] === 0) this.output = this.source;
	}

	get changed(): boolean {
		return this.words[3] !== 0;
	}

	complete(): void {
		kernel().fillFrame(this.address);
	}

	release(): void {
		release(this.address, this.bytes);
	}
}

/** The kernel said that source samples are missing. */
export class PlanTooSmall extends Error {}

function check(result: number): void {
	if (result !== 0) throw new PlanTooSmall();
}

/** What the kernel needs to draw on a picture. The memory serves one picture after the other. */
export class Redraw {
	/** Macroblocks that the patches show in. Set these before `draw`. */
	readonly cover: Uint8Array;
	/** Macroblocks that got other syntax. */
	readonly own: Uint8Array;
	/** Where to filter again, after `startFilter`. */
	readonly filter: Uint8Array;
	private readonly job: Int32Array;
	private readonly frames: Int32Array;
	private readonly framesL1: Int32Array;
	private readonly slices: Int32Array;
	private readonly scratchAt: number;
	private readonly address: number;
	private readonly bytes: number;

	constructor(mbCount: number) {
		const table = SLICES * SLICE_REFS * 4;
		this.bytes = JOB_WORDS * 4 + table * 4 + SLICES * 8 + mbCount * 7;
		this.address = allocate(this.bytes);
		let at = this.address + JOB_WORDS * 4;
		const take = (bytes: number): number => {
			at += bytes;
			return at - bytes;
		};
		const frames = take(table);
		const marks = take(table);
		const framesL1 = take(table);
		const marksL1 = take(table);
		const slices = take(SLICES * 8);
		const [cover, state, own, near, used, filter, scratch] = Array.from({ length: 7 }, () =>
			take(mbCount)
		);
		this.job = wordsAt(this.address, JOB_WORDS);
		this.frames = wordsAt(frames, table / 4);
		this.framesL1 = wordsAt(framesL1, table / 4);
		this.slices = wordsAt(slices, SLICES * 2);
		this.cover = bytesAt(cover, mbCount);
		this.own = bytesAt(own, mbCount);
		this.filter = bytesAt(filter, mbCount);
		this.scratchAt = scratch;
		// prettier-ignore
		this.job.set([
			cover, state, own, 0, 0, 0, frames, marks, slices, 0, MIN_QP, MAX_QP, 0, 0, near, used, filter,
			0, 0, 0, 0, 0, framesL1, marksL1
		]);
	}

	/** Encode what changes. `references` has each slice's L0 frames, optional `referencesL1` its L1 frames. */
	draw(
		picture: PictureSyntax,
		pps: PictureParameters,
		frame: Frame,
		references: ReadonlyArray<readonly Frame[]>,
		newest: readonly number[],
		patches: KernelPatches,
		referencesL1?: ReadonlyArray<readonly Frame[]>
	): void {
		const { job, frames, framesL1, slices } = this;
		frames.fill(0, 0, references.length * SLICE_REFS);
		framesL1.fill(0, 0, references.length * SLICE_REFS);
		for (const [slice, list] of references.entries()) {
			for (const [index, other] of list.entries())
				frames[slice * SLICE_REFS + index] = other.address;
			const list1 = referencesL1?.[slice];
			if (list1) {
				for (const [index, other] of list1.entries())
					framesL1[slice * SLICE_REFS + index] = other.address;
			}
			slices[slice * 2] = list.length > 0 ? 1 : 0;
			slices[slice * 2 + 1] = newest[slice];
		}
		job[3] = frame.plan === null ? 0 : frame.plan.drawn.byteOffset;
		job[4] = patches.address;
		job[5] = patches.count;
		job[9] = references.length;
		setParameters(pps);
		check(kernel().redraw(picture.address, this.address, frame.address));
	}

	/** Macroblocks outside the patches that the last `draw` encoded again. */
	get repaired(): number {
		return this.job[12];
	}
	/** Those of them that are stored as plain samples. */
	get stored(): number {
		return this.job[13];
	}
	/** The least margin around the expected changes that was enough since this was last set. */
	get margin(): number {
		return this.job[21];
	}
	set margin(value: number) {
		this.job[21] = value;
	}

	/** Find where the output needs the filter. */
	startFilter(picture: PictureSyntax, frame: Frame): MacroblockArea {
		const { job } = this;
		const expected = frame.plan === null ? 0 : frame.plan.changes.byteOffset;
		check(
			kernel().startFilter(picture.address, this.address, frame.address, expected, this.scratchAt)
		);
		return { x: job[17], y: job[18], width: job[19] - job[17], height: job[20] - job[18] };
	}

	/** Find where the output still differs from the source, both filtered. */
	endFilter(picture: PictureSyntax, frame: Frame): void {
		check(kernel().endFilter(picture.address, this.address, frame.address));
		frame.finish();
	}

	release(): void {
		release(this.address, this.bytes);
	}
}

/** Copy the macroblocks set in `only`, or all of them. */
export function copyMacroblocks(from: Planes, to: Planes, only?: Uint8Array): void {
	kernel().copyMacroblocks(planesAddress(from), planesAddress(to), only?.byteOffset ?? 0);
}
