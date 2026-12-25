/**
 * Browser proof for HDR tone-mapping parity (thumbnail/preview canvas vs memory
 * compositor vs canvas stack compositor vs exported BT.709 MP4) and colour-match
 * preview vs export parity on WebGL2 + real WebCodecs.
 */
import { describe, expect, it } from 'vitest';
import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem } from '../project/types';
import { CanvasStackCompositor } from './canvas-stack-compositor';
import { toneMapHdrVideoFrameToCanvas, toneMapHdrVideoFrameToSdr } from './hdr-tone-map';
import { VIDEO_COLOR_SPACE } from './planar-picture';
import { VideoPictureComposer } from './video-picture-composer';
import { matchFramesLinear, linearToSrgb } from '../effects/color-match';
import { applyWheelsAdjustmentToEffects } from '../effects/color-match-action';
import { mediaPool } from './pool.svelte';
import { renderMultiTrackVideoArtifact } from './render-export';
import { readBlob } from '@openpost/editor-shared/workspace';

function makeHdrBufferInit(
	width: number,
	height: number,
	format: string,
	primaries: string,
	transfer: string,
	matrix: string
): VideoFrameBufferInit {
	return {
		// SAFETY: Chromium WebCodecs supports 10-bit I420P10 beyond lib.dom.d.ts VideoPixelFormat.
		format: format as VideoPixelFormat,
		codedWidth: width,
		codedHeight: height,
		timestamp: 0,
		colorSpace: {
			// SAFETY: Chromium WebCodecs supports BT.2020 primaries beyond lib.dom.d.ts.
			primaries: primaries as VideoColorPrimaries,
			// SAFETY: Chromium WebCodecs supports HLG/PQ transfers beyond lib.dom.d.ts.
			transfer: transfer as VideoTransferCharacteristics,
			// SAFETY: Chromium WebCodecs supports bt2020-ncl matrix beyond lib.dom.d.ts.
			matrix: matrix as VideoMatrixCoefficients,
			fullRange: false
		}
	};
}

/** Build a synthetic 10-bit limited-range BT.2020 I420P10 HDR VideoFrame with 4 vertical bands. */
function createSyntheticHdrVideoFrame(
	width: number,
	height: number,
	transfer: 'hlg' | 'pq'
): VideoFrame {
	const ySize = width * height;
	const cW = width >> 1;
	const cH = height >> 1;
	const cSize = cW * cH;
	const buffer = new ArrayBuffer((ySize + cSize * 2) * 2);
	const yPlane = new Uint16Array(buffer, 0, ySize);
	const uPlane = new Uint16Array(buffer, ySize * 2, cSize);
	const vPlane = new Uint16Array(buffer, (ySize + cSize) * 2, cSize);

	// Four vertical strips: dark (20%), midtone (50%), diffuse white (75% HLG / 58% PQ), highlight (95%).
	const lumaSignals = transfer === 'hlg' ? [0.25, 0.5, 0.75, 0.95] : [0.25, 0.42, 0.58, 0.8];
	const chromaPairs: ReadonlyArray<readonly [number, number]> = [
		[512, 512], // neutral
		[440, 590], // warm skin-like
		[512, 512], // diffuse white
		[620, 460] // cool highlight
	];

	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const band = Math.min(3, Math.floor((x / width) * 4));
			yPlane[y * width + x] = Math.round(64 + lumaSignals[band]! * 876);
		}
	}
	for (let cy = 0; cy < cH; cy++) {
		for (let cx = 0; cx < cW; cx++) {
			const band = Math.min(3, Math.floor((cx / cW) * 4));
			const [u, v] = chromaPairs[band]!;
			uPlane[cy * cW + cx] = u;
			vPlane[cy * cW + cx] = v;
		}
	}

	return new VideoFrame(
		new Uint8Array(buffer),
		makeHdrBufferInit(width, height, 'I420P10', 'bt2020', transfer, 'bt2020-ncl')
	);
}

function readCanvasPixels(
	source: CanvasImageSource,
	width: number,
	height: number
): Uint8ClampedArray {
	const canvas = new OffscreenCanvas(width, height);
	const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
	ctx.drawImage(source, 0, 0, width, height);
	return ctx.getImageData(0, 0, width, height).data;
}

function maxChannelDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
	let maxDiff = 0;
	for (let i = 0; i < a.length; i += 4) {
		for (let c = 0; c < 3; c++) {
			maxDiff = Math.max(maxDiff, Math.abs(a[i + c]! - b[i + c]!));
		}
	}
	return maxDiff;
}

function meanChannelDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
	let sum = 0;
	let count = 0;
	for (let i = 0; i < a.length; i += 4) {
		for (let c = 0; c < 3; c++) {
			sum += Math.abs(a[i + c]! - b[i + c]!);
			count++;
		}
	}
	return sum / Math.max(1, count);
}

