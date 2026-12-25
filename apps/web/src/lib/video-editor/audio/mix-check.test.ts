import { describe, expect, it, beforeEach } from 'vitest';
import { analyzeMixBuffer, findSuddenLoudnessJumps } from './mix-check';
import { AudioEventDetector } from './source-analysis/audio-events';
import { masterVolumeCommand, trackVolumeCommand } from '../commands/mix-check-commands';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import type { TimelineTrack } from '../project/types';

const RATE = 48_000;

function sineBuffer(
	seconds: number,
	frequencyHz: number,
	amplitude: number,
	rate = RATE
): Float32Array {
	const out = new Float32Array(Math.round(seconds * rate));
	for (let i = 0; i < out.length; i++) {
		out[i] = amplitude * Math.sin((2 * Math.PI * frequencyHz * i) / rate);
	}
	return out;
}

describe('analyzeMixBuffer (mix check metrics)', () => {
	it('measures known loudness, clipping, silent channel and sudden jumps', () => {
		// Stereo 997 Hz sine at amplitude 0.25 -> ~-12.0 LUFS stereo (BS.1770).
		const left = sineBuffer(4, 997, 0.25);
		const right = sineBuffer(4, 997, 0.25);
		const clean = analyzeMixBuffer([left, right], RATE);

		expect(clean.integratedLufs).not.toBeNull();
		expect(clean.integratedLufs!).toBeGreaterThan(-14);
		expect(clean.integratedLufs!).toBeLessThan(-10);
		expect(clean.truePeakDb!).toBeCloseTo(20 * Math.log10(0.25), 0);
		expect(clean.clippingCount).toBe(0);
		expect(clean.silentChannels).toEqual([]);
		expect(clean.suddenJumps).toEqual([]);

		// Silent right channel.
		const silentRight = new Float32Array(left.length);
		const oneChannel = analyzeMixBuffer([left, silentRight], RATE);
		expect(oneChannel.silentChannels).toEqual(['right']);

		// Clipping buffer (> 1.0 peak).
		const clipped = sineBuffer(2, 997, 1.3);
		const clipReport = analyzeMixBuffer([clipped, clipped], RATE);
		expect(clipReport.clippingCount).toBeGreaterThan(100);
		expect(clipReport.clippingEvents.length).toBeGreaterThan(0);

		// Sudden jump (+15 dB step at second 2).
		const quiet = sineBuffer(2, 997, 0.04);
		const loud = sineBuffer(2, 997, 0.45);
		const jumped = new Float32Array(quiet.length + loud.length);
		jumped.set(quiet, 0);
		jumped.set(loud, quiet.length);
		const jumpReport = analyzeMixBuffer([jumped, jumped], RATE);
		expect(jumpReport.suddenJumps.length).toBeGreaterThanOrEqual(1);
		expect(jumpReport.suddenJumps[0]!.delta_lu).toBeGreaterThan(10);
	});

	it('ignores silence transitions when finding sudden jumps', () => {
		const jumps = findSuddenLoudnessJumps([-80, -80, -14, -14, -80], 0);
		expect(jumps).toEqual([]);
	});
});

describe('AudioEventDetector (music, applause, laughter)', () => {
	const rate = 16_000;

	function seededNoise(seed: number): () => number {
		let state = seed;
		return () => {
			state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
			return state / 1_073_741_824 - 1;
		};
	}

	it('detects sustained broadband applause', () => {
		const rand = seededNoise(42);
		const samples = new Float32Array(rate * 6);
		// 1s..4s: high-passed broadband white noise simulating crowd applause.
		let prev = 0;
		for (let i = rate; i < rate * 4; i++) {
			const n = rand();
			const hp = n - 0.85 * prev;
			prev = n;
			samples[i] = hp * 0.25;
		}
		const detector = new AudioEventDetector(rate);
		detector.push(samples);
		const events = detector.finish(0, 6);
		expect(events.applause.length).toBeGreaterThanOrEqual(1);
		expect(events.applause[0]!.start).toBeGreaterThanOrEqual(0.6);
		expect(events.applause[0]!.end).toBeLessThanOrEqual(4.5);
	});

	it('detects rhythmic vocal-band laughter bursts', () => {
		const samples = new Float32Array(rate * 6);
		// 1s..4s: 5 Hz pulsed vocal formants (450 Hz + 900 Hz + 1400 Hz).
		for (let i = rate; i < rate * 4; i++) {
			const t = (i - rate) / rate;
			const pulse = Math.max(0, Math.sin(2 * Math.PI * 5 * t));
			const env = pulse * pulse;
			const vocal =
				0.5 * Math.sin(2 * Math.PI * 450 * t) +
				0.3 * Math.sin(2 * Math.PI * 900 * t) +
				0.2 * Math.sin(2 * Math.PI * 1400 * t);
			samples[i] = 0.4 * env * vocal;
		}
		const detector = new AudioEventDetector(rate);
		detector.push(samples);
		const events = detector.finish(0, 6);
		expect(events.laughter.length).toBeGreaterThanOrEqual(1);
	});

	it('detects sustained tonal music with bass and harmonics', () => {
		const samples = new Float32Array(rate * 6);
		for (let i = rate; i < rate * 5; i++) {
			const t = i / rate;
			samples[i] =
				0.28 * Math.sin(2 * Math.PI * 110 * t) +
				0.18 * Math.sin(2 * Math.PI * 220 * t) +
				0.15 * Math.sin(2 * Math.PI * 440 * t) +
				0.12 * Math.sin(2 * Math.PI * 660 * t) +
				0.08 * Math.sin(2 * Math.PI * 1760 * t);
		}
		const detector = new AudioEventDetector(rate);
		detector.push(samples);
		const events = detector.finish(0, 6, 0.6);
		expect(events.music.length).toBeGreaterThanOrEqual(1);
	});
});

describe('mixer volume commands', () => {
	beforeEach(() => {
		commandHistory.clearHistory();
		timelineStore.__resetForTesting();
	});

	it('sets master volume and track volume with undo support and respects locked tracks', () => {
		const tracks: TimelineTrack[] = [
			{
				id: 'a1',
				name: 'Music',
				kind: 'audio',
				height: 60,
				order: 0,
				visible: true,
				locked: false,
				muted: false,
				solo: false,
				volume: 1
			},
			{
				id: 'a2',
				name: 'Locked',
				kind: 'audio',
				height: 60,
				order: 1,
				visible: true,
				locked: true,
				muted: false,
				solo: false,
				volume: 1
			}
		];
		timelineStore._setTracks(tracks);

		const mRes = masterVolumeCommand.run({ source: 'agent' }, { volumeDb: -6 });
		expect(mRes).toMatchObject({ ok: true, volumeDb: -6, changed: true });
		expect(timelineStore.masterVolumeDb).toBe(-6);

		const tRes = trackVolumeCommand.run({ source: 'agent' }, { trackId: 'a1', volumeDb: -12 });
		expect(tRes).toMatchObject({ ok: true, trackId: 'a1', volumeDb: -12, changed: true });
		expect(timelineStore.tracks.find((t) => t.id === 'a1')!.volume).toBeCloseTo(0.251, 2);

		const lockedRes = trackVolumeCommand.run({ source: 'agent' }, { trackId: 'a2', volumeDb: -6 });
		expect(lockedRes).toMatchObject({ ok: false, code: 'locked' });

		commandHistory.undo();
		expect(timelineStore.tracks.find((t) => t.id === 'a1')!.volume).toBe(1);
		commandHistory.undo();
		expect(timelineStore.masterVolumeDb).toBe(0);
	});
});
