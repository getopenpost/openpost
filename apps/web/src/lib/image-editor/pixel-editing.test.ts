import { describe, expect, it } from 'vitest';
import {
	combinePixelMasks,
	contractPixelMask,
	ellipsePixelMask,
	expandPixelMask,
	invertPixelMask,
	mergeSelectionIDs,
	pixelMaskBounds,
	pixelMaskContainsPoint,
	pixelMaskToSpans,
	pointInPolygon,
	polygonIntersectsBounds,
	rectanglePixelMask,
	strokePixelMaskRegion,
	subtractPixelMaskRegionFromSpans,
	translatePixelMask,
	translatePixelMaskRegion
} from './selection';
import { ImageEditorController } from './editor.svelte';
import { defaultTransform } from './document';
import { defaultEditorColorGradeAdjustments } from '#lib/editor-color-grade/model.ts';
import { prepareRasterOperation, rasterRenderDocument } from './raster-operations';
import type { ImageEditorDocument, ImageEditorLayer } from './types';

describe('OpenPost Image Editor area selection geometry', () => {
	it('finds points and layer bounds crossed by a lasso', () => {
		const polygon = [
			{ x: 0, y: 0 },
			{ x: 30, y: 0 },
			{ x: 15, y: 30 }
		];
		expect(pointInPolygon({ x: 15, y: 10 }, polygon)).toBe(true);
		expect(pointInPolygon({ x: 28, y: 28 }, polygon)).toBe(false);
		expect(polygonIntersectsBounds(polygon, { x: 13, y: 8, width: 4, height: 4 })).toBe(true);
		expect(polygonIntersectsBounds(polygon, { x: 27, y: 27, width: 2, height: 2 })).toBe(false);
	});
});

describe('OpenPost Image Editor selection composition', () => {
	it('supports replace, add, subtract, intersect, and toggle without duplicate IDs', () => {
		expect(mergeSelectionIDs(['a'], ['b', 'b'], 'replace')).toEqual(['b']);
		expect(mergeSelectionIDs(['a'], ['a', 'b'], 'add')).toEqual(['a', 'b']);
		expect(mergeSelectionIDs(['a', 'b'], ['b'], 'subtract')).toEqual(['a']);
		expect(mergeSelectionIDs(['a', 'b'], ['b', 'c'], 'intersect')).toEqual(['b']);
		expect(mergeSelectionIDs(['a', 'b'], ['b', 'c'], 'toggle')).toEqual(['a', 'c']);
	});

	it('creates and composes real pixel masks for rectangle and ellipse selections', () => {
		const rectangle = rectanglePixelMask(8, 8, {
			x: 1,
			y: 1,
			width: 5,
			height: 4
		});
		const ellipse = ellipsePixelMask(8, 8, { x: 2, y: 2, width: 4, height: 4 });
		const subtracted = combinePixelMasks(rectangle, ellipse, 'subtract');
		const intersected = combinePixelMasks(rectangle, ellipse, 'intersect');

		expect(rectangle.reduce((total, value) => total + value, 0)).toBe(20);
		expect(ellipse.reduce((total, value) => total + value, 0)).toBeGreaterThan(8);
		expect(subtracted.reduce((total, value) => total + value, 0)).toBeLessThan(20);
		expect(intersected.reduce((total, value) => total + value, 0)).toBeGreaterThan(0);
		expect(intersected.reduce((total, value) => total + value, 0)).toBeLessThan(
			ellipse.reduce((total, value) => total + value, 0)
		);
		expect(pixelMaskBounds(ellipse, 8, 8)).toEqual({
			x: 2,
			y: 2,
			width: 4,
			height: 4
		});
	});

	it('grows, shrinks, and inverts a binary pixel selection at the page boundary', () => {
		const point = rectanglePixelMask(5, 5, { x: 2, y: 2, width: 1, height: 1 });
		expect([...expandPixelMask(point, 5, 5, 1)]).toEqual([
			0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0
		]);

		const full = new Uint8Array(25).fill(1);
		expect([...contractPixelMask(full, 5, 5, 1)]).toEqual([
			0, 0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0
		]);
		expect([...invertPixelMask(point)]).toEqual([...point].map((value) => (value ? 0 : 1)));
	});

	it('keeps a small pressure stroke bounded on an 8K page without shifting its pixels', () => {
		const region = strokePixelMaskRegion(7680, 4320, [{ x: 10, y: 10, pressure: 0.5 }], 8);
		expect(region).not.toBeNull();
		if (!region) throw new Error('Expected a stroke region');
		expect(region.data.byteLength).toBeLessThanOrEqual(64);
		expect(
			pixelMaskToSpans(region.data, region.width, region.height, -region.x, -region.y)
		).toEqual([
			{ x: 9, y: 8, width: 2 },
			{ x: 8, y: 9, width: 4 },
			{ x: 8, y: 10, width: 4 },
			{ x: 9, y: 11, width: 2 }
		]);
		expect(strokePixelMaskRegion(7680, 4320, [{ x: -10, y: -10 }], 2)).toBeNull();
	});

	it('moves a pixel selection without leaving a stale copy', () => {
		const original = rectanglePixelMask(8, 6, {
			x: 1,
			y: 1,
			width: 3,
			height: 2
		});
		const moved = translatePixelMask(original, 8, 6, 2, 1);

		expect(pixelMaskContainsPoint(moved, 8, 6, { x: 3, y: 2 })).toBe(true);
		expect(pixelMaskContainsPoint(moved, 8, 6, { x: 1, y: 1 })).toBe(false);
		expect(moved.reduce((total, value) => total + value, 0)).toBe(6);
		const clipped = translatePixelMaskRegion(
			original,
			8,
			6,
			{ x: 1, y: 1, width: 3, height: 2 },
			-2,
			1
		);
		expect(clipped.bounds).toEqual({ x: 0, y: 2, width: 2, height: 2 });
		expect(pixelMaskToSpans(clipped.data, 8, 6)).toEqual([
			{ x: 0, y: 2, width: 2 },
			{ x: 0, y: 3, width: 2 }
		]);
	});

	it('erases only the marked pixels while normalizing overlapping imported spans', () => {
		const spans = [
			{ x: 1.2, y: 1.9, width: 3.1 },
			{ x: 3, y: 1, width: 3 },
			{ x: 0, y: 3, width: 2 }
		];
		const region = strokePixelMaskRegion(8, 5, [{ x: 3.5, y: 1.5 }], 2)!;
		expect(subtractPixelMaskRegionFromSpans(spans, 8, 5, region)).toEqual([
			{ x: 1, y: 1, width: 1 },
			{ x: 5, y: 1, width: 1 },
			{ x: 0, y: 3, width: 2 }
		]);
	});
});

