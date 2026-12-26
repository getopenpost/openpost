import { describe, expect, it } from 'vitest';
import {
	blendPicturePatch,
	createPicturePatch,
	PatchMemory,
	translatePicturePatch,
	type PlanarPicture
} from './planar-picture';

describe('translatePicturePatch', () => {
	it('shifts patch coordinates by even pixels with identical blended output and independent buffers', () => {
		const w = 16;
		const h = 16;
		const rgba = new Uint8ClampedArray(w * h * 4);
		for (let i = 0; i < w * h; i++) {
			rgba[i * 4] = 220;
			rgba[i * 4 + 1] = 110;
			rgba[i * 4 + 2] = 60;
			rgba[i * 4 + 3] = 200;
		}
		const memory = new PatchMemory();
		const patchA = createPicturePatch(rgba, { x: 8, y: 12, width: w, height: h }, memory)!;
		const patchB = translatePicturePatch(patchA, 14, 10, memory);
		expect(patchB.x).toBe(22);
		expect(patchB.y).toBe(22);
		expect(patchB.width).toBe(patchA.width);
		expect(patchB.height).toBe(patchA.height);
		expect(patchB.luma.buffer).not.toBe(patchA.luma.buffer);
		expect(patchB.luma).toEqual(patchA.luma);
		expect(patchB.u).toEqual(patchA.u);
		expect(patchB.v).toEqual(patchA.v);

		// Blending translated patch matches a patch freshly created at the new position.
		const direct = createPicturePatch(rgba, { x: 22, y: 22, width: w, height: h }, memory)!;
		const pic1: PlanarPicture = {
			format: 'I420',
			width: 64,
			height: 64,
			data: new Uint8Array((64 * 64 * 3) / 2).fill(128)
		};
		const pic2: PlanarPicture = {
			format: 'I420',
			width: 64,
			height: 64,
			data: new Uint8Array((64 * 64 * 3) / 2).fill(128)
		};
		blendPicturePatch(pic1, patchB);
		blendPicturePatch(pic2, direct);
		expect(pic1.data).toEqual(pic2.data);

		memory.give(patchA);
		memory.give(patchB);
		memory.give(direct);
	});
});
