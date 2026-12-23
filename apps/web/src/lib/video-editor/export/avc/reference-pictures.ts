/**
 * Which decoded pictures P slices refer to (8.2.4 and 8.2.5), for frames only.
 *
 * `T` is whatever the caller keeps per picture: its planes, or its index in a group of pictures.
 * For each coded picture call `start` with its first slice header, `list` for every P slice, then
 * `finish` once it is decoded.
 */

import type { SequenceParameters, SliceHeader } from './stream-types.ts';

interface Reference<T> {
	/** Undefined for a frame number that was skipped. It takes room but is never predicted from. */
	picture: T | undefined;
	frameNum: number;
	/** LongTermFrameIdx, -1 while the picture is a short-term reference. */
	longTerm: number;
}

export class ReferencePictures<T> {
	private references: Array<Reference<T>> = [];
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
			this.references.push({ picture: undefined, frameNum: skipped, longTerm: -1 });
			skipped = (skipped + 1) % this.maxFrameNum;
		}
	}

	/** List 0 of a slice. Throws when an entry it can use is missing. Empty for I slices. */
	list(header: SliceHeader): T[] {
		if (header.type !== 0) return [];
		const current = header.frameNum;
		const shortTerm = this.references
			.filter((reference) => reference.longTerm < 0)
			.sort((a, b) => this.picNum(b, current) - this.picNum(a, current));
		const longTerm = this.references
			.filter((reference) => reference.longTerm >= 0)
			.sort((a, b) => a.longTerm - b.longTerm);
		const list: Array<Reference<T> | undefined> = [...shortTerm, ...longTerm];
		list.length = header.numRefIdx;

		let predicted = current;
		let index = 0;
		for (const [operation, value] of header.refListModifications) {
			let picked: Reference<T> | undefined;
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
			list.length = header.numRefIdx;
			index++;
		}
		return Array.from(list, (reference) => {
			if (reference?.picture === undefined)
				throw new Error('A slice refers to a picture that is not there.');
			return reference.picture;
		});
	}

	/** Mark references as the picture asks and keep it if it is one. */
	finish(header: SliceHeader, picture: T): void {
		this.previousFrameNum = header.frameNum;
		if (header.nalRefIdc === 0) return;
		const added: Reference<T> = { picture, frameNum: header.frameNum, longTerm: -1 };
		if (header.nalType === 5) {
			if (header.longTermReference) added.longTerm = 0;
		} else if (header.marking === undefined) this.slide(header.frameNum);
		else this.mark(header.marking, added);
		this.references.push(added);
		// Only a damaged stream marks too little, but it must not grow the buffer.
		while (this.references.length > this.capacity) this.references.shift();
	}

	private mark(operations: ReadonlyArray<[number, number, number]>, added: Reference<T>): void {
		const current = added.frameNum;
		const shortTerm = (difference: number) =>
			this.references.find(
				(reference) =>
					reference.longTerm < 0 && this.picNum(reference, current) === current - (difference + 1)
			);
		const remove = (match: (reference: Reference<T>) => boolean) => {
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
			let oldest: Reference<T> | undefined;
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
	private picNum(reference: Reference<T>, current: number): number {
		return reference.frameNum > current
			? reference.frameNum - this.maxFrameNum
			: reference.frameNum;
	}
}
