import { describe, expect, it } from 'vitest';
import { OpenPostFabricAdapter } from './fabric-adapter';
import { defaultTransform } from './document';
import type { ImageEditorDocument, ImageEditorLayer, ImageEditorPage } from './types';

interface MixedDocumentFixture {
	document: ImageEditorDocument;
	page1: ImageEditorPage;
	page2: ImageEditorPage;
}

function mixedDocument(): MixedDocumentFixture {
	const axisAlignedCard: ImageEditorLayer = {
		id: 'card-1',
		type: 'shape',
		name: 'Card',
		visible: true,
		locked: false,
		opacity: 1,
		transform: defaultTransform(140, 90, 24, 24),
		shape: {
			kind: 'rounded_rectangle',
			fill: '#38bdf8',
			stroke: '#0369a1',
			stroke_width: 2,
			radius: 14
		},
		effects: {
			blend_mode: 'normal',
			stroke: { color: '#0f172a', opacity: 1, width: 4, position: 'outside' },
			inner_shadow: { color: '#0f172a', opacity: 0.45, blur: 10, angle: 45, distance: 5 }
		}
	};

	const rotatedScaledBadge: ImageEditorLayer = {
		id: 'rotated-shape',
		type: 'shape',
		name: 'Rotated Badge',
		visible: true,
		locked: false,
		opacity: 0.92,
		transform: {
			x: 210,
			y: 44,
			width: 110,
			height: 76,
			rotation: 27,
			flip_x: false,
			flip_y: false
		},
		shape: {
			kind: 'rounded_rectangle',
			fill: '#f97316',
			stroke: '#9a3412',
			stroke_width: 1,
			radius: 16
		},
		effects: {
			blend_mode: 'normal',
			stroke: { color: '#fef08a', opacity: 0.9, width: 4, position: 'center' },
			inner_shadow: { color: '#431407', opacity: 0.5, blur: 8, angle: 120, distance: 6 }
		}
	};

	const maskedErasedCard: ImageEditorLayer = {
		id: 'erased-shape',
		type: 'shape',
		name: 'Erased Shape',
		visible: true,
		locked: false,
		opacity: 1,
		transform: defaultTransform(120, 80, 32, 150),
		shape: {
			kind: 'rectangle',
			fill: '#22c55e',
			stroke: '#00000000',
			stroke_width: 0,
			radius: 0
		},
		mask: { shape: 'rounded_rectangle', inset: 4, radius: 12 },
		erase_mask: {
			source_width: 120,
			source_height: 80,
			spans: [
				{ x: 20, y: 20, width: 30 },
				{ x: 20, y: 21, width: 30 },
				{ x: 20, y: 22, width: 30 }
			],
			strokes: [
				{
					size: 14,
					points: [
						{ x: 60, y: 24 },
						{ x: 90, y: 56 }
					]
				}
			]
		}
	};

	const paintBrushLayer: ImageEditorLayer = {
		id: 'paint-brush',
		type: 'paint',
		name: 'Brush Stroke',
		visible: true,
		locked: false,
		opacity: 1,
		transform: {
			x: 196,
			y: 148,
			width: 140,
			height: 92,
			rotation: -18,
			flip_x: false,
			flip_y: false
		},
		paint: {
			kind: 'stroke',
			color: '#a855f7',
			size: 10,
			opacity: 0.85,
			source_width: 100,
			source_height: 66,
			points: [
				{ x: 14, y: 18 },
				{ x: 46, y: 42 },
				{ x: 84, y: 22 }
			],
			spans: []
		},
		effects: {
			blend_mode: 'normal',
			stroke: { color: '#ffffff', opacity: 1, width: 3, position: 'outside' }
		}
	};

	const headline: ImageEditorLayer = {
		id: 'text-headline',
		type: 'text',
		name: 'Headline',
		visible: true,
		locked: false,
		opacity: 1,
		transform: defaultTransform(200, 48, 24, 248),
		text: {
			text: 'Cache check',
			font_family: 'sans-serif',
			font_weight: 700,
			font_style: 'normal',
			font_size: 24,
			color: '#0f172a',
			align: 'left',
			line_height: 1.2,
			letter_spacing: 0,
			stroke_color: '#00000000',
			stroke_width: 0,
			highlight_color: '#00000000',
			shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 }
		},
		effects: {
			blend_mode: 'normal',
			stroke: { color: '#f8fafc', opacity: 1, width: 2, position: 'outside' }
		}
	};

	const page1: ImageEditorPage = {
		id: 'page-1',
		name: 'Mixed',
		background_color: '#ffffff',
		background: {
			type: 'gradient',
			opacity: 1,
			gradient: {
				type: 'diamond',
				start: { x: 0, y: 0 },
				end: { x: 400, y: 320 },
				reverse: false,
				stops: [
					{ offset: 0, color: '#f8fafc' },
					{ offset: 1, color: '#e2e8f0' }
				]
			}
		},
		layers: [axisAlignedCard, rotatedScaledBadge, maskedErasedCard, paintBrushLayer, headline]
	};

	const page2: ImageEditorPage = {
		id: 'page-2',
		name: 'Plain',
		background_color: '#ffffff',
		background: { type: 'solid', color: '#ffffff', opacity: 1 },
		layers: []
	};

	const document: ImageEditorDocument = {
		schema_version: 1,
		title: 'Raster Cache Parity',
		preset_key: 'custom',
		width_px: 400,
		height_px: 320,
		brand_kit_revision: 0,
		export_defaults: { format: 'png', quality: 0.92, matte_color: '#ffffff' },
		pages: [page1, page2]
	};

	return { document, page1, page2 };
}

