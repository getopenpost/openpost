/**
 * Which decoded pictures P and B slices refer to (8.2.4 and 8.2.5), for frames only.
 *
 * `T` is whatever the caller keeps per picture: its planes, or its index in a group of pictures.
 * For each coded picture call `start` with its first slice header, `list` / `lists` for every
 * inter slice, then `finish` once it is decoded.
 */

import type { SequenceParameters, SliceHeader } from './stream-types.ts';

export interface ReferenceEntry<T> {
	/** Undefined for a frame number that was skipped. It takes room but is never predicted from. */
	picture: T | undefined;
	frameNum: number;
	poc: number;
	/** LongTermFrameIdx, -1 while the picture is a short-term reference. */
	longTerm: number;
}

export class ReferencePictures<T> {
	private references: Array<ReferenceEntry<T>> = [];
	private previousFrameNum = 0;
	private readonly maxFrameNum: number;
	private readonly capacity: number;
	private readonly gapsAllowed: boolean;

	constructor(
		sps: Pick<SequenceParameters, 'log2MaxFrameNum' | 'maxRefFrames' | 'gapsInFrameNumAllowed'>
	) {
		this.maxFrameNum = 1 << sps.log2MaxFrameNum;
		this.capacity = Math.max(1, sps.maxRefFrames);
		this.gapsAllowed = sps.gapsInFrameNumAllowed;
	}

	/** Whether a picture may still be predicted from. */
	uses(picture: T): boolean {
		return this.references.some((reference) => reference.picture === picture);
	}

	/** Locate a picture currently held in the DPB, or undefined if absent. */
	find(picture: T): Readonly<ReferenceEntry<T>> | undefined {
		return this.references.find((reference) => reference.picture === picture);
	}

	/** Current DPB entries, for inspecting reference frame numbers and marking targets. */
	entries(): readonly Readonly<ReferenceEntry<T>>[] {
		return this.references;
	}

	/** The picture that P-slice default RefPicList0[0] points to for `frameNum`, if any. */
	defaultFirstRef(frameNum: number): ReferenceEntry<T> | undefined {
		const shortTerm = this.references
			.filter((reference) => reference.longTerm < 0)
			.sort((a, b) => this.picNum(b, frameNum) - this.picNum(a, frameNum));
		if (shortTerm.length > 0) return shortTerm[0];
		const longTerm = this.references
			.filter((reference) => reference.longTerm >= 0)
			.sort((a, b) => a.longTerm - b.longTerm);
		return longTerm[0];
	}

	/** Forget everything at an IDR picture, and account for skipped frame numbers elsewhere. */
	start(header: SliceHeader): void {
		if (header.nalType === 5) {
			this.references = [];
			this.previousFrameNum = 0;
			return;
		}
		if (!this.gapsAllowed || header.frameNum === this.previousFrameNum) return;
		let skipped = (this.previousFrameNum + 1) % this.maxFrameNum;
		while (skipped !== header.frameNum) {
			this.slide(skipped);
			this.references.push({ picture: undefined, frameNum: skipped, poc: 0, longTerm: -1 });
			skipped = (skipped + 1) % this.maxFrameNum;
		}
	}

	/** List 0 of a P slice. Throws when an entry it can use is missing. Empty for I slices. */
	list(header: SliceHeader, poc = 0): T[] {
		if (header.type === 2) return [];
		return this.lists(header, poc)[0];
	}

	/** Lists 0 and 1 of a P or B slice (8.2.4.2 and 8.2.4.3). Both empty for I slices. */
	lists(header: SliceHeader, poc = 0): [T[], T[]] {
		if (header.type === 2) return [[], []];
		const current = header.frameNum;
		const shortTerm = this.references.filter((reference) => reference.longTerm < 0);
		const longTerm = this.references
			.filter((reference) => reference.longTerm >= 0)
			.sort((a, b) => a.longTerm - b.longTerm);
		if (header.type === 0) {
			const ordered = [...shortTerm].sort(
				(a, b) => this.picNum(b, current) - this.picNum(a, current)
			);
			const l0 = this.applyModifications(
				[...ordered, ...longTerm],
				header.numRefIdx,
				header.refListModifications,
				shortTerm,
				longTerm,
				current
			);
			return [l0, []];
		}
		const past = shortTerm.filter((r) => r.poc < poc).sort((a, b) => b.poc - a.poc);
		const future = shortTerm.filter((r) => r.poc >= poc).sort((a, b) => a.poc - b.poc);
		const initL0: Array<ReferenceEntry<T>> = [...past, ...future, ...longTerm];
		const initL1: Array<ReferenceEntry<T>> = [...future, ...past, ...longTerm];
		// 8.2.4.2.3: when initial L1 has >1 entries and matches initial L0, swap its first two.
		if (initL1.length > 1 && initL1.every((ref, i) => ref === initL0[i])) {
			[initL1[0], initL1[1]] = [initL1[1]!, initL1[0]!];
		}
		const l0 = this.applyModifications(
			initL0,
			header.numRefIdx,
			header.refListModifications,
			shortTerm,
			longTerm,
			current
		);
		const l1 = this.applyModifications(
			initL1,
			header.numRefIdxL1 ?? 0,
			header.refListModificationsL1 ?? [],
			shortTerm,
			longTerm,
			current
		);
		return [l0, l1];
	}

