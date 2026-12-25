import { describe, expect, it, beforeEach } from 'vitest';
import { BeatAnalyzer } from './analyzer';
import { detectMusicSections } from './sections';
import { planClipCutsOnBeats, snapExistingCutsToBeatsAtomic } from './cuts-to-beats';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import type { TimelineItem, TimelineTrack } from '#lib/video-editor/project/types.ts';

const SAMPLE_RATE = 16_000;

interface ClickTrackFixture {
	samples: Float32Array;
	expectedBeats: number[];
	duration: number;
}

/** Synthesize a crisp click track with accented downbeats every 4 beats. */
function clickTrack(
	segments: ReadonlyArray<{ bpm: number; durationSeconds: number }>,
	sampleRate = SAMPLE_RATE
): ClickTrackFixture {
	const duration = segments.reduce((sum, seg) => sum + seg.durationSeconds, 0);
	const samples = new Float32Array(Math.round(duration * sampleRate));
	const expectedBeats: number[] = [];
	let offset = 0;

	for (const seg of segments) {
		const interval = 60 / seg.bpm;
		let beatIndex = 0;
		for (let t = 0.2; t < seg.durationSeconds - 0.05; t += interval) {
			const absTime = offset + t;
			expectedBeats.push(absTime);
			const start = Math.round(absTime * sampleRate);
			const clickLen = Math.round(0.035 * sampleRate);
			const isDownbeat = beatIndex % 4 === 0;
			const freq = isDownbeat ? 120 : 900;
			const amp = isDownbeat ? 0.85 : 0.45;
			for (let i = 0; i < clickLen && start + i < samples.length; i++) {
				const env = Math.exp((-i / sampleRate) * 75);
				samples[start + i]! += amp * env * Math.sin((2 * Math.PI * freq * i) / sampleRate);
				if (isDownbeat) {
					// Add transient click harmonic so onset detector catches it cleanly.
					samples[start + i]! += 0.35 * env * Math.sin((2 * Math.PI * 1600 * i) / sampleRate);
				}
			}
			beatIndex++;
		}
		offset += seg.durationSeconds;
	}
	return { samples, expectedBeats, duration };
}

describe('BeatAnalyzer on synthetic click tracks and changing tempo', () => {
	for (const targetBpm of [90, 120, 128]) {
		it(`detects steady ${targetBpm} BPM click track accurately`, async () => {
			const { samples, expectedBeats, duration } = clickTrack([
				{ bpm: targetBpm, durationSeconds: 20 }
			]);
			const analyzer = new BeatAnalyzer();
			const result = await analyzer.analyzeChannelData(samples, SAMPLE_RATE, duration);

			expect(Math.abs(result.bpm - targetBpm)).toBeLessThanOrEqual(1.0);
			expect(result.beats.length).toBeGreaterThanOrEqual(expectedBeats.length - 3);
			expect(result.downbeats.length).toBeGreaterThanOrEqual(3);
			expect(result.tempoSegments).toHaveLength(1);
			// Verify beat times align closely with the known clicks.
			let matched = 0;
			for (const expected of expectedBeats) {
				if (result.beats.some((beat) => Math.abs(beat.time - expected) < 0.06)) matched++;
			}
			expect(matched / expectedBeats.length).toBeGreaterThan(0.85);
		});
	}

	it('detects a changing-tempo click track (90 BPM -> 128 BPM)', async () => {
		const { samples, expectedBeats, duration } = clickTrack([
			{ bpm: 90, durationSeconds: 16 },
			{ bpm: 128, durationSeconds: 16 }
		]);
		const analyzer = new BeatAnalyzer();
		const result = await analyzer.analyzeChannelData(samples, SAMPLE_RATE, duration);

		expect(result.tempoSegments).toBeDefined();
		expect(result.tempoSegments!.length).toBeGreaterThanOrEqual(2);
		expect(Math.abs(result.tempoSegments![0]!.bpm - 90)).toBeLessThanOrEqual(2);
		expect(Math.abs(result.tempoSegments!.at(-1)!.bpm - 128)).toBeLessThanOrEqual(2);

		let matched = 0;
		for (const expected of expectedBeats) {
			if (result.beats.some((beat) => Math.abs(beat.time - expected) < 0.07)) matched++;
		}
		expect(matched / expectedBeats.length).toBeGreaterThan(0.75);
	});
});

