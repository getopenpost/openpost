import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { OpenPostFabricAdapter } from './fabric-adapter';
import { PageScene } from './page-scene';
import { ImageEditorController } from './editor.svelte';
import {
	blankImageEditorDocument,
	blankImageEditorPage,
	defaultImageAdjustments,
	defaultTransform
} from './document';
import { registerLocalImageEditorMedia, releaseLocalImageEditorMedia } from './local-media-url';
import {
	clearImageEditorPreviewCache,
	imageEditorPreviewCacheStats,
	queueImageEditorPreview,
	resetImageEditorPreviewCacheStats,
	retainImageEditorPreview
} from './preview-queue';
import {
	clearImageEditorExportCanvasCache,
	disposeImageEditorPreviewPool,
	renderImageEditorPages,
	renderImageEditorPreview,
	type ImageEditorExportCanvasCacheEntry
} from './static-renderer';
import { IMAGE_COLOR_GRADE_VERSION } from '#lib/editor-color-grade/model.ts';
import { checkOpenImageDesign } from './actions/browser';
import { renderImagePageSheet } from '#lib/editor-agent/image-sheet.ts';
import type { ImageEditorDocument, ImageEditorLayer, ImageEditorPage } from './types';
import PerformanceFixture from './performance.fixture.svelte';

async function createHighResPatternBlob(width: number, height: number): Promise<Blob> {
	const canvas = window.document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d')!;
	ctx.fillStyle = '#204060';
	ctx.fillRect(0, 0, width, height);
	// High-contrast 1px vertical marker line that changes color if downsampled and upscaled.
	ctx.fillStyle = '#ff2020';
	ctx.fillRect(Math.floor(width / 2), 0, 1, height);
	ctx.fillStyle = '#20ff80';
	ctx.fillRect(Math.floor(width / 4), Math.floor(height / 4), 2, 2);
	const blob = await new Promise<Blob>((resolve, reject) =>
		canvas.toBlob(
			(result) => (result ? resolve(result) : reject(new Error('blob failed'))),
			'image/png'
		)
	);
	canvas.width = canvas.height = 0;
	return blob;
}

function highResPhotoDocument(mediaID: string, width = 1600, height = 1200): ImageEditorDocument {
	const layer: ImageEditorLayer = {
		id: 'photo-1',
		type: 'image',
		name: 'Photo',
		visible: true,
		locked: false,
		opacity: 1,
		transform: defaultTransform(width, height, 0, 0),
		image: {
			media_id: mediaID,
			source_width: width,
			source_height: height,
			fit: 'stretch',
			crop: { x: 0, y: 0, width: 1, height: 1 },
			adjustments: { ...defaultImageAdjustments(), brightness: 0.15 },
			color_grade_version: IMAGE_COLOR_GRADE_VERSION
		}
	};
	return {
		schema_version: 2,
		title: 'Full-res parity test',
		preset_key: 'custom',
		width_px: width,
		height_px: height,
		brand_kit_revision: 0,
		export_defaults: { format: 'png', quality: 0.92, matte_color: '#ffffff' },
		pages: [
			{
				id: 'page-1',
				name: 'Page 1',
				background_color: '#ffffff',
				background: { type: 'solid', color: '#ffffff', opacity: 1 },
				layers: [layer]
			}
		]
	};
}

function makeController(document: ImageEditorDocument): ImageEditorController {
	const editor = new ImageEditorController();
	editor.load({
		id: 'perf-test',
		workspace_id: 'local',
		created_by_id: 'test',
		can_edit: true,
		revision: 1,
		created_at: '2026-09-06',
		updated_at: '2026-09-06',
		document
	});
	return editor;
}

