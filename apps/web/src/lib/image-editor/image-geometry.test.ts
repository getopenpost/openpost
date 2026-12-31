import { describe, expect, it } from 'vitest';
import { applyImageEditorCropWindow, rotateImageEditorTransformAroundCenter } from './crop';
import type { ImageEditorLayer, ImageEditorDocument, ImageEditorPreset } from './types';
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

describe('crop transforms', () => {
	function layer(overrides: Partial<ImageEditorLayer['transform']> = {}): ImageEditorLayer {
		return {
			id: 'image',
			type: 'image',
			name: 'Image',
			visible: true,
			locked: false,
			opacity: 1,
			transform: {
				x: 100,
				y: 200,
				width: 400,
				height: 200,
				rotation: 0,
				flip_x: false,
				flip_y: false,
				...overrides
			},
			image: {
				media_id: 'media',
				source_width: 800,
				source_height: 400,
				fit: 'stretch',
				crop: { x: 0, y: 0, width: 1, height: 1 },
				adjustments: {
					brightness: 0,
					contrast: 0,
					saturation: 0,
					temperature: 0,
					tint: 0,
					vibrance: 0,
					hue: 0,
					exposure: 0,
					highlights: 0,
					shadows: 0,
					blur: 0
				}
			}
		};
	}

	describe('OpenPost Image Editor interactive crop geometry', () => {
		it('repositions source pixels without moving the outer crop frame', () => {
			const result = applyImageEditorCropWindow(
				layer(),
				{ x: 0.25, y: 0, width: 0.5, height: 1 },
				{ x: 0.4, y: 0, width: 0.5, height: 1 }
			);

			expect(result.crop).toEqual({ x: 0.4, y: 0, width: 0.5, height: 1 });
			expect(result.transform).toMatchObject({
				x: 200,
				y: 200,
				width: 200,
				height: 200
			});
		});

		it('rotates the crop offset with the image and maps flipped source coordinates', () => {
			const result = applyImageEditorCropWindow(layer({ rotation: 90, flip_x: true }), {
				x: 0.1,
				y: 0.25,
				width: 0.5,
				height: 0.5
			});

			expect(result.crop).toMatchObject({
				x: 0.4,
				y: 0.25,
				width: 0.5,
				height: 0.5
			});
			expect(result.transform.x).toBeCloseTo(50);
			expect(result.transform.y).toBeCloseTo(240);
		});

		it('rotates a crop frame around its visual center', () => {
			const transform = layer({
				x: 120,
				y: 340,
				width: 600,
				height: 477
			}).transform;
			const rotated = rotateImageEditorTransformAroundCenter(transform, 90);

			expect(rotated).toMatchObject({
				x: 658.5,
				y: 278.5,
				width: 600,
				height: 477,
				rotation: 90
			});
		});
	});
});

