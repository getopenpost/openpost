import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { OpenPostFabricAdapter } from './fabric-adapter';
import { defaultImageAdjustments } from './document';
import { registerLocalImageEditorMedia } from './local-media-url';
import { imageEditorMediaCache } from './media-cache';
import { PageScene } from './page-scene';
import {
	allScenes,
	canvasDifference,
	photoValue,
	registerScenePhotos,
	sceneLayer,
	sceneLayers,
	scenePage,
	strayChannels,
	type Scene
} from './page-scene.fixture';
import { photoLevels } from './photo-source';
import type { ImageEditorLayer } from './types';

type LayerEdit = (layer: ImageEditorLayer) => Partial<ImageEditorLayer>;

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));
beforeAll(registerScenePhotos);

/** What screens show: the page at `zoom`, whatever the density of the screen the tests run on. */
async function openLive(
	{ document, page }: Scene,
	zoom = 1,
	onTransform: (id: string, transform: Partial<ImageEditorLayer['transform']>) => void = () =>
		undefined
) {
	const canvas = window.document.createElement('canvas');
	window.document.body.append(canvas);
	const adapter = new OpenPostFabricAdapter({
		canvas,
		document,
		page,
		zoom: zoom / window.devicePixelRatio,
		readOnly: false,
		onSelection: () => undefined,
		onTransform,
		onTextChange: () => undefined
	});
	cleanups.push(() => {
		adapter.dispose();
		canvas.closest('.canvas-container')?.remove();
		canvas.remove();
	});
	await adapter.mount();
	await adapter.whenPhotosReady();
	await nextFrames();
	return { adapter, canvas };
}

async function drawScene({ document, page }: Scene, scale = 1) {
	const canvas = window.document.createElement('canvas');
	const scene = new PageScene({ canvas, document, page, scale });
	cleanups.push(() => scene.dispose());
	await scene.mount();
	return canvas;
}

