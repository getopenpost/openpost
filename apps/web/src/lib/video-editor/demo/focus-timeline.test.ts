import { expect, it } from 'vitest';
import { geometry } from './focus-geometry.ts';
import { focusAt, focusInterval, sourceBoundary } from './focus-timeline.ts';
import type { TimelineItem, FocusZoom } from '../project/types.ts';
const z: FocusZoom = {
	id: 'a',
	start: 0.503,
	end: 1,
	target: { x: 1, y: 0 },
	zoom: 2,
	motion: 'smooth'
};
const item: TimelineItem = {
	id: 'a',
	trackId: 'v',
	type: 'video',
	from: 12,
	durationInFrames: 120,
	label: '',
	sourceStart: 0,
	sourceEnd: 120,
	sourceFps: 30,
	sourceWidth: 1600,
	sourceHeight: 900,
	demo: { role: 'screen', focus: [z, { ...z, id: 'b', start: 1, end: 2, target: { x: 0, y: 1 } }] }
};
const sample = (t: number) => focusAt(item, 30, t, geometry(item, 1600, 900));
it('aligns a non-grid start, pre-aims, retargets and holds on release independent of seek order', () => {
	const middle = sample(1.1);
	expect(sample(0.502).amount).toBe(1);
	expect(sample(0.503).center).toEqual(z.target);
	expect(sample(1).amount).toBeGreaterThan(1.99);
	expect(sample(1).center.x).toBe(1);
	expect(middle.center.x).toBeGreaterThan(0);
	expect(middle.center.x).toBeLessThan(1);
	expect(sample(2.15).center).toEqual(sample(2).center);
	expect(sample(3.9).amount).toBe(1);
	expect(sample(1.1)).toEqual(middle);
});
it('does not pre-aim visible travel on portrait cover', () => {
	const portrait: TimelineItem = {
		...item,
		transform: { width: 900, height: 1600 },
		demo: { role: 'screen', focus: [{ ...z, zoom: 4 }], framing: 'follow-focus' }
	};
	expect(focusAt(portrait, 30, z.start, geometry(portrait, 900, 1600)).center).toEqual({
		x: 0.5,
		y: 0
	});
});
it('uses reversed exclusive boundaries and the persisted speed curve', () => {
	const reversed = { ...item, isReversed: true, speed: 2, durationInFrames: 60 };
	expect(focusInterval(reversed, { ...z, start: 1, end: 3 }, 30)).toEqual({ start: 0.5, end: 1.5 });
	const ramp: TimelineItem = {
		...item,
		speedRamp: [
			{ id: 'one', sourceFrame: 0, speed: 1, easing: 'linear' },
			{ id: 'two', sourceFrame: 120, speed: 2, easing: 'linear' }
		]
	};
	const a = focusInterval(ramp, z, 30);
	expect(a.end).toBeLessThan(1);
	expect(sourceBoundary(ramp, a.end * 30, 30)).toBeCloseTo(1, 5);
});
it('cuts exactly at instant boundaries', () => {
	const cut: TimelineItem = {
		...item,
		demo: { role: 'screen', focus: [{ ...z, motion: 'instant' }] }
	};
	const at = (t: number) => focusAt(cut, 30, t, geometry(cut, 1600, 900)).amount;
	expect([at(0.5029), at(0.503), at(0.9999), at(1)]).toEqual([1, 2, 2, 1]);
});
