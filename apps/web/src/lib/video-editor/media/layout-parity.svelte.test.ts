import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import { buildShapeMaskTrackIndex, shapeMasksForTrack } from '../shapes/masks';
import { TimelineFrameRenderer } from './render-export';
import { CanvasStackCompositor } from './canvas-stack-compositor';
import { VIDEO_COLOR_SPACE } from './planar-picture';
import {
	VideoPictureComposer,
	type PictureLayer,
	type PictureStep
} from './video-picture-composer';
import {
	computeCoverCrop,
	computeLayoutCells,
	type BentoLayoutPreset
} from '../timeline/bento-layout';
import { buildPhotoMotionKeyframes } from '../timeline/photo-slideshow';
import { resolveKeyframedItemAt } from '../timeline/animated-properties';
import { readImageExif } from './exif';

const WIDTH = 384;
const HEIGHT = 216;

function makePatternPlanes(width: number, height: number, seed: number): Uint8Array<ArrayBuffer> {
	const lumaSize = width * height;
	const chromaSize = lumaSize / 4;
	const planes = new Uint8Array(lumaSize + chromaSize * 2);
	const wave = (at: number, turns: number): number =>
		0.5 + 0.5 * Math.sin(at * turns * Math.PI * 2);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const across = x / width;
			const down = y / height;
			const value =
				0.22 +
				0.22 * across +
				0.14 * down +
				0.14 * wave(across * (1 + (seed % 3) * 0.5) + down * 0.5 + seed * 0.17, 3);
			planes[y * width + x] = Math.round(16 + 219 * value);
		}
	}
	for (let y = 0; y < height / 2; y += 1) {
		for (let x = 0; x < width / 2; x += 1) {
			const at = y * (width / 2) + x;
			planes[lumaSize + at] = Math.round(104 + 28 * wave(x / (width / 2) + seed * 0.21, 2));
			planes[lumaSize + chromaSize + at] = Math.round(
				112 + 28 * wave(y / (height / 2) + seed * 0.37, 2)
			);
		}
	}
	return planes;
}

function makeVideoFrame(width: number, height: number, seed: number): VideoFrame {
	return new VideoFrame(makePatternPlanes(width, height, seed), {
		format: 'I420',
		codedWidth: width,
		codedHeight: height,
		timestamp: 0,
		colorSpace: VIDEO_COLOR_SPACE
	});
}

async function planesOf(videoFrame: VideoFrame): Promise<Uint8Array> {
	const bytes = new Uint8Array(videoFrame.allocationSize());
	await videoFrame.copyTo(bytes);
	videoFrame.close();
	return bytes;
}

/** Insert an APP1 EXIF segment (Orientation + DateTimeOriginal) right after JPEG SOI. */
function injectExifIntoJpeg(
	jpegBytes: Uint8Array,
	orientation: number,
	dateTimeOriginal: string
): Uint8Array<ArrayBuffer> {
	const tiffBuf = new ArrayBuffer(200);
	const tv = new DataView(tiffBuf);
	const tb = new Uint8Array(tiffBuf);
	// Little-endian TIFF header
	tb[0] = 0x49;
	tb[1] = 0x49;
	tv.setUint16(2, 0x002a, true);
	tv.setUint32(4, 8, true);

	// IFD0: 2 entries (Orientation + ExifIFD pointer)
	tv.setUint16(8, 2, true);
	tv.setUint16(10, 0x0112, true);
	tv.setUint16(12, 3, true);
	tv.setUint32(14, 1, true);
	tv.setUint16(18, orientation, true);

	const exifOffset = 8 + 2 + 24 + 4;
	tv.setUint16(22, 0x8769, true);
	tv.setUint16(24, 4, true);
	tv.setUint32(26, 1, true);
	tv.setUint32(30, exifOffset, true);

	// ExifIFD: 1 entry (DateTimeOriginal)
	const strOffset = exifOffset + 2 + 12 + 4;
	tv.setUint16(exifOffset, 1, true);
	tv.setUint16(exifOffset + 2, 0x9003, true);
	tv.setUint16(exifOffset + 4, 2, true);
	tv.setUint32(exifOffset + 6, dateTimeOriginal.length + 1, true);
	tv.setUint32(exifOffset + 10, strOffset, true);

	for (let i = 0; i < dateTimeOriginal.length; i += 1) {
		tb[strOffset + i] = dateTimeOriginal.charCodeAt(i);
	}
	tb[strOffset + dateTimeOriginal.length] = 0;
	const tiffLen = strOffset + dateTimeOriginal.length + 1;

	const app1Len = 2 + 6 + tiffLen;
	const out = new Uint8Array(jpegBytes.length + 2 + app1Len);
	out[0] = 0xff;
	out[1] = 0xd8;
	out[2] = 0xff;
	out[3] = 0xe1;
	out[4] = (app1Len >> 8) & 0xff;
	out[5] = app1Len & 0xff;
	out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6);
	out.set(tb.subarray(0, tiffLen), 12);
	out.set(jpegBytes.subarray(2), 12 + tiffLen);
	return out;
}

