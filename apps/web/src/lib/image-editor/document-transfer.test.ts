import { describe, expect, it } from 'vitest';
import {
	blankImageEditorDocument,
	cloneImageEditorDocument,
	cloneImageEditorPage,
	defaultTransform,
	migrateImageEditorDocument,
	imageEditorPageBackground,
	validateImageEditorDocument,
	defaultImageAdjustments
} from './document';
import { IMAGE_EDITOR_LIMITS, type ImageEditorLayer, type ImageEditorPreset } from './types';
import { imageEditorPageDimensions } from './page-dimensions';
import {
	createImageEditorProjectArchive,
	imageEditorPortableMediaIDs,
	parseImageEditorProjectArchive,
	safeImageEditorProjectFilename
} from './portable-project';
import { buildPdfFromJpegPages } from './pdf-export';

describe('document validation', () => {
	const preset: ImageEditorPreset = {
		key: 'instagram-square',
		name: 'Instagram square',
		width_px: 1080,
		height_px: 1080,
		default_format: 'png',
		profiles: ['instagram']
	};

	function group(id: string, parentID?: string): ImageEditorLayer {
		return {
			id,
			type: 'group',
			name: id,
			parent_id: parentID,
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(100, 100)
		};
	}

	describe('OpenPost Image Editor document contracts', () => {
		it('opens and snapshots reactive template documents without sharing authored state', () => {
			const original = blankImageEditorDocument(preset);
			const reactive = new Proxy(original, {});
			original.pages[0].background = new Proxy(
				{ type: 'solid' as const, color: '#ffffff', opacity: 1 },
				{}
			);
			expect(imageEditorPageBackground(original.pages[0])).toEqual({
				type: 'solid',
				color: '#ffffff',
				opacity: 1
			});
			const copy = cloneImageEditorDocument(reactive);
			copy.pages[0].name = 'Edited copy';
			expect(original.pages[0].name).not.toBe('Edited copy');
			expect(migrateImageEditorDocument(reactive).readOnly).toBe(false);
		});

		it('migrates legacy uniform pages and validates mixed page dimensions independently', () => {
			const legacy = blankImageEditorDocument(preset);
			legacy.schema_version = 1;
			const migrated = migrateImageEditorDocument(legacy).document!;
			expect(migrated.schema_version).toBe(2);
			expect(imageEditorPageDimensions(migrated, migrated.pages[0])).toEqual({
				width: 1080,
				height: 1080
			});

			const second = cloneImageEditorPage(migrated.pages[0], 'Portrait');
			second.width_px = 720;
			second.height_px = 1280;
			second.guides = { horizontal: [1200], vertical: [700] };
			migrated.pages.push(second);
			expect(validateImageEditorDocument(migrated)).toEqual([]);
			expect(imageEditorPageDimensions(migrated, second)).toEqual({
				width: 720,
				height: 1280
			});
			second.width_px = 600;
			expect(validateImageEditorDocument(migrated)).toContain('Portrait has invalid guides.');
			delete second.height_px;
			expect(validateImageEditorDocument(migrated)).toContain('Portrait has invalid dimensions.');
		});

		it('enforces document dimension and page-count limits', () => {
			const document = blankImageEditorDocument(preset);
			document.width_px = IMAGE_EDITOR_LIMITS.maxDimension + 1;
			document.height_px = 4096;
			document.pages = Array.from({ length: IMAGE_EDITOR_LIMITS.maxPages + 1 }, (_, index) => ({
				...document.pages[0],
				id: `page-${index}`,
				name: `Page ${index + 1}`,
				layers: []
			}));
			const errors = validateImageEditorDocument(document);
			expect(errors).toContain('The design dimensions are outside the supported range.');
			expect(errors).toContain(
				`A design must have between 1 and ${IMAGE_EDITOR_LIMITS.maxPages} pages.`
			);
		});

		it('rejects cyclic nested groups', () => {
			const document = blankImageEditorDocument(preset);
			document.pages[0].layers = [group('a', 'b'), group('b', 'a')];
			expect(validateImageEditorDocument(document)).toContain('a belongs to a cyclic group.');
			expect(validateImageEditorDocument(document)).toContain('b belongs to a cyclic group.');
		});

		it('opens newer documents read-only without rewriting them', () => {
			const document = blankImageEditorDocument(preset);
			const result = migrateImageEditorDocument({
				...document,
				schema_version: 99
			});
			expect(result.readOnly).toBe(true);
			expect(result.document?.schema_version).toBe(99);
			expect(result.error).toContain('newer OpenPost version');
		});

		it('validates masks, curved text, blend modes, and layer shadows', () => {
			const document = blankImageEditorDocument(preset);
			document.pages[0].layers = [
				{
					id: 'effect-layer',
					type: 'text',
					name: 'Curved headline',
					visible: true,
					locked: false,
					opacity: 1,
					transform: defaultTransform(600, 180),
					text: {
						text: 'OpenPost',
						font_family: 'Geist Variable',
						font_weight: 700,
						font_style: 'normal',
						font_size: 72,
						color: '#1c1917',
						align: 'center',
						line_height: 1.1,
						letter_spacing: 0,
						stroke_width: 0,
						shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 },
						curve: { type: 'wave', strength: 0.7, offset: 0, reverse: false }
					},
					effects: {
						blend_mode: 'overlay',
						stroke: {
							color: '#f97316',
							opacity: 1,
							width: 8,
							position: 'outside'
						},
						drop_shadow: {
							color: '#000000',
							opacity: 0.3,
							blur: 24,
							angle: 45,
							distance: 12
						}
					},
					mask: { shape: 'ellipse', inset: 4, radius: 0 }
				}
			];

			expect(validateImageEditorDocument(document)).toEqual([]);
			document.pages[0].layers[0].effects!.drop_shadow!.opacity = 2;
			expect(validateImageEditorDocument(document)).toContain(
				'Curved headline has an invalid shadow effect.'
			);
		});
	});
});