describe('detectMusicSections', () => {
	it('identifies quiet, build and loud sections from a shaped track', () => {
		const duration = 24;
		const samples = new Float32Array(duration * SAMPLE_RATE);
		for (let i = 0; i < samples.length; i++) {
			const t = i / SAMPLE_RATE;
			let amp: number;
			if (t < 6) {
				amp = 0.025; // quiet (-32 dB)
			} else if (t < 12) {
				// smooth exponential build from 0.025 to 0.45
				const p = (t - 6) / 6;
				amp = 0.025 * Math.pow(0.45 / 0.025, p);
			} else if (t < 18) {
				amp = 0.45; // loud
			} else {
				amp = 0.025; // quiet outro
			}
			samples[i] = amp * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE);
		}

		const sections = detectMusicSections(samples, SAMPLE_RATE, duration);
		const kinds = sections.map((s) => s.kind);
		expect(kinds).toContain('quiet');
		expect(kinds).toContain('build');
		expect(kinds).toContain('loud');
		expect(sections[0]!.startSeconds).toBe(0);
		expect(sections.at(-1)!.endSeconds).toBeCloseTo(duration, 1);
	});
});

describe('cuts.toBeats planning and snapping', () => {
	it('plans beat-aligned cut times for N clips over a requested duration', () => {
		// 120 BPM = beat every 0.5 s, strong beat every 2.0 s.
		const beats = Array.from({ length: 40 }, (_, i) => i * 0.5);
		const strongBeats = beats.filter((_, i) => i % 4 === 0);
		const plan = planClipCutsOnBeats({
			clipCount: 4,
			startSeconds: 0,
			durationSeconds: 8,
			fps: 30,
			beatTimesSeconds: beats,
			strongBeatTimesSeconds: strongBeats
		});

		expect(plan.clips).toHaveLength(4);
		expect(plan.cut_times_seconds).toEqual([2, 4, 6]);
		expect(plan.cut_frames).toEqual([60, 120, 180]);
		expect(plan.clips[1]!.starts_on_strong_beat).toBe(true);
		expect(plan.clips[0]!.start_frame).toBe(0);
		expect(plan.clips[3]!.end_frame).toBe(240);
	});

	describe('snapExistingCutsToBeatsAtomic', () => {
		beforeEach(() => {
			commandHistory.clearHistory();
			timelineStore.__resetForTesting();
		});

		it('snaps adjacent cuts to the nearest beat within limit in one undo step', () => {
			const track: TimelineTrack = {
				id: 'v1',
				name: 'V1',
				kind: 'video',
				height: 60,
				order: 0,
				visible: true,
				locked: false,
				muted: false,
				solo: false
			};
			const clipA: TimelineItem = {
				id: 'c1',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm1',
				label: 'Clip 1',
				from: 0,
				durationInFrames: 56, // cut at 56; nearest beat is 60 (+4 frames)
				sourceStart: 0,
				sourceEnd: 56,
				sourceDuration: 300,
				sourceFps: 30
			};
			const clipB: TimelineItem = {
				id: 'c2',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm2',
				label: 'Clip 2',
				from: 56,
				durationInFrames: 64, // cut at 120; already on beat 120
				sourceStart: 30,
				sourceEnd: 94,
				sourceDuration: 300,
				sourceFps: 30
			};
			const clipC: TimelineItem = {
				id: 'c3',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm3',
				label: 'Clip 3',
				from: 120,
				durationInFrames: 45, // ends at 165
				sourceStart: 30,
				sourceEnd: 75,
				sourceDuration: 300,
				sourceFps: 30
			};
			timelineStore._setTracks([track]);
			timelineStore._setItems([clipA, clipB, clipC]);

			const result = snapExistingCutsToBeatsAtomic({
				beatFrames: [0, 30, 60, 90, 120, 150, 180],
				strongBeatFrames: [0, 60, 120, 180],
				maxShiftFrames: 10
			});

			expect(result.changed).toBe(true);
			expect(result.moved_cuts).toHaveLength(1);
			expect(result.moved_cuts[0]).toMatchObject({
				outgoing_item_id: 'c1',
				incoming_item_id: 'c2',
				from_frame: 56,
				to_frame: 60,
				delta_frames: 4,
				on_strong_beat: true
			});
			expect(timelineStore.itemById.get('c1')!.durationInFrames).toBe(60);
			expect(timelineStore.itemById.get('c2')!.from).toBe(60);
			expect(timelineStore.itemById.get('c2')!.durationInFrames).toBe(60);

			// Single undo restores original cut frame.
			commandHistory.undo();
			expect(timelineStore.itemById.get('c1')!.durationInFrames).toBe(56);
			expect(timelineStore.itemById.get('c2')!.from).toBe(56);
		});
	});
});
