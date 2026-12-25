import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	ALL_FORMATS,
	AudioSampleSink,
	BlobSource,
	BufferTarget,
	Input,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSink,
	VideoSampleSource,
	type InputAudioTrack
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { setWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { planExport } from '../export/export-plan';
import { renderAheadStore } from '../export/render-ahead/piece-store';
import { createFloat32WavBlob } from '../local-ai/audio';
import type { Project } from '../project/types';
import { listExportEntries, readExportFile, saveExportFile } from '../workspace-fs/exports';
import { mediaPool } from './pool.svelte';
import { planarByteLength, VIDEO_COLOR_SPACE } from './planar-picture';
import { renderVideoExport } from './render-execution';
import { renderMultiTrackVideoArtifact, TimelineSegmentRenderer } from './render-export';
import { planVideoSegments } from './render-segments';
import { SegmentSplicer } from './splice-segment';

const FPS = 30;
const RATE = 48_000;
const SECONDS = 14;
const FRAMES = FPS * SECONDS;
const SIZE = 128;
const BITS = 9;
const CELL = 14;

/** A picture as a camera records it, for sources whose own pictures the export may keep. */
function cameraFrame(context: OffscreenCanvasRenderingContext2D): VideoFrame {
	const { data } = context.getImageData(0, 0, SIZE, SIZE);
	const planes = new Uint8Array(planarByteLength(SIZE, SIZE)).fill(128);
	for (let pixel = 0; pixel < SIZE * SIZE; pixel++)
		planes[pixel] = data[pixel * 4]! > 128 ? 235 : 16;
	return new VideoFrame(planes, {
		format: 'I420',
		codedWidth: SIZE,
		codedHeight: SIZE,
		timestamp: 0,
		colorSpace: VIDEO_COLOR_SPACE
	});
}

/** Nine black or white squares number every source frame and survive lossy encoding. */
async function numberedVideo(fromCamera = false): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const source = new VideoSampleSource({ codec: 'avc', bitrate: 2_000_000, keyFrameInterval: 1 });
	output.addVideoTrack(source, { frameRate: FPS });
	await output.start();
	const canvas = new OffscreenCanvas(SIZE, SIZE);
	const context = canvas.getContext('2d')!;
	for (let frame = 0; frame < FRAMES; frame++) {
		context.fillStyle = 'black';
		context.fillRect(0, 0, SIZE, SIZE);
		context.fillStyle = 'white';
		for (let bit = 0; bit < BITS; bit++)
			if (frame & (1 << bit)) context.fillRect(bit * CELL, 0, CELL, CELL);
		const sample = new VideoSample(fromCamera ? cameraFrame(context) : canvas, {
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

function numberIn(context: OffscreenCanvasRenderingContext2D): number {
	let number = 0;
	for (let bit = 0; bit < BITS; bit++) {
		const [red] = context.getImageData(bit * CELL + CELL / 2, CELL / 2, 1, 1).data;
		if (red! > 128) number += 1 << bit;
	}
	return number;
}

function inkWidth(context: OffscreenCanvasRenderingContext2D): number {
	const { data } = context.getImageData(0, SIZE / 2, SIZE, SIZE / 2);
	const columns: number[] = [];
	for (let pixel = 0; pixel < data.length; pixel += 4)
		if (data[pixel]! > 128) columns.push((pixel / 4) % SIZE);
	return Math.max(...columns) - Math.min(...columns);
}

function project(): Project {
	const track = {
		name: 'Track',
		kind: 'video' as const,
		height: 80,
		visible: true,
		locked: false,
		muted: false,
		solo: false
	};
	return {
		id: 'segments',
		name: 'Segments',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: SECONDS,
		metadata: { width: SIZE, height: SIZE, fps: FPS },
		timeline: {
			tracks: [
				{ ...track, id: 'title', order: 0 },
				{ ...track, id: 'v', order: 1 },
				{ ...track, id: 'a', kind: 'audio', order: 2 }
			],
			items: [
				{
					id: 'clip',
					type: 'video',
					trackId: 'v',
					mediaId: 'source',
					from: 0,
					durationInFrames: FRAMES,
					label: 'Clip',
					sourceFps: FPS,
					sourceWidth: SIZE,
					sourceHeight: SIZE
				},
				{
					id: 'title',
					type: 'text',
					trackId: 'title',
					from: 0,
					durationInFrames: FRAMES,
					label: 'Title',
					text: 'iiiiiiii',
					fontFamily: 'Segment test font',
					fontSize: 20,
					color: '#ffffff',
					transform: { x: 0, y: 32, width: SIZE, height: 40 }
				},
				{
					id: 'tone',
					type: 'audio',
					trackId: 'a',
					mediaId: 'tone',
					from: 0,
					durationInFrames: FRAMES,
					label: 'Tone',
					sourceFps: FPS
				}
			]
		}
	};
}

async function filesIn(...path: string[]): Promise<string[]> {
	let folder = await navigator.storage.getDirectory();
	for (const name of path) folder = await folder.getDirectoryHandle(name, { create: true });
	return (await Array.fromAsync(folder.keys())).toSorted();
}

const exportedFiles = () => filesIn('projects', 'segments', 'exports');

function addMedia(id: string, blob: Blob, details: Pick<MediaMetadata, 'codec' | 'audioCodec'>) {
	mediaPool.upsert(
		{
			id,
			storageType: 'cloud',
			remoteUrl: URL.createObjectURL(blob),
			fileName: id,
			fileSize: blob.size,
			mimeType: blob.type,
			duration: SECONDS,
			width: SIZE,
			height: SIZE,
			fps: FPS,
			bitrate: 2_000_000,
			tags: [],
			...details
		},
		'ready'
	);
}

async function addSources(fromCamera = false): Promise<void> {
	addMedia('source', await numberedVideo(fromCamera), { codec: 'avc' });
	const tone = Float32Array.from(
		{ length: SECONDS * RATE },
		(_, index) => Math.sin((2 * Math.PI * 440 * index) / RATE) / 2
	);
	addMedia('tone', createFloat32WavBlob([tone], RATE), {
		codec: 'pcm-f32',
		audioCodec: 'pcm-f32'
	});
}

/** The source frame that each picture of an export shows. */
async function shownNumbers(blob: Blob): Promise<number[]> {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
	const context = new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true })!;
	const numbers: number[] = [];
	try {
		const track = (await input.getPrimaryVideoTrack())!;
		for await (const sample of new VideoSampleSink(track).samples()) {
			sample.draw(context, 0, 0);
			numbers.push(numberIn(context));
			sample.close();
		}
	} finally {
		input.dispose();
	}
	return numbers;
}

/** Loudness of each second of the sound. */
async function loudness(track: InputAudioTrack): Promise<number[]> {
	const sums = Array<number>(SECONDS).fill(0);
	let position = 0;
	for await (const sample of new AudioSampleSink(track).samples()) {
		const plane = new Float32Array(sample.numberOfFrames);
		sample.copyTo(plane, { format: 'f32-planar', planeIndex: 0 });
		for (const value of plane) {
			const second = Math.floor(position++ / RATE);
			if (second < SECONDS) sums[second]! += value * value;
		}
		sample.close();
	}
	return sums.map((sum) => Math.sqrt(sum / RATE));
}

let style: HTMLStyleElement;

beforeEach(async () => {
	const root = await navigator.storage.getDirectory();
	setWorkspaceRoot(root);
	// Test files share this storage, and an export outside a project keeps its file here.
	await root.getDirectoryHandle('openpost-video-streams', { create: true });
	await root.removeEntry('openpost-video-streams', { recursive: true });
	await renderAheadStore.clearAll();
	// A wide face under a made-up name: any other font draws this text much narrower.
	style = document.createElement('style');
	style.textContent = `@font-face { font-family: 'Segment test font'; src: local('Courier New'), local('Liberation Mono'), local('DejaVu Sans Mono'); }`;
	document.head.append(style);
});

afterEach(async () => {
	style.remove();
	for (const { remoteUrl } of mediaPool.mediaList) if (remoteUrl) URL.revokeObjectURL(remoteUrl);
	mediaPool.clear();
	setWorkspaceRoot(null);
	const root = await navigator.storage.getDirectory();
	await root.removeEntry('projects', { recursive: true });
	await renderAheadStore.clearAll();
});

describe('video export', () => {
	// First in this file, because a page that has loaded the kernel does not load it again.
	describe('when pictures cannot be copied after all', () => {
		const settings = { format: 'mp4', codec: 'avc' } as const;
		const everyFrame = Array.from({ length: FRAMES }, (_, index) => index);

		/** One untouched clip that would be copied up to its last second. */
		async function untouched(): Promise<Project> {
			await addSources(true);
			const edit = project();
			edit.timeline!.items = edit.timeline!.items.filter(({ id }) => id !== 'title');
			// A title in the last second keeps this from being an instant export.
			edit.timeline!.items.push({
				...project().timeline!.items[1]!,
				from: FRAMES - 30,
				durationInFrames: 30
			});
			return edit;
		}

		it('renders everything in a browser that cannot run the kernel', async () => {
			const edit = await untouched();
			const instantiate = vi
				.spyOn(WebAssembly, 'instantiate')
				.mockRejectedValue(new WebAssembly.LinkError('no shared memory'));
			const result = await renderVideoExport(edit, settings).finally(() => {
				expect(instantiate).toHaveBeenCalled();
				instantiate.mockRestore();
			});
			expect(result.threadFallbackReason).toBeUndefined();
			expect(result.reencodedSeconds).toBeCloseTo(SECONDS, 5);
			expect(await shownNumbers(result.blob)).toEqual(everyFrame);
		}, 60_000);

		it('renders the segments whose pictures are damaged', async () => {
			const edit = await untouched();
			const splice = vi
				.spyOn(SegmentSplicer.prototype, 'splice')
				.mockImplementation(async (_segment, _stretch, onFrame) => {
					onFrame();
					throw new WebAssembly.RuntimeError('unreachable');
				});
			const progress: number[] = [];
			try {
				const artifact = await renderMultiTrackVideoArtifact(edit, {
					...settings,
					projectId: edit.id,
					plan: await planExport(edit, settings, mediaPool.mediaList),
					onProgress: ({ phase, framesDone }) => {
						if (phase === 'rendering') progress.push(framesDone);
					},
					encodeSegments: async function* (job) {
						const renderer = new TimelineSegmentRenderer(job.project, job.settings);
						let done = 0;
						try {
							for (const segment of planVideoSegments(job.pieces!, FPS, 1))
								yield await renderer.encode(segment, () => job.onProgress(++done));
						} finally {
							renderer.dispose();
						}
					}
				});
				expect(splice).toHaveBeenCalled();
				expect(artifact.reencodedSeconds).toBeCloseTo(SECONDS, 5);
				expect(Math.max(...progress)).toBe(FRAMES);
				expect(await shownNumbers(artifact.blob)).toEqual(everyFrame);
			} finally {
				splice.mockRestore();
			}
		}, 60_000);
	});

	it('joins the segments workers encode into every frame, once, in order, with page fonts', async () => {
		await addSources();
		const progress: number[] = [];
		const result = await renderVideoExport(project(), {
			format: 'mp4',
			codec: 'avc',
			onProgress: ({ phase, framesDone }) => {
				if (phase === 'rendering') progress.push(framesDone);
			}
		});
		expect(result.threadFallbackReason).toBeUndefined();
		expect(result.renderPath).toBe('render');
		// The project's file is the only copy, and it reads back below.
		expect(await exportedFiles()).toEqual(['Segments.mp4']);
		// Workers let go of their files a moment after the export is done.
		await expect.poll(() => filesIn('openpost-video-streams')).toEqual([]);
		expect(result.relPath).toBe('projects/segments/exports/Segments.mp4');
		expect(progress.at(-1)).toBe(FRAMES);
		expect(progress).toEqual([...progress].sort((left, right) => left - right));

		const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(result.blob) });
		const canvas = new OffscreenCanvas(SIZE, SIZE);
		const context = canvas.getContext('2d', { willReadFrequently: true })!;
		const numbers: number[] = [];
		const widths: number[] = [];
		try {
			for (const second of await loudness((await input.getPrimaryAudioTrack())!))
				expect(second).toBeCloseTo(0.5 * Math.SQRT1_2, 1);
			const track = (await input.getPrimaryVideoTrack())!;
			for await (const sample of new VideoSampleSink(track).samples()) {
				expect(sample.timestamp).toBeCloseTo(numbers.length / FPS, 3);
				sample.draw(context, 0, 0);
				numbers.push(numberIn(context));
				widths.push(inkWidth(context));
				sample.close();
			}
		} finally {
			input.dispose();
		}
		expect(numbers).toEqual([...Array(FRAMES).keys()]);
		expect(Math.min(...widths)).toBeGreaterThan(80);
	}, 60_000);

	it('keeps the pictures of untouched footage and joins rendered ones to them', async () => {
		await addSources(true);
		const edit = project();
		const [clip, title, tone] = edit.timeline!.items;
		edit.timeline!.items = [
			// Ends between two key frames, which are a second apart.
			{ ...clip!, durationInFrames: 200 },
			// Starts between two, at source frame 215.
			{ ...clip!, id: 'second', from: 200, durationInFrames: 200, sourceStart: 215 },
			// Covers two seconds. This source can be copied, but not changed.
			{ ...title!, from: 60, durationInFrames: 60 },
			{ ...tone!, durationInFrames: 400 }
		];
		edit.duration = 400 / FPS;
		const result = await renderVideoExport(edit, { format: 'mp4', codec: 'avc' });
		expect(result.threadFallbackReason).toBeUndefined();
		expect(result.renderPath).toBe('render');
		// The second clip up to its first key frame at source frame 240, and the title unless
		// this machine's encoder writes pictures the title can be changed into place in.
		expect([25, 60 + 25]).toContain(Math.round(result.reencodedSeconds! * FPS));

		const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(result.blob) });
		const canvas = new OffscreenCanvas(SIZE, SIZE);
		const context = canvas.getContext('2d', { willReadFrequently: true })!;
		const numbers: number[] = [];
		const titled: number[] = [];
		const ranges = new Set<boolean | null>();
		try {
			const track = (await input.getPrimaryVideoTrack())!;
			for await (const sample of new VideoSampleSink(track).samples()) {
				expect(sample.timestamp).toBeCloseTo(numbers.length / FPS, 3);
				ranges.add(sample.colorSpace.fullRange);
				sample.draw(context, 0, 0);
				if (inkWidth(context) > 40) titled.push(numbers.length);
				numbers.push(numberIn(context));
				sample.close();
			}
		} finally {
			input.dispose();
		}
		const frames = (from: number, count: number) =>
			Array.from({ length: count }, (_, index) => from + index);
		expect(numbers).toEqual([...frames(0, 200), ...frames(215, 200)]);
		expect(titled).toEqual(frames(60, 60));
		expect([...ranges]).toEqual([false]);
	}, 60_000);

	it('leaves nothing behind when it is cancelled or fails, and keeps earlier exports', async () => {
		await addSources();
		const settings = { format: 'mp4', codec: 'avc' } as const;
		await saveExportFile('segments', 'Segments.mp4', new Blob(['earlier export']));

		const controller = new AbortController();
		const written: string[] = [];
		const listed: string[] = [];
		await expect(
			renderVideoExport(project(), {
				...settings,
				signal: controller.signal,
				onProgress: ({ phase, framesDone }) => {
					if (phase !== 'rendering' || framesDone !== 10) return;
					void Promise.all([exportedFiles(), listExportEntries('segments')]).then(
						([names, entries]) => {
							written.push(...names);
							listed.push(...entries.map((entry) => entry.name));
							controller.abort();
						}
					);
				}
			})
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(written).toContain('Segments (2).mp4');
		expect(listed).toEqual(['Segments.mp4']);
		expect(await exportedFiles()).toEqual(['Segments.mp4']);

		const broken = project();
		broken.timeline!.items[0]!.mediaId = 'missing';
		await expect(renderVideoExport(broken, settings)).rejects.toThrow();
		expect(await exportedFiles()).toEqual(['Segments.mp4']);

		const earlier = await readExportFile(['projects', 'segments', 'exports', 'Segments.mp4']);
		expect(await earlier?.text()).toBe('earlier export');
	}, 60_000);
});