function nextFrames(): Promise<void> {
	return new Promise((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	);
}

/** Drags with the mouse in screen steps, and looks at the page before letting go. */
async function drag(
	canvas: HTMLCanvasElement,
	from: [number, number],
	to: [number, number],
	beforeRelease: () => Promise<void>
): Promise<void> {
	const surface = canvas.parentElement!.querySelector<HTMLCanvasElement>('.upper-canvas')!;
	const { left, top } = surface.getBoundingClientRect();
	// Ctrl keeps guides from pulling the layer somewhere else.
	const at = (step: number): MouseEventInit => ({
		bubbles: true,
		cancelable: true,
		ctrlKey: true,
		buttons: 1,
		clientX: left + from[0] + ((to[0] - from[0]) * step) / 6,
		clientY: top + from[1] + ((to[1] - from[1]) * step) / 6
	});
	surface.dispatchEvent(new MouseEvent('mousedown', at(0)));
	for (let step = 1; step <= 6; step++) {
		window.document.dispatchEvent(new MouseEvent('mousemove', at(step)));
		await nextFrames();
	}
	await beforeRelease();
	window.document.dispatchEvent(new MouseEvent('mouseup', { ...at(6), buttons: 0 }));
	await nextFrames();
}

function edited({ document, page }: Scene, edit: LayerEdit): Scene {
	const next = {
		...page,
		layers: page.layers.map((layer) => ({ ...layer, ...edit(layer) }))
	};
	return { page: next, document: { ...document, pages: [next] } };
}

const scenes = allScenes();

function expectSamePicture(live: HTMLCanvasElement, expected: HTMLCanvasElement): void {
	expect(canvasDifference(live, expected).mean).toBeLessThanOrEqual(2);
	expect(strayChannels(live, expected)).toBeLessThan(live.width * live.height * 4 * 0.0005);
}

describe('the live page', () => {
	for (const [name, scene] of scenes) {
		it(`shows ${name} like the export does`, async () => {
			const { canvas } = await openLive(scene);
			expectSamePicture(canvas, await drawScene(scene));
		});

		it(`shows ${name} smaller like a thumbnail does`, async () => {
			const { canvas } = await openLive(scene, 0.5);
			expect(canvas.width).toBe(140);
			expectSamePicture(canvas, await drawScene(scene, 0.5));
		});
	}

	it('blurs a photo wider than 4096 pixels to its far edge', async () => {
		const photo = window.document.createElement('canvas');
		photo.width = 5000;
		photo.height = 50;
		const context = photo.getContext('2d')!;
		context.fillStyle = '#ff0000';
		context.fillRect(0, 0, photo.width, photo.height);
		const media_id = 'local_media_wide_photo';
		registerLocalImageEditorMedia(
			media_id,
			await new Promise<Blob>((resolve) => photo.toBlob((blob) => resolve(blob!)))
		);
		const image = photoValue({
			media_id,
			fit: 'stretch',
			source_width: photo.width,
			source_height: photo.height,
			adjustments: { ...defaultImageAdjustments(), blur: 0.1 }
		});
		const canvas = await drawScene(
			scenePage([sceneLayer('wide', { type: 'image', image }, [0, 0, 250, 50])])
		);
		const at = (x: number, y: number) => [
			...canvas.getContext('2d')!.getImageData(x, y, 1, 1).data
		];
		expect(at(5, 25)).toEqual([255, 0, 0, 255]);
		expect(at(245, 5)).toEqual([255, 0, 0, 255]);
	});

	it('places what it has when layers move and fade, and shows what a fresh page would', async () => {
		const scene = scenePage([
			...sceneLayers()['shadow and strokes'],
			...sceneLayers()['blend modes'],
			...sceneLayers()['large photo']
		]);
		const { adapter, canvas } = await openLive(scene);
		adapter.resetPerformanceCounters();
		const moved = edited(scene, ({ transform }) => ({
			opacity: 0.5,
			transform: { ...transform, x: transform.x + 13, y: transform.y - 7 }
		}));
		await adapter.sync(moved.document, moved.page);
		await nextFrames();
		expect(adapter.getPerformanceCounters()).toMatchObject({
			drawn: 0,
			shadowsDrawn: 0,
			direct: 0,
			objectRebuilds: 0,
			decorationRebuilds: 0
		});
		expectSamePicture(canvas, await drawScene(moved));
	});

	it('drags a layer with its stroke and shadow without drawing any of them', async () => {
		const scene = scenes.get('shadow and strokes')!;
		const reported: string[] = [];
		const { adapter, canvas } = await openLive(scene, 1, (id) => reported.push(id));
		adapter.setSelection(['inside']);
		await nextFrames();
		adapter.resetPerformanceCounters();
		await drag(canvas, [60, 95], [78, 119], async () => {
			expect(reported).toEqual([]);
			expect(adapter.getPerformanceCounters()).toMatchObject({
				drawn: 0,
				shadowsDrawn: 0
			});
			adapter.setSelection([]);
			await nextFrames();
			const moved = edited(scene, ({ id, transform }) =>
				id === 'inside'
					? {
							transform: {
								...transform,
								x: transform.x + 18,
								y: transform.y + 24
							}
						}
					: {}
			);
			expectSamePicture(canvas, await drawScene(moved));
		});
	});

	it('moves strokes along with a selection of several layers', async () => {
		const scene = scenes.get('shadow and strokes')!;
		const reported: string[] = [];
		const { adapter, canvas } = await openLive(scene, 1, (id) => reported.push(id));
		adapter.setSelection(['inside', 'center']);
		await nextFrames();
		await drag(canvas, [60, 95], [66, 113], async () => {
			const moved = edited(scene, ({ id, transform }) =>
				id === 'outside'
					? {}
					: {
							transform: {
								...transform,
								x: transform.x + 6,
								y: transform.y + 18
							}
						}
			);
			// Letting go of the selection takes its handles off the canvas.
			adapter.setSelection([]);
			await nextFrames();
			expectSamePicture(canvas, await drawScene(moved));
		});
		adapter.setSelection(['inside', 'center']);
		await nextFrames();
		await drag(canvas, [66, 113], [70, 120], nextFrames);
		expect(reported.toSorted()).toEqual(['center', 'inside']);
	});

	it('draws the selection frame where the layer is, and takes it away again', async () => {
		const scene = scenes.get('shadow and strokes')!;
		const { adapter, canvas } = await openLive(scene);
		const handles = ({ x, y, width, height }: ImageEditorLayer['transform']) =>
			[
				[x, y],
				[x + width, y],
				[x, y + height],
				[x + width, y + height]
			].map(([left, top]) => canvas.getContext('2d')!.getImageData(left, top, 1, 1).data.join());
		const orange = Array.from({ length: 4 }, () => '249,115,22,255');
		const { transform } = scene.page.layers.find(({ id }) => id === 'inside')!;
		await drag(canvas, [60, 95], [60, 95], nextFrames);
		expect(handles(transform)).toEqual(orange);

		const typed = { ...transform, x: 130, y: 90, width: 40, height: 30 };
		const resized = edited(scene, ({ id }) => (id === 'inside' ? { transform: typed } : {}));
		await adapter.sync(resized.document, resized.page);
		await nextFrames();
		expect(handles(typed)).toEqual(orange);

		await drag(canvas, [5, 5], [5, 5], nextFrames);
		expectSamePicture(canvas, await drawScene(resized));
	});

	it('draws only the layer that changed', async () => {
		const scene = scenePage(sceneLayers()['blend modes']);
		const { adapter, canvas } = await openLive(scene);
		adapter.resetPerformanceCounters();
		const recolored = edited(scene, (layer) =>
			layer.id === 'overlay' ? { shape: { ...layer.shape!, fill: '#22c55e' } } : {}
		);
		await adapter.sync(recolored.document, recolored.page);
		await nextFrames();
		expect(adapter.getPerformanceCounters()).toMatchObject({
			drawn: 1,
			shadowsDrawn: 1
		});
		expectSamePicture(canvas, await drawScene(recolored));
	});

	it('keeps up with a reordered page without drawing a layer', async () => {
		const scene = scenePage(sceneLayers()['shapes and lines']);
		const { adapter, canvas } = await openLive(scene);
		adapter.resetPerformanceCounters();
		const page = { ...scene.page, layers: scene.page.layers.toReversed() };
		const reordered = { page, document: { ...scene.document, pages: [page] } };
		await adapter.sync(reordered.document, reordered.page);
		await nextFrames();
		expect(adapter.getPerformanceCounters().drawn).toBe(0);
		expectSamePicture(canvas, await drawScene(reordered));
	});

	it('draws again at the new size when the zoom settles', async () => {
		const scene = scenes.get('large photo')!;
		const { adapter, canvas } = await openLive(scene, 0.25);
		expect(canvas.width).toBe(70);
		adapter.setZoom(1 / window.devicePixelRatio);
		await expect.poll(() => canvas.width).toBe(280);
		await adapter.whenPhotosReady();
		await nextFrames();
		expectSamePicture(canvas, await drawScene(scene));
	});

	it('reads the full page for tools, however small it is shown', async () => {
		const scene = scenes.get('large photo')!;
		const { adapter } = await openLive(scene, 0.25);
		const expected = await drawScene(scene);
		const point = { x: 101, y: 77 };
		const pixel = [...expected.getContext('2d')!.getImageData(point.x, point.y, 1, 1).data];
		expect(adapter.readPixelsNow((page) => page.samplePage(point))).toBeNull();
		const read = await adapter.readPixels((page) => ({
			page: [...page.samplePage(point)!.centerPixel],
			layer: [...page.sampleLayer('large', point)!.centerPixel],
			alone: page.rasterizeLayers(['large'])!,
			alpha: page.layerAlphaMask('large')!,
			own: page.rasterizeLayerAt('large', point)!,
			after: [...page.samplePage(point)!.centerPixel]
		}));
		expect(read).toMatchObject({ page: pixel, layer: pixel, after: pixel });
		const offset = (point.y * 280 + point.x) * 4;
		expect([...read!.alone.data.slice(offset, offset + 4)]).toEqual(pixel);
		expect(read!.alpha[offset / 4]).toBe(1);
		expect(read!.alpha[0]).toBe(0);
		// The photo fills a 200 x 140 box, cropped to its shape, from 2000 rows of its own.
		expect(read!.own.image.height).toBe(2000);
		expect(adapter.readPixelsNow((page) => page.samplePage(point)?.centerPixel)).toEqual(
			new Uint8ClampedArray(pixel)
		);
	});

	it('decodes a large photo once for a zoom, wherever it is shown', async () => {
		photoLevels.clear();
		imageEditorMediaCache.clear();
		const [photo] = sceneLayers()['large photo'];
		const scene = scenePage([photo, { ...photo, id: 'again' }]);
		const before = photoLevels.decodes;
		const first = await openLive(scene, 0.25);
		await first.adapter.sync({ ...scene.document }, { ...scene.page });
		await openLive(scene, 0.25);
		expect(photoLevels.decodes - before).toBe(1);
		expect(photoLevels.retainedPixels).toBeLessThan((3000 * 2000) / 4 + 1);
	});

	it('comes back after its graphics context is lost', async () => {
		const scene = scenes.get('shadow and strokes')!;
		const { canvas } = await openLive(scene);
		const expected = await drawScene(scene);
		const context = canvas.getContext('2d')!;
		context.save();
		context.resetTransform();
		context.clearRect(0, 0, canvas.width, canvas.height);
		context.restore();
		canvas.dispatchEvent(new Event('contextrestored'));
		await expect.poll(() => canvasDifference(canvas, expected).mean).toBeLessThanOrEqual(2);
	});

	it('holds no more after twenty page switches than after one, and nothing once closed', async () => {
		const pages = Array.from({ length: 20 }, (_, index) => ({
			...scenePage([
				...sceneLayers()['shadow and strokes'],
				...sceneLayers()['large photo'],
				...sceneLayers()['styled text']
			]).page,
			id: `page-${index}`
		}));
		const document = { ...scenePage([]).document, pages };
		const { adapter } = await openLive({ document, page: pages[0] });
		const pixels = adapter.getPerformanceCounters().pixels;
		expect(pixels).toBeGreaterThan(0);
		for (const page of pages) {
			await adapter.sync(document, page);
			await adapter.whenPhotosReady();
			await nextFrames();
		}
		expect(adapter.getPerformanceCounters().pixels).toBe(pixels);
		adapter.dispose();
		expect(adapter.getPerformanceCounters().pixels).toBe(0);
	});

	it('updates live color grade across 1D and 3D passes like export does', async () => {
		const scene = scenes.get('large photo')!;
		const { adapter, canvas } = await openLive(scene);
		const initialPixels = adapter.getPerformanceCounters().pixels;
		const steps = [
			{ brightness: 0.35, contrast: 0.2, temperature: 0.25 },
			{ saturation: 0.5, vibrance: 0.4, hue: 0.2 },
			{ brightness: -0.2, shadows: 0.4, highlights: -0.3, saturation: -0.35 }
		];
		for (const patch of steps) {
			const next = edited(scene, (layer) =>
				layer.image
					? {
							image: {
								...layer.image,
								adjustments: { ...defaultImageAdjustments(), ...patch }
							}
						}
					: {}
			);
			await adapter.sync(next.document, next.page);
			await nextFrames();
			expectSamePicture(canvas, await drawScene(next));
		}
		expect(adapter.getPerformanceCounters().pixels).toBe(initialPixels);
	}, 60_000);

	it('sweeps photo blur across detail levels like export does', async () => {
		const scene = scenes.get('large photo')!;
		const { adapter, canvas } = await openLive(scene);
		for (const blur of [0.05, 0.25, 0.65, 1]) {
			const next = edited(scene, (layer) =>
				layer.image
					? {
							image: {
								...layer.image,
								adjustments: { ...defaultImageAdjustments(), blur }
							}
						}
					: {}
			);
			await adapter.sync(next.document, next.page);
			await nextFrames();
			expectSamePicture(canvas, await drawScene(next));
		}
	}, 60_000);

	it('blurs drop shadows in place across blur levels and moves shadow offset without re-blurring', async () => {
		const scene = scenes.get('shadow and strokes')!;
		const { adapter, canvas } = await openLive(scene);
		for (const blur of [0, 12, 36, 72]) {
			adapter.resetPerformanceCounters();
			const next = edited(scene, (layer) =>
				layer.id === 'inside' && layer.effects?.drop_shadow
					? {
							effects: {
								...layer.effects,
								drop_shadow: { ...layer.effects.drop_shadow, blur }
							}
						}
					: {}
			);
			await adapter.sync(next.document, next.page);
			await nextFrames();
			expect(adapter.getPerformanceCounters()).toMatchObject({
				drawn: 0,
				shadowsDrawn: 1
			});
			expectSamePicture(canvas, await drawScene(next));
		}
		const base = edited(scene, (layer) =>
			layer.id === 'inside' && layer.effects?.drop_shadow
				? {
						effects: {
							...layer.effects,
							drop_shadow: {
								...layer.effects.drop_shadow,
								blur: 36,
								distance: 12,
								angle: 45
							}
						}
					}
				: {}
		);
		await adapter.sync(base.document, base.page);
		await nextFrames();
		adapter.resetPerformanceCounters();
		const shifted = edited(base, (layer) =>
			layer.id === 'inside' && layer.effects?.drop_shadow
				? {
						effects: {
							...layer.effects,
							drop_shadow: {
								...layer.effects.drop_shadow,
								distance: 26,
								angle: 120
							}
						}
					}
				: {}
		);
		await adapter.sync(shifted.document, shifted.page);
		await nextFrames();
		expect(adapter.getPerformanceCounters()).toMatchObject({
			drawn: 0,
			shadowsDrawn: 0
		});
		expectSamePicture(canvas, await drawScene(shifted));
	});

	it('hit-tests masked image pixels from cached pictures without redrawing', async () => {
		const scene = scenes.get('masks')!;
		const { adapter, canvas } = await openLive(scene);
		const surface = canvas.parentElement!.querySelector<HTMLCanvasElement>('.upper-canvas')!;
		const { left, top } = surface.getBoundingClientRect();
		const pointerAt = (x: number, y: number) =>
			new PointerEvent('pointerdown', {
				bubbles: true,
				cancelable: true,
				button: 0,
				clientX: left + x,
				clientY: top + y
			});
		adapter.resetPerformanceCounters();
		// Circle mask sits at [192, 8, 80, 80]: corner outside the circle is transparent, center is opaque.
		expect(adapter.hasInteractiveTarget(pointerAt(196, 12))).toBe(false);
		expect(adapter.hasInteractiveTarget(pointerAt(232, 48))).toBe(true);
		expect(adapter.getPerformanceCounters().drawn).toBe(0);
	});
});
