import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import { setWorkspaceRoot } from '@openpost/editor-shared/workspace';
import type { Project } from '../project/types';
import { mediaPool } from './pool.svelte';
import { renderVideoExport } from './render-execution';

const FPS = 30;
const SECONDS = 14;
const FRAMES = FPS * SECONDS;
const SIZE = 128;
const BITS = 9;
const CELL = 14;

/** Nine black or white squares number every source frame and survive lossy encoding. */
async function numberedVideo(): Promise<Blob> {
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
		const sample = new VideoSample(canvas, { timestamp: frame / FPS, duration: 1 / FPS });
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
				{ ...track, id: 'v', order: 1 }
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
				}
			]
		}
	};
}

async function scratchFiles(): Promise<string[]> {
	const root = await navigator.storage.getDirectory();
	const scratch = await root.getDirectoryHandle('openpost-export-scratch', { create: true });
	return Array.fromAsync(scratch.keys());
}

let style: HTMLStyleElement;

beforeEach(async () => {
	setWorkspaceRoot(await navigator.storage.getDirectory());
	// A wide face under a made-up name: any other font draws this text much narrower.
	style = document.createElement('style');
	style.textContent = `@font-face { font-family: 'Segment test font'; src: local('Courier New'), local('Liberation Mono'), local('DejaVu Sans Mono'); }`;
	document.head.append(style);
});

afterEach(() => {
	style.remove();
	mediaPool.clear();
	setWorkspaceRoot(null);
});

describe('video export', () => {
	it('joins the segments workers encode into every frame, once, in order, with page fonts', async () => {
		const blob = await numberedVideo();
		const url = URL.createObjectURL(blob);
		mediaPool.upsert(
			{
				id: 'source',
				storageType: 'cloud',
				remoteUrl: url,
				fileName: 'source.mp4',
				fileSize: blob.size,
				mimeType: blob.type,
				duration: SECONDS,
				width: SIZE,
				height: SIZE,
				fps: FPS,
				codec: 'avc',
				bitrate: 2_000_000,
				tags: []
			},
			'ready'
		);
		const progress: number[] = [];
		const scratchBefore = await scratchFiles();
		const result = await renderVideoExport(project(), {
			format: 'mp4',
			codec: 'avc',
			onProgress: ({ phase, framesDone }) => {
				if (phase === 'rendering') progress.push(framesDone);
			}
		});
		URL.revokeObjectURL(url);
		expect(result.threadFallbackReason).toBeUndefined();
		expect(result.renderPath).toBe('render');
		// The saved file is the only copy left, and it still reads back below.
		expect(await scratchFiles()).toEqual(scratchBefore);
		expect(progress.at(-1)).toBe(FRAMES);
		expect(progress).toEqual([...progress].sort((left, right) => left - right));

		const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(result.blob) });
		const canvas = new OffscreenCanvas(SIZE, SIZE);
		const context = canvas.getContext('2d', { willReadFrequently: true })!;
		const numbers: number[] = [];
		const widths: number[] = [];
		try {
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
});