describe('Image Editor performance invariants and full-resolution safety', () => {
	it('reads full-resolution pixels for eyedropper, magic select, erase, and export while the page is shown small', async () => {
		const mediaID = 'local_media_perf_fullres_check';
		const blob = await createHighResPatternBlob(1600, 1200);
		registerLocalImageEditorMedia(mediaID, blob);
		const document = highResPhotoDocument(mediaID, 1600, 1200);
		const page = document.pages[0];

		const liveCanvas = window.document.createElement('canvas');
		const refCanvas = window.document.createElement('canvas');
		window.document.body.append(liveCanvas, refCanvas);
		const liveAdapter = new OpenPostFabricAdapter({
			canvas: liveCanvas,
			document,
			page,
			zoom: 0.25,
			readOnly: false,
			onSelection: () => undefined,
			onTransform: () => undefined,
			onTextChange: () => undefined
		});
		const refAdapter = new PageScene({ canvas: refCanvas, document, page });

		try {
			await Promise.all([liveAdapter.mount(), refAdapter.mount()]);
			const probe = { x: 800, y: 600 };
			const refPixel = refCanvas.getContext('2d')!.getImageData(probe.x, probe.y, 1, 1).data;

			const gradedPage: ImageEditorPage = {
				...page,
				layers: page.layers.map((layer) => ({
					...layer,
					image: {
						...layer.image!,
						adjustments: { ...layer.image!.adjustments, brightness: 0.15 }
					}
				}))
			};
			const gradedDoc = { ...document, pages: [gradedPage] };
			await liveAdapter.sync(gradedDoc, gradedPage);
			expect(liveCanvas.width).toBeLessThan(1600);

			const read = await liveAdapter.readPixels((pixels) => ({
				eyedropper: pixels.samplePage(probe, 1),
				layer: pixels.sampleLayer('photo-1', probe, 1),
				selection: pixels.rasterizeLayers(['photo-1']),
				erase: pixels.rasterizeLayerAt('photo-1', probe)
			}));
			expect([...read!.eyedropper!.centerPixel]).toEqual([...refPixel]);
			expect([...read!.layer!.centerPixel]).toEqual([...refPixel]);
			const offset = (probe.y * read!.selection!.width + probe.x) * 4;
			expect([...read!.selection!.data.slice(offset, offset + 4)]).toEqual([...refPixel]);
			expect(read!.erase!.image.width).toBe(1600);
			expect(read!.erase!.image.height).toBe(1200);

			// Export reads full-res pixels and reuses cached export canvases across PNG -> JPEG switch
			const canvasCache = new Map<string, ImageEditorExportCanvasCacheEntry>();
			try {
				const pngPages = await renderImageEditorPages(
					gradedDoc,
					['page-1'],
					undefined,
					undefined,
					1,
					{
						canvasCache
					}
				);
				expect(pngPages).toHaveLength(1);
				expect(pngPages[0].blob.type).toBe('image/png');
				expect(canvasCache.size).toBe(1);

				const jpgDoc: ImageEditorDocument = {
					...gradedDoc,
					export_defaults: { ...gradedDoc.export_defaults, format: 'jpeg' }
				};
				const jpgPages = await renderImageEditorPages(jpgDoc, ['page-1'], undefined, undefined, 1, {
					canvasCache
				});
				expect(jpgPages).toHaveLength(1);
				expect(jpgPages[0].blob.type).toBe('image/jpeg');
			} finally {
				clearImageEditorExportCanvasCache(canvasCache);
				expect(canvasCache.size).toBe(0);
			}
		} finally {
			liveAdapter.dispose();
			refAdapter.dispose();
			liveCanvas.remove();
			refCanvas.remove();
			releaseLocalImageEditorMedia(mediaID);
		}
	});

	it('cancels color preview on Escape and commits on window blur, tab switch, and release', async () => {
		const doc = highResPhotoDocument('local_media_unused', 400, 300);
		const editor = makeController(doc);
		editor.selectLayer('photo-1');
		const screen = render(PerformanceFixture, { editor, mode: 'color' });

		try {
			const slider = screen.getByRole('slider', { name: 'Brightness' }).element();
			expect(slider).toBeInstanceOf(HTMLElement);

			// 1. Escape mid-drag cancels preview and reverts without adding undo
			editor.beginImageAdjustmentGesture(['photo-1'], 'brightness');
			editor.previewImageAdjustment(['photo-1'], 'brightness', 0.5);
			expect(editor.colorPreviewActive).toBe(true);
			slider.dispatchEvent(
				new PointerEvent('pointerdown', { bubbles: true, button: 0, isPrimary: true, pointerId: 1 })
			);
			slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			expect(editor.colorPreviewActive).toBe(false);
			expect(editor.activePage?.layers[0].image?.adjustments.brightness).toBe(0.15);
			expect(editor.canUndo).toBe(false);

			// 2. Pointer cancel mid-drag cancels preview
			slider.dispatchEvent(
				new PointerEvent('pointerdown', {
					bubbles: true,
					button: 0,
					isPrimary: true,
					pointerId: 2,
					clientX: 50
				})
			);
			editor.previewImageAdjustment(['photo-1'], 'brightness', 0.4);
			expect(editor.colorPreviewActive).toBe(true);
			slider.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 2 }));
			expect(editor.colorPreviewActive).toBe(false);
			expect(editor.activePage?.layers[0].image?.adjustments.brightness).toBe(0.15);

			// 3. Window blur mid-drag commits the edit and exits preview (does not discard work)
			editor.beginImageAdjustmentGesture(['photo-1'], 'brightness');
			editor.previewImageAdjustment(['photo-1'], 'brightness', 0.6);
			expect(editor.colorPreviewActive).toBe(true);
			window.dispatchEvent(new Event('blur'));
			expect(editor.colorPreviewActive).toBe(false);
			expect(editor.activePage?.layers[0].image?.adjustments.brightness).toBe(0.6);
			expect(editor.canUndo).toBe(true);
			editor.undo();
			expect(editor.activePage?.layers[0].image?.adjustments.brightness).toBe(0.15);

			// 4. Tab switch (visibilitychange with hidden=true) mid-drag commits the edit and exits preview
			editor.beginImageAdjustmentGesture(['photo-1'], 'brightness');
			editor.previewImageAdjustment(['photo-1'], 'brightness', 0.7);
			expect(editor.colorPreviewActive).toBe(true);
			Object.defineProperty(window.document, 'hidden', { configurable: true, value: true });
			try {
				window.document.dispatchEvent(new Event('visibilitychange'));
			} finally {
				Object.defineProperty(window.document, 'hidden', { configurable: true, value: false });
			}
			expect(editor.colorPreviewActive).toBe(false);
			expect(editor.activePage?.layers[0].image?.adjustments.brightness).toBe(0.7);
			expect(editor.canUndo).toBe(true);
			editor.undo();
			expect(editor.activePage?.layers[0].image?.adjustments.brightness).toBe(0.15);

			// 5. Normal multi-step drag commits exactly one undo entry and exits preview
			editor.previewImageAdjustment(['photo-1'], 'brightness', 0.25);
			editor.previewImageAdjustment(['photo-1'], 'brightness', 0.35);
			editor.previewImageAdjustment(['photo-1'], 'brightness', 0.45);
			editor.commitImageAdjustmentGesture();
			expect(editor.colorPreviewActive).toBe(false);
			expect(editor.activePage?.layers[0].image?.adjustments.brightness).toBe(0.45);
			expect(editor.canUndo).toBe(true);
			editor.undo();
			expect(editor.activePage?.layers[0].image?.adjustments.brightness).toBe(0.15);
			expect(editor.canUndo).toBe(false);
		} finally {
			screen.unmount();
		}
	});

	it('forwards abort signals to preview adapters and stops their in-flight media downloads', async () => {
		disposeImageEditorPreviewPool();
		const plainDoc = blankImageEditorDocument({
			key: 'custom',
			name: 'Seed Pool',
			default_format: 'png',
			profiles: [],
			width_px: 400,
			height_px: 400
		});
		// Populate the preview adapter pool with a 400x400 adapter so the next render reuses it.
		await renderImageEditorPreview(plainDoc, plainDoc.pages[0]);

		const observedSignals: AbortSignal[] = [];
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
			(_input, init) =>
				new Promise((_resolve, reject) => {
					const signal = init?.signal;
					if (signal) {
						observedSignals.push(signal);
						signal.addEventListener(
							'abort',
							() => reject(new DOMException('Aborted', 'AbortError')),
							{ once: true }
						);
					}
				})
		);
		const remoteDoc = highResPhotoDocument('remote_media_abort_test', 400, 400);
		const controller = new AbortController();
		try {
			const pending = renderImageEditorPreview(remoteDoc, remoteDoc.pages[0], controller.signal);
			await expect.poll(() => observedSignals.length).toBe(1);
			controller.abort();
			await expect(pending).rejects.toThrow(/cancel|abort/i);
			expect(observedSignals[0]?.aborted).toBe(true);
		} finally {
			fetchSpy.mockRestore();
			disposeImageEditorPreviewPool();
		}
	});

	it('caches page thumbnails by immutable page reference across undo and re-requests', async () => {
		clearImageEditorPreviewCache();
		resetImageEditorPreviewCacheStats();
		const doc = blankImageEditorDocument({
			key: 'custom',
			name: 'Cache',
			default_format: 'png',
			profiles: [],
			width_px: 300,
			height_px: 300
		});
		doc.pages = [
			{ ...blankImageEditorPage('Page 1'), id: 'p1' },
			{ ...blankImageEditorPage('Page 2'), id: 'p2' }
		];
		const editor = makeController(doc);
		const controller = new AbortController();
		try {
			const p1Original = editor.document!.pages[0];
			const p2Original = editor.document!.pages[1];

			// Initial renders are cache misses
			await queueImageEditorPreview(editor.document!, p1Original, controller.signal, Symbol('p1'));
			await queueImageEditorPreview(editor.document!, p2Original, controller.signal, Symbol('p2'));
			expect(imageEditorPreviewCacheStats()).toEqual({ hits: 0, misses: 2 });

			// Repeated requests for the same immutable page references hit cache with zero redraws
			await queueImageEditorPreview(editor.document!, p1Original, controller.signal, Symbol('p1'));
			await queueImageEditorPreview(editor.document!, p2Original, controller.signal, Symbol('p2'));
			expect(imageEditorPreviewCacheStats()).toEqual({ hits: 2, misses: 2 });

			// Mutating page 1 creates a new page 1 reference while page 2 stays identical
			editor.addShape('rectangle');
			const p1Edited = editor.document!.pages[0];
			expect(p1Edited).not.toBe(p1Original);
			expect(editor.document!.pages[1]).toBe(p2Original);

			await queueImageEditorPreview(editor.document!, p1Edited, controller.signal, Symbol('p1'));
			await queueImageEditorPreview(editor.document!, p2Original, controller.signal, Symbol('p2'));
			expect(imageEditorPreviewCacheStats()).toEqual({ hits: 3, misses: 3 });

			// Undoing restores p1Original reference -> instant cache hit with zero redraws!
			editor.undo();
			expect(editor.document!.pages[0]).toBe(p1Original);
			await queueImageEditorPreview(
				editor.document!,
				editor.document!.pages[0],
				controller.signal,
				Symbol('p1')
			);
			expect(imageEditorPreviewCacheStats()).toEqual({ hits: 4, misses: 3 });
		} finally {
			controller.abort();
			clearImageEditorPreviewCache();
			disposeImageEditorPreviewPool();
		}
	});

	it('shows the last preview of a page until its photo has arrived, then the page', async () => {
		const remote = highResPhotoDocument('remote_media_stand_in_test', 400, 300);
		remote.pages[0].layers[0].image!.adjustments = defaultImageAdjustments();
		const editor = makeController(remote);
		const { document, activePage } = editor;
		retainImageEditorPreview(
			`${activePage!.id}:${document!.width_px}:${document!.height_px}`,
			await createHighResPatternBlob(40, 30)
		);
		let deliver: (response: Response) => void = () => undefined;
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(() => new Promise((resolve) => (deliver = resolve)));
		const screen = render(PerformanceFixture, { editor, mode: 'canvas' });
		const standIn = () =>
			screen.container.querySelector<HTMLImageElement>(
				'[data-testid="image-editor-page-stand-in"]'
			);
		try {
			await expect.poll(() => fetchSpy.mock.calls.length).toBeGreaterThan(0);
			await expect.poll(() => standIn()?.naturalWidth).toBe(40);
			deliver(new Response(await createHighResPatternBlob(400, 300)));
			await expect.poll(standIn).toBeNull();
			const canvas = screen.container.querySelector<HTMLCanvasElement>('.lower-canvas')!;
			const { width, height } = canvas;
			const corner = canvas.getContext('2d')!.getImageData(width * 0.1, height * 0.1, 1, 1);
			// The photo's own color, not the page behind it.
			expect([...corner.data]).toEqual([0x20, 0x40, 0x60, 255]);
		} finally {
			fetchSpy.mockRestore();
			await screen.unmount();
		}
	});

	it('preserves structural sharing and shares immutable pixelSelection.data across edits', () => {
		const doc = blankImageEditorDocument({
			key: 'custom',
			name: 'Sharing',
			default_format: 'png',
			profiles: [],
			width_px: 400,
			height_px: 400
		});
		const layers: ImageEditorLayer[] = [];
		for (let i = 0; i < 60; i++) {
			layers.push({
				id: `layer-${i}`,
				type: 'shape',
				name: `Layer ${i}`,
				visible: true,
				locked: false,
				opacity: 1,
				transform: defaultTransform(40, 40, (i % 10) * 40, Math.floor(i / 10) * 40),
				shape: { kind: 'rectangle', fill: '#f97316', stroke: '', stroke_width: 0, radius: 0 }
			});
		}
		doc.pages = [{ ...blankImageEditorPage('Page 1'), id: 'p1', layers }];
		const editor = makeController(doc);
		const mask = new Uint8Array(400 * 400);
		mask[0] = 1;
		editor.applyPixelSelection(mask, ['layer-0'], 'replace');
		const maskRef = editor.pixelSelection!.data;

		const unchangedBefore = editor.document!.pages[0].layers[59];
		editor.updateLayer('layer-0', { opacity: 0.5 });

		// Unchanged layers stay reference-identical, and pixelSelection.data is shared rather than copied
		expect(editor.document!.pages[0].layers[59]).toBe(unchangedBefore);
		expect(editor.pixelSelection!.data).toBe(maskRef);

		editor.undo();
		expect(editor.pixelSelection!.data).toBe(maskRef);
	});

	it('preserves every coalesced pencil point and pressure value and commits one undo entry', async () => {
		const doc = blankImageEditorDocument({
			key: 'custom',
			name: 'Coalesced Stroke',
			default_format: 'png',
			profiles: [],
			width_px: 400,
			height_px: 400
		});
		const editor = makeController(doc);
		editor.activeTool = 'pencil';
		editor.pencilSize = 6;
		const addStrokeSpy = vi.spyOn(editor, 'addPencilStroke');
		const screen = render(PerformanceFixture, { editor, mode: 'canvas' });
		try {
			await expect
				.poll(
					() =>
						Boolean(
							screen.container.querySelector('[data-testid="image-editor-selection-surface"]') &&
							screen.container.querySelector('.upper-canvas') &&
							!screen.container.textContent?.includes('Preparing canvas')
						),
					{ timeout: 10_000 }
				)
				.toBe(true);
			const stage = screen.container.querySelector('[data-testid="image-editor-stage"]');
			const surface = screen.container.querySelector(
				'[data-testid="image-editor-selection-surface"]'
			);
			expect(stage).toBeInstanceOf(HTMLElement);
			expect(surface).toBeInstanceOf(HTMLElement);
			if (!(stage instanceof HTMLElement) || !(surface instanceof HTMLElement)) return;
			await expect.poll(() => stage.getBoundingClientRect().width).toBeGreaterThan(50);
			await expect.poll(() => stage.getBoundingClientRect().height).toBeGreaterThan(50);
			const rect = stage.getBoundingClientRect();

			const startX = rect.left + rect.width * 0.2;
			const startY = rect.top + rect.height * 0.2;
			const mid1X = rect.left + rect.width * 0.35;
			const mid1Y = rect.top + rect.height * 0.35;
			const mid2X = rect.left + rect.width * 0.5;
			const mid2Y = rect.top + rect.height * 0.45;
			const endX = rect.left + rect.width * 0.7;
			const endY = rect.top + rect.height * 0.6;
			const interrupted = {
				bubbles: true,
				button: 0,
				pointerType: 'pen',
				isPrimary: true,
				pointerId: 6
			};
			surface.dispatchEvent(
				new PointerEvent('pointerdown', { ...interrupted, clientX: startX, clientY: startY })
			);
			window.dispatchEvent(new Event('blur'));
			surface.dispatchEvent(
				new PointerEvent('pointerup', { ...interrupted, clientX: endX, clientY: endY })
			);
			expect(addStrokeSpy).not.toHaveBeenCalled();

			surface.dispatchEvent(
				new PointerEvent('pointerdown', {
					bubbles: true,
					button: 0,
					isPrimary: true,
					pointerId: 7,
					pointerType: 'pen',
					pressure: 0.25,
					clientX: startX,
					clientY: startY
				})
			);
			const coalesced1 = new PointerEvent('pointermove', {
				pointerId: 7,
				pointerType: 'pen',
				pressure: 0.4,
				clientX: mid1X,
				clientY: mid1Y
			});
			const coalesced2 = new PointerEvent('pointermove', {
				pointerId: 7,
				pointerType: 'pen',
				pressure: 0.75,
				clientX: mid2X,
				clientY: mid2Y
			});
			const moveEvent = new PointerEvent('pointermove', {
				bubbles: true,
				pointerId: 7,
				pointerType: 'pen',
				pressure: 0.75,
				clientX: mid2X,
				clientY: mid2Y
			});
			Object.defineProperty(moveEvent, 'getCoalescedEvents', {
				value: () => [coalesced1, coalesced2]
			});
			surface.dispatchEvent(moveEvent);
			surface.dispatchEvent(
				new PointerEvent('pointerup', {
					bubbles: true,
					button: 0,
					isPrimary: true,
					pointerId: 7,
					pointerType: 'pen',
					pressure: 0.9,
					clientX: endX,
					clientY: endY
				})
			);

			expect(addStrokeSpy).toHaveBeenCalledTimes(1);
			const savedPoints = addStrokeSpy.mock.calls[0][0];
			expect(savedPoints.length).toBeGreaterThanOrEqual(4);
			expect(savedPoints.map((point) => point.pressure)).toEqual([
				Math.fround(0.25),
				Math.fround(0.4),
				Math.fround(0.75),
				Math.fround(0.9)
			]);
			const paintLayer = editor.activePage?.layers.find((layer) => layer.type === 'paint');
			expect(paintLayer).toBeDefined();
			expect(editor.canUndo).toBe(true);
			editor.undo();
			expect(editor.activePage?.layers.some((layer) => layer.type === 'paint')).toBe(false);
			expect(editor.canUndo).toBe(false);

			// Coalesce burst of wheel pan events into a single animation-frame update
			const viewportEl = screen.container.querySelector('.image-editor-pasteboard');
			expect(viewportEl).toBeInstanceOf(HTMLElement);
			if (!(viewportEl instanceof HTMLElement)) return;
			const startPanX = editor.panX;
			const startPanY = editor.panY;
			for (let i = 0; i < 10; i++) {
				viewportEl.dispatchEvent(
					new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 5, deltaY: 10 })
				);
			}
			// Not applied synchronously on every wheel event
			expect(editor.panX).toBe(startPanX);
			expect(editor.panY).toBe(startPanY);
			await new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
			);
			expect(editor.panX).toBe(startPanX - 50);
			expect(editor.panY).toBe(startPanY - 100);
		} finally {
			screen.unmount();
		}
	});

	it('renders capped backdrops and page sheets without file encode/decode and stops checks on abort', async () => {
		const mediaID = 'local_media_capped_backdrop_sheet';
		const blob = await createHighResPatternBlob(1600, 1200);
		registerLocalImageEditorMedia(mediaID, blob);
		const baseDoc = highResPhotoDocument(mediaID, 1600, 1200);
		const textLayer: ImageEditorLayer = {
			id: 'low-contrast-text',
			type: 'text',
			name: 'Subtle caption',
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(400, 80, 100, 100),
			text: {
				text: 'Barely visible caption',
				font_family: 'sans-serif',
				font_weight: 400,
				font_style: 'normal',
				font_size: 28,
				color: '#254465',
				align: 'left',
				line_height: 1.2,
				letter_spacing: 0,
				stroke_color: '#00000000',
				stroke_width: 0,
				highlight_color: '#00000000',
				shadow: { color: '#00000000', blur: 0, offset_x: 0, offset_y: 0 }
			}
		};
		const page1: ImageEditorPage = {
			...baseDoc.pages[0],
			id: 'page-1',
			layers: [...baseDoc.pages[0].layers, textLayer]
		};
		const page2: ImageEditorPage = {
			...page1,
			id: 'page-2',
			name: 'Page 2'
		};
		const multiDoc: ImageEditorDocument = { ...baseDoc, pages: [page1, page2] };

		const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob');
		const createBitmapSpy = vi.spyOn(globalThis, 'createImageBitmap');
		try {
			const checks = await checkOpenImageDesign(multiDoc, ['page-1', 'page-2']);
			expect(checks.some((item) => item.code === 'low_contrast')).toBe(true);
			// Capped direct canvas path must never PNG-encode or decode an intermediate bitmap.
			expect(toBlobSpy).not.toHaveBeenCalled();
			expect(createBitmapSpy).not.toHaveBeenCalled();

			// Aborting before check runs stops immediately without rendering any pages.
			const abortController = new AbortController();
			abortController.abort();
			const abortedChecks = await checkOpenImageDesign(
				multiDoc,
				['page-1', 'page-2'],
				abortController.signal
			);
			expect(abortedChecks).toEqual([]);

			// renderImagePageSheet draws capped canvases directly without encoding intermediate PNGs.
			const sheet = await renderImagePageSheet(multiDoc, ['page-1', 'page-2']);
			expect(sheet.page_count).toBe(2);
			expect(toBlobSpy).not.toHaveBeenCalled();
			expect(createBitmapSpy).not.toHaveBeenCalled();
		} finally {
			toBlobSpy.mockRestore();
			createBitmapSpy.mockRestore();
			disposeImageEditorPreviewPool();
			releaseLocalImageEditorMedia(mediaID);
		}
	});
});
