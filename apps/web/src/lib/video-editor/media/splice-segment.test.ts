import { describe, expect, it } from 'vitest';
import { arrangeGroupPictures } from './splice-segment';

function pkt(timestamp: number) {
	return { data: new Uint8Array([Math.round(timestamp * 100)]), timestamp };
}

describe('arrangeGroupPictures', () => {
	it('places B-frame repeats after the latest preceding decode index in ascending display order', () => {
		// B-pyramid decode order: I(0), P(4), B_ref(2), B(1), B(3).
		const coded = [pkt(0), pkt(4 / 30), pkt(2 / 30), pkt(1 / 30), pkt(3 / 30)];
		// Repeat display pictures 0 (I), 1 (B1), 2 (B2), and 4 (P4).
		const advances = [true, false, true, false, true, false, true, true, false];
		const patches = Array.from({ length: advances.length }, () => []);

		const { pictures, outputFrames } = arrangeGroupPictures(advances, coded, patches);

		// Output frames assigned in display order:
		// disp 0 (I, dec 0): frame 0, repeat at frame 1 (after dec 0)
		// disp 1 (B1, dec 3): frame 2, repeat at frame 3 (after dec 3)
		// disp 2 (B2, dec 2): frame 4, repeat at frame 5 (after dec 3, right after B1's repeat)
		// disp 3 (B3, dec 4): frame 6
		// disp 4 (P4, dec 1): frame 7, repeat at frame 8 (after dec 4)
		expect(outputFrames).toEqual([0, 1, 7, 4, 2, 3, 5, 6, 8]);
		expect(
			pictures.map((p) => (p.packet === null ? `repeat(${p.repeatOf})` : `src(${p.displayOrder})`))
		).toEqual([
			'src(0)',
			'repeat(0)',
			'src(7)',
			'src(4)',
			'src(2)',
			'repeat(4)',
			'repeat(3)',
			'src(6)',
			'repeat(2)'
		]);
	});

	it('keeps decode and display order identical for non-reordered groups', () => {
		const coded = [pkt(0), pkt(1 / 30), pkt(2 / 30)];
		const advances = [true, true, false, true];
		const patches = Array.from({ length: advances.length }, () => []);

		const { pictures, outputFrames } = arrangeGroupPictures(advances, coded, patches);
		expect(outputFrames).toEqual([0, 1, 2, 3]);
		expect(pictures.map((p) => (p.packet === null ? p.repeatOf : -1))).toEqual([-1, -1, 1, -1]);
	});
});