interface ChannelDiffSummary {
	maxDiff: number;
	meanDiff: number;
	diffPixels: number;
	totalPixels: number;
}

function maxChannelDiff(a: HTMLCanvasElement, b: HTMLCanvasElement): ChannelDiffSummary {
	expect(a.width).toBe(b.width);
	expect(a.height).toBe(b.height);
	const left = a.getContext('2d')!.getImageData(0, 0, a.width, a.height).data;
	const right = b.getContext('2d')!.getImageData(0, 0, b.width, b.height).data;
	let maxDiff = 0;
	let diffPixels = 0;
	let totalDiff = 0;
	for (let i = 0; i < left.length; i += 4) {
		const dr = Math.abs(left[i] - right[i]);
		const dg = Math.abs(left[i + 1] - right[i + 1]);
		const db = Math.abs(left[i + 2] - right[i + 2]);
		const da = Math.abs(left[i + 3] - right[i + 3]);
		const pixelMax = Math.max(dr, dg, db, da);
		totalDiff += dr + dg + db + da;
		if (pixelMax > 0) diffPixels += 1;
		if (pixelMax > maxDiff) maxDiff = pixelMax;
	}
	return {
		maxDiff,
		meanDiff: totalDiff / Math.max(1, left.length),
		diffPixels,
		totalPixels: a.width * a.height
	};
}

