import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFloat32WavBlob } from '../local-ai/audio';
import { mediaPool } from '../media/pool.svelte';
import { planMixdown } from '../media/render-plan';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import { mixAudioWindows } from './bounded-audio-mixer';
import { LoudnessMeter } from './loudness';
import { checkSequenceMix } from './mix-check';
import { enhanceVoicePatch, voiceStageSettings } from './voice-enhance';
import { renderVoiceRange, voiceRoomEntries } from './voice-preview';
import { forgetVoiceProfiles } from './voice-profile';

const RATE = 48_000;
const FPS = 30;
const SECONDS = 24;
const urls: string[] = [];

/** The same noise every time, between -1 and 1. */
function randomNumbers(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) | 0;
		return state / 2 ** 31;
	};
}

const db = (power: number) => 10 * Math.log10(power + 1e-20);

/**
 * A voice in a room: sentences of 3.1 s in every 4 s, four syllables a second, each other sentence
 * 6 dB quieter, over room noise. Every sentence is followed by a pause of 0.9 s.
 */
function talk(): Float32Array {
	const random = randomNumbers(7);
	let phase = 0;
	let room = 0;
	return Float32Array.from({ length: SECONDS * RATE }, (_, index) => {
		const time = index / RATE;
		room = 0.75 * room + 0.25 * random();
		phase += (2 * Math.PI * (125 + 25 * Math.sin(2 * Math.PI * 0.7 * time))) / RATE;
		const inSentence = time % 4 < 3.1;
		const syllable = Math.max(0, Math.sin(2 * Math.PI * 4 * (time % 4))) ** 0.5;
		let voice = 0;
		for (let harmonic = 1; harmonic <= 24; harmonic++)
			voice += Math.sin(phase * harmonic) / harmonic;
		const level = Math.floor(time / 4) % 2 === 0 ? 0.03 : 0.015;
		return (inSentence ? voice * syllable * level : 0) + room * 0.0022;
	});
}

function register(samples: Float32Array): void {
	const blob = createFloat32WavBlob([samples], RATE);
	const url = URL.createObjectURL(blob);
	urls.push(url);
	mediaPool.upsert(
		{
			id: 'talk',
			storageType: 'cloud',
			remoteUrl: url,
			fileName: 'voice talk.wav',
			fileSize: blob.size,
			mimeType: blob.type,
			duration: samples.length / RATE,
			width: 0,
			height: 0,
			fps: FPS,
			codec: 'pcm-f32',
			bitrate: 1_536_000,
			audioCodec: 'pcm-f32',
			tags: ['audio']
		},
		'ready'
	);
}

const track: TimelineTrack = {
	id: 'a',
	name: 'Voice',
	kind: 'audio',
	height: 60,
	order: 0,
	visible: true,
	locked: false,
	muted: false,
	solo: false
};

/** A clip that plays source seconds `start` to `end` at timeline second `at`. */
function clip(at: number, start: number, end: number, enhanced = true): TimelineItem {
	const item: TimelineItem = {
		id: `clip-${at}`,
		label: 'Voice',
		type: 'audio',
		trackId: 'a',
		mediaId: 'talk',
		sourceFps: FPS,
		from: Math.round(at * FPS),
		durationInFrames: Math.round((end - start) * FPS),
		sourceStart: Math.round(start * FPS),
		sourceEnd: Math.round(end * FPS)
	};
	return enhanced ? { ...item, ...enhanceVoicePatch(item, 0.6) } : item;
}

async function exported(items: TimelineItem[]): Promise<Float32Array> {
	const seconds = Math.max(...items.map((item) => item.from + item.durationInFrames)) / FPS;
	const output = new Float32Array(Math.round(seconds * RATE));
	let written = 0;
	for await (const { samples } of mixAudioWindows(planMixdown(items, [track], FPS), seconds)) {
		output.set(samples[0]!, written);
		written += samples[0]!.length;
	}
	expect(written).toBe(output.length);
	return output;
}

function measure(samples: Float32Array) {
	const meter = new LoudnessMeter(RATE, 2, { truePeak: true });
	meter.push([samples, samples]);
	return { lufs: meter.integratedLoudness(), truePeak: meter.truePeakDb() };
}

function power(samples: Float32Array, start: number, end: number): number {
	const part = samples.subarray(Math.round(start * RATE), Math.round(end * RATE));
	return part.reduce((sum, value) => sum + value * value, 0) / part.length;
}

function largestDifference(left: Float32Array, right: Float32Array): number {
	return left.reduce((most, value, index) => Math.max(most, Math.abs(value - right[index]!)), 0);
}

