import { describe, expect, it } from 'vitest';
import {
	ImageEditorRasterCache,
	buildAlphaStrokeCacheKey,
	buildEraseMaskCacheKey,
	buildGradientBackgroundCacheKey,
	buildInnerShadowCacheKey,
	buildPaintCacheKey,
	buildVectorStrokeCacheKey,
	layerDecorationNeedsRebuild,
	layersRenderEqual,
	pageBackgroundEqual
} from './render-cache';
import { defaultImageAdjustments, defaultTransform } from './document';
import type { ImageEditorGradientValue, ImageEditorLayer } from './types';

function cardLayer(overrides: Partial<ImageEditorLayer> = {}): ImageEditorLayer {
	return {
		id: 'shape-1',
		type: 'shape',
		name: 'Shape',
		visible: true,
		locked: false,
		opacity: 1,
		transform: defaultTransform(120, 80, 10, 20),
		shape: {
			kind: 'rounded_rectangle',
			fill: '#f97316',
			stroke: '#111827',
			stroke_width: 2,
			radius: 12
		},
		effects: {
			blend_mode: 'normal',
			stroke: { color: '#ffffff', opacity: 1, width: 4, position: 'outside' },
			inner_shadow: { color: '#000000', opacity: 0.3, blur: 10, angle: 45, distance: 4 }
		},
		...overrides
	};
}

describe('ImageEditorRasterCache', () => {
	it('reuses cached bitmaps on hit, enforces strict pixel budget, and releases on clear', () => {
		const cache = new ImageEditorRasterCache(200, 10);
		let created = 0;
		const make = (w: number, h: number) => () => {
			created += 1;
			// SAFETY: unit test stub supplying only the canvas width/height fields inspected by ImageEditorRasterCache.
			return { width: w, height: h } as HTMLCanvasElement;
		};
		const a = cache.getOrCreate('a', make(10, 10)); // 100 px
		const a2 = cache.getOrCreate('a', make(10, 10));
		expect(a2).toBe(a);
		expect(created).toBe(1);

		const b = cache.getOrCreate('b', make(10, 10)); // 200 px total
		// Refresh 'a' so 'b' becomes LRU
		cache.getOrCreate('a', make(10, 10));
		cache.getOrCreate('c', make(10, 10)); // evicts 'b'

		// Eviction drops only the cache reference so live objects holding 'b' keep drawing it.
		expect(b.width).toBe(10);
		expect(b.height).toBe(10);

		expect(cache.stats()).toMatchObject({
			hits: 2,
			misses: 3,
			evictions: 1,
			entries: 2,
			totalPixels: 200
		});
		// Oversized single entry is returned without exceeding maxPixels
		const huge = cache.getOrCreate('huge', make(20, 20)); // 400 px > 200
		expect(huge.width).toBe(20);
		expect(cache.stats().totalPixels).toBe(200);

		// Clear zeros canvas dimensions and resets pixel totals
		cache.clear();
		expect(cache.stats()).toMatchObject({ entries: 0, totalPixels: 0 });
		expect(a.width).toBe(0);
		expect(a.height).toBe(0);
	});
});

