import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import { isSmallCover, isSmallVideoCover } from './picture-layers';
import {
	blendPicturePatch,
	createPicturePatch,
	PatchMemory,
	translatePicturePatch,
	type PlanarPicture
} from './planar-picture';

const BASE_VIDEO: TimelineItem = {
	id: 'pip-1',
	trackId: 'v2',
	from: 0,
	durationInFrames: 90,
	label: 'Camera PiP',
	type: 'video',
	mediaId: 'cam2',
	sourceStart: 0,
	sourceEnd: 90,
	sourceFps: 30,
	transform: { x: 1400, y: 740, width: 480, height: 270 }
};

describe('small PiP video cover detection', () => {
	it('accepts plain PiP video clips up to 35% of the canvas', () => {
		// 480x270 on 1920x1080 = 6.25% of canvas
		expect(isSmallVideoCover(BASE_VIDEO, 1920, 1080)).toBe(true);
		expect(isSmallCover(BASE_VIDEO, 1920, 1080)).toBe(true);
		// Scaled down full-frame source: 1920*0.5 x 1080*0.5 = 25% of canvas
		const scaled: TimelineItem = {
			...BASE_VIDEO,
			transform: { x: 100, y: 100, width: 1920, height: 1080, scaleX: 0.5, scaleY: 0.5 }
		};
		expect(isSmallVideoCover(scaled, 1920, 1080)).toBe(true);
	});

	it('refuses oversized, effected, masked, or unknown-field PiP video covers', () => {
		const large: TimelineItem = {
			...BASE_VIDEO,
			transform: { x: 0, y: 0, width: 1400, height: 800 } // ~54%
		};
		expect(isSmallVideoCover(large, 1920, 1080)).toBe(false);
		expect(isSmallCover(large, 1920, 1080)).toBe(false);

		const withEffect: TimelineItem = {
			...BASE_VIDEO,
			effects: [
				{
					id: 'fx1',
					type: 'gpu',
					effectId: 'gpu-exposure',
					enabled: true,
					params: { exposure: 0.2, offset: 0, gamma: 1 }
				}
			]
		};
		expect(isSmallVideoCover(withEffect, 1920, 1080)).toBe(false);

		// SAFETY: tests intentionally construct a video cover carrying an unknown future field to verify fail-closed rejection.
		const withSteady = { ...BASE_VIDEO, steady: { strength: 0.4 } } as TimelineItem;
		expect(isSmallVideoCover(withSteady, 1920, 1080)).toBe(false);

		// Without canvas dimensions, video items are never treated as covers.
		expect(isSmallCover(BASE_VIDEO)).toBe(false);
	});
});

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