const recording = talk();
let whole: Promise<Float32Array> | undefined;
/** The whole recording enhanced. Rendered once, because several tests listen to it. */
function enhancedRecording(): Promise<Float32Array> {
	register(recording);
	return (whole ??= exported([clip(0, 0, SECONDS)]));
}

beforeEach(forgetVoiceProfiles);
afterEach(() => {
	mediaPool.clear();
	for (const url of urls.splice(0)) URL.revokeObjectURL(url);
});

// Each test renders real audio, which a busy machine does slowly.
describe('Enhance voice', { timeout: 20_000 }, () => {
	it('reaches -14 LUFS under -1 dBTP by itself and evens out the sentences', async () => {
		const output = await enhancedRecording();

		expect(measure(recording).lufs).toBeLessThan(-25);
		expect(Math.abs(measure(output).lufs + 14)).toBeLessThan(1);
		expect(measure(output).truePeak).toBeLessThanOrEqual(-0.9);
		const apart = (samples: Float32Array) =>
			Math.abs(db(power(samples, 8, 11)) - db(power(samples, 12, 15)));
		expect(apart(recording)).toBeGreaterThan(5);
		expect(apart(output)).toBeLessThan(4);
	});

	it('lowers the room under the voice and never gates it', async () => {
		const below = (samples: Float32Array) =>
			db(power(samples, 8, 15)) - db(power(samples, 11.4, 11.9));
		const raw = below(recording);
		const enhanced = below(await enhancedRecording());

		expect(enhanced - raw).toBeGreaterThan(5);
		expect(enhanced - raw).toBeLessThan(14);
	});

	it('plays the room of the recording through a gap between clips', async () => {
		register(recording);
		// The first clip ends and the second starts in a pause, with 3 seconds of nothing between.
		const output = await exported([clip(0, 0, 7.8), clip(10.8, 11.6, 20)]);
		const pause = db(power(output, 7.4, 7.75));
		for (let at = 7.8; at < 10.8; at += 0.05) {
			const level = db(power(output, at, at + 0.05));
			expect(Math.abs(level - pause), `level at ${at.toFixed(2)} s`).toBeLessThan(4);
		}
	});

	it('plans the same room sound for the preview of a gap', async () => {
		register(recording);
		const plan = planMixdown([clip(0, 0, 7.8), clip(10.8, 11.6, 20)], [track], FPS);
		const rooms = await voiceRoomEntries(plan, new AbortController().signal);
		expect(rooms.length).toBeGreaterThan(0);
		expect(rooms[0]!.whenSeconds).toBeCloseTo(7.8, 1);
		expect(Math.max(...rooms.map((room) => room.whenSeconds + room.durationSeconds))).toBeCloseTo(
			10.8,
			1
		);
		expect(rooms.every((room) => room.itemId.includes('/'))).toBe(true);
	});

	it('sounds the same whether a recording is one clip or cut into pieces', async () => {
		register(recording);
		const uncut = await exported([clip(0, 0, 12)]);
		const pieces = await exported([clip(0, 0, 3.4), clip(3.4, 3.4, 8.2), clip(8.2, 8.2, 12)]);
		// Peaks are near 0.9, so this is 50 dB under the voice. A chain that starts over is at 0.03.
		expect(largestDifference(uncut, pieces)).toBeLessThan(0.003);
	});

	it('makes no step where a cut joins two places in the middle of a sound', async () => {
		register(recording);
		const output = await exported([clip(0, 0, 4.33), clip(4.33, 12.4, 18)]);
		const cut = Math.round(4.33 * FPS) * (RATE / FPS);
		const step = (from: number, to: number) => {
			let most = 0;
			for (let index = from; index < to; index++)
				most = Math.max(most, Math.abs(output[index]! - output[index - 1]!));
			return most;
		};
		expect(step(cut - 200, cut + 200)).toBeLessThan(1.5 * step(cut + 2_000, cut + 60_000));
	});

	it('removes a mouth click between words and keeps the burst of a plosive', async () => {
		const random = randomNumbers(3);
		const withBursts = recording.slice();
		const burst = (at: number, seconds: number, level: number) => {
			const start = Math.round(at * RATE);
			for (let index = 0; index < seconds * RATE; index++)
				withBursts[start + index]! += random() * level * Math.exp((-3 * index) / (seconds * RATE));
		};
		burst(11.5, 0.001, 0.08); // alone in a pause
		burst(11.98, 0.004, 0.08); // a "t": the vowel follows 20 ms later
		const clean = await enhancedRecording();
		mediaPool.clear();
		forgetVoiceProfiles();
		register(withBursts);
		const output = await exported([clip(0, 0, SECONDS)]);

		const added = (at: number) => db(power(output, at, at + 0.002) / power(clean, at, at + 0.002));
		expect(Math.abs(added(11.5))).toBeLessThan(6);
		expect(added(11.98)).toBeGreaterThan(15);
	});

	it('prepares the same sound for preview as for export, from any clip range', async () => {
		register(recording);
		const range = { mediaId: 'talk', strength: 0.6 };
		const all = await renderVoiceRange({ ...range, start: 0, end: SECONDS });
		const part = await renderVoiceRange({ ...range, start: 8, end: 12 });
		expect(part!.channels[0]!).toHaveLength(4 * RATE);
		expect(
			largestDifference(part!.channels[0]!, all!.channels[0]!.subarray(8 * RATE, 12 * RATE))
		).toBeLessThan(1e-3);
	});

	it('leaves clips from before this version alone until they are turned on again', () => {
		const old: TimelineItem = {
			...clip(0, 0, 4, false),
			audioNoiseReductionEnabled: true,
			audioNoiseReductionAmount: 0.4,
			audioEnhanceVoice: { strength: 0.6 }
		};
		expect(voiceStageSettings(old)).toBeUndefined();
		expect(planMixdown([old], [track], FPS)[0]).toMatchObject({ voice: undefined });
		const upgraded = { ...old, ...enhanceVoicePatch(old, 0.6) };
		expect(voiceStageSettings(upgraded)).toEqual({ strength: 0.6 });
		expect(upgraded.audioNoiseReductionEnabled).toBeUndefined();
	});
});

