import { expect, it } from 'vitest';
import { demoLayout, demoLayouts, roles, cameraTransform } from './demo-layout.ts';
import type { TimelineItem } from '../project/types.ts';
const main: TimelineItem = {
	type: 'video',
	id: 's',
	trackId: 'a',
	from: 0,
	durationInFrames: 90,
	label: 'Camera',
	linkedGroupId: 'pair'
};
const cam = { ...main, id: 'c', label: 'Screen' };
it('pairs overlapping capture roles by linked group regardless of label', () => {
	expect(
		roles([{ ...cam, id: 'other', linkedGroupId: 'different' }, cam, main], (i) =>
			i.id === 's' ? 'screen' : 'camera'
		)
	).toEqual({ screen: main, camera: cam });
	expect(
		roles([main, { ...cam, from: 90 }], (i) => (i.id === 's' ? 'screen' : 'camera')).camera
	).toBeUndefined();
});
it.each(demoLayouts)('places %s in the canvas', (preset) => {
	const edits = demoLayout(preset, 1080, 1920, main, cam);
	expect(edits[0].id).toBe('s');
	expect(edits[0].patch.transform?.width).toBeLessThanOrEqual(1080);
	expect(edits.length).toBe(
		['round-camera', 'portrait-split', 'screen-camera'].includes(preset) ? 2 : 1
	);
});
it('keeps the camera corner fixed at half activity', () => {
	const t = cameraTransform(
		{ width: 200, height: 100, x: 20, y: 10 },
		{ role: 'camera', screenItemId: 's', scaleDuringZoom: 0.6, pivot: { x: 1, y: 1 } },
		0.5
	);
	expect(t.scaleX).toBe(0.8);
	expect(t.x! + 100 * t.scaleX!).toBeCloseTo(120);
	expect(t.y! + 50 * t.scaleY!).toBeCloseTo(60);
});
