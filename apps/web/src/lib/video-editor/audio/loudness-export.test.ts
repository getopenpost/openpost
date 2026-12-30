import { afterEach, expect, it } from 'vitest';
import { createFloat32WavBlob } from '../local-ai/audio';
import { mediaPool } from '../media/pool.svelte';
import { planMixdown } from '../media/render-plan';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { mixAudioWindows } from './bounded-audio-mixer';
import { LoudnessMeter } from './loudness';
import { itemLoudnessKey } from './loudness-key';

const RATE = 48_000;
const FPS = 30;
const SECONDS = 4;
const urls: string[] = [];

afterEach(() => {
	mediaPool.clear();
	for (const url of urls.splice(0)) URL.revokeObjectURL(url);
});

/** A quiet voice-level 1 kHz tone at -30 dBFS peak: -30 LUFS once it plays on both channels. */
function registerQuietTone(): void {
	registerVoice([-30, -30, -30, -30]);
}

/** A 1 kHz tone with one peak level in dBFS per second. */
function registerVoice(peaks: readonly number[]): void {
	const samples = Float32Array.from(
		{ length: RATE * SECONDS },
		(_, index) =>
			Math.pow(10, peaks[Math.floor(index / RATE)]! / 20) *
			Math.sin((2 * Math.PI * 1000 * index) / RATE)
	);
	const blob = createFloat32WavBlob([samples], RATE);
	const url = URL.createObjectURL(blob);
	urls.push(url);
	mediaPool.upsert(
		{
			id: 'voice',
			storageType: 'cloud',
			remoteUrl: url,
			fileName: 'voice.wav',
			fileSize: blob.size,
			mimeType: blob.type,
			duration: SECONDS,
			width: 0,
			height: 0,
			fps: FPS,
			codec: 'pcm-f32',
			bitrate: 1_536_000,
			audioCodec: 'pcm-f32',
			tags: []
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

function clip(audioLoudness: TimelineItem['audioLoudness']): TimelineItem {
	return {
		id: 'voice-clip',
		label: 'Voice',
		type: 'audio',
		trackId: 'a',
		mediaId: 'voice',
		sourceFps: FPS,
		from: 0,
		durationInFrames: SECONDS * FPS,
		audioLoudness
	};
}

async function exportedLoudness(item: TimelineItem) {
	const meter = new LoudnessMeter(RATE, 2);
	let frames = 0;
	for await (const window of mixAudioWindows(planMixdown([item], [track], FPS), SECONDS)) {
		meter.push(window.samples);
		frames += window.samples[0]!.length;
	}
	return { lufs: meter.integratedLoudness(), truePeak: meter.truePeakDb(), frames };
}

it('normalizes a clip to -14 LUFS with a -1 dBTP ceiling when nothing was measured yet', async () => {
	registerQuietTone();
	const before = await exportedLoudness(clip(undefined));
	expect(before.lufs).toBeCloseTo(-30, 0);

	const after = await exportedLoudness(clip({ targetLufs: -14, ceilingDb: -1 }));

	expect(after.lufs).toBeCloseTo(-14, 0);
	expect(after.truePeak).toBeLessThanOrEqual(-0.9);
	expect(after.frames).toBe(before.frames);
});

it('uses a stored measurement only while it belongs to the same chain', async () => {
	registerQuietTone();
	const base = clip({ targetLufs: -14, ceilingDb: -1 });
	const key = itemLoudnessKey(base);

	// A stale key is ignored: export measures again and still reaches the target.
	const stale = await exportedLoudness(
		clip({ targetLufs: -14, ceilingDb: -1, measuredLufs: -60, measuredKey: 'other-chain' })
	);
	expect(stale.lufs).toBeCloseTo(-14, 0);

	// A matching key is trusted (preview and export share it): a wrong -24 reading means +10 dB.
	const trusted = await exportedLoudness(
		clip({ targetLufs: -14, ceilingDb: -1, measuredLufs: -24, measuredKey: key })
	);
	expect(trusted.lufs).toBeCloseTo(-20, 0);
});

it('gives every piece of a cut recording the same gain, so the voice keeps its own dynamics', async () => {
	registerVoice([-30, -30, -42, -42]);
	const piece = (id: string, startSeconds: number, seconds: number): TimelineItem => ({
		...clip({ targetLufs: -14, ceilingDb: -1 }),
		id,
		from: startSeconds * FPS,
		durationInFrames: seconds * FPS,
		sourceStart: startSeconds * FPS,
		sourceEnd: (startSeconds + seconds) * FPS
	});
	const levels: number[] = [];
	const entries = planMixdown([piece('loud', 0, 2), piece('quiet', 2, 2)], [track], FPS);
	for await (const window of mixAudioWindows(entries, SECONDS)) {
		const samples = window.samples[0]!;
		for (let at = 0; at + RATE <= samples.length; at += RATE) {
			const second = samples.subarray(at + RATE / 4, at + (RATE * 3) / 4);
			levels.push(20 * Math.log10(Math.max(...second)));
		}
	}
	expect(levels).toHaveLength(4);
	// Together they are at -14: halves 12 dB apart average 10 log10((1 + 10^-1.2) / 2) = -2.74 dB.
	expect(levels[0]).toBeCloseTo(-14 + 2.74, 0);
	expect(levels[3]).toBeCloseTo(-14 + 2.74 - 12, 0);
});
