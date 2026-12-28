/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-shape-in-symbol-names -- Agent evidence is a JSON record; the tests read the fields the MCP contract names, and TimelineItem uses shapeType. */
import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { afterEach, describe, expect, it } from 'vitest';
import { createFloat32WavBlob } from '#lib/video-editor/local-ai/audio.ts';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { createBlankProject } from '#lib/video-editor/project/defaults.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { analyzeAudioForAgent } from './audio-analysis-jobs';
import { mediaPartsForAgent } from './media-parts';
import { renderComposedStoryboard, renderSourceStoryboard } from './storyboard-render';
import { handleVideoAgentRequest } from './video-executor.svelte';

const COLORS = ['#ff0000', '#00ff00', '#0000ff'];

/** One frame per second, drawn on a 320 by 180 canvas. */
async function drawnVideo(
	seconds: number,
	keyFrameInterval: number,
	draw: (context: OffscreenCanvasRenderingContext2D, second: number) => void
): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ target, format: new Mp4OutputFormat({ fastStart: 'in-memory' }) });
	const source = new VideoSampleSource({
		codec: 'avc',
		bitrate: 400_000,
		keyFrameInterval
	});
	output.addVideoTrack(source, { frameRate: 1 });
	await output.start();
	const canvas = new OffscreenCanvas(320, 180);
	const context = canvas.getContext('2d')!;
	for (let second = 0; second < seconds; second++) {
		draw(context, second);
		const sample = new VideoSample(canvas, { timestamp: second, duration: 1 });
		await source.add(sample);
		sample.close();
	}
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}

/** Thirty seconds with a keyframe every five; the colour changes every ten seconds. */
function colourVideo(): Promise<Blob> {
	return drawnVideo(30, 5, (context, second) => {
		context.fillStyle = COLORS[Math.floor(second / 10)]!;
		context.fillRect(0, 0, 320, 180);
	});
}

/** Someone sways from second 10 to 30 in red light and from 40 to 60 in blue; the room is still between. */
function twoTakes(keyFrameInterval: number): Promise<Blob> {
	return drawnVideo(60, keyFrameInterval, (context, second) => {
		context.fillStyle = second < 35 ? '#802020' : '#202080';
		context.fillRect(0, 0, 320, 180);
		const swaying = (second >= 10 && second < 30) || second >= 40;
		context.fillStyle = '#909090';
		// A rhythm of three: samples two seconds apart must not always meet the same pose.
		context.fillRect(swaying ? 10 + (second % 3) * 15 : 10, 40, 40, 100);
	});
}

function storedMedia(id: string, blob: Blob, duration: number, mimeType: string): MediaMetadata {
	return {
		id,
		storageType: 'handle',
		// SAFETY: the media resolver only calls getFile on a stored handle.
		fileHandle: { getFile: async () => new File([blob], id) } as FileSystemFileHandle,
		fileName: id,
		fileSize: blob.size,
		mimeType,
		duration,
		width: 320,
		height: 180,
		fps: 1,
		codec: 'avc',
		bitrate: 0,
		tags: []
	};
}

async function sheetPixels(sheet: Record<string, unknown>): Promise<ImageData> {
	const bytes = Uint8Array.from(atob(String(sheet.image_base64)), (char) => char.charCodeAt(0));
	const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
	const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
	context.drawImage(image, 0, 0);
	return context.getImageData(0, 0, image.width, image.height);
}

/** The dominant channel in the lower right of each cell, where nobody stands. */
async function cellColours(sheet: Record<string, unknown>, cells: number): Promise<string[]> {
	const { data, width, height } = await sheetPixels(sheet);
	const columns = Number(sheet.columns);
	const rows = Math.ceil(cells / columns);
	return Array.from({ length: cells }, (_, index) => {
		const x = Math.floor(((index % columns) + 0.92) * (width / columns));
		const y = Math.floor((Math.floor(index / columns) + 0.92) * (height / rows));
		const [red = 0, green = 0, blue = 0] = data.slice((y * width + x) * 4);
		return red > green && red > blue ? 'red' : green > blue ? 'green' : 'blue';
	});
}