	private applyModifications(
		initial: readonly ReferenceEntry<T>[],
		activeCount: number,
		modifications: ReadonlyArray<[number, number]>,
		shortTerm: readonly ReferenceEntry<T>[],
		longTerm: readonly ReferenceEntry<T>[],
		current: number
	): T[] {
		const list: Array<ReferenceEntry<T> | undefined> = [...initial];
		list.length = activeCount;
		let predicted = current;
		let index = 0;
		for (const [operation, value] of modifications) {
			let picked: ReferenceEntry<T> | undefined;
			if (operation === 2) picked = longTerm.find((reference) => reference.longTerm === value);
			else {
				const step = operation === 0 ? -(value + 1) : value + 1;
				predicted = (predicted + step + this.maxFrameNum) % this.maxFrameNum;
				const picNum = predicted > current ? predicted - this.maxFrameNum : predicted;
				picked = shortTerm.find((reference) => this.picNum(reference, current) === picNum);
			}
			if (picked === undefined) throw new Error('A slice refers to a picture that is not there.');
			const rest = list.slice(index).filter((reference) => reference !== picked);
			list.splice(index, list.length - index, picked, ...rest);
			list.length = activeCount;
			index++;
		}
		return Array.from(list, (reference) => {
			if (reference?.picture === undefined)
				throw new Error('A slice refers to a picture that is not there.');
			return reference.picture;
		});
	}

	/** Mark references as the picture asks and keep it if it is one. */
	finish(header: SliceHeader, picture: T, poc = 0): void {
		this.previousFrameNum = header.frameNum;
		if (header.nalRefIdc === 0) return;
		const added: ReferenceEntry<T> = { picture, frameNum: header.frameNum, poc, longTerm: -1 };
		if (header.nalType === 5) {
			if (header.longTermReference) added.longTerm = 0;
		} else if (header.marking === undefined) this.slide(header.frameNum);
		else this.mark(header.marking, added);
		this.references.push(added);
		// Only a damaged stream marks too little, but it must not grow the buffer.
		while (this.references.length > this.capacity) this.references.shift();
	}

	private mark(
		operations: ReadonlyArray<[number, number, number]>,
		added: ReferenceEntry<T>
	): void {
		const current = added.frameNum;
		const shortTerm = (difference: number) =>
			this.references.find(
				(reference) =>
					reference.longTerm < 0 && this.picNum(reference, current) === current - (difference + 1)
			);
		const remove = (match: (reference: ReferenceEntry<T>) => boolean) => {
			this.references = this.references.filter((reference) => !match(reference));
		};
		for (const [operation, first, second] of operations) {
			if (operation === 1) {
				const target = shortTerm(first);
				remove((reference) => reference === target);
			} else if (operation === 2) remove((reference) => reference.longTerm === first);
			else if (operation === 3) {
				const target = shortTerm(first);
				remove((reference) => reference !== target && reference.longTerm === second);
				if (target !== undefined) target.longTerm = second;
			} else if (operation === 4) remove((reference) => reference.longTerm >= first);
			else if (operation === 5) {
				remove(() => true);
				added.frameNum = 0;
				added.poc = 0;
				this.previousFrameNum = 0;
			} else if (operation === 6) {
				remove((reference) => reference.longTerm === first);
				added.longTerm = first;
			}
		}
	}

	/** Make room for one more by dropping the oldest short-term reference. */
	private slide(current: number): void {
		while (this.references.length >= this.capacity) {
			let oldest: ReferenceEntry<T> | undefined;
			for (const reference of this.references)
				if (
					reference.longTerm < 0 &&
					(oldest === undefined || this.picNum(reference, current) < this.picNum(oldest, current))
				)
					oldest = reference;
			if (oldest === undefined) return;
			const dropped = oldest;
			this.references = this.references.filter((reference) => reference !== dropped);
		}
	}

	/** PicNum of a short-term frame, which is its FrameNumWrap. */
	private picNum(reference: ReferenceEntry<T>, current: number): number {
		return reference.frameNum > current
			? reference.frameNum - this.maxFrameNum
			: reference.frameNum;
	}
}