describe('Check mix on a voice', { timeout: 20_000 }, () => {
	const project = (item: TimelineItem, masterVolumeDb = 0): Project => ({
		id: 'p',
		name: 'Talk',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: SECONDS,
		metadata: { width: 1920, height: 1080, fps: FPS },
		timeline: { tracks: [track], items: [item], masterVolumeDb }
	});

	it('names one command that reaches the target, and nothing once it was run', async () => {
		register(recording);
		const raw = clip(0, 0, SECONDS, false);
		const before = await checkSequenceMix(project(raw), { speechItemIds: [raw.id] });
		expect(before.room_noise_db_below_voice).toBeLessThan(33);
		expect(before.issue_details.map(({ kind }) => kind)).toContain('room_noise');
		expect(before.commands).toMatchObject([
			{ kind: 'audio.enhanceVoice', args: { itemIds: [raw.id], enabled: true } }
		]);
		expect(before.next_step).toContain('Send commands');

		const fixed = { ...raw, ...enhanceVoicePatch(raw, 0.6) };
		const after = await checkSequenceMix(project(fixed), { speechItemIds: [raw.id] });
		expect(after).toMatchObject({ within_target: true, commands: [] });
		expect(after.next_step).toContain('Nothing to do');
		expect(after.room_noise_db_below_voice! - before.room_noise_db_below_voice!).toBeGreaterThan(5);
	});

	it('names the way to the target when nobody knows yet that this is a voice', async () => {
		// One loud knock leaves the voice no room to be turned up.
		const knocked = recording.slice();
		for (let index = 0; index < 960; index++)
			knocked[17 * RATE + index]! += 0.7 * Math.sin((Math.PI * index) / 160);
		register(knocked);
		mediaPool.upsert({ ...mediaPool.get('talk')!, fileName: 'take.wav' }, 'ready');
		const item = { ...clip(0, 0, SECONDS, false), label: 'Take' };
		const unnamed = project(item);
		unnamed.timeline!.tracks = [{ ...track, name: 'A1' }];
		const check = await checkSequenceMix(unnamed);
		expect(check.within_target).toBe(false);
		expect(check.next_step).toContain('speech.transcribe');
	});

	it('hears no room noise in a muted microphone', async () => {
		const random = randomNumbers(5);
		register(Float32Array.from({ length: 12 * RATE }, () => random() * 1e-4));
		const item = clip(0, 0, 12, false);
		const check = await checkSequenceMix(project(item), { speechItemIds: [item.id] });
		expect(check).toMatchObject({ room_noise_db_below_voice: null, commands: [] });
	});

	it('takes back a master boost that clips the voice', async () => {
		register(recording);
		const item = clip(0, 0, SECONDS);
		const check = await checkSequenceMix(project(item, 3), { speechItemIds: [item.id] });
		expect(check.within_target).toBe(false);
		const [command] = check.commands;
		if (command?.kind !== 'audio.masterVolume') throw new Error(`Got ${command?.kind}`);
		const { volumeDb } = command.args;
		expect(
			await checkSequenceMix(project(item, volumeDb), { speechItemIds: [item.id] })
		).toMatchObject({ within_target: true });
	});
});
