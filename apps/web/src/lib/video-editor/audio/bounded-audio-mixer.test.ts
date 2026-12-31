import { afterEach, expect, it } from 'vitest';
import { createFloat32WavBlob } from '../local-ai/audio';
import { mediaPool } from '../media/pool.svelte';
import { planMixdown } from '../media/render-plan';
import type { TimelineItem, TimelineTrack } from '../project/types';
import {
	applyResolvedRecordingLevels,
	clearClipLoudnessCache,
	collectUnmeasuredLoudnessEntries,
	measureMixEntriesLoudnessBatch,
	MIX_SAMPLE_RATE,
	mixAudioSampleRange,
	mixAudioWindows,
	prepareVoiceMix
} from './bounded-audio-mixer';
import { ENHANCE_VOICE_DEFAULT_STRENGTH, enhanceVoicePatch } from './voice-enhance';
import { forgetVoiceProfiles } from './voice-profile';

const RATE = 48_000;
const FPS = 30;

const urls: string[] = [];

afterEach(() => {
	clearClipLoudnessCache();
	forgetVoiceProfiles();
	mediaPool.clear();
	for (const url of urls.splice(0)) URL.revokeObjectURL(url);
});

/** A 1 s ramp, standing in for a recording whose audio stops before its video. */
function registerShortAudioSource(): Float32Array {
	const samples = Float32Array.from({ length: RATE }, (_, index) => (index + 1) / (RATE * 2));
	const blob = createFloat32WavBlob([samples], RATE);
	const url = URL.createObjectURL(blob);
	urls.push(url);
	mediaPool.upsert(
		{
			id: 'talk',
			storageType: 'cloud',
			remoteUrl: url,
			fileName: 'talk.wav',
			fileSize: blob.size,
			mimeType: blob.type,
			// The container reports the longer video duration.
			duration: 1.1,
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
	return samples;
}

const track: TimelineTrack = {
	id: 'a',
	name: 'Audio',
	kind: 'audio',
	height: 60,
	order: 0,
	visible: true,
	locked: false,
	muted: false,
	solo: false
};

function clip(extra: Partial<TimelineItem>): TimelineItem {
	return {
		id: 'clip',
		label: 'Talk',
		type: 'audio',
		trackId: 'a',
		mediaId: 'talk',
		sourceFps: FPS,
		from: 0,
		durationInFrames: 33,
		...extra
	};
}

async function mix(items: TimelineItem[], durationSeconds: number): Promise<Float32Array> {
	const entries = planMixdown(items, [track], FPS);
	const windows: Float32Array[] = [];
	for await (const window of mixAudioWindows(entries, durationSeconds)) {
		windows.push(window.samples[0]!);
	}
	const output = new Float32Array(windows.reduce((total, window) => total + window.length, 0));
	let offset = 0;
	for (const window of windows) {
		output.set(window, offset);
		offset += window.length;
	}
	return output;
}

function expectSourceAt(
	output: Float32Array,
	source: Float32Array,
	sourceIndexAt: (outputIndex: number) => number
): void {
	let maxError = 0;
	for (let index = 0; index < output.length; index++) {
		const sourceIndex = sourceIndexAt(index);
		const expected = sourceIndex >= 0 && sourceIndex < source.length ? source[sourceIndex]! : 0;
		maxError = Math.max(maxError, Math.abs(output[index]! - expected));
	}
	expect(maxError).toBeLessThan(0.00004);
}

it('pads silence when the tail clip of a cut outlasts its source audio', async () => {
	const source = registerShortAudioSource();
	// Split a 33-frame recording at frames 10 and 15 and ripple-delete the middle piece.
	// The kept tail plans 0.6 s from source 0.5 s, but the audio ends at 1.0 s.
	const head = clip({
		id: 'head',
		durationInFrames: 10,
		sourceStart: 0,
		sourceEnd: 10
	});
	const tail = clip({
		id: 'tail',
		from: 10,
		durationInFrames: 18,
		sourceStart: 15,
		sourceEnd: 33
	});

	const output = await mix([head, tail], 28 / FPS);

	expect(output.length).toBe(44_800);
	const tailStart = 16_000;
	const removed = 8_000;
	expectSourceAt(output, source, (index) => (index < tailStart ? index : index + removed));
	expect(output.subarray(output.length - 4_800).every((sample) => sample === 0)).toBe(true);
});

it('keeps a reversed clip aligned when its source audio ends early', async () => {
	const source = registerShortAudioSource();

	const output = await mix([clip({ isReversed: true, sourceStart: 0, sourceEnd: 33 })], 33 / FPS);

	expect(output.length).toBe(52_800);
	// Reversed playback starts at the 1.1 s source end: 0.1 s of silence, then the ramp backwards.
	expectSourceAt(output, source, (index) => 52_800 - 1 - index);
});

function registerVoiceSource(id: string, seconds: number): void {
	const total = Math.round(seconds * RATE);
	const left = new Float32Array(total);
	const right = new Float32Array(total);
	let state = 1234567;
	for (let i = 0; i < total; i++) {
		const t = i / RATE;
		state = (state * 1_103_515_245 + 12_345) & 0x7fffffff;
		const noise = (state / 0x3fffffff - 1) * 0.008;
		const env = Math.max(0, Math.sin(2 * Math.PI * 2.5 * t)) ** 2;
		const voice =
			env *
			(0.18 * Math.sin(2 * Math.PI * 185 * t) +
				0.12 * Math.sin(2 * Math.PI * 520 * t) +
				0.08 * Math.sin(2 * Math.PI * 1450 * t));
		left[i] = voice + noise;
		right[i] = voice * 0.92 + noise * 0.9;
	}
	const blob = createFloat32WavBlob([left, right], RATE);
	const url = URL.createObjectURL(blob);
	urls.push(url);
	mediaPool.upsert(
		{
			id,
			storageType: 'cloud',
			remoteUrl: url,
			fileName: `${id}.wav`,
			fileSize: blob.size,
			mimeType: blob.type,
			duration: seconds,
			width: 0,
			height: 0,
			fps: FPS,
			codec: 'pcm-f32',
			bitrate: 3_072_000,
			audioCodec: 'pcm-f32',
			tags: []
		},
		'ready'
	);
}

it('mixAudioSampleRange matches mixAudioWindows bit-identically across enhanced-voice cuts and mid-clip borders', async () => {
	registerVoiceSource('voice', 12);
	const enhanced = (extra: Partial<TimelineItem>): TimelineItem => {
		const base = clip({ mediaId: 'voice', ...extra });
		return { ...base, ...enhanceVoicePatch(base, ENHANCE_VOICE_DEFAULT_STRENGTH) };
	};
	// Five cuts from the same recording with small gaps in source time (tests pooled decoder reuse).
	const items: TimelineItem[] = [
		enhanced({ id: 'c1', from: 0, durationInFrames: 50, sourceStart: 0, sourceEnd: 50 }),
		enhanced({ id: 'c2', from: 50, durationInFrames: 55, sourceStart: 62, sourceEnd: 117 }),
		enhanced({ id: 'c3', from: 105, durationInFrames: 60, sourceStart: 130, sourceEnd: 190 }),
		enhanced({ id: 'c4', from: 165, durationInFrames: 50, sourceStart: 210, sourceEnd: 260 }),
		enhanced({ id: 'c5', from: 215, durationInFrames: 55, sourceStart: 280, sourceEnd: 335 })
	];
	const durationSeconds = 270 / FPS; // 9 s
	const totalSamples = Math.ceil(durationSeconds * MIX_SAMPLE_RATE);
	const entries = planMixdown(items, [track], FPS);

	// Full single-pass reference.
	const refL = new Float32Array(totalSamples);
	const refR = new Float32Array(totalSamples);
	let refOff = 0;
	for await (const win of mixAudioWindows(entries, durationSeconds)) {
		refL.set(win.samples[0]!, refOff);
		refR.set(win.samples[1]!, refOff);
		refOff += win.samples[0]!.length;
	}
	expect(refOff).toBe(totalSamples);

	// Resolve voice profiles, cut crossfades/room fill, and recording levels in batch,
	// then render in 3 stretches whose borders cut inside clips.
	clearClipLoudnessCache();
	const { entries: joined } = await prepareVoiceMix(entries);
	const unmeasured = collectUnmeasuredLoudnessEntries(joined);
	// Enhanced voice v2 deduplicates all 5 clips of the same recording into 1 recording measurement.
	expect(unmeasured).toHaveLength(1);
	const measured = await measureMixEntriesLoudnessBatch(unmeasured);
	const resolved = applyResolvedRecordingLevels(
		joined,
		new Map(measured.map((m) => [m.key, m.lufs]))
	);
	expect(resolved.every((e) => Number.isFinite(e.loudness?.recordingLufs))).toBe(true);

	const borders = [0, 3 * MIX_SAMPLE_RATE, 6 * MIX_SAMPLE_RATE, totalSamples];
	const stitchedL = new Float32Array(totalSamples);
	const stitchedR = new Float32Array(totalSamples);
	for (let b = 0; b < borders.length - 1; b++) {
		let off = borders[b]!;
		for await (const win of mixAudioSampleRange(
			resolved,
			borders[b]!,
			borders[b + 1]!,
			undefined,
			undefined,
			{
				totalSamples,
				cutsAlreadyJoined: true
			}
		)) {
			stitchedL.set(win.samples[0]!, off);
			stitchedR.set(win.samples[1]!, off);
			off += win.samples[0]!.length;
		}
		expect(off).toBe(borders[b + 1]);
	}

	let maxDiff = 0;
	for (let i = 0; i < totalSamples; i++) {
		maxDiff = Math.max(
			maxDiff,
			Math.abs(refL[i]! - stitchedL[i]!),
			Math.abs(refR[i]! - stitchedR[i]!)
		);
	}
	// < -90 dBFS = 3.16e-5; with exact entry preroll this should be bit-exact (< 1e-6).
	expect(maxDiff).toBeLessThan(1e-6);
});
