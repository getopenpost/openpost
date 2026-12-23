import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	ALL_FORMATS,
	BlobSource,
	BufferTarget,
	Input,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSink,
	VideoSampleSource
} from 'mediabunny';
import { renderMultiTrackVideoArtifact, TimelineFrameRenderer } from './render-export';
import { ResilientVideoFrameDecoder } from './render-video-decoder';
import { mediaPool } from './pool.svelte';
import type { Project } from '../project/types';
import { ItemRasterizer } from './item-rasterizer';
import { PlanarCanvasReader } from './planar-canvas-reader';
import { VIDEO_COLOR_SPACE, type PicturePatch } from './planar-picture';
import {
	untouchedVideoFrame,
	VideoPictureComposer,
	type PictureLayer
} from './video-picture-composer';

const FPS = 30;
const FRAME_COUNT = 60;

async function sourceVideo(width = 64, height = 64): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const source = new VideoSampleSource({
		codec: 'avc',
		bitrate: 1_000_000,
		keyFrameInterval: 2
	});
	output.addVideoTrack(source, { frameRate: FPS });
	await output.start();
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d')!;
	for (let frame = 0; frame < FRAME_COUNT; frame++) {
		context.fillStyle = `rgb(${frame * 4}, 40, 80)`;
		context.fillRect(0, 0, width, height);
		// Six high-contrast bits survive lossy encoding and identify every source frame.
		for (let bit = 0; bit < 6; bit++) {
			context.fillStyle = frame & (1 << bit) ? 'white' : 'black';
			context.fillRect(bit * 10, 0, 10, 10);
		}
		const sample = new VideoSample(canvas, {
			timestamp: frame / FPS,
			duration: 1 / FPS
		});
		await source.add(sample);
		sample.close();
	}
	source.close();
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

function frameIdentity(canvas: OffscreenCanvas): number {
	const context = canvas.getContext('2d')!;
	let identity = 0;
	for (let bit = 0; bit < 6; bit++) {
		if (context.getImageData(bit * 10 + 5, 5, 1, 1).data[0]! > 128) identity += 2 ** bit;
	}
	return identity;
}

function sourceProject(isReversed = false): Project {
	return {
		id: 'decode-test',
		name: 'Decode test',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 2,
		metadata: { width: 64, height: 64, fps: FPS },
		timeline: {
			tracks: [
				{
					id: 'v',
					name: 'Video',
					order: 0,
					kind: 'video',
					height: 80,
					visible: true,
					locked: false,
					muted: false,
					solo: false
				}
			],
			items: [
				{
					id: 'clip',
					type: 'video',
					trackId: 'v',
					mediaId: 'source',
					from: 0,
					durationInFrames: FRAME_COUNT,
					label: 'Clip',
					sourceFps: FPS,
					sourceWidth: 64,
					sourceHeight: 64,
					isReversed
				}
			]
		}
	};
}

afterEach(() => {
	mediaPool.clear();
	vi.restoreAllMocks();
});

