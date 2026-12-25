import { describe, expect, it } from 'vitest';
import {
	dirtyRegions,
	dirtyToUnchanged,
	markPixelRectDirty,
	markRegionDirty
} from './damage-rects';

describe('damage-rects', () => {
	it('returns empty when no macroblocks are dirty', () => {
		const dirty = new Uint8Array(120 * 68);
		expect(dirtyRegions(dirty, 120, 68, 1920, 1080)).toEqual([]);
		expect(dirtyToUnchanged(dirty, new Uint8Array(dirty.length))).toBe(0);
	});

	it('separates distant dirty clusters into disjoint macroblock-aligned regions', () => {
		const mbW = 120;
		const mbH = 68;
		const dirty = new Uint8Array(mbW * mbH);
		// Simulate two podcast cameras at left and right.
		markPixelRectDirty(dirty, mbW, mbH, { x: 200, y: 200, width: 384, height: 360 });
		markPixelRectDirty(dirty, mbW, mbH, { x: 1300, y: 200, width: 384, height: 360 });
		const regions = dirtyRegions(dirty, mbW, mbH, 1920, 1080);
		expect(regions.length).toBe(2);
		for (const r of regions) {
			expect(r.left % 16).toBe(0);
			expect(r.top % 16).toBe(0);
			expect(r.right <= 1920).toBe(true);
			expect(r.bottom <= 1080).toBe(true);
		}
		// Strictly disjoint.
		const [a, b] = regions;
		expect(a!.right <= b!.left || b!.right <= a!.left).toBe(true);
	});

	it('covers every dirty macroblock with strictly disjoint regions for U-shapes and many spots', () => {
		const mbW = 40;
		const mbH = 30;
		const dirty = new Uint8Array(mbW * mbH);
		// U-shape + scattered spots (more than maxRects = 8).
		markRegionDirty(dirty, mbW, mbH, 16, 16, 48, 200);
		markRegionDirty(dirty, mbW, mbH, 128, 16, 160, 200);
		markRegionDirty(dirty, mbW, mbH, 16, 176, 160, 200);
		for (let i = 0; i < 12; i++) {
			const x = (i % 4) * 140 + 200;
			const y = Math.floor(i / 4) * 120 + 16;
			if (x + 16 <= 640 && y + 16 <= 480) {
				markRegionDirty(dirty, mbW, mbH, x, y, x + 16, y + 16);
			}
		}
		const regions = dirtyRegions(dirty, mbW, mbH, 640, 480, 6);
		expect(regions.length).toBeGreaterThan(0);
		expect(regions.length).toBeLessThanOrEqual(6);
		// Every pair is disjoint.
		for (let i = 0; i < regions.length; i++) {
			for (let j = i + 1; j < regions.length; j++) {
				const a = regions[i]!;
				const b = regions[j]!;
				const overlaps =
					a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
				expect(overlaps).toBe(false);
			}
		}
		// Every dirty MB is covered by one region.
		for (let my = 0; my < mbH; my++) {
			for (let mx = 0; mx < mbW; mx++) {
				if (dirty[my * mbW + mx] === 0) continue;
				const px = mx * 16;
				const py = my * 16;
				const covered = regions.some(
					(r) => px >= r.left && px < r.right && py >= r.top && py < r.bottom
				);
				expect(covered).toBe(true);
			}
		}
	});

	it('converts dirty mask to unchanged hints accurately', () => {
		const dirty = new Uint8Array([0, 1, 0, 1, 1, 0]);
		const unchanged = new Uint8Array(6);
		const count = dirtyToUnchanged(dirty, unchanged);
		expect(count).toBe(3);
		expect(Array.from(unchanged)).toEqual([1, 0, 1, 0, 0, 1]);
	});
});
