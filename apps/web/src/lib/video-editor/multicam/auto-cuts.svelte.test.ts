import { afterAll, beforeAll, expect, it } from 'vitest';
import {
	AudioSample,
	AudioSampleSource,
	BufferTarget,
	Mp4OutputFormat,
	Output,
	VideoSample,
	VideoSampleSource
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { multicamCommands } from '../commands/multicam-commands';
import { editorCommands } from '../commands/registry';
import { mediaPool } from '../media/pool.svelte';
import { createDefaultTracks } from '../project/defaults';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';

const RATE = 48_000;
const SECONDS = 24;

/** A small encoded recording whose sound at each second comes from `sound`. */
async function record(id: string, sound: (second: number) => number): Promise<MediaMetadata> {
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const video = new VideoSampleSource({ codec: 'avc', bitrate: 100_000 });
	const audio = new AudioSampleSource({ codec: 'opus', bitrate: 128_000 });
	output.addVideoTrack(video, { frameRate: 5 });
	output.addAudioTrack(audio);
	await output.start();
	const canvas = new OffscreenCanvas(64, 64);
	canvas.getContext('2d')!.fillRect(0, 0, 64, 64);
	for (let frame = 0; frame < SECONDS * 5; frame++) {
		const sample = new VideoSample(canvas, { timestamp: frame / 5, duration: 1 / 5 });
		await video.add(sample);
		sample.close();
	}
	const data = Float32Array.from({ length: RATE * SECONDS }, (_, index) => sound(index / RATE));
	const sample = new AudioSample({
		data,
		format: 'f32',
		numberOfChannels: 1,
		sampleRate: RATE,
		timestamp: 0
	});
	await audio.add(sample);
	sample.close();
	video.close();
	audio.close();
	await output.finalize();
	const blob = new Blob([target.buffer!], { type: 'video/mp4' });
	return {
		id,
		storageType: 'cloud',
		remoteUrl: URL.createObjectURL(blob),
		fileName: `${id}.mp4`,
		fileSize: blob.size,
		mimeType: 'video/mp4',
		duration: SECONDS,
		width: 64,
		height: 64,
		fps: 5,
		codec: 'avc',
		bitrate: 100_000,
		hasAudio: true,
		audioCodec: 'opus',
		tags: ['video']
	};
}

/** Syllables of a voice, four a second. */
const voice = (second: number, pitch: number) =>
	Math.sin(2 * Math.PI * pitch * second) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * second));
/** Ann talks for 8 s, Ben for 8 s, then Ann again. */
const annTalks = (second: number) => second < 8 || second >= 16;
const room = (second: number, near: 'ann' | 'ben') => {
	const ann = annTalks(second) ? voice(second, 220) : 0;
	const ben = annTalks(second) ? 0 : voice(second, 130);
	return near === 'ann' ? 0.5 * ann + 0.06 * ben : 0.1 * ben + 0.012 * ann;
};
const beat = (second: number) => {
	const since = second % 0.5;
	return since < 0.03 ? 0.8 * Math.sin(2 * Math.PI * 1000 * since) * (1 - since / 0.03) : 0;
};

let unregister = () => {};
beforeAll(async () => {
	mediaPool.loadAll(
		await Promise.all([
			record('ann', (second) => room(second, 'ann')),
			record('ben', (second) => room(second, 'ben')),
			record('far', (second) => 0.1 * voice(second, 220)),
			record('near', (second) => 0.3 * voice(second, 220)),
			record('song', beat),
			record('quiet', () => 0)
		])
	);
	unregister = editorCommands.register(multicamCommands);
});
afterAll(() => {
	unregister();
	mediaPool.clear();
	timelineStore.__resetForTesting();
	sequenceStore.reset();
});

async function group(ids: string[]): Promise<string> {
	timelineStore.__resetForTesting();
	sequenceStore.load(
		{ tracks: createDefaultTracks(), items: [] },
		{ width: 640, height: 360, fps: 30 }
	);
	const reply = await editorCommands.invoke('multicam.create', {
		mediaIds: ids,
		sound: ids[0],
		offsets: ids.map((id) => ({ media_id: id, offset_seconds: 0 }))
	});
	expect(reply).toMatchObject({ ok: true });
	return timelineStore.items.find((item) => item.type === 'video')!.id;
}
const shots = () =>
	timelineStore.items
		.filter((item) => item.type === 'video')
		.toSorted((left, right) => left.from - right.from)
		.map((item) => ({ media: item.mediaId, at: item.from / 30 }));

it('follows the speaker in encoded recordings with unequal gain', { timeout: 30_000 }, async () => {
	const itemId = await group(['ann', 'ben']);
	const reply = await editorCommands.invoke('multicam.autoSwitch', { itemId, mode: 'speaker' });
	expect(reply).toMatchObject({ ok: true });
	const cuts = shots();
	expect(cuts.map(({ media }) => media)).toEqual(['ann', 'ben', 'ann']);
	expect(Math.abs(cuts[1]!.at - 8)).toBeLessThan(0.4);
	expect(Math.abs(cuts[2]!.at - 16)).toBeLessThan(0.4);
});

it('changes nothing when both cameras heard the same sound', { timeout: 30_000 }, async () => {
	const itemId = await group(['far', 'near']);
	const before = shots();
	const reply = await editorCommands.invoke('multicam.autoSwitch', { itemId, mode: 'speaker' });
	expect(reply).toMatchObject({ ok: false, code: 'sound-too-similar' });
	expect(shots()).toEqual(before);
});

it('cuts on the beats of the chosen sound', { timeout: 30_000 }, async () => {
	const itemId = await group(['song', 'quiet']);
	const reply = await editorCommands.invoke('multicam.autoSwitch', {
		itemId,
		mode: 'beats',
		minSeconds: 2
	});
	expect(reply).toMatchObject({ ok: true });
	const cuts = shots().slice(1);
	expect(cuts.length).toBeGreaterThan(5);
	for (const [index, { at }] of cuts.entries()) {
		// A click falls on every half second.
		expect(Math.abs(at - Math.round(at * 2) / 2)).toBeLessThan(0.07);
		expect(at - (cuts[index - 1]?.at ?? 0)).toBeGreaterThanOrEqual(1.9);
	}
});
