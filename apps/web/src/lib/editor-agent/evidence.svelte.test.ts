/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Agent evidence is a JSON record; the tests read the fields the MCP contract names. */
import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { afterEach, describe, expect, it } from 'vitest';
import { createFloat32WavBlob } from '#lib/video-editor/local-ai/audio.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { createBlankProject } from '#lib/video-editor/project/defaults.ts';
import { analyzeAudioForAgent } from './audio-analysis-jobs';
import { renderComposedStoryboard, renderSourceStoryboard } from './storyboard-render';

const COLORS = ['#ff0000', '#00ff00', '#0000ff'];

/** Thirty seconds at 1 fps with a keyframe every five; the colour changes every ten seconds. */
async function colourVideo(): Promise<Blob> {
	const target = new BufferTarget();
	const output = new Output({ target, format: new Mp4OutputFormat({ fastStart: 'in-memory' }) });
	const source = new VideoSampleSource({
		codec: 'avc',
		bitrate: 400_000,
		keyFrameInterval: 5
	});
	output.addVideoTrack(source, { frameRate: 1 });
	await output.start();
	const canvas = new OffscreenCanvas(320, 180);
	const context = canvas.getContext('2d')!;
	for (let second = 0; second < 30; second++) {
		context.fillStyle = COLORS[Math.floor(second / 10)]!;
		context.fillRect(0, 0, 320, 180);
		const sample = new VideoSample(canvas, { timestamp: second, duration: 1 });
		await source.add(sample);
		sample.close();
	}
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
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
		tags: [],
		createdAt: 0,
		updatedAt: 0
	};
}

/** The dominant channel at the centre of each cell. */
async function cellColours(sheet: Record<string, unknown>, cells: number): Promise<string[]> {
	const bytes = Uint8Array.from(atob(String(sheet.image_base64)), (char) => char.charCodeAt(0));
	const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
	const canvas = new OffscreenCanvas(image.width, image.height);
	const context = canvas.getContext('2d')!;
	context.drawImage(image, 0, 0);
	const columns = Number(sheet.columns);
	const rows = Math.ceil(cells / columns);
	return Array.from({ length: cells }, (_, index) => {
		const x = ((index % columns) + 0.5) * (image.width / columns);
		const y = (Math.floor(index / columns) + 0.5) * (image.height / rows);
		const [red = 0, green = 0, blue = 0] = context.getImageData(x, y, 1, 1).data;
		return red > green && red > blue ? 'red' : green > blue ? 'green' : 'blue';
	});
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
});
