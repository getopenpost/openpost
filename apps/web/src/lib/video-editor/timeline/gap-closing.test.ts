import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import { holeLeftBy, stillsKeptOverGap } from './gap-closing';

const clip = (id: string, from: number, to: number, trackId = 'v1'): TimelineItem => ({
	id,
	trackId,
	from,
	durationInFrames: to - from,
	label: id,
	type: 'video'
});
const cut = [clip('a', 0, 60), clip('b', 60, 120), clip('c', 120, 180)];

describe('holes a trim or a delete leaves', () => {
	it('finds the black start after the first clip is trimmed', () => {
		expect(holeLeftBy(cut, [clip('a', 20, 60), cut[1]!, cut[2]!], 'v1')).toEqual({
			start: 0,
			end: 20
		});
	});

	it('finds the hole a deleted clip leaves, and nothing after the last one', () => {
		expect(holeLeftBy(cut, [cut[0]!, cut[2]!], 'v1')).toEqual({ start: 60, end: 120 });
		expect(holeLeftBy(cut, [cut[0]!, cut[1]!], 'v1')).toBeNull();
	});

	it('leaves clips alone that someone moved, placed or closed up', () => {
		expect(holeLeftBy(cut, [cut[0]!, cut[1]!, clip('c', 150, 210)], 'v1')).toBeNull();
		expect(holeLeftBy(cut, [cut[0]!, clip('b', 60, 120, 'v2'), cut[2]!], 'v1')).toBeNull();
		expect(holeLeftBy(cut, [...cut, clip('d', 240, 300)], 'v1')).toBeNull();
		expect(holeLeftBy(cut, [cut[0]!, clip('c', 60, 120)], 'v1')).toBeNull();
	});

	it('does not bring up a hole that was there before', () => {
		const before = [cut[0]!, cut[2]!];
		expect(holeLeftBy(before, [cut[0]!, clip('c', 120, 170)], 'v1')).toBeNull();
	});
});

describe('stills over a gap that closes', () => {
	const main = [clip('a', 30, 60), clip('b', 60, 120)];
	const still = (id: string, from: number, to: number): TimelineItem => ({
		...clip(id, from, to, 'v2'),
		type: 'text'
	});
	const kept = (items: TimelineItem[]) =>
		stillsKeptOverGap([...main, ...items], 'v1', { start: 0, end: 30 });

	it('keeps a title whole and ends a logo with the shorter video', () => {
		expect(kept([still('title', 0, 30)])).toEqual([{ id: 'title', durationInFrames: 30 }]);
		expect(kept([still('logo', 0, 120)])).toEqual([{ id: 'logo', durationInFrames: 90 }]);
	});

	it('makes room for the next title, and leaves clips and sounds to the cut', () => {
		expect(kept([still('one', 10, 40), still('two', 50, 80)])).toEqual([
			{ id: 'one', durationInFrames: 10 }
		]);
		expect(kept([still('one', 0, 30), still('two', 30, 60)])).toEqual([]);
		expect(kept([clip('overlay', 0, 30, 'v2')])).toEqual([]);
	});
});