/** How much of the sheet the grey figure of `twoTakes` fills. */
async function figureShare(sheet: Record<string, unknown>): Promise<number> {
	const { data } = await sheetPixels(sheet);
	let grey = 0;
	for (let at = 0; at < data.length; at += 4)
		if (Math.abs(data[at]! - 144) < 20 && Math.abs(data[at + 2]! - 144) < 20) grey++;
	return grey / (data.length / 4);
}

afterEach(() => mediaPool.clear());

describe('agent evidence in the browser', () => {
	it('draws source and composed storyboards with the frame of each sample', async () => {
		const media = storedMedia('colours', await colourVideo(), 30, 'video/mp4');
		const wide = await renderSourceStoryboard(media, { samples: 3 });
		expect(wide).toMatchObject({ times_seconds: [5, 15, 25], keyframe_snapped: true });
		expect(await cellColours(wide, 3)).toEqual(['red', 'green', 'blue']);

		const exact = await renderSourceStoryboard(media, { times_seconds: [9, 11, 21, 12] });
		expect(exact).toMatchObject({ times_seconds: [9, 11, 12, 21] });
		expect(exact).not.toHaveProperty('keyframe_snapped');
		expect(await cellColours(exact, 4)).toEqual(['red', 'green', 'green', 'blue']);

		// Rows keep the order asked for, also when the source order differs.
		const rows = await renderSourceStoryboard(media, {
			ranges: [
				[21, 29],
				[2, 9]
			]
		});
		expect(await cellColours(rows, 12)).toEqual([
			...Array.from({ length: 6 }, () => 'blue'),
			...Array.from({ length: 6 }, () => 'red')
		]);
		await expect(renderSourceStoryboard(media, { ranges: [[20, 31]] })).rejects.toThrow(
			'ranges[0] must be [start, end] in seconds, within 0 to 30'
		);

		mediaPool.loadAll([media]);
		const project = createBlankProject('Sheet', { width: 1280, height: 720, fps: 30 });
		const track = project.timeline!.tracks.find((entry) => entry.kind === 'video')!;
		// The edit starts at the green part, so composed frames differ from source times.
		project.timeline!.items = [
			{
				id: 'clip',
				type: 'video',
				trackId: track.id,
				mediaId: media.id,
				label: 'Clip',
				from: 0,
				durationInFrames: 600,
				sourceStart: 300,
				sourceEnd: 900,
				sourceDuration: 900,
				sourceFps: 30,
				sourceWidth: 320,
				sourceHeight: 180
			}
		];
		const composed = await renderComposedStoryboard(
			project,
			600,
			{ frames: [60, 420, 570] },
			async () => {}
		);
		expect(composed).toMatchObject({ frames: [60, 420, 570], fps: 30 });
		expect(composed).not.toHaveProperty('failed');
		expect(await cellColours(composed, 3)).toEqual(['green', 'blue', 'blue']);
	});

	it('shows the middle and the end of what an edit changed', async () => {
		const project = createBlankProject('Preview', { width: 1280, height: 720, fps: 30 });
		const track = project.timeline!.tracks.find((entry) => entry.kind === 'video')!;
		const box = (id: string, from: number, fillColor: string) => ({
			id,
			type: 'shape' as const,
			trackId: track.id,
			label: id,
			from,
			durationInFrames: 60,
			shapeType: 'rectangle' as const,
			fillColor,
			transform: { x: 0, y: 0, width: 1280, height: 720, rotation: 0, opacity: 1 }
		});
		project.timeline!.items = [box('red', 0, '#ff0000'), box('blue', 60, '#0000ff')];
		sequenceStore.load(project.timeline!, project.metadata);
		timelineStore.setAll({ fps: 30, ...project.timeline! });
		editorSession.project = project;
		editorSession.loading = false;
		try {
			const receipt = await handleVideoAgentRequest({
				id: crypto.randomUUID(),
				operation: 'video_edit',
				status: 'running',
				arguments: {
					project_id: project.id,
					preview: true,
					actions: [{ kind: 'item.transform', target_id: 'blue', value: { opacity: 0.9 } }]
				}
			});
			expect(receipt).toMatchObject({ status: 'committed', preview: { frames: [90, 119] } });
			// SAFETY: the reply describes its sheet in preview, beside the picture itself.
			const { columns } = receipt.preview as { columns: number };
			expect(await cellColours({ ...receipt, columns }, 2)).toEqual(['blue', 'blue']);
		} finally {
			editorSession.project = null;
			timelineStore.__resetForTesting();
			sequenceStore.reset();
		}
	});

	it('finds repeating beeps through the worker and answers again from the cache', async () => {
		const rate = 16_000;
		const samples = new Float32Array(rate * 24);
		for (let start = 2; start < 24; start += 5)
			for (let index = 0; index < rate * 0.4; index++)
				samples[start * rate + index] = 0.4 * Math.sin((2 * Math.PI * 2000 * index) / rate);
		const media = storedMedia('timer', createFloat32WavBlob([samples], rate), 24, 'audio/wav');
		const result = await analyzeAudioForAgent(media, {});
		expect(result).toMatchObject({
			status: 'completed',
			intervals: [{ period_seconds: 5, count: 5, missing: [] }]
		});
		// SAFETY: audio_analyze returns beeps in this shape.
		const beeps = result.beeps as Array<{ time_seconds: number; frequency_hz: number }>;
		expect(beeps.map((beep) => Math.round(beep.time_seconds))).toEqual([2, 7, 12, 17, 22]);
		expect(beeps.every((beep) => Math.abs(beep.frequency_hz - 2000) < 25)).toBe(true);
		expect(await analyzeAudioForAgent(media, {})).toEqual(result);
	});

	it('numbers the parts of a recording and draws a row of each, with near and far keyframes', async () => {
		for (const keyFrameInterval of [1, 10]) {
			const video = await twoTakes(keyFrameInterval);
			const media = storedMedia(`room-${keyFrameInterval}`, video, 60, 'video/mp4');
			const result = await mediaPartsForAgent(media, { clip_seconds: 12 });
			expect(result).toMatchObject({
				status: 'completed',
				page: 1,
				pages: 1,
				parts_total: 2,
				columns: 6
			});
			// SAFETY: media_parts returns parts in this shape.
			const parts = result.parts as Array<{
				part: number;
				start_seconds: number;
				end_seconds: number;
				clip: [number, number];
			}>;
			expect(parts.map((part) => part.part)).toEqual([1, 2]);
			expect(Math.abs(parts[0]!.start_seconds - 10)).toBeLessThanOrEqual(1);
			expect(Math.abs(parts[1]!.start_seconds - 40)).toBeLessThanOrEqual(1);
			for (const { clip, start_seconds, end_seconds } of parts) {
				expect(clip[1] - clip[0]).toBeCloseTo(12, 1);
				expect(clip[0]).toBeGreaterThanOrEqual(start_seconds);
				expect(clip[1]).toBeLessThanOrEqual(end_seconds);
			}
			expect(await cellColours(result, 12)).toEqual([
				...Array.from({ length: 6 }, () => 'red'),
				...Array.from({ length: 6 }, () => 'blue')
			]);
			// The figure is 7% of the picture.
			expect(await figureShare(result)).toBeGreaterThan(0.2);
			await expect(mediaPartsForAgent(media, { clip_seconds: 12, page: 2 })).rejects.toThrow(
				'page must be a whole number from 1 to 1'
			);
		}
	});

	it('zooms a storyboard into what moves only when asked', async () => {
		const media = storedMedia('zoom', await twoTakes(1), 60, 'video/mp4');
		const samples = { start_seconds: 10, end_seconds: 30, samples: 5 };
		const wide = await figureShare(await renderSourceStoryboard(media, samples));
		expect(wide).toBeCloseTo(0.07, 1);
		const zoomed = await renderSourceStoryboard(media, { ...samples, zoom: true });
		expect(zoomed.times_seconds).toHaveLength(5);
		expect(await figureShare(zoomed)).toBeGreaterThan(0.2);
	});

	it('refuses motion of a source without video', async () => {
		const audio = createFloat32WavBlob([new Float32Array(16_000)], 16_000);
		await expect(
			mediaPartsForAgent(storedMedia('voice', audio, 1, 'audio/wav'), {})
		).rejects.toThrow('This source has no video track');
	});
});
