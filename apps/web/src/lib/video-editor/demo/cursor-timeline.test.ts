import { expect, it } from 'vitest';
import { parseCursor, checkPointerBudget } from './cursor-import.ts';
import { cursorDefaults, cursorAt, cursorSpring, rejectShake } from './cursor-timeline.ts';
const view = {
	slot: { x: 0, y: 0, width: 100, height: 100 },
	window: { x: 0, y: 0, width: 1, height: 1 },
	preAimX: true,
	preAimY: true
};
it('interpolates missing Cap click positions, preserving button timing', () => {
	const track = parseCursor(
		JSON.stringify({
			moves: [
				{ process_time_ms: 0, x: 0, y: 0.5 },
				{ process_time_ms: 200, x: 1, y: 0.5 }
			],
			clicks: [{ process_time_ms: 100, cursor_down: true }]
		})
	);
	expect(track.buttons[0]).toMatchObject({ time: 0.1, x: 0.5, y: 0.5, down: true });
	expect(cursorAt(cursorDefaults, track, 0.1, view, 100)).toMatchObject({
		x: 50,
		y: 50,
		ring: { progress: 0 }
	});
	expect(cursorSpring(true, false).k).toBeGreaterThan(cursorSpring(false, true).k);
	expect(cursorSpring(false, true).k).toBeGreaterThan(cursorSpring(false, false).k);
});
it('normalizes OpenPost pixel samples and rejects unsafe values and oversized projects', () => {
	const track = parseCursor(
		JSON.stringify({ width: 200, height: 100, samples: [{ time: 0, x: 20, y: 80 }] })
	);
	expect(track.samples[0]).toMatchObject({ x: 0.1, y: 0.8 });
	expect(() => parseCursor('{"samples":[{"time":0,"x":1e999,"y":0}]}')).toThrow();
	expect(() => checkPointerBudget(Array(30000).fill(track))).toThrow(RangeError);
});
it('decimates, removes shake, compensates for lag and scales about the hotspot', () => {
	const samples = Array.from({ length: 121 }, (_, i) => ({ time: i / 120, x: i / 120, y: 0.5 }));
	const track = parseCursor(JSON.stringify({ samples }));
	expect(track.samples.length).toBeLessThanOrEqual(62);
	expect(
		rejectShake(
			[
				{ x: 0, y: 0, time: 0 },
				{ x: 0.01, y: 0, time: 0.04 },
				{ x: 0, y: 0, time: 0.08 }
			],
			[]
		)
	).toHaveLength(2);
	const a = cursorAt(cursorDefaults, track, 0.6, view, 100)!;
	const b = cursorAt({ ...cursorDefaults, size: 3 }, track, 0.6, view, 100)!;
	expect(Math.abs(a.x - 60)).toBeLessThan(3);
	expect(b.x).toBe(a.x);
	expect(b.size).toBe(2 * a.size);
});

it('interpolates widely spaced manual keyframes without anticipating imported idle gaps', () => {
	const points = [
		{ id: 'a', time: 0, x: 0, y: 0 },
		{ id: 'b', time: 4, x: 1, y: 0 }
	];
	expect(cursorAt({ ...cursorDefaults, points }, undefined, 2, view, 100)?.x).toBeCloseTo(50);
	expect(cursorAt(cursorDefaults, { id: 't', samples: points, buttons: [] }, 2, view, 100)?.x).toBe(
		0
	);
});