describe('page resizing', () => {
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

			it('keeps a painted overlay over the whole page in a wider and a taller size', () => {
				const post = launchPost();
				post.pages[0].layers.push({
					id: 'overlay',
					type: 'paint',
					name: 'Overlay',
					visible: true,
					locked: false,
					opacity: 1,
					transform: { ...layer(post, 'photo').transform, x: 0, y: 0, width: 1080, height: 1350 },
					paint: {
						kind: 'gradient',
						color: '#000000',
						size: 1,
						opacity: 1,
						source_width: 1080,
						source_height: 1350,
						points: [],
						spans: []
					}
				});
				for (const [width, height] of [
					[1600, 900],
					[1080, 1920]
				])
					expect(
						layer(resizeImageEditorDocument(post, { width, height, mode: 'smart' }), 'overlay')
							.transform
					).toMatchObject({ x: 0, y: 0, width, height });
			});

			it('turns a 4:5 post into a story without bands', () => {
				const resized = resizeImageEditorDocument(launchPost(), {
					width: 1080,
					height: 1920,
					mode: 'smart'
				});

				// The photo keeps its shape, covers the taller page, and stays centered where it was.
				const scale = 1920 / 1350;
				const photo = layer(resized, 'photo').transform;
				expect(photo.width).toBeCloseTo(1080 * scale);
				expect(photo.height).toBeCloseTo(1920);
				expect(photo.x).toBeCloseTo(540 - 540 * scale);
				expect(photo.y).toBeCloseTo(0);
				expect(layer(resized, 'photo').image?.fit).toBe('stretch');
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

			it('keeps a framed photo and its aligned cutout on the same subject', () => {
				const document = blankImageEditorDocument({ ...preset, width_px: 1080, height_px: 1350 });
				// A wide photo framed so the subject at x = 540 sits in the middle of the page.
				const photo = imageLayer('framed', 2021, 1349, -70, 1);
				const cutout = { ...imageLayer('cutout', 2021, 1349, -70, 1) };
				document.pages[0].layers = [photo, cutout];

				const resized = resizeImageEditorDocument(document, {
					width: 1080,
					height: 1920,
					mode: 'smart'
				});

				const framed = layer(resized, 'framed').transform;
				expect(layer(resized, 'cutout').transform).toEqual(framed);
				// The page center lands on the same photo point, so the subject stays centered.
				const subject = (540 - framed.x) / framed.width;
				expect(subject).toBeCloseTo((540 + 70) / 2021, 3);
				expect(framed.x).toBeLessThanOrEqual(0);
				expect(framed.x + framed.width).toBeGreaterThanOrEqual(1080);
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
				// The portrait photo covers the wide page by its width, centered vertically.
				const photo = layer(resized, 'photo').transform;
				expect(photo).toMatchObject({ x: 0, width: 1920 });
				expect(photo.height).toBeCloseTo(1350 * (1920 / 1080));
				expect(photo.y + photo.height / 2).toBeCloseTo(540);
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

			it('keeps touching, overlapping and close layers together across thumbnail resizes', () => {
				const thumbnail = blankImageEditorDocument({
					...preset,
					width_px: 1280,
					height_px: 720
				});
				const badge: ImageEditorLayer = {
					...rectangleLayer(),
					id: 'badge',
					name: 'Lecture Badge',
					transform: defaultTransform(260, 54, 510, 32)
				};
				const badgeLabel: ImageEditorLayer = {
					id: 'badge-label',
					type: 'text',
					name: 'Lecture Label',
					visible: true,
					locked: false,
					opacity: 1,
					transform: defaultTransform(260, 34, 510, 40),
					text: {
						text: 'LECTURE',
						font_family: 'Manrope',
						font_weight: 800,
						font_style: 'normal',
						font_size: 30,
						color: '#ffffff',
						align: 'center',
						line_height: 1.1,
						letter_spacing: 4,
						stroke_width: 0,
						shadow: { color: '#000000', blur: 0, offset_x: 0, offset_y: 0 }
					}
				};
				const headline: ImageEditorLayer = {
					...badgeLabel,
					id: 'headline',
					name: 'Headline',
					transform: defaultTransform(1160, 110, 60, 102),
					text: { ...badgeLabel.text!, text: 'COMPUTER\nNETWORKS', font_size: 110 }
				};
				// Packet sits 15px above topology (close, not overlapping) and 54px below headline;
				// client and server overlap topology on left and right.
				const topology = imageLayer('topology', 768, 292, 260, 378);
				const client = imageLayer('client', 248, 171, 58, 430);
				const server = imageLayer('server', 210, 177, 1012, 428);
				const packet = imageLayer('packet', 148, 97, 568, 266);
				thumbnail.pages[0].layers = [badge, badgeLabel, headline, topology, client, server, packet];

				const baseDxPacket = packet.transform.x - topology.transform.x;
				const baseDyPacket = packet.transform.y - topology.transform.y;
				const baseDxClient = client.transform.x - topology.transform.x;
				const baseDyClient = client.transform.y - topology.transform.y;
				const baseDxServer = server.transform.x - topology.transform.x;
				const baseDyServer = server.transform.y - topology.transform.y;
				const baseDyBadge = badgeLabel.transform.y - badge.transform.y;

				for (const [width, height] of [
					[1080, 1080],
					[1080, 1920],
					[1200, 630]
				] as const) {
					const resized = resizeImageEditorDocument(thumbnail, { width, height, mode: 'smart' });
					const rTop = layer(resized, 'topology').transform;
					const rPack = layer(resized, 'packet').transform;
					const rCli = layer(resized, 'client').transform;
					const rSrv = layer(resized, 'server').transform;
					const rBadge = layer(resized, 'badge').transform;
					const rBadgeLabel = layer(resized, 'badge-label').transform;

					const diagramScale = rTop.width / topology.transform.width;
					expect(rPack.width / packet.transform.width).toBeCloseTo(diagramScale, 4);
					expect(rPack.x - rTop.x).toBeCloseTo(baseDxPacket * diagramScale, 2);
					expect(rPack.y - rTop.y).toBeCloseTo(baseDyPacket * diagramScale, 2);
					expect(rCli.x - rTop.x).toBeCloseTo(baseDxClient * diagramScale, 2);
					expect(rCli.y - rTop.y).toBeCloseTo(baseDyClient * diagramScale, 2);
					expect(rSrv.x - rTop.x).toBeCloseTo(baseDxServer * diagramScale, 2);
					expect(rSrv.y - rTop.y).toBeCloseTo(baseDyServer * diagramScale, 2);

					const badgeScale = rBadge.width / badge.transform.width;
					expect(rBadgeLabel.y - rBadge.y).toBeCloseTo(baseDyBadge * badgeScale, 2);
					expectInsidePage(resized);
					expect(validateImageEditorDocument(resized)).toEqual([]);
				}
			});
		});
	});
});