describe('layout preview, export canvas, and planar memory compositor parity', () => {
	let canvas: OffscreenCanvas;
	let stack: CanvasStackCompositor;
	let composer: VideoPictureComposer;
	let framesToClose: VideoFrame[];

	beforeEach(() => {
		canvas = new OffscreenCanvas(WIDTH, HEIGHT);
		stack = new CanvasStackCompositor(canvas);
		composer = new VideoPictureComposer(WIDTH, HEIGHT, () => stack);
		framesToClose = [];
	});

	afterEach(() => {
		for (const f of framesToClose) f.close();
		composer.dispose();
		stack.dispose();
	});

	function trackFrame(width: number, height: number, seed: number): VideoFrame {
		const f = makeVideoFrame(width, height, seed);
		framesToClose.push(f);
		return f;
	}

	async function comparePlanarAndCanvas(
		steps: PictureStep[],
		edge = 400
	): Promise<{ mean: number; most: number }> {
		const picture = await composer.compose(steps, 0, '#182028');
		if (!picture) throw new Error('PlanarCompositor fell back to canvas unexpectedly');
		stack.beginFrame(WIDTH, HEIGHT, '#182028');
		for (const step of steps) {
			if (!('transition' in step)) stack.compositeLayer(step.source, step.item, step.alpha, 0);
		}
		stack.assertExactRender();
		const [planar, canvasPlanes] = await Promise.all(
			[picture, composer.fromCanvas(canvas)].map(planesOf)
		);
		const diffs = planar!.map((v, i) => Math.abs(v - canvasPlanes![i]!)).sort((a, b) => a - b);
		return {
			mean: diffs.reduce((sum, v) => sum + v, 0) / diffs.length,
			most: diffs[Math.max(0, diffs.length - 1 - edge)]!
		};
	}

	const layoutCases: Array<{
		name: string;
		preset: BentoLayoutPreset;
		sources: Array<{ w: number; h: number }>;
		gap?: number;
		cornerRadius?: number;
		focus?: { x: number; y: number };
	}> = [
		{
			name: 'side-by-side fill with gap and rounded corners',
			preset: 'side-by-side',
			sources: [
				{ w: 384, h: 216 },
				{ w: 384, h: 216 }
			],
			gap: 8,
			cornerRadius: 12,
			focus: { x: 0.2, y: 0.5 }
		},
		{
			name: 'stacked fill',
			preset: 'stacked',
			sources: [
				{ w: 384, h: 216 },
				{ w: 384, h: 216 }
			],
			gap: 6
		},
		{
			name: 'three-row fill',
			preset: 'three-row',
			sources: [
				{ w: 384, h: 216 },
				{ w: 384, h: 216 },
				{ w: 384, h: 216 }
			],
			gap: 6
		},
		{
			name: 'one-big-two-small fill',
			preset: 'one-big-two-small',
			sources: [
				{ w: 384, h: 216 },
				{ w: 384, h: 216 },
				{ w: 384, h: 216 }
			],
			gap: 6
		},
		{
			name: 'grid-4 fill',
			preset: 'grid-4',
			sources: [
				{ w: 384, h: 216 },
				{ w: 384, h: 216 },
				{ w: 384, h: 216 },
				{ w: 384, h: 216 }
			],
			gap: 6
		},
		{
			name: 'pip-br with rounded corner overlay',
			preset: 'pip-br',
			sources: [
				{ w: 384, h: 216 },
				{ w: 384, h: 216 }
			],
			gap: 12,
			cornerRadius: 10
		},
		{
			name: 'vertical-beside-wide (phone + wide)',
			preset: 'vertical-beside-wide',
			sources: [
				{ w: 128, h: 224 },
				{ w: 384, h: 216 }
			],
			gap: 6
		},
		{
			name: 'two-vertical on wide canvas',
			preset: 'two-vertical',
			sources: [
				{ w: 128, h: 224 },
				{ w: 128, h: 224 }
			],
			gap: 8,
			focus: { x: 0.5, y: 0.25 }
		},
		{
			name: 'three-vertical on wide canvas',
			preset: 'three-vertical',
			sources: [
				{ w: 128, h: 224 },
				{ w: 128, h: 224 },
				{ w: 128, h: 224 }
			],
			gap: 6
		}
	];

	it.each(layoutCases)(
		'draws $name identically in planar memory and export canvas',
		async (spec) => {
			const layoutItems = spec.sources.map((src, i) => ({
				id: `clip-${i}`,
				sourceWidth: src.w,
				sourceHeight: src.h
			}));
			const placements = computeLayoutCells(layoutItems, WIDTH, HEIGHT, {
				preset: spec.preset,
				gap: spec.gap ?? 0,
				cornerRadius: spec.cornerRadius,
				cells: spec.focus ? [{ fit: 'fill', focus: spec.focus }] : undefined
			});
			const layers: PictureLayer[] = spec.sources.map((src, i) => {
				const id = `clip-${i}`;
				const placed = placements.get(id)!;
				const item: TimelineItem = {
					id,
					trackId: `v${i}`,
					from: 0,
					durationInFrames: 30,
					label: id,
					type: 'video',
					sourceWidth: src.w,
					sourceHeight: src.h,
					transform: placed.transform,
					crop: placed.crop
				};
				return {
					item,
					alpha: 1,
					source: {
						source: trackFrame(src.w, src.h, i + 1),
						width: src.w,
						height: src.h,
						opaque: true
					}
				};
			});

			const { mean, most } = await comparePlanarAndCanvas(layers, 900);
			expect(mean).toBeLessThan(0.8);
			expect(most).toBeLessThan(12);
		}
	);

	it('draws blurred vertical-on-wide side fill and mid-motion slideshow keyframes identically in planar memory and export canvas', async () => {
		const srcW = 128;
		const srcH = 224;
		const frame = trackFrame(srcW, srcH, 5);
		const bgCrop = computeCoverCrop(srcW, srcH, WIDTH, HEIGHT);
		const fgW = Math.round(HEIGHT * (srcW / srcH));
		const motion = buildPhotoMotionKeyframes({
			sourceWidth: srcW,
			sourceHeight: srcH,
			cellWidth: fgW,
			cellHeight: HEIGHT,
			durationInFrames: 60,
			motion: 'zoom-in'
		});
		const bgItem: TimelineItem = {
			id: 'bg',
			trackId: 'v0',
			from: 0,
			durationInFrames: 60,
			label: 'bg',
			type: 'video',
			sourceWidth: srcW,
			sourceHeight: srcH,
			crop: bgCrop,
			transform: {
				x: 0,
				y: 0,
				width: WIDTH,
				height: HEIGHT,
				anchorX: WIDTH / 2,
				anchorY: HEIGHT / 2,
				rotation: 0
			},
			effects: [
				{
					id: 'blur-1',
					type: 'gpu',
					effectId: 'gpu-gaussian-blur',
					enabled: true,
					params: { radius: 14, samples: 12 }
				}
			]
		};
		const fgItemBase: TimelineItem = {
			id: 'fg',
			trackId: 'v1',
			from: 0,
			durationInFrames: 60,
			label: 'fg',
			type: 'video',
			sourceWidth: srcW,
			sourceHeight: srcH,
			crop: motion.crop,
			keyframes: motion.keyframes,
			transform: {
				x: 0,
				y: 0,
				width: fgW,
				height: HEIGHT,
				anchorX: fgW / 2,
				anchorY: HEIGHT / 2,
				rotation: 0
			}
		};
		const fgAtMid = resolveKeyframedItemAt(fgItemBase, 30);
		expect(fgAtMid.crop?.refit).toBe(true);

		const { mean, most } = await comparePlanarAndCanvas(
			[
				{
					item: bgItem,
					alpha: 1,
					source: { source: frame, width: srcW, height: srcH, opaque: true }
				},
				{
					item: fgAtMid,
					alpha: 1,
					source: { source: frame, width: srcW, height: srcH, opaque: true }
				}
			],
			900
		);
		expect(mean).toBeLessThan(0.9);
		expect(most).toBeLessThan(12);
	});

	it('decodes and renders EXIF Orientation 6 photos upright in export canvas and planar memory', async () => {
		// Create a raw 160x80 landscape JPEG: red top half (y < 40), blue bottom half (y >= 40).
		const rawCanvas = new OffscreenCanvas(160, 80);
		const ctx = rawCanvas.getContext('2d')!;
		ctx.fillStyle = '#e02020';
		ctx.fillRect(0, 0, 160, 40);
		ctx.fillStyle = '#2040e0';
		ctx.fillRect(0, 40, 160, 40);
		const rawBlob = await rawCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
		const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());

		// Inject EXIF Orientation 6 (90 deg CW) + DateTimeOriginal.
		const exifBytes = injectExifIntoJpeg(rawBytes, 6, '2026:08:20 11:22:33');
		const exifBlob = new Blob([exifBytes], { type: 'image/jpeg' });

		const meta = await readImageExif(exifBlob);
		expect(meta.orientation).toBe(6);
		expect(meta.recordedAt).toBe(new Date(2026, 7, 20, 11, 22, 33).toISOString());

		const bitmap = await createImageBitmap(exifBlob, { imageOrientation: 'from-image' });
		try {
			// Rotating 160x80 by 90 deg CW produces an upright 80x160 portrait bitmap.
			expect(bitmap.width).toBe(80);
			expect(bitmap.height).toBe(160);

			// Top half (red) rotated 90 deg CW becomes the RIGHT half; bottom half (blue) becomes LEFT half.
			const checkCanvas = new OffscreenCanvas(80, 160);
			const checkCtx = checkCanvas.getContext('2d')!;
			checkCtx.drawImage(bitmap, 0, 0);
			const leftPx = checkCtx.getImageData(15, 80, 1, 1).data;
			const rightPx = checkCtx.getImageData(65, 80, 1, 1).data;
			expect(leftPx[2]!).toBeGreaterThan(leftPx[0]! + 100); // blue on left
			expect(rightPx[0]!).toBeGreaterThan(rightPx[2]! + 100); // red on right

			// Verify CanvasStackCompositor and PlanarCompositor match on the oriented bitmap.
			const item: TimelineItem = {
				id: 'exif-img',
				trackId: 'v1',
				from: 0,
				durationInFrames: 30,
				label: 'EXIF Photo',
				type: 'image',
				sourceWidth: bitmap.width,
				sourceHeight: bitmap.height,
				transform: {
					x: 0,
					y: 0,
					width: 108,
					height: 216,
					anchorX: 54,
					anchorY: 108,
					rotation: 0
				}
			};
			const { mean, most } = await comparePlanarAndCanvas(
				[
					{
						item,
						alpha: 1,
						source: { source: bitmap, width: bitmap.width, height: bitmap.height, opaque: true }
					}
				],
				400
			);
			expect(mean).toBeLessThan(1.0);
			expect(most).toBeLessThan(14);
		} finally {
			bitmap.close();
		}
	});

	it('renders single-layer and everything-below circular masks identically in export and preview compositor', async () => {
		const w = 160;
		const h = 160;
		const makeTrack = (id: string, order: number): TimelineTrack => ({
			id,
			name: id,
			kind: 'video',
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order
		});
		const tracks = [makeTrack('v3', 0), makeTrack('v2', 1), makeTrack('v1', 2)];
		const redV1: TimelineItem = {
			id: 'red-v1',
			trackId: 'v1',
			from: 0,
			durationInFrames: 30,
			label: 'Red V1',
			type: 'shape',
			shapeType: 'rectangle',
			fillEnabled: true,
			fillColor: '#ff0000',
			strokeEnabled: false,
			transform: { x: 0, y: 0, width: w, height: h, opacity: 1 }
		};
		const greenV2: TimelineItem = {
			id: 'green-v2',
			trackId: 'v2',
			from: 0,
			durationInFrames: 30,
			label: 'Green V2',
			type: 'shape',
			shapeType: 'rectangle',
			fillEnabled: true,
			fillColor: '#00ff00',
			strokeEnabled: false,
			transform: { x: 0, y: 0, width: w, height: h, opacity: 1 }
		};
		const makeMask = (maskScope?: 'layer'): TimelineItem => ({
			id: 'circle-v3',
			trackId: 'v3',
			from: 0,
			durationInFrames: 30,
			label: 'Mask V3',
			type: 'shape',
			shapeType: 'circle',
			isMask: true,
			maskType: 'clip',
			maskScope,
			transform: { x: 0, y: 0, width: 80, height: 80, opacity: 1 }
		});

		const makeSolidCanvas = (color: string): OffscreenCanvas => {
			const c = new OffscreenCanvas(w, h);
			const ctx = c.getContext('2d')!;
			ctx.fillStyle = color;
			ctx.fillRect(0, 0, w, h);
			return c;
		};

		const renderBoth = async (maskScope?: 'layer') => {
			const mask = makeMask(maskScope);
			const project: Project = {
				id: `mask-scope-${maskScope ?? 'all'}`,
				name: 'Mask Scope Test',
				description: '',
				createdAt: 0,
				updatedAt: 0,
				duration: 1,
				metadata: { width: w, height: h, fps: 30, backgroundColor: '#000000' },
				timeline: { tracks, items: [redV1, greenV2, mask] }
			};

			// Export path: TimelineFrameRenderer
			const renderer = new TimelineFrameRenderer(project, {
				width: w,
				height: h,
				backgroundColor: '#000000'
			});
			let exportPixels: Uint8ClampedArray;
			try {
				const exportCanvas = await renderer.render(0);
				const readback = new OffscreenCanvas(w, h);
				const rctx = readback.getContext('2d')!;
				rctx.drawImage(exportCanvas, 0, 0);
				exportPixels = rctx.getImageData(0, 0, w, h).data;
			} finally {
				renderer.dispose();
			}

			// Preview path: CanvasStackCompositor with the shared mask track index
			const previewCanvas = document.createElement('canvas');
			previewCanvas.width = w;
			previewCanvas.height = h;
			const previewStack = new CanvasStackCompositor(previewCanvas);
			const maskTrackIndex = buildShapeMaskTrackIndex(tracks);
			const redSource = makeSolidCanvas('#ff0000');
			const greenSource = makeSolidCanvas('#00ff00');
			let previewPixels: Uint8ClampedArray;
			try {
				previewStack.beginFrame(w, h, '#000000');
				previewStack.compositeLayer(
					{ source: redSource, width: w, height: h },
					redV1,
					1,
					0,
					shapeMasksForTrack([mask], redV1.trackId, maskTrackIndex)
				);
				previewStack.compositeLayer(
					{ source: greenSource, width: w, height: h },
					greenV2,
					1,
					0,
					shapeMasksForTrack([mask], greenV2.trackId, maskTrackIndex)
				);
				previewStack.assertExactRender();
				const readback = new OffscreenCanvas(w, h);
				const rctx = readback.getContext('2d')!;
				rctx.drawImage(previewCanvas, 0, 0);
				previewPixels = rctx.getImageData(0, 0, w, h).data;
			} finally {
				previewStack.dispose();
			}

			const pixelAt = (pixels: Uint8ClampedArray, x: number, y: number) => {
				const idx = (y * w + x) * 4;
				return [pixels[idx]!, pixels[idx + 1]!, pixels[idx + 2]!] as const;
			};
			return {
				exportCenter: pixelAt(exportPixels, w / 2, h / 2),
				exportCorner: pixelAt(exportPixels, 4, 4),
				previewCenter: pixelAt(previewPixels, w / 2, h / 2),
				previewCorner: pixelAt(previewPixels, 4, 4)
			};
		};

		// Single-layer mask on V3: inside circle is green (V2), outside circle is red (V1).
		const layer = await renderBoth('layer');
		expect(layer.exportCenter[1]).toBeGreaterThan(240);
		expect(layer.exportCenter[0]).toBeLessThan(15);
		expect(layer.exportCorner[0]).toBeGreaterThan(240);
		expect(layer.exportCorner[1]).toBeLessThan(15);
		expect(layer.previewCenter).toEqual(layer.exportCenter);
		expect(layer.previewCorner).toEqual(layer.exportCorner);

		// Default scope on V3: inside circle is green (V2), outside circle is black background.
		const everything = await renderBoth(undefined);
		expect(everything.exportCenter[1]).toBeGreaterThan(240);
		expect(everything.exportCenter[0]).toBeLessThan(15);
		expect(everything.exportCorner[0]).toBeLessThan(15);
		expect(everything.exportCorner[1]).toBeLessThan(15);
		expect(everything.exportCorner[2]).toBeLessThan(15);
		expect(everything.previewCenter).toEqual(everything.exportCenter);
		expect(everything.previewCorner).toEqual(everything.exportCorner);
	});
});
