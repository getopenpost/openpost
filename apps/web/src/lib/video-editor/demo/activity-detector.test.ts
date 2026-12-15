import { expect, it } from 'vitest';
import { analyzeActivityFrames } from './activity-detector.ts';
function frames(pixel: (x: number, y: number, n: number) => number) {
	return Array.from({ length: 18 }, (_, n) => ({
		width: 96,
		height: 64,
		data: Uint8Array.from({ length: 96 * 64 }, (_, i) => pixel(i % 96, Math.floor(i / 96), n))
	}));
}
it.each([
	[24, 24],
	[16, 8]
])('detects a persistent menu or dropdown %i by %i', (w, h) => {
	const results = analyzeActivityFrames(
		frames((x, y, n) => (n >= 4 && x >= 32 && x < 32 + w && y >= 16 && y < 16 + h ? 220 : 0))
	);
	expect(results).toHaveLength(1);
	expect(results[0].region).toMatchObject({ x: 1 / 3, y: 0.25 });
	expect(results[0].end - results[0].start).toBeGreaterThanOrEqual(1.19);
});
it('rejects static content, global cuts, blinking carets and a moving webcam', () => {
	for (const data of [
		frames(() => 100),
		frames((_x, _y, n) => (n < 5 ? 0 : 255)),
		frames((x, y, n) => (x === 20 && y < 10 && n % 4 < 2 ? 255 : 0)),
		frames((x, y, n) => (x > 75 && y > 44 ? (n % 2) * 255 : 0))
	])
		expect(analyzeActivityFrames(data)).toEqual([]);
});
it('rejects a translated texture inside a scrolling pane', () => {
	const data = frames((x, y, n) =>
		x >= 16 && x < 64 && y >= 8 && y < 48 ? (x * 77 + (y + (n >= 5 ? 4 : 0)) * 31) % 255 : 0
	);
	expect(analyzeActivityFrames(data)).toEqual([]);
});