describe('timeline rendering', () => {
	it('bounds retained raster memory after compositing and releases it on disposal', () => {
		const rasterizer = new ItemRasterizer(2048, 2048, FPS);
		const canvases: OffscreenCanvas[] = [];
		try {
			for (let index = 0; index < 4; index++) {
				const result = rasterizer.render(
					{
						id: `shape-${index}`,
						type: 'shape',
						trackId: 'v',
						from: 0,
						durationInFrames: 60,
						label: 'Shape',
						shapeType: 'rectangle',
						fillColor: '#ff0000'
					},
					0
				)!;
				expect(result.source).toBeInstanceOf(OffscreenCanvas);
				if (!(result.source instanceof OffscreenCanvas)) throw new Error('Expected canvas raster');
				canvases.push(result.source);
				expect([...result.source.getContext('2d')!.getImageData(1024, 1024, 1, 1).data]).toEqual([
					255, 0, 0, 255
				]);
				rasterizer.release();
				expect(
					canvases.reduce((sum, canvas) => sum + canvas.width * canvas.height * 4, 0)
				).toBeLessThanOrEqual(32 * 1024 * 1024);
			}
		} finally {
			rasterizer.dispose();
		}
		expect(canvases.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(true);
	});

	it('reuses unchanged caption pixels but paints the next cue at its exact frame', async () => {
		const project = sourceProject();
		project.timeline!.items = [
			{
				id: 'captions',
				type: 'subtitle',
				trackId: 'v',
				from: 0,
				durationInFrames: 60,
				label: 'Captions',
				fontFamily: 'sans-serif',
				fontSize: 16,
				color: '#ffffff',
				cues: [
					{ id: 'one', startFrame: 0, endFrame: 30, text: 'ONE' },
					{ id: 'two', startFrame: 30, endFrame: 60, text: 'TWO' }
				]
			}
		];
		const paint = vi.spyOn(OffscreenCanvasRenderingContext2D.prototype, 'fillText');
		const renderer = new TimelineFrameRenderer(project);
		try {
			const first = (await renderer.render(0)).getContext('2d')!.getImageData(0, 0, 64, 64).data;
			expect(first.some((value, index) => index % 4 === 0 && value > 0)).toBe(true);
			for (let frame = 1; frame < 30; frame++) await renderer.render(frame);
			expect(paint.mock.calls.length).toBeLessThanOrEqual(1);
			const unchanged = renderer.canvas.getContext('2d')!.getImageData(0, 0, 64, 64).data;
			expect(unchanged).toEqual(first);
			const next = (await renderer.render(30)).getContext('2d')!.getImageData(0, 0, 64, 64).data;
			expect(next.some((value, index) => index % 4 === 0 && value > 0)).toBe(true);
			expect(next).not.toEqual(first);
		} finally {
			renderer.dispose();
		}
	});

	it('refreshes text after an already loaded font replaces another face', async () => {
		const mono = await new FontFace(
			'Raster test font',
			'local("Courier New"), local("Liberation Mono"), local("DejaVu Sans Mono")'
		).load();
		const proportional = await new FontFace(
			'Raster test font',
			'local("Arial"), local("Liberation Sans"), local("DejaVu Sans")'
		).load();
		document.fonts.add(mono);
		const project = sourceProject();
		project.metadata.width = 256;
		project.timeline!.items = [
			{
				id: 'title',
				type: 'text',
				trackId: 'v',
				from: 0,
				durationInFrames: 60,
				label: 'Title',
				fontFamily: 'Raster test font',
				fontSize: 24,
				color: '#ffffff',
				text: 'iiiiiiii'
			}
		];
		const renderer = new TimelineFrameRenderer(project);
		const inkWidth = (canvas: OffscreenCanvas) => {
			const pixels = canvas.getContext('2d')!.getImageData(0, 0, 256, 64).data;
			const columns = new Set<number>();
			for (let pixel = 0; pixel < pixels.length; pixel += 4)
				if (pixels[pixel]! > 0) columns.add((pixel / 4) % 256);
			return Math.max(...columns) - Math.min(...columns);
		};
		try {
			const initial = inkWidth(await renderer.render(0));
			document.fonts.delete(mono);
			document.fonts.add(proportional);
			const replaced = inkWidth(await renderer.render(1));
			expect(initial).toBeGreaterThan(80);
			expect(replaced).toBeLessThan(60);
		} finally {
			renderer.dispose();
			document.fonts.delete(mono);
			document.fonts.delete(proportional);
		}
	});

	it('releases the submitted frame when the encoder rejects an export', async () => {
		const project = sourceProject();
		project.timeline!.items = [
			{
				id: 'background',
				type: 'background',
				trackId: 'v',
				from: 0,
				durationInFrames: 1,
				label: 'Background'
			}
		];
		let submitted: VideoSample | undefined;
		vi.spyOn(VideoSampleSource.prototype, 'add').mockImplementation(async (sample) => {
			submitted = sample;
			throw new Error('Encoder failed');
		});
		await expect(renderMultiTrackVideoArtifact(project)).rejects.toThrow('Encoder failed');
		expect(submitted).toBeDefined();
		expect(() => submitted!.toVideoFrame()).toThrow(/closed/i);
	});

	it('keeps simultaneous uses of a source independent and releases inactive decoders', async () => {
		const blob = await sourceVideo();
		const url = URL.createObjectURL(blob);
		mediaPool.upsert(
			{
				id: 'source',
				storageType: 'cloud',
				remoteUrl: url,
				fileName: 'source.mp4',
				fileSize: blob.size,
				mimeType: blob.type,
				duration: 2,
				width: 64,
				height: 64,
				fps: FPS,
				codec: 'avc',
				bitrate: 1_000_000,
				tags: []
			},
			'ready'
		);
		const project = sourceProject();
		const timeline = project.timeline!;
		const first = timeline.items[0]!;
		first.transform = { x: -16, width: 32, height: 64 };
		timeline.tracks.push({ ...timeline.tracks[0]!, id: 'v2', order: 1 });
		timeline.items.push({
			...first,
			id: 'second',
			trackId: 'v2',
			sourceStart: 30,
			durationInFrames: 30,
			transform: { x: 16, width: 32, height: 64 }
		});
		const configure = vi.spyOn(VideoDecoder.prototype, 'configure');
		const close = vi.spyOn(VideoDecoder.prototype, 'close');
		const dispose = vi.spyOn(ResilientVideoFrameDecoder.prototype, 'dispose');
		const fetchSource = vi.spyOn(globalThis, 'fetch');
		const renderer = new TimelineFrameRenderer(project);
		try {
			for (let frame = 0; frame < 30; frame++) {
				const canvas = await renderer.render(frame);
				const context = canvas.getContext('2d')!;
				expect(Math.abs(context.getImageData(16, 32, 1, 1).data[0]! - frame * 4)).toBeLessThan(5);
				expect(
					Math.abs(context.getImageData(48, 32, 1, 1).data[0]! - (frame + 30) * 4)
				).toBeLessThan(5);
			}
			expect(configure.mock.calls.length).toBeLessThanOrEqual(4);
			expect(fetchSource.mock.calls.filter(([request]) => request === url)).toHaveLength(1);
			// Frame 32 is past the second clip's 30-frame range but still inside the
			// first clip. The renderer must release the inactive decoder before its own
			// dispose, while the still-active source keeps rendering real frames.
			const disposesBeforeRelease = dispose.mock.calls.length;
			await renderer.render(32);
			await vi.waitFor(() =>
				expect(dispose.mock.calls.length).toBeGreaterThan(disposesBeforeRelease)
			);
			// Possibly before the release: a decoder closes itself after the last frame of its clip.
			await vi.waitFor(() => expect(close).toHaveBeenCalled());
			const activeFrame = (await renderer.render(33)).getContext('2d')!;
			expect(Math.abs(activeFrame.getImageData(8, 32, 1, 1).data[0]! - 33 * 4)).toBeLessThan(5);
			renderer.dispose();
			await vi.waitFor(() => expect(close.mock.calls.length).toBe(configure.mock.calls.length));
		} finally {
			renderer.dispose();
			dispose.mockRestore();
			URL.revokeObjectURL(url);
		}
	});
	it('releases finished nested compositions before the export ends', async () => {
		const blob = await sourceVideo();
		const url = URL.createObjectURL(blob);
		mediaPool.upsert(
			{
				id: 'source',
				storageType: 'cloud',
				remoteUrl: url,
				fileName: 'source.mp4',
				fileSize: blob.size,
				mimeType: blob.type,
				duration: 2,
				width: 64,
				height: 64,
				fps: FPS,
				codec: 'avc',
				bitrate: 1_000_000,
				tags: []
			},
			'ready'
		);
		const project = sourceProject();
		const timeline = project.timeline!;
		const source = timeline.items[0]!;
		timeline.compositions = [
			{
				id: 'nested',
				name: 'Nested recording',
				items: [source],
				tracks: timeline.tracks,
				transitions: [],
				fps: FPS,
				width: 64,
				height: 64,
				durationInFrames: FRAME_COUNT
			}
		];
		timeline.items = [0, 1, 2].map((index) => ({
			id: `nested-${index}`,
			type: 'composition',
			trackId: 'v',
			label: 'Nested recording',
			compositionId: 'nested',
			from: index * 10,
			durationInFrames: 10,
			sourceFps: FPS
		}));
		const configure = vi.spyOn(VideoDecoder.prototype, 'configure');
		const close = vi.spyOn(VideoDecoder.prototype, 'close');
		const renderer = new TimelineFrameRenderer(project);
		try {
			for (let frame = 0; frame < 30; frame++) {
				const canvas = await renderer.render(frame);
				const red = canvas.getContext('2d')!.getImageData(32, 32, 1, 1).data[0]!;
				expect(Math.abs(red - (frame % 10) * 4)).toBeLessThan(5);
			}
			await vi.waitFor(() =>
				expect(configure.mock.calls.length - close.mock.calls.length).toBeLessThanOrEqual(1)
			);
			await renderer.render(30);
			await vi.waitFor(() => expect(close.mock.calls.length).toBe(configure.mock.calls.length));
		} finally {
			renderer.dispose();
			URL.revokeObjectURL(url);
		}
	});
	it.each([
		{ isReversed: false, sourceStep: 1 },
		{ isReversed: true, sourceStep: 2 },
		{ isReversed: true, sourceStep: 1, ramped: true }
	])(
		'reuses decoding and draws requested frames, reversed=$isReversed, source step=$sourceStep, ramped=$ramped',
		async ({ isReversed, sourceStep, ramped }) => {
			const blob = await sourceVideo();
			const url = URL.createObjectURL(blob);
			mediaPool.upsert(
				{
					id: 'source',
					storageType: 'cloud',
					remoteUrl: url,
					fileName: 'source.mp4',
					fileSize: blob.size,
					mimeType: blob.type,
					duration: 2,
					width: 64,
					height: 64,
					fps: FPS,
					codec: 'avc',
					bitrate: 1_000_000,
					tags: []
				},
				'ready'
			);
			const project = sourceProject(isReversed);
			project.metadata.fps = FPS / sourceStep;
			const outputFrames = ramped ? 45 : FRAME_COUNT / sourceStep;
			const clip = project.timeline!.items[0]!;
			clip.durationInFrames = outputFrames;
			if (ramped) {
				clip.sourceEnd = FRAME_COUNT;
				clip.speedRamp = [
					{ id: 'normal', sourceFrame: 0, speed: 1, easing: 'hold' },
					{ id: 'fast', sourceFrame: 15, speed: 2, easing: 'hold' },
					{ id: 'slow', sourceFrame: 45, speed: 1, easing: 'hold' },
					{ id: 'end', sourceFrame: 60, speed: 1, easing: 'linear' }
				];
			}
			const expectedSourceFrame = (frame: number): number => {
				if (ramped) {
					if (frame < 15) return 59 - frame;
					if (frame < 30) return 74 - frame * 2;
					return 44 - frame;
				}
				return isReversed ? FRAME_COUNT - 1 - frame * sourceStep : frame * sourceStep;
			};
			const draw = vi.spyOn(VideoSample.prototype, 'drawWithFit');
			const configure = vi.spyOn(VideoDecoder.prototype, 'configure');
			const renderer = new TimelineFrameRenderer(project);
			try {
				for (let frame = 0; frame < outputFrames; frame++) {
					const canvas = await renderer.render(frame);
					expect(frameIdentity(canvas)).toBe(expectedSourceFrame(frame));
				}
				// A clip must not repeatedly decode its preceding keyframe group during export.
				expect(configure.mock.calls.length).toBeLessThanOrEqual(4);
				expect(draw.mock.calls.length).toBeLessThanOrEqual(outputFrames);
				for (const frame of [8, 9, 9, outputFrames - 1, 2, 3]) {
					const canvas = await renderer.render(frame);
					expect(frameIdentity(canvas)).toBe(expectedSourceFrame(frame));
				}
			} finally {
				renderer.dispose();
				URL.revokeObjectURL(url);
			}
		}
	);
});

type AnyIterable<Value> = Iterable<Value> | AsyncIterable<Value>;

const SIZE = 64;

/** Camera-like video: the brightness names the frame and the chroma is a fixed blue. */
function cameraFrame(frame: number): VideoFrame {
	const data = new Uint8Array((SIZE * SIZE * 3) / 2)
		.fill(150, SIZE * SIZE)
		.fill(110, (SIZE * SIZE * 5) / 4);
	for (let y = 0; y < SIZE; y++) data.fill(60 + frame * 2 + (y >> 3), y * SIZE, (y + 1) * SIZE);
	return new VideoFrame(data, {
		format: 'I420',
		codedWidth: SIZE,
		codedHeight: SIZE,
		timestamp: 0,
		colorSpace: VIDEO_COLOR_SPACE
	});
}

async function cameraVideo(): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const source = new VideoSampleSource({ codec: 'avc', bitrate: 2_000_000, keyFrameInterval: 2 });
	output.addVideoTrack(source, { frameRate: FPS });
	await output.start();
	for (let frame = 0; frame < FRAME_COUNT; frame++) {
		const sample = new VideoSample(cameraFrame(frame), {
			timestamp: frame / FPS,
			duration: 1 / FPS
		});
		await source.add(sample);
		sample.close();
	}
	source.close();
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

async function planesOf(frame: VideoFrame): Promise<Uint8Array> {
	const planes = new Uint8Array(frame.allocationSize());
	await frame.copyTo(planes);
	return planes;
}

async function decodedFrames(blob: Blob): Promise<VideoFrame[]> {
	const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
	const frames: VideoFrame[] = [];
	for await (const sample of new VideoSampleSink((await input.getPrimaryVideoTrack())!).samples()) {
		frames.push(sample.toVideoFrame());
		sample.close();
	}
	input.dispose();
	return frames;
}

describe('pictures for a software encoder', () => {
	async function withCamera(
		test: (project: Project, source: VideoFrame[]) => Promise<void>
	): Promise<void> {
		const blob = await cameraVideo();
		const source = await decodedFrames(blob);
		const url = URL.createObjectURL(blob);
		mediaPool.upsert(
			{
				id: 'source',
				storageType: 'cloud',
				remoteUrl: url,
				fileName: 'source.mp4',
				fileSize: blob.size,
				mimeType: blob.type,
				duration: 2,
				width: SIZE,
				height: SIZE,
				fps: FPS,
				codec: 'avc',
				bitrate: 1_000_000,
				tags: []
			},
			'ready'
		);
		try {
			await test(sourceProject(), source);
		} finally {
			for (const frame of source) frame.close();
			URL.revokeObjectURL(url);
		}
	}

	it('passes a full-frame clip on with exactly its decoded pixels', async () => {
		await withCamera(async (project, source) => {
			const renderer = new TimelineFrameRenderer(project);
			try {
				for (const frame of [0, 1, 2, 30, 59]) {
					const picture = await renderer.renderPicture(frame);
					expect(picture.colorSpace.toJSON()).toEqual(VIDEO_COLOR_SPACE);
					expect(await planesOf(picture)).toEqual(await planesOf(source[frame]!));
					picture.close();
				}
			} finally {
				renderer.dispose();
			}
		});
	});

	it('draws two clips of one recording that are a fraction of a microsecond apart', async () => {
		await withCamera(async (project) => {
			const { items, tracks } = project.timeline!;
			tracks.unshift({ ...tracks[0]!, id: 'above', order: -1 });
			items.push({
				...items[0]!,
				id: 'copy',
				trackId: 'above',
				sourceStart: 0.4e-6 * FPS,
				transform: { width: 32, height: 32 }
			});
			const renderer = new TimelineFrameRenderer(project);
			try {
				for (let frame = 2; frame < 6; frame++) await renderer.render(frame);
			} finally {
				renderer.dispose();
			}
		});
	});

	it('changes only the pixels under a cover, and follows it when it changes', async () => {
		await withCamera(async (project, source) => {
			project.timeline!.tracks.push({ ...project.timeline!.tracks[0]!, id: 'top', order: -1 });
			const box = { type: 'shape', trackId: 'top', label: 'Box', shapeType: 'rectangle' } as const;
			const transform = { x: -16, y: 8, width: 16, height: 16 };
			project.timeline!.items.push(
				{ ...box, id: 'red', from: 0, durationInFrames: 10, fillColor: '#ff0000', transform },
				{ ...box, id: 'blue', from: 10, durationInFrames: 10, fillColor: '#0000ff', transform }
			);
			const renderer = new TimelineFrameRenderer(project);
			try {
				for (const [frame, luma] of [
					[8, 63],
					[9, 63],
					[10, 32],
					[20, null]
				] as const) {
					const picture = await renderer.renderPicture(frame);
					const actual = await planesOf(picture);
					const expected = await planesOf(source[frame]!);
					picture.close();
					const inside = (x: number, y: number) =>
						luma !== null && x >= 8 && x < 24 && y >= 32 && y < 48;
					for (let y = 0; y < SIZE; y++)
						for (let x = 0; x < SIZE; x++) {
							const value = actual[y * SIZE + x]!;
							if (!inside(x, y)) {
								if (value !== expected[y * SIZE + x]) expect.fail(`Pixel ${x},${y} of ${frame}`);
							} else if (Math.abs(value - luma!) > 1)
								expect.fail(`Cover ${x},${y} of ${frame} is ${value}`);
						}
				}
			} finally {
				renderer.dispose();
			}
			expect(source).toHaveLength(FRAME_COUNT);
		});
	});

	it.each(['disc', 'ring', 'numbers'] as const)(
		'follows a %s timer exactly while it paints only what changes',
		async (style) => {
			const project = sourceProject();
			project.metadata = { ...project.metadata, width: 480, height: 400 };
			project.timeline!.tracks.push({ ...project.timeline!.tracks[0]!, id: 'top', order: -1 });
			project.timeline!.items.push({
				id: 'timer',
				type: 'text',
				trackId: 'top',
				label: 'Timer',
				from: 0,
				durationInFrames: 90,
				text: '',
				fontFamily: 'sans-serif',
				fontSize: 60,
				color: '#4b4c4e',
				timer: { style, direction: 'down', format: 'seconds' },
				// An odd corner, so its pixels do not line up with the chroma samples.
				transform: { x: -41, y: 21, width: 200, height: 200 }
			});
			const renderer = new TimelineFrameRenderer(project);
			const seen = new Set<PicturePatch>();
			let last: PicturePatch[] = [];
			try {
				for (let frame = 0; frame < 45; frame++) {
					const patches = (await renderer.coverPatches(frame, 'clip'))!;
					expect(patches).toHaveLength(1);
					seen.add(patches[0]!);
					renderer.recyclePatches(last);
					last = patches;
					if (frame % 11 !== 0 && frame !== 1) continue;
					const fresh = new TimelineFrameRenderer(project);
					const [expected] = (await fresh.coverPatches(frame, 'clip'))!;
					fresh.dispose();
					expect(patches[0], `frame ${frame}`).toEqual(expected);
				}
			} finally {
				renderer.dispose();
			}
			// The digits change after a second; the disc's knob and the ring move in every frame.
			expect(seen.size).toBe(style === 'numbers' ? 2 : 45);
		}
	);

	it('keeps colour and timing the same where drawn and untouched frames meet', async () => {
		await withCamera(async (project, source) => {
			const [clip] = project.timeline!.items;
			project.timeline!.items = [
				{ ...clip!, id: 'before', durationInFrames: 20 },
				{
					...clip!,
					id: 'larger',
					from: 20,
					durationInFrames: 20,
					sourceStart: 20,
					transform: { width: 80, height: 80 }
				},
				{ ...clip!, id: 'after', from: 40, durationInFrames: 20, sourceStart: 40 }
			];
			const { blob } = await renderMultiTrackVideoArtifact(project, {
				format: 'mp4',
				codec: 'avc'
			});
			const frames = await decodedFrames(blob);
			try {
				expect(frames).toHaveLength(FRAME_COUNT);
				const canvas = new OffscreenCanvas(SIZE, SIZE);
				const context = canvas.getContext('2d', { willReadFrequently: true })!;
				const center = (frame: VideoFrame): number[] => {
					context.drawImage(frame, 0, 0);
					return [...context.getImageData(32, 32, 1, 1).data.slice(0, 3)];
				};
				for (const frame of [0, 19, 20, 21, 39, 40, 59]) {
					const expected = center(source[frame]!);
					center(frames[frame]!).forEach((value, channel) =>
						expect(Math.abs(value - expected[channel]!), `frame ${frame}`).toBeLessThanOrEqual(4)
					);
				}
			} finally {
				for (const frame of frames) frame.close();
			}
		});
	});

	it('converts a drawn canvas the same with and without WebGL', async () => {
		// Not a multiple of four either way, so the packed bytes wrap inside a row.
		const canvas = new OffscreenCanvas(54, 38);
		const context = canvas.getContext('2d')!;
		for (const [index, color] of ['#ff0000', '#00ff00', '#0000ff', '#ffffff'].entries()) {
			context.fillStyle = color;
			context.fillRect((index % 2) * 27, index < 2 ? 0 : 19, 27, 19);
		}
		const convert = async () => {
			const composer = new VideoPictureComposer(canvas.width, canvas.height, () => {
				throw new Error('Nothing to paint here');
			});
			const picture = composer.fromCanvas(canvas);
			composer.dispose();
			const planes = await planesOf(picture);
			picture.close();
			return planes;
		};
		const create = vi.spyOn(PlanarCanvasReader, 'create');
		const withGpu = await convert();
		expect(create.mock.results[0]!.value).toBeInstanceOf(PlanarCanvasReader);
		create.mockReturnValue(null);
		const withoutGpu = await convert();
		// Studio luma of red, green, blue and white.
		for (const [x, y, luma] of [
			[4, 4, 63],
			[50, 4, 173],
			[4, 34, 32],
			[50, 34, 235]
		] as const)
			expect(Math.abs(withoutGpu[y * canvas.width + x]! - luma)).toBeLessThanOrEqual(1);
		expect(withGpu).toHaveLength(withoutGpu.length);
		const difference = withGpu.reduce(
			(most, value, index) => Math.max(most, Math.abs(value - withoutGpu[index]!)),
			0
		);
		expect(difference).toBeLessThanOrEqual(1);
	});

	it('draws a clip as soon as anything about it needs drawing', () => {
		const frame = cameraFrame(0);
		const fullRange = new VideoFrame(new Uint8Array((SIZE * SIZE * 3) / 2), {
			format: 'I420',
			codedWidth: SIZE,
			codedHeight: SIZE,
			timestamp: 0,
			colorSpace: { ...VIDEO_COLOR_SPACE, fullRange: true }
		});
		const item = sourceProject().timeline!.items[0]!;
		const layer = (change: Partial<PictureLayer['item']> = {}, source = frame): PictureLayer => ({
			item: { ...item, ...change },
			source: { source, width: SIZE, height: SIZE },
			alpha: 1
		});
		const untouched = (candidate: PictureLayer) => untouchedVideoFrame(candidate, SIZE, SIZE);
		try {
			expect(untouched(layer())).toBe(frame);
			expect(untouched(layer({ transform: { x: 0, y: 0, width: SIZE, height: SIZE } }))).toBe(
				frame
			);
			const effect = { id: 'e', type: 'gpu', effectId: 'gpu-grayscale', params: {} } as const;
			expect(untouched(layer({ effects: [{ ...effect, enabled: false }] }))).toBe(frame);

			expect(untouched(layer({ effects: [{ ...effect, enabled: true }] }))).toBeNull();
			for (const transform of [
				{ x: 1 },
				{ width: SIZE + 2, height: SIZE + 2 },
				{ rotation: 1 },
				{ flipHorizontal: true },
				{ scaleX: 1.1 },
				{ cornerRadius: 4 }
			])
				expect(untouched(layer({ transform })), JSON.stringify(transform)).toBeNull();
			expect(untouched(layer({ crop: { left: 0.1, right: 0, top: 0, bottom: 0 } }))).toBeNull();
			expect(untouched(layer({ blendMode: 'multiply' }))).toBeNull();
			expect(untouched({ ...layer(), alpha: 0.99 })).toBeNull();
			expect(untouched({ ...layer(), masks: [item] })).toBeNull();
			expect(untouched(layer({}, fullRange))).toBeNull();
			expect(untouchedVideoFrame(layer(), SIZE * 2, SIZE * 2)).toBeNull();
		} finally {
			frame.close();
			fullRange.close();
		}
	});
});

function sampleAt(timestamp: number, size = 2): VideoSample {
	const canvas = new OffscreenCanvas(size, size);
	canvas.getContext('2d')!.fillRect(0, 0, size, size);
	return new VideoSample(canvas, { timestamp, duration: 0.25 });
}

describe('ResilientVideoFrameDecoder', () => {
	it('retries WebCodecs decoding failures with software decoding', async () => {
		const preferences: string[] = [];
		const sample = sampleAt(0, 1);
		const samplesAtTimestamps = vi.fn();
		const hardwareSink = {
			samplesAtTimestamps,
			samples: vi.fn(async function* () {
				await Promise.reject(new Error('Decoding error'));
				yield sample;
			})
		};
		const softwareSink = {
			samplesAtTimestamps,
			samples: vi.fn(async function* () {
				yield sample;
			})
		};

		const decoder = new ResilientVideoFrameDecoder(
			(hardwareAcceleration) => {
				preferences.push(hardwareAcceleration);
				return hardwareAcceleration === 'prefer-software' ? softwareSink : hardwareSink;
			},
			{ width: 1, height: 1 }
		);

		try {
			const rendered = await decoder.getFrame(0, () => [1]);
			expect(rendered?.source.displayWidth).toBe(1);
			expect(await decoder.getFrame(1)).toBe(rendered);
			expect(preferences).toEqual(['no-preference', 'prefer-software']);
			expect(hardwareSink.samples).toHaveBeenCalledOnce();
			expect(softwareSink.samples).toHaveBeenCalledOnce();
			decoder.dispose();
			expect(rendered?.source.displayWidth).toBe(0);
		} finally {
			decoder.dispose();
			sample.close();
		}
	});

	it('preserves reverse prefetch across a software retry and closes its samples', async () => {
		const requests: number[][] = [];
		const samples: VideoSample[] = [];
		const decoder = new ResilientVideoFrameDecoder(
			(hardwareAcceleration) => ({
				samples: vi.fn(),
				samplesAtTimestamps: async function* (timestamps) {
					const requested: number[] = [];
					for await (const timestamp of timestamps) requested.push(timestamp);
					requests.push(requested);
					for (const timestamp of requested) {
						const sample = sampleAt(timestamp);
						samples.push(sample);
						yield sample;
						if (hardwareAcceleration !== 'prefer-software') throw new Error('Decoding error');
					}
				}
			}),
			{ width: 2, height: 2, reverse: true }
		);
		const upcoming = () => [0.5, 0.25, 0];
		try {
			const first = await decoder.getFrame(0.75, upcoming);
			expect(first?.timestamp).toBe(0.75);
			expect((await decoder.getFrame(0.25))?.timestamp).toBe(0.25);
			expect(requests).toEqual([
				[0, 0.25, 0.5, 0.75],
				[0, 0.25, 0.5, 0.75]
			]);
			for (const sample of samples) expect(() => sample.toVideoFrame()).toThrow(/closed/i);
			decoder.dispose();
			expect(first?.source.displayWidth).toBe(0);
		} finally {
			decoder.dispose();
			for (const sample of samples) sample.close();
		}
	});

	/** Two seconds with a frame every quarter, and the ones that were decoded. */
	function quarterSink() {
		const decoded: VideoSample[] = [];
		const samples = vi.fn(async function* (start = 0, end = Infinity) {
			for (let at = Math.floor(start * 4) / 4; at < Math.min(end, 2); at += 0.25) {
				const sample = sampleAt(at);
				decoded.push(sample);
				yield sample;
			}
		});
		return { decoded, samples, samplesAtTimestamps: vi.fn() };
	}

	it('closes skipped and replaced samples while retaining the final frame until disposal', async () => {
		const sink = quarterSink();
		const decoder = new ResilientVideoFrameDecoder(() => sink, { width: 2, height: 2 });
		try {
			const first = (await decoder.getFrame(0, () => [0.25, 0.5, 0.6]))!;
			expect(first.source.displayWidth).toBe(2);
			const last = (await decoder.getFrame(0.5))!;
			expect(first.source.displayWidth).toBe(0);
			for (const skipped of sink.decoded.slice(0, 2))
				expect(() => skipped.toVideoFrame()).toThrow(/closed/i);
			expect(await decoder.getFrame(0.6)).toBe(last);
			expect(last.source.displayWidth).toBe(2);
			expect(sink.samples).toHaveBeenCalledOnce();
			decoder.dispose();
			expect(last.source.displayWidth).toBe(0);
			for (const sample of sink.decoded) expect(() => sample.toVideoFrame()).toThrow(/closed/i);
		} finally {
			decoder.dispose();
			for (const sample of sink.decoded) sample.close();
		}
	});

	it('decodes no more than was announced, and starts again for later and earlier times', async () => {
		const sink = quarterSink();
		const decoder = new ResilientVideoFrameDecoder(() => sink, { width: 2, height: 2 });
		try {
			const read = async (timestamp: number, upcoming: number[] = []) =>
				(await decoder.getFrame(timestamp, () => upcoming))?.timestamp;
			expect(await read(0, [0.25, 0.5])).toBe(0);
			expect(await read(0.25)).toBe(0.25);
			expect(await read(0.5)).toBe(0.5);
			expect(sink.decoded.map(({ timestamp }) => timestamp)).toEqual([0, 0.25, 0.5]);
			expect(await read(0.75, [1, 1.25])).toBe(0.75);
			expect(await read(1.1)).toBe(1);
			expect(await read(0.25)).toBe(0.25);
			// The last frame stays after the end.
			expect(await read(1.9, [2.1, 2.5])).toBe(1.75);
			expect(await read(2.5)).toBe(1.75);
		} finally {
			decoder.dispose();
			for (const sample of sink.decoded) sample.close();
		}
	});
});