describe('raster cache key invalidation', () => {
	it('changes keys for every visual input across decorations, paint, masks, gradients, and fonts', () => {
		const mask = { shape: 'rounded_rectangle' as const, insetX: 0, insetY: 0, radius: 12 };
		const stroke = { color: '#ffffff', opacity: 1, width: 4, position: 'outside' as const };
		const identity1x = { a: 1, b: 0, c: 0, d: 1, subX: 0, subY: 0 };
		const zoom2x = { a: 2, b: 0, c: 0, d: 2, subX: 0, subY: 0 };
		const rotatedScaled = { a: 1.3, b: 0.6, c: -0.6, d: 1.3, subX: 0.25, subY: 0.5 };
		const baseStrokeKey = buildVectorStrokeCacheKey({
			width: 120,
			height: 80,
			transform: identity1x,
			mask,
			stroke,
			blendMode: 'normal'
		});
		expect(
			buildVectorStrokeCacheKey({
				width: 121,
				height: 80,
				transform: identity1x,
				mask,
				stroke,
				blendMode: 'normal'
			})
		).not.toBe(baseStrokeKey);
		expect(
			buildVectorStrokeCacheKey({
				width: 120,
				height: 80,
				transform: rotatedScaled,
				mask: { ...mask, radius: 4 },
				stroke: { ...stroke, position: 'inside' },
				blendMode: 'multiply'
			})
		).not.toBe(baseStrokeKey);

		const innerShadow = { color: '#000000', opacity: 0.3, blur: 10, angle: 45, distance: 4 };
		const baseShadowKey = buildInnerShadowCacheKey({
			width: 120,
			height: 80,
			transform: identity1x,
			mask,
			innerShadow,
			blendMode: 'normal'
		});
		expect(
			buildInnerShadowCacheKey({
				width: 120,
				height: 80,
				transform: zoom2x,
				mask,
				innerShadow,
				blendMode: 'normal'
			})
		).not.toBe(baseShadowKey);
		expect(
			buildInnerShadowCacheKey({
				width: 120,
				height: 80,
				transform: identity1x,
				mask,
				innerShadow: { ...innerShadow, blur: 16 },
				blendMode: 'normal'
			})
		).not.toBe(baseShadowKey);

		const textLayer: ImageEditorLayer = {
			id: 'text-1',
			type: 'text',
			name: 'Text',
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(200, 60, 0, 0),
			text: {
				text: 'Hello',
				font_family: 'Inter',
				font_asset_id: 'font-1',
				font_weight: 700,
				font_style: 'normal',
				font_size: 32,
				color: '#111827',
				align: 'left',
				line_height: 1.2,
				letter_spacing: 0,
				stroke_color: '#00000000',
				stroke_width: 0,
				highlight_color: '#00000000',
				shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 }
			},
			effects: { blend_mode: 'normal', stroke }
		};
		const unloadedKey = buildAlphaStrokeCacheKey({
			layer: textLayer,
			width: 200,
			height: 60,
			scale: 1,
			multiplier: 1,
			zoom: 1,
			stroke,
			fontLoaded: false
		});
		const loadedKey = buildAlphaStrokeCacheKey({
			layer: textLayer,
			width: 200,
			height: 60,
			scale: 1,
			multiplier: 1,
			zoom: 1,
			stroke,
			fontLoaded: true
		});
		expect(loadedKey).not.toBe(unloadedKey);

		const imageLayer: ImageEditorLayer = {
			id: 'img-1',
			type: 'image',
			name: 'Photo',
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(200, 150, 0, 0),
			image: {
				media_id: 'm1',
				source_width: 400,
				source_height: 300,
				fit: 'cover',
				crop: { x: 0, y: 0, width: 1, height: 1 },
				adjustments: defaultImageAdjustments()
			},
			effects: { blend_mode: 'normal', stroke }
		};
		const uncroppedKey = buildAlphaStrokeCacheKey({
			layer: imageLayer,
			width: 200,
			height: 150,
			scale: 1,
			multiplier: 1,
			zoom: 1,
			stroke
		});
		const croppedKey = buildAlphaStrokeCacheKey({
			layer: {
				...imageLayer,
				image: { ...imageLayer.image!, crop: { x: 0.1, y: 0, width: 0.8, height: 1 } }
			},
			width: 200,
			height: 150,
			scale: 1,
			multiplier: 1,
			zoom: 1,
			stroke
		});
		expect(croppedKey).not.toBe(uncroppedKey);

		const paintKey1 = buildPaintCacheKey({
			width: 100,
			height: 100,
			transform: identity1x,
			paint: {
				kind: 'stroke',
				color: '#ef4444',
				size: 12,
				opacity: 1,
				source_width: 100,
				source_height: 100,
				points: [{ x: 10, y: 10 }],
				spans: []
			}
		});
		const paintKey2 = buildPaintCacheKey({
			width: 100,
			height: 100,
			transform: zoom2x,
			paint: {
				kind: 'stroke',
				color: '#ef4444',
				size: 12,
				opacity: 1,
				source_width: 100,
				source_height: 100,
				points: [{ x: 10, y: 10 }],
				spans: []
			}
		});
		expect(paintKey2).not.toBe(paintKey1);

		const eraseKey1 = buildEraseMaskCacheKey({
			width: 100,
			height: 100,
			transform: identity1x,
			mask,
			eraseMask: {
				source_width: 100,
				source_height: 100,
				spans: [{ x: 10, y: 10, width: 20 }],
				strokes: []
			}
		});
		const eraseKey2 = buildEraseMaskCacheKey({
			width: 100,
			height: 100,
			transform: zoom2x,
			mask,
			eraseMask: {
				source_width: 100,
				source_height: 100,
				spans: [{ x: 10, y: 10, width: 20 }],
				strokes: []
			}
		});
		expect(eraseKey2).not.toBe(eraseKey1);

		const gradient: ImageEditorGradientValue = {
			type: 'diamond',
			start: { x: 0, y: 0 },
			end: { x: 100, y: 100 },
			reverse: false,
			stops: [
				{ offset: 0, color: '#ffffff' },
				{ offset: 1, color: '#000000' }
			]
		};
		expect(
			buildGradientBackgroundCacheKey({ width: 100, height: 100, bitmapScale: 1, gradient })
		).not.toBe(
			buildGradientBackgroundCacheKey({ width: 100, height: 100, bitmapScale: 0.5, gradient })
		);
	});
});

describe('render-cache structural comparators', () => {
	it('avoids decoration rebuilds for pure position, rotation, opacity, or drop-shadow edits', () => {
		const base = cardLayer();
		expect(
			layerDecorationNeedsRebuild(base, {
				...base,
				transform: { ...base.transform, x: 200, y: 300, rotation: 45, flip_x: true },
				opacity: 0.5,
				effects: {
					...base.effects!,
					blend_mode: 'multiply',
					drop_shadow: { color: '#000000', opacity: 0.4, blur: 16, angle: 90, distance: 8 },
					stroke: { ...base.effects!.stroke!, opacity: 0.6 }
				}
			})
		).toBe(false);

		expect(
			layerDecorationNeedsRebuild(base, {
				...base,
				effects: {
					...base.effects!,
					stroke: { ...base.effects!.stroke!, width: 8 }
				}
			})
		).toBe(true);

		expect(
			layerDecorationNeedsRebuild(base, {
				...base,
				transform: { ...base.transform, width: 200 }
			})
		).toBe(true);
	});

	it('compares layers and page backgrounds accurately without JSON.stringify', () => {
		const base = cardLayer();
		expect(layersRenderEqual(base, { ...base })).toBe(true);
		expect(layersRenderEqual(base, { ...base, name: 'Renamed' })).toBe(true);
		expect(layersRenderEqual(base, { ...base, opacity: 0.8 })).toBe(false);
		expect(
			pageBackgroundEqual(
				{ type: 'solid', color: '#ffffff', opacity: 1 },
				{ type: 'solid', color: '#ffffff', opacity: 1 }
			)
		).toBe(true);
		expect(
			pageBackgroundEqual(
				{ type: 'solid', color: '#ffffff', opacity: 1 },
				{ type: 'solid', color: '#000000', opacity: 1 }
			)
		).toBe(false);
	});
});