describe('portable designs', () => {
	const preset: ImageEditorPreset = {
		key: 'custom',
		name: 'Custom',
		width_px: 640,
		height_px: 480,
		default_format: 'png',
		profiles: []
	};

	describe('OpenPost Image Editor portable projects', () => {
		it('reopens selected-range text emphasis without changing whole-layer defaults', async () => {
			const document = blankImageEditorDocument(preset);
			document.pages[0].layers.push({
				id: 'headline',
				type: 'text',
				name: 'Headline',
				visible: true,
				locked: false,
				opacity: 1,
				transform: defaultTransform(300, 80),
				text: {
					text: 'Launch 👩🏽‍🚀',
					runs: [{ start: 7, end: 8, font_weight: 700, color: '#ff0000' }],
					font_family: 'Geist Variable',
					font_weight: 400,
					font_style: 'normal',
					font_size: 48,
					color: '#000000',
					align: 'left',
					line_height: 1,
					letter_spacing: 0,
					stroke_width: 0,
					shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 }
				}
			});
			const archive = await createImageEditorProjectArchive(document, async () => {
				throw new Error('No media is needed');
			});
			const reopened = await parseImageEditorProjectArchive(
				new File([archive], 'launch.openpost-image')
			);
			expect(reopened.document.pages[0].layers[0].text).toMatchObject({
				font_weight: 400,
				color: '#000000',
				runs: [{ start: 7, end: 8, font_weight: 700, color: '#ff0000' }]
			});
		});

		it('round-trips the document and every referenced source media file', async () => {
			const document = blankImageEditorDocument(preset);
			document.title = 'Launch / card';
			document.pages[0].layers.push({
				id: 'image',
				type: 'image',
				name: 'Photo',
				visible: true,
				locked: false,
				opacity: 1,
				transform: defaultTransform(320, 240),
				image: {
					media_id: 'media-source',
					source_width: 2,
					source_height: 2,
					fit: 'cover',
					crop: { x: 0, y: 0, width: 1, height: 1 },
					adjustments: defaultImageAdjustments(),
					lens_effect: {
						kind: 'prism',
						amount: 0.4,
						threshold: 0.8,
						size: 0.2,
						angle: 15,
						blades: 6
					},
					animation: {
						source_frame_count: 3,
						repeat: 0,
						frames: [
							{ source_index: 2, duration_ms: 200 },
							{ source_index: 0, duration_ms: 100 }
						]
					}
				}
			});
			expect(imageEditorPortableMediaIDs(document)).toEqual(['media-source']);
			const archive = await createImageEditorProjectArchive(document, async () => ({
				name: 'source.png',
				mimeType: 'image/png',
				blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })
			}));
			const parsed = await parseImageEditorProjectArchive(
				new File([archive], safeImageEditorProjectFilename(document.title), {
					type: archive.type
				})
			);

			expect(parsed.document.title).toBe('Launch / card');
			expect(parsed.document.pages[0].layers[0].image?.lens_effect).toMatchObject({
				kind: 'prism',
				amount: 0.4,
				angle: 15
			});
			expect(parsed.document.pages[0].layers[0].image?.animation).toEqual({
				source_frame_count: 3,
				repeat: 0,
				frames: [
					{ source_index: 2, duration_ms: 200 },
					{ source_index: 0, duration_ms: 100 }
				]
			});
			expect(parsed.document.brand_kit_id).toBeUndefined();
			expect(parsed.media).toHaveLength(1);
			expect(parsed.media[0].id).toBe('media-source');
			expect([...new Uint8Array(await parsed.media[0].file.arrayBuffer())]).toEqual([1, 2, 3]);
			expect(safeImageEditorProjectFilename(document.title)).toBe('Launch-card.openpost-image');
		});
	});
});

describe('buildPdfFromJpegPages', () => {
	it('sizes pages from CSS pixels and embeds images at their own resolution', () => {
		const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
		const pdfBytes = buildPdfFromJpegPages([
			{
				jpegBytes: fakeJpeg,
				pixelWidth: 2160,
				pixelHeight: 2700,
				pageWidthPx: 1080,
				pageHeightPx: 1350
			},
			{
				jpegBytes: fakeJpeg,
				pixelWidth: 1080,
				pixelHeight: 1920,
				pageWidthPx: 1080,
				pageHeightPx: 1920
			}
		]);
		const text = new TextDecoder('latin1').decode(pdfBytes);
		expect(text.startsWith('%PDF-1.4\n')).toBe(true);
		expect(text).toContain('/Type /Pages /Kids [5 0 R 8 0 R] /Count 2');
		expect(text).toContain('/MediaBox [0 0 810 1012.5]');
		expect(text).toContain('/MediaBox [0 0 810 1440]');
		expect(text).toContain('/Width 2160 /Height 2700');
		expect(text).toContain('/Filter /DCTDecode /Length 8');
		expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
	});

	it('throws when given zero pages', () => {
		expect(() => buildPdfFromJpegPages([])).toThrow();
	});
});
