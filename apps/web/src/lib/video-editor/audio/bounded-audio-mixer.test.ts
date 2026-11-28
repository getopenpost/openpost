import { afterEach, expect, it } from 'vitest';
import { createFloat32WavBlob } from '../local-ai/audio';
import { mediaPool } from '../media/pool.svelte';
import { planMixdown } from '../media/render-plan';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { mixAudioWindows } from './bounded-audio-mixer';

const RATE = 48_000;
const FPS = 30;

const urls: string[] = [];

afterEach(() => {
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
