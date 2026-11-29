import { describe, expect, it } from 'vitest';
import {
	fractionFromPixels,
	layoutBucket,
	resolvePanelFractions,
	resolvePanelLayout,
	storedPanelFractionsSchema,
	type PanelFractions
} from './panel-sizing';

const RAIL = 44;
const HEADER = 48;

function layout(width: number, height: number, fractions?: Partial<PanelFractions>) {
	const bucket = layoutBucket(width);
	return resolvePanelLayout({
		viewportWidth: width,
		workAreaHeight: height - HEADER,
		fractions: { ...resolvePanelFractions({}, bucket), ...fractions },
		railWidth: RAIL,
		assetsCollapsed: false,
		inspectorCollapsed: false
	});
}

function previewWidth(width: number, result: ReturnType<typeof layout>): number {
	return width - RAIL - result.assets - result.inspector;
}

describe('editor panel sizing', () => {
	it('buckets windows below 1366, up to 1919 and from 1920', () => {
		expect([1280, 1365, 1366, 1919, 1920, 2560].map(layoutBucket)).toEqual([
			'compact',
			'compact',
			'standard',
			'standard',
			'wide',
			'wide'
		]);
	});

	it('keeps at least 40% of a 1280x800 window for the preview', () => {
		const result = layout(1280, 800);
		expect(previewWidth(1280, result)).toBeGreaterThanOrEqual(512);
		expect(result.assets).toBeGreaterThanOrEqual(260);
		expect(result.inspector).toBeGreaterThanOrEqual(280);
	});

	it('opens the inspector wide enough for labels at 1440 and 1920, and keeps 1280 usable', () => {
		expect(layout(1440, 900).inspector).toBeGreaterThanOrEqual(360);
		expect(layout(1920, 1080).inspector).toBeGreaterThanOrEqual(380);
		expect(layout(1920, 1080).inspector).toBeLessThanOrEqual(400);
		expect(layout(1280, 800).inspector).toBeGreaterThanOrEqual(330);
	});

	it('shrinks oversized stored panels so the preview keeps its share', () => {
		const result = layout(1280, 800, { assets: 0.5, inspector: 0.5 });
		expect(previewWidth(1280, result)).toBeGreaterThanOrEqual(512);
		expect(result.assetsBounds.max + result.inspector + RAIL).toBeLessThanOrEqual(1280 - 512);
	});

	it('gives large screens wider panels and a taller timeline', () => {
		const laptop = layout(1440, 900);
		const desktop = layout(2560, 1440);
		expect(desktop.assets).toBeGreaterThan(laptop.assets);
		expect(desktop.inspector).toBeGreaterThan(laptop.inspector);
		expect(desktop.timeline).toBeGreaterThan(laptop.timeline);
		expect(previewWidth(2560, desktop)).toBeGreaterThan(1500);
	});

	it('scales the timeline with the window height within its bounds', () => {
		expect(layout(1280, 800).timeline).toBe(Math.round(0.42 * 752));
		const tall = layout(1440, 900, { timeline: 0.9 });
		expect(tall.timeline).toBe(tall.timelineBounds.max);
		expect(900 - HEADER - tall.timeline).toBeGreaterThanOrEqual(240);
	});

	it('round-trips a dragged size through the stored fraction', () => {
		const fraction = fractionFromPixels('assets', 320, 1440);
		const result = layout(1440, 900, { assets: fraction });
		expect(result.assets).toBe(320);
	});

	it('ignores malformed stored fractions', () => {
		expect(
			storedPanelFractionsSchema.parse({
				compact: { assets: 'wide', timeline: 0.5 },
				standard: null,
				other: { assets: 0.3 }
			})
		).toEqual({ compact: { timeline: 0.5 } });
	});
});