describe('raster commands', () => {
	function layer(id: string, parent_id?: string): ImageEditorLayer {
		return {
			id,
			name: id,
			type: 'shape',
			parent_id,
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(20, 20),
			shape: {
				kind: 'rectangle',
				fill: '#ff0000',
				stroke: '#000000',
				stroke_width: 0,
				radius: 0
			}
		};
	}
	function fixture(
		layers = [layer('back'), layer('middle'), layer('front')]
	): ImageEditorController {
		const document: ImageEditorDocument = {
			schema_version: 1,
			title: 'Raster',
			preset_key: 'custom',
			width_px: 100,
			height_px: 100,
			brand_kit_revision: 0,
			export_defaults: { format: 'jpeg', quality: 0.5, matte_color: '#ffffff' },
			pages: [{ id: 'page', name: 'Page', background_color: '#ffffff', layers }]
		};
		const editor = new ImageEditorController();
		editor.load({
			id: 'design',
			workspace_id: '',
			created_by_id: '',
			revision: 1,
			can_edit: true,
			created_at: '',
			updated_at: '',
			document
		});
		return editor;
	}
	describe('explicit raster operations', () => {
		it('merges adjacent siblings at their original insertion point with one reversible edit', () => {
			const editor = fixture();
			const original = editor.document;
			const plan = prepareRasterOperation(editor.document!, 'page', ['front'], 'merge_down')!;
			expect(plan.sourceIDs).toEqual(['middle', 'front']);
			expect(editor.commitRasterOperation(plan, 'media', 'Merge down')).toBe(true);
			expect(editor.activePage!.layers.map((item) => item.id)).toEqual([
				'back',
				editor.selectedLayerIDs[0]
			]);
			expect(editor.activePage!.layers[1].image?.media_id).toBe('media');
			expect(original!.pages[0].layers).toHaveLength(3);
			editor.undo();
			expect(editor.document).toEqual(original);
			expect(editor.canUndo).toBe(false);
			editor.redo();
			expect(editor.activePage!.layers).toHaveLength(2);
		});
		it('refuses non-adjacent, locked, hidden, and backdrop-dependent selections', () => {
			const editor = fixture();
			expect(
				prepareRasterOperation(editor.document!, 'page', ['back', 'front'], 'merge_selected')
			).toBeNull();
			for (const patch of [
				{ locked: true },
				{ visible: false },
				{ effects: { blend_mode: 'multiply' as const } }
			]) {
				const editor = fixture([layer('back'), { ...layer('front'), ...patch }]);
				expect(
					prepareRasterOperation(editor.document!, 'page', ['front'], 'merge_down')
				).toBeNull();
			}
		});
		it('refuses locked descendants and stale completions after editing or changing documents', () => {
			const editor = fixture();
			const plan = prepareRasterOperation(
				editor.document!,
				'page',
				['front'],
				'rasterize',
				editor.id
			)!;
			editor.updateLayer('back', { name: 'Changed' });
			expect(editor.commitRasterOperation(plan, 'media', 'Rasterize')).toBe(false);
			expect(editor.activePage!.layers).toHaveLength(3);
			editor.load({
				id: 'other-design',
				workspace_id: '',
				created_by_id: '',
				revision: 1,
				can_edit: true,
				created_at: '',
				updated_at: '',
				document: fixture().document!
			});
			expect(editor.commitRasterOperation(plan, 'media', 'Rasterize')).toBe(false);
			expect(editor.id).toBe('other-design');
			expect(editor.activePage!.layers.map((layer) => layer.id)).toEqual([
				'back',
				'middle',
				'front'
			]);
			const group = {
				...layer('group'),
				type: 'group' as const,
				shape: undefined
			};
			const nested = fixture([group, { ...layer('child', 'group'), locked: true }]);
			expect(prepareRasterOperation(nested.document!, 'page', ['group'], 'rasterize')).toBeNull();
		});
		it('commits a bake after a save reply or preview attachment replaced the document without editing it', () => {
			const editor = fixture();
			// New text layers hold optional keys set to undefined; a JSON save reply omits them.
			editor.addText('Title');
			const plan = prepareRasterOperation(editor.document!, 'page', [], 'flatten_page')!;
			const saved: ImageEditorDocument = JSON.parse(JSON.stringify(editor.document));
			editor.document = {
				...saved,
				pages: saved.pages.map((page) => ({ ...page, preview_media_id: 'preview' }))
			};
			expect(editor.commitRasterOperation(plan, 'flat-media', 'Flatten page')).toBe(true);
			expect(editor.activePage!.layers).toHaveLength(1);
		});
		it('rejects a bake after an authored edit replaced the document', () => {
			const editor = fixture();
			const plan = prepareRasterOperation(editor.document!, 'page', [], 'flatten_page')!;
			const edited: ImageEditorDocument = JSON.parse(JSON.stringify(editor.document));
			edited.pages[0].layers[0].name = 'renamed';
			editor.document = edited;
			expect(editor.commitRasterOperation(plan, 'flat-media', 'Flatten page')).toBe(false);
			expect(editor.activePage!.layers).toHaveLength(3);
		});
		it('keeps page grading outside a layer bake but includes it exactly once when flattening', () => {
			const editor = fixture();
			const grade = { ...defaultEditorColorGradeAdjustments(), exposure: 0.4 };
			editor.document!.pages[0].color_grade = grade;
			editor.document!.pages[0].color_grade_version = 1;
			const layerPlan = prepareRasterOperation(editor.document!, 'page', ['front'], 'rasterize')!;
			expect(rasterRenderDocument(layerPlan).pages[0].color_grade).toBeUndefined();
			expect(rasterRenderDocument(layerPlan).export_defaults.format).toBe('png');
			expect(rasterRenderDocument(layerPlan).pages[0].background?.type).toBe('transparent');
			const flat = prepareRasterOperation(editor.document!, 'page', [], 'flatten_page')!;
			expect(rasterRenderDocument(flat).pages[0].color_grade).toEqual(grade);
			expect(rasterRenderDocument(flat).pages[0].background_color).toBe('#ffffff');
			expect(editor.commitRasterOperation(flat, 'flat-media', 'Flatten page')).toBe(true);
			expect(editor.activePage!.background?.type).toBe('transparent');
			expect(editor.activePage!.color_grade).toBeUndefined();
			expect(editor.activePage!.layers).toHaveLength(1);
		});
	});
});