describe('OpenPostFabricAdapter raster cache parity and lifecycle', () => {
	for (const renderScale of [1, 2]) {
		it(`matches uncached drawing pixels for a mixed rotated/scaled document at ${renderScale}x zoom`, async () => {
			const { document, page1 } = mixedDocument();
			const cachedCanvas = window.document.createElement('canvas');
			const uncachedCanvas = window.document.createElement('canvas');
			window.document.body.append(cachedCanvas, uncachedCanvas);

			const cached = new OpenPostFabricAdapter({
				canvas: cachedCanvas,
				document,
				page: page1,
				readOnly: true,
				staticCanvas: true,
				renderScale,
				disableRasterCache: false
			});
			const uncached = new OpenPostFabricAdapter({
				canvas: uncachedCanvas,
				document,
				page: page1,
				readOnly: true,
				staticCanvas: true,
				renderScale,
				disableRasterCache: true
			});

			try {
				await Promise.all([cached.mount(), uncached.mount()]);
				expect(cached.getRasterCacheStats().entries).toBeGreaterThan(0);
				expect(uncached.getRasterCacheStats().entries).toBe(0);

				const diff = maxChannelDiff(cachedCanvas, uncachedCanvas);
				// Canvas-aligned offscreen caching matches direct drawing within 8-bit premultiplied-alpha rounding.
				expect(diff.maxDiff).toBeLessThanOrEqual(4);
				expect(diff.meanDiff).toBeLessThan(0.1);
			} finally {
				cached.dispose();
				uncached.dispose();
				cachedCanvas.remove();
				uncachedCanvas.remove();
			}
		});
	}

	it('skips decoration rebuilds and order syncs on pure moves and releases cache on page switch and close', async () => {
		const { document, page1, page2 } = mixedDocument();
		const canvas = window.document.createElement('canvas');
		window.document.body.append(canvas);
		const adapter = new OpenPostFabricAdapter({
			canvas,
			document,
			page: page1,
			readOnly: false,
			onSelection: () => undefined,
			onTransform: () => undefined,
			onTextChange: () => undefined
		});

		try {
			await adapter.mount();
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			expect(adapter.getRasterCacheStats().entries).toBeGreaterThan(0);
			const initialTotalPixels = adapter.getRasterCacheStats().totalPixels;
			expect(initialTotalPixels).toBeGreaterThan(0);

			adapter.resetPerformanceCounters();
			const movedPage1: ImageEditorPage = {
				...page1,
				layers: page1.layers.map((layer) =>
					layer.id === 'card-1'
						? {
								...layer,
								transform: {
									...layer.transform,
									x: layer.transform.x + 25,
									y: layer.transform.y + 15
								},
								opacity: 0.75
							}
						: layer
				)
			};
			await adapter.sync({ ...document, pages: [movedPage1, page2] }, movedPage1);
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

			const counters = adapter.getPerformanceCounters();
			expect(counters.objectRebuilds).toBe(0);
			expect(counters.objectUpdates).toBe(1);
			expect(counters.decorationRebuilds).toBe(0);
			expect(counters.orderSyncs).toBe(0);
			expect(adapter.getRasterCacheStats().hits).toBeGreaterThan(0);

			// Page switch clears previous page's raster cache memory immediately
			await adapter.sync(document, page2);
			expect(adapter.getRasterCacheStats().entries).toBe(0);
			expect(adapter.getRasterCacheStats().totalPixels).toBe(0);

			// Switch back to populate cache, then verify dispose clears it completely
			await adapter.sync(document, page1);
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			expect(adapter.getRasterCacheStats().entries).toBeGreaterThan(0);
		} finally {
			adapter.dispose();
			canvas.remove();
		}
		expect(adapter.getRasterCacheStats().entries).toBe(0);
		expect(adapter.getRasterCacheStats().totalPixels).toBe(0);
	});

	it('keeps drawing both alpha strokes even when a small cache limit evicts the first bitmap', async () => {
		const firstStroke: ImageEditorLayer = {
			id: 'stroke-text-1',
			type: 'text',
			name: 'First',
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(140, 60, 20, 40),
			text: {
				text: 'AAA',
				font_family: 'sans-serif',
				font_weight: 700,
				font_style: 'normal',
				font_size: 36,
				color: '#111111',
				align: 'left',
				line_height: 1.2,
				letter_spacing: 0,
				stroke_color: '#00000000',
				stroke_width: 0,
				highlight_color: '#00000000',
				shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 }
			},
			effects: {
				blend_mode: 'normal',
				stroke: { color: '#ff0000', opacity: 1, width: 8, position: 'outside' }
			}
		};
		const secondStroke: ImageEditorLayer = {
			id: 'stroke-text-2',
			type: 'text',
			name: 'Second',
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(140, 60, 200, 40),
			text: {
				text: 'BBB',
				font_family: 'sans-serif',
				font_weight: 700,
				font_style: 'normal',
				font_size: 36,
				color: '#111111',
				align: 'left',
				line_height: 1.2,
				letter_spacing: 0,
				stroke_color: '#00000000',
				stroke_width: 0,
				highlight_color: '#00000000',
				shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 }
			},
			effects: {
				blend_mode: 'normal',
				stroke: { color: '#0000ff', opacity: 1, width: 8, position: 'outside' }
			}
		};
		const page: ImageEditorPage = {
			id: 'page-evict',
			name: 'Evict',
			background_color: '#ffffff',
			background: { type: 'solid', color: '#ffffff', opacity: 1 },
			layers: [firstStroke, secondStroke]
		};
		const document: ImageEditorDocument = {
			schema_version: 1,
			title: 'Eviction Safety',
			preset_key: 'custom',
			width_px: 380,
			height_px: 140,
			brand_kit_revision: 0,
			export_defaults: { format: 'png', quality: 0.92, matte_color: '#ffffff' },
			pages: [page]
		};

		const canvas = window.document.createElement('canvas');
		window.document.body.append(canvas);
		const adapter = new OpenPostFabricAdapter({
			canvas,
			document,
			page,
			readOnly: true,
			staticCanvas: true,
			rasterCacheMaxEntries: 1
		});
		try {
			await adapter.mount();
			expect(adapter.getRasterCacheStats().evictions).toBeGreaterThanOrEqual(1);
			const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
			let redStrokePixels = 0;
			let blueStrokePixels = 0;
			for (let i = 0; i < pixels.length; i += 4) {
				const r = pixels[i];
				const g = pixels[i + 1];
				const b = pixels[i + 2];
				if (r > 200 && g < 60 && b < 60) redStrokePixels += 1;
				if (b > 200 && r < 60 && g < 60) blueStrokePixels += 1;
			}
			expect(redStrokePixels).toBeGreaterThan(20);
			expect(blueStrokePixels).toBeGreaterThan(20);
		} finally {
			adapter.dispose();
			canvas.remove();
		}
	});
});