describe('HDR tone-mapping browser pipeline parity', () => {
	it.each(['hlg', 'pq'] as const)(
		'produces matching SDR BT.709 pixels across thumbnail canvas, canvas compositor and memory compositor for %s',
		async (transfer) => {
			const width = 64;
			const height = 32;
			const hdrFrame = createSyntheticHdrVideoFrame(width, height, transfer);
			const sdrFrame = await toneMapHdrVideoFrameToSdr(hdrFrame);
			const thumbCanvas = await toneMapHdrVideoFrameToCanvas(hdrFrame);

			try {
				expect(sdrFrame.format).toBe('I420');
				expect(sdrFrame.colorSpace.primaries).toBe(VIDEO_COLOR_SPACE.primaries);
				expect(sdrFrame.colorSpace.transfer).toBe(VIDEO_COLOR_SPACE.transfer);
				expect(sdrFrame.colorSpace.matrix).toBe(VIDEO_COLOR_SPACE.matrix);
				expect(sdrFrame.colorSpace.fullRange).toBe(false);

				const item: TimelineItem = {
					id: 'clip-hdr',
					type: 'video',
					trackId: 'v1',
					from: 0,
					durationInFrames: 30,
					label: 'HDR Clip',
					transform: { x: 0, y: 0, width, height }
				};

				// 1. Canvas stack compositor path (preview & hardware canvas export).
				const canvasOut = new OffscreenCanvas(width, height);
				const stack = new CanvasStackCompositor(canvasOut, false);
				stack.beginFrame(width, height, '#000000');
				stack.compositeLayer({ source: sdrFrame, width, height }, item, 1, 0);
				const canvasPixels = readCanvasPixels(canvasOut, width, height);

				// 2. Memory compositor path (planar I420 export).
				const memoryComposer = new VideoPictureComposer(width, height, () => stack);
				const memoryFrame = await memoryComposer.compose(
					[{ source: { source: sdrFrame, width, height, opaque: true }, item, alpha: 1 }],
					0,
					'#000000'
				);
				expect(memoryFrame).not.toBeNull();
				const memoryPixels = readCanvasPixels(memoryFrame!, width, height);

				// 3. Thumbnail / preview canvas path.
				const thumbPixels = readCanvasPixels(thumbCanvas, width, height);

				// Memory compositor and canvas compositor draw the exact same SDR VideoFrame.
				expect(meanChannelDiff(memoryPixels, canvasPixels)).toBeLessThan(1.5);
				expect(maxChannelDiff(memoryPixels, canvasPixels)).toBeLessThanOrEqual(4);
				// Thumbnail/preview canvas matches export within I420 4:2:0 quantization tolerance.
				expect(meanChannelDiff(thumbPixels, canvasPixels)).toBeLessThan(2.5);

				memoryFrame?.close();
				memoryComposer.dispose();
				stack.dispose();
			} finally {
				sdrFrame.close();
				hdrFrame.close();
			}
		}
	);

	it('recovers a synthetic colour chart identically in WebGL2 preview and memory export', async () => {
		const width = 96;
		const height = 64;
		const patches: ReadonlyArray<readonly [number, number, number]> = [
			[0.05, 0.05, 0.05],
			[0.18, 0.18, 0.18],
			[0.45, 0.45, 0.45],
			[0.36, 0.21, 0.14],
			[0.42, 0.1, 0.1],
			[0.1, 0.34, 0.12],
			[0.08, 0.14, 0.36],
			[0.5, 0.4, 0.08]
		];

		function makeChartCanvas(
			exposureEv: number,
			gains: readonly [number, number, number]
		): OffscreenCanvas {
			const c = new OffscreenCanvas(width, height);
			const ctx = c.getContext('2d', { willReadFrequently: true })!;
			const cols = 4;
			const rows = 2;
			const pw = width / cols;
			const ph = height / rows;
			const exp = Math.pow(2, exposureEv);
			for (let r = 0; r < rows; r++) {
				for (let col = 0; col < cols; col++) {
					const [lr, lg, lb] = patches[r * cols + col]!;
					const r8 = Math.round(linearToSrgb(lr * exp * gains[0]) * 255);
					const g8 = Math.round(linearToSrgb(lg * exp * gains[1]) * 255);
					const b8 = Math.round(linearToSrgb(lb * exp * gains[2]) * 255);
					ctx.fillStyle = `rgb(${r8},${g8},${b8})`;
					ctx.fillRect(col * pw, r * ph, pw, ph);
				}
			}
			return c;
		}

		const refCanvas = makeChartCanvas(0, [1, 1, 1]);
		const srcCanvas = makeChartCanvas(-0.7, [1.2, 1.0, 0.8]);
		const refImage = refCanvas.getContext('2d')!.getImageData(0, 0, width, height);
		const srcImage = srcCanvas.getContext('2d')!.getImageData(0, 0, width, height);

		const adjustment = matchFramesLinear([srcImage], [refImage]);
		const effects = applyWheelsAdjustmentToEffects(undefined, adjustment);
		const item: TimelineItem = {
			id: 'matched-chart',
			type: 'image',
			trackId: 'v1',
			from: 0,
			durationInFrames: 30,
			label: 'Chart',
			transform: { x: 0, y: 0, width, height },
			effects
		};

		// Preview (CanvasStackCompositor + WebGL2 gpu-color-wheels).
		const previewOut = new OffscreenCanvas(width, height);
		const previewStack = new CanvasStackCompositor(previewOut, false);
		previewStack.beginFrame(width, height, '#000000');
		previewStack.compositeLayer({ source: srcCanvas, width, height }, item, 1, 0);
		const previewPixels = readCanvasPixels(previewOut, width, height);

		// Memory export compositor (PlanarCompositor baked 3D look of gpu-color-wheels).
		const bitmap = await createImageBitmap(srcCanvas);
		const exportComposer = new VideoPictureComposer(width, height, () => previewStack);
		const exportFrame = await exportComposer.compose(
			[{ source: { source: bitmap, width, height, opaque: true }, item, alpha: 1 }],
			0,
			'#000000'
		);
		expect(exportFrame).not.toBeNull();
		const exportPixels = readCanvasPixels(exportFrame!, width, height);

		const beforeDiff = meanChannelDiff(srcImage.data, refImage.data);
		const previewDiff = meanChannelDiff(previewPixels, refImage.data);
		const exportDiff = meanChannelDiff(exportPixels, refImage.data);
		const parityDiff = meanChannelDiff(previewPixels, exportPixels);

		expect(beforeDiff).toBeGreaterThan(20);
		expect(previewDiff).toBeLessThan(7);
		expect(exportDiff).toBeLessThan(8);
		expect(parityDiff).toBeLessThan(3);

		exportFrame?.close();
		bitmap.close();
		exportComposer.dispose();
		previewStack.dispose();
	});

	it('tags SDR exports explicitly as BT.709 when exporting an HDR-tagged source', async () => {
		const width = 64;
		const height = 64;
		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = 'rgb(140, 120, 100)';
		ctx.fillRect(0, 0, width, height);
		const blob = await canvas.convertToBlob({ type: 'image/png' });

		const media: MediaMetadata = {
			id: 'hdr-still-test',
			storageType: 'cloud',
			remoteUrl: URL.createObjectURL(blob),
			fileName: 'hdr.png',
			fileSize: blob.size,
			mimeType: 'image/png',
			duration: 0,
			width,
			height,
			fps: 30,
			codec: 'png',
			color: {
				primaries: 'bt2020',
				transfer: 'hlg',
				matrix: 'bt2020-ncl',
				fullRange: false,
				hdr: 'hlg'
			},
			bitrate: 0,
			tags: ['image']
		};
		mediaPool.upsert(media, 'ready');

		const project: Project = {
			id: 'hdr-export-tags',
			name: 'HDR Export Tags',
			description: '',
			duration: 1,
			createdAt: 0,
			updatedAt: 0,
			metadata: { width, height, fps: 30 },
			timeline: {
				tracks: [
					{
						id: 'v1',
						name: 'V1',
						kind: 'video',
						height: 64,
						locked: false,
						visible: true,
						muted: false,
						solo: false,
						order: 0
					}
				],
				items: [
					{
						id: 'item-1',
						type: 'image',
						trackId: 'v1',
						mediaId: media.id,
						from: 0,
						durationInFrames: 4,
						label: 'HDR'
					}
				],
				transitions: []
			}
		};

		try {
			const artifact = await renderMultiTrackVideoArtifact(project, {
				format: 'mp4',
				codec: 'avc',
				width,
				height
			});
			const outputBlob =
				artifact.blob ??
				(artifact.relPath
					? await readBlob(await navigator.storage.getDirectory(), artifact.relPath.split('/'))
					: null);
			expect(outputBlob).not.toBeNull();

			const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(outputBlob!) });
			try {
				const track = await input.getPrimaryVideoTrack();
				expect(track).not.toBeNull();
				const space = await track!.getColorSpace();
				expect(space.primaries).toBe('bt709');
				expect(space.transfer).toBe('bt709');
				expect(space.matrix).toBe('bt709');
				expect(space.fullRange).toBe(false);
			} finally {
				input.dispose();
			}
			await artifact.discard?.();
		} finally {
			mediaPool.remove(media.id);
			if (media.remoteUrl) URL.revokeObjectURL(media.remoteUrl);
		}
	});
});
