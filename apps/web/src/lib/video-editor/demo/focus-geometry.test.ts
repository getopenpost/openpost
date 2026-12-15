import { it, expect } from 'vitest';
import { geometry, viewport, travel, mapCanvas, toSlot } from './focus-geometry.ts';
import type { TimelineItem } from '../project/types.ts';
const item: TimelineItem = {
	id: 'a',
	trackId: 'v',
	type: 'video',
	from: 0,
	durationInFrames: 30,
	label: '',
	sourceWidth: 1920,
	sourceHeight: 1080
};
it('keeps every corner at the edge of a matching slot', () => {
	const g = geometry(item, 1920, 1080);
	for (const x of [0, 1])
		for (const y of [0, 1]) {
			const p = { x, y };
			const v = viewport(g, 2, travel(g, p, 2));
			expect(v.window).toEqual({ x: x / 2, y: y / 2, width: 0.5, height: 0.5 });
			expect(toSlot(v, p)).toEqual({ x: x * 1920, y: y * 1080 });
		}
});
it('resolves crop before zoom, maps flips and keeps portrait travel visible', () => {
	const g = geometry(
		{
			...item,
			crop: { top: 0, bottom: 0, left: 0.25, right: 0.25 },
			transform: { width: 540, height: 960 },
			demo: { role: 'screen', framing: 'follow-focus' }
		},
		540,
		960
	);
	const v = viewport(g, 1, { x: 1, y: 1 });
	expect(v.window.x + v.window.width).toBeCloseTo(0.75);
	expect(v.preAimX).toBe(false);
	expect(v.preAimY).toBe(true);
	expect(mapCanvas(g, { flipHorizontal: true }, 540, 960, { x: 0, y: 0 })).toEqual({
		x: 540,
		y: 0
	});
	expect(viewport(g, 1.1, { x: 1, y: 1 }).window).toEqual(v.window);
});
