import { describe, expect, it } from 'vitest';
import {
	blankImageEditorDocument,
	cloneImageEditorPage,
	defaultImageAdjustments,
	defaultTransform,
	validateImageEditorDocument
} from './document';
import {
	resizeImageEditorDocument,
	resizeImageEditorPage,
	resizeImageEditorPagesAsCopies
} from './resize';
import type { ImageEditorDocument, ImageEditorLayer, ImageEditorPreset } from './types';

const preset: ImageEditorPreset = {
	key: 'test-landscape',
	name: 'Test landscape',
	width_px: 100,
	height_px: 50,
	default_format: 'png',
	profiles: []
};

function rectangleLayer(): ImageEditorLayer {
	return {
		id: 'shape',
		type: 'shape',
		name: 'Shape',
		visible: true,
		locked: false,
		opacity: 1,
		transform: defaultTransform(40, 20, 30, 15),
		shape: {
			kind: 'rounded_rectangle',
			fill: '#f97316',
			stroke: '#000000',
			stroke_width: 2,
			radius: 4
		}
	};
}

describe('OpenPost Image Editor design resize', () => {
	it('resizes only the selected page and keeps other page formats intact', () => {
		const source = blankImageEditorDocument({
			...preset,
			width_px: 128,
			height_px: 128
		});
		const second = cloneImageEditorPage(source.pages[0], 'Second page');
		second.width_px = 200;
		second.height_px = 100;
		second.layers.push(rectangleLayer());
		source.pages.push(second);
		const resized = resizeImageEditorPage(source, second.id, {
			width: 100,
			height: 200,
			mode: 'fit'
		});
		expect(resized.width_px).toBe(128);
		expect(resized.pages[0]).toBe(source.pages[0]);
		expect(resized.pages[1]).toMatchObject({ width_px: 100, height_px: 200 });
		expect(resized.pages[1].layers[0].transform).toMatchObject({
			x: 15,
			y: 82.5,
			width: 20,
			height: 10
		});
		expect(source.pages[1]).toMatchObject({ width_px: 200, height_px: 100 });
		expect(validateImageEditorDocument(resized)).toEqual([]);
	});

	describe('smart layout', () => {
		function imageLayer(id: string, width: number, height: number, x: number, y: number) {
			return {
				id,
				type: 'image',
				name: id,
				visible: true,
				locked: false,
				opacity: 1,
				transform: defaultTransform(width, height, x, y),
				image: {
					media_id: `${id}-media`,
					source_width: width,
					source_height: height,
					fit: 'stretch',
					crop: { x: 0, y: 0, width: 1, height: 1 },
					adjustments: defaultImageAdjustments()
				}
			} satisfies ImageEditorLayer;
		}

		function launchPost(): ImageEditorDocument {
			const document = blankImageEditorDocument({
				...preset,
				width_px: 1080,
				height_px: 1350
			});
			const headline: ImageEditorLayer = {
				id: 'headline',
				type: 'text',
				name: 'Headline',
				visible: true,
				locked: false,
				opacity: 1,
				transform: defaultTransform(952, 220, 64, 1000),
				text: {
					text: 'Launch day',
					font_family: 'Inter',
					font_weight: 700,
					font_style: 'normal',
					font_size: 96,
					color: '#ffffff',
					align: 'left',
					line_height: 1.1,
					letter_spacing: 0,
					stroke_width: 0,
					shadow: { color: '#000000', blur: 0, offset_x: 0, offset_y: 0 }
				}
			};
			const group: ImageEditorLayer = {
				...rectangleLayer(),
				id: 'badge',
				type: 'group',
				shape: undefined,
				transform: defaultTransform(280, 150, 400, 600)
			};
			const badgeChild: ImageEditorLayer = {
				...rectangleLayer(),
				id: 'badge-fill',
				parent_id: 'badge',
				transform: defaultTransform(100, 50, 420, 620)
			};
			document.pages[0].layers = [
				imageLayer('photo', 1080, 1350, 0, 0),
				imageLayer('logo', 160, 160, 64, 64),
				headline,
				group,
				badgeChild
			];
			return document;
		}

		function layer(document: ImageEditorDocument, id: string, pageIndex = 0) {
			return document.pages[pageIndex].layers.find((candidate) => candidate.id === id)!;
		}

		function expectInsidePage(document: ImageEditorDocument, pageIndex = 0) {
			const page = document.pages[pageIndex];
			for (const candidate of page.layers.filter((item) => item.id !== 'photo')) {
				const { x, y, width, height } = candidate.transform;
				expect(x).toBeGreaterThanOrEqual(0);
				expect(y).toBeGreaterThanOrEqual(0);
				expect(x + width).toBeLessThanOrEqual(page.width_px!);
				expect(y + height).toBeLessThanOrEqual(page.height_px!);
			}
		}

		it('turns a 4:5 post into a story without bands or cropping', () => {
			const resized = resizeImageEditorDocument(launchPost(), {
				width: 1080,
				height: 1920,
				mode: 'smart'
			});

			expect(layer(resized, 'photo').transform).toMatchObject({
				x: 0,
				y: 0,
				width: 1080,
				height: 1920
			});
			expect(layer(resized, 'photo').image?.fit).toBe('cover');
			expect(layer(resized, 'logo').transform).toMatchObject({
				x: 64,
				y: 64,
				width: 160,
				height: 160
			});
			// 130px bottom margin on the 1350px page stays 130px on the 1920px page.
			expect(layer(resized, 'headline').transform).toMatchObject({
				x: 64,
				y: 1920 - 130 - 220,
				width: 952,
				height: 220
			});
			expect(layer(resized, 'headline').text?.font_size).toBe(96);
			// The centered group keeps its relative center and moves its child with it.
			expect(layer(resized, 'badge').transform).toMatchObject({
				x: 400,
				y: 960 - 75
			});
			expect(layer(resized, 'badge-fill').transform).toMatchObject({
				x: 420,
				y: 960 - 75 + 20,
				width: 100,
				height: 50
			});
			expectInsidePage(resized);
			expect(validateImageEditorDocument(resized)).toEqual([]);
		});

		it('scales content by the short side for a landscape target', () => {
			const resized = resizeImageEditorDocument(launchPost(), {
				width: 1920,
				height: 1080,
				mode: 'smart'
			});
			// 1080 / 1350 = 0.8 is the limiting ratio.
			expect(layer(resized, 'logo').transform).toMatchObject({
				x: 51.2,
				y: 51.2,
				width: 128,
				height: 128
			});
			const headline = layer(resized, 'headline');
			expect(headline.transform.width).toBeCloseTo(761.6);
			expect(headline.transform.y).toBeCloseTo(1080 - 130 * 0.8 - 220 * 0.8);
			expect(headline.text?.font_size).toBeCloseTo(76.8);
			expect(layer(resized, 'photo').transform).toMatchObject({
				width: 1920,
				height: 1080
			});
			expectInsidePage(resized);
		});

		it('adds a resized copy after the original and leaves the original untouched', () => {
			const source = launchPost();
			const original = structuredClone(source.pages[0]);
			const result = resizeImageEditorPagesAsCopies(source, [source.pages[0].id], {
				width: 1080,
				height: 1920,
				mode: 'smart',
				name: 'Story'
			})!;

			expect(result.document.pages).toHaveLength(2);
			expect(result.document.pages[0]).toEqual(original);
			const copy = result.document.pages[1];
			expect(result.firstPageID).toBe(copy.id);
			expect(copy).toMatchObject({
				name: 'Story',
				width_px: 1080,
				height_px: 1920
			});
			expect(copy.id).not.toBe(original.id);
			const originalIDs = new Set(original.layers.map((item) => item.id));
			expect(copy.layers.every((item) => !originalIDs.has(item.id))).toBe(true);
			const group = copy.layers.find((item) => item.type === 'group')!;
			expect(copy.layers.find((item) => item.parent_id)?.parent_id).toBe(group.id);
			expect(result.document.width_px).toBe(1080);
			expect(result.document.height_px).toBe(1350);
			expect(validateImageEditorDocument(result.document)).toEqual([]);
		});

		it('refuses a copy that would exceed the page limit', () => {
			const source = launchPost();
			while (source.pages.length < 35)
				source.pages.push(cloneImageEditorPage(source.pages[0], 'Page'));
			expect(
				resizeImageEditorPagesAsCopies(source, [source.pages[0].id], {
					width: 1080,
					height: 1920,
					mode: 'smart',
					name: 'Story'
				})
			).toBeNull();
		});
	});
});
