import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import {
	mergeVerticalBand,
	opaqueFullWidthBand,
	opaqueInnerBand,
	solidRectangleShapeColour,
	subtractVerticalBand
} from './planar-fast-paths';
import type { PictureLayer } from './video-picture-composer';

function shapeItem(overrides: Partial<TimelineItem> = {}): TimelineItem {
	// SAFETY: test fixture supplies all shape fields read by planar fast-path helpers.
	return {
		id: 'bg',
		type: 'shape',
		trackId: 'v0',
		from: 0,
		durationInFrames: 30,
		label: 'Background',
		shapeType: 'rectangle',
		fillColor: '#26324a',
		transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0, opacity: 1 },
		...overrides
	} as TimelineItem;
}

describe('planar-fast-paths', () => {
	it('recognizes plain opaque solid-fill rectangle shapes and rejects others', () => {
		expect(solidRectangleShapeColour(shapeItem())).toBe('#26324a');
		expect(solidRectangleShapeColour(shapeItem({ fillColor: undefined }))).toBe('#f97316');
		expect(solidRectangleShapeColour(shapeItem({ shapeType: 'circle' }))).toBeNull();
		expect(solidRectangleShapeColour(shapeItem({ shapeCornerRadius: 12 }))).toBeNull();
		expect(solidRectangleShapeColour(shapeItem({ fillType: 'linear' }))).toBeNull();
		expect(solidRectangleShapeColour(shapeItem({ fillEnabled: false }))).toBeNull();
		expect(solidRectangleShapeColour(shapeItem({ strokeWidth: 4 }))).toBeNull();
		expect(solidRectangleShapeColour(shapeItem({ strokeEnabled: false, strokeWidth: 4 }))).toBe(
			'#26324a'
		);
		expect(solidRectangleShapeColour(shapeItem({ fillColor: 'rgba(1,2,3,0.5)' }))).toBeNull();
		expect(
			solidRectangleShapeColour(shapeItem({ transform: { rotation: 15, width: 100, height: 100 } }))
		).toBeNull();
	});

	it('computes strictly opaque even-aligned middle bands for rounded-corner layers', () => {
		// Tutorial screen: 1651.2 x 928.8 centered in 1920x1080 with cornerRadius 24.
		const edges = { left: 134.4, top: 75.6, right: 1785.6, bottom: 1004.4 };
		const region = { left: 134, top: 74, right: 1786, bottom: 1004 };
		const box = { x: 134.4, y: 75.6, width: 1651.2, height: 928.8 };
		expect(opaqueInnerBand(edges, region, box, 24)).toEqual({
			midTop: 100,
			midBottom: 980,
			innerLeft: 136,
			innerRight: 1784
		});
		// Circular camera bubble (300x300, radius 150) has no opaque middle band.
		const circleEdges = { left: 1400, top: 700, right: 1700, bottom: 1000 };
		const circleBox = { x: 1400, y: 700, width: 300, height: 300 };
		expect(opaqueInnerBand(circleEdges, circleEdges, circleBox, 150)).toBeNull();
	});

	it('detects full-width opaque horizontal bands and splits occluded regions cleanly', () => {
		// Blurred project front layer: 1080x608 centered in 1080x1920.
		// SAFETY: opaqueFullWidthBand inspects geometry and opaque flag, never bitmap pixels.
		const dummyBitmap = {} as ImageBitmap;
		// SAFETY: fixture supplies all TimelineItem fields read by planarPlacement.
		const item = {
			id: 'front',
			type: 'video',
			trackId: 'front',
			from: 0,
			durationInFrames: 30,
			label: 'Front',
			transform: { x: 0, y: 0, width: 1080, height: 608 }
		} as TimelineItem;
		const front: PictureLayer = {
			source: { source: dummyBitmap, width: 1920, height: 1080, opaque: true },
			item,
			alpha: 1
		};
		const band = opaqueFullWidthBand(front, 1080, 1920);
		expect(band).toEqual({ top: 656, bottom: 1264 });

		const whole = { left: 0, top: 0, right: 1080, bottom: 1920 };
		expect(subtractVerticalBand(whole, band)).toEqual([
			{ left: 0, top: 0, right: 1080, bottom: 656 },
			{ left: 0, top: 1264, right: 1080, bottom: 1920 }
		]);
		expect(mergeVerticalBand({ top: 656, bottom: 1264 }, { top: 1200, bottom: 1500 })).toEqual({
			top: 656,
			bottom: 1500
		});
	});
});
