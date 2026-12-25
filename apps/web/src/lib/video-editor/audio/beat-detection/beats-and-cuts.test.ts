import { describe, expect, it, beforeEach } from 'vitest';
import { BeatAnalyzer } from './analyzer';
import { detectMusicSections } from './sections';
import { planClipCutsOnBeats, snapExistingCutsToBeatsAtomic } from './cuts-to-beats';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions-store.svelte.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import type {
	TimelineItem,
	TimelineTrack,
	TimelineTransition
} from '#lib/video-editor/project/types.ts';

const SAMPLE_RATE = 16_000;

interface ClickTrackFixture {
	samples: Float32Array;
	expectedBeats: number[];
	duration: number;
}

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
				amp = 0.025;
			} else if (t < 12) {
				const p = (t - 6) / 6;
				amp = 0.025 * Math.pow(0.45 / 0.025, p);
			} else if (t < 18) {
				amp = 0.45;
			} else {
				amp = 0.025;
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

	describe('snapExistingCutsToBeatsAtomic via planRollingTrimGesture', () => {
		const videoTrack: TimelineTrack = {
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
		const audioTrack: TimelineTrack = {
			id: 'a1',
			name: 'A1',
			kind: 'audio',
			height: 60,
			order: 1,
			visible: true,
			locked: false,
			muted: false,
			solo: false
		};

		beforeEach(() => {
			commandHistory.clearHistory();
			timelineStore.__resetForTesting();
			transitionsStore.clear();
		});

		it('snaps adjacent cuts to the nearest beat in one undo step without scaling keyframes', () => {
			const clipA: TimelineItem = {
				id: 'c1',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm1',
				label: 'Clip 1',
				from: 0,
				durationInFrames: 56,
				sourceStart: 0,
				sourceEnd: 56,
				sourceDuration: 300,
				sourceFps: 30,
				keyframes: {
					opacity: {
						frames: [10, 40],
						values: [0.5, 1]
					}
				}
			};
			const clipB: TimelineItem = {
				id: 'c2',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm2',
				label: 'Clip 2',
				from: 56,
				durationInFrames: 64,
				sourceStart: 30,
				sourceEnd: 94,
				sourceDuration: 300,
				sourceFps: 30
			};
			timelineStore._setTracks([videoTrack]);
			timelineStore._setItems([clipA, clipB]);

			const result = snapExistingCutsToBeatsAtomic({
				beatFrames: [0, 30, 60, 90, 120],
				strongBeatFrames: [0, 60, 120],
				maxShiftFrames: 10
			});

			expect(result.changed).toBe(true);
			expect(result.moved_cuts).toHaveLength(1);
			const updatedA = timelineStore.itemById.get('c1')!;
			expect(updatedA.durationInFrames).toBe(60);
			// Keyframes on an end-trimmed clip must NOT be scaled!
			expect(updatedA.keyframes!.opacity!.frames).toEqual([10, 40]);

			commandHistory.undo();
			expect(timelineStore.itemById.get('c1')!.durationInFrames).toBe(56);
		});

		it('handles reversed clips properly when rolling their end handle', () => {
			// Reversed clip playing frames 100..40 backwards; extending its timeline end by +4
			// must move sourceStart down from 40 to 36 (NOT push sourceEnd past 100).
			const reversedLeft: TimelineItem = {
				id: 'rev-1',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm1',
				label: 'Reversed',
				from: 0,
				durationInFrames: 56,
				sourceStart: 40,
				sourceEnd: 96,
				sourceDuration: 100,
				sourceFps: 30,
				isReversed: true
			};
			const right: TimelineItem = {
				id: 'norm-2',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm2',
				label: 'Right',
				from: 56,
				durationInFrames: 64,
				sourceStart: 30,
				sourceEnd: 94,
				sourceDuration: 300,
				sourceFps: 30
			};
			timelineStore._setTracks([videoTrack]);
			timelineStore._setItems([reversedLeft, right]);

			const res = snapExistingCutsToBeatsAtomic({
				beatFrames: [0, 30, 60, 90, 120],
				maxShiftFrames: 10
			});
			expect(res.changed).toBe(true);
			const updated = timelineStore.itemById.get('rev-1')!;
			expect(updated.durationInFrames).toBe(60);
			expect(updated.sourceStart).toBeLessThan(40);
			expect(updated.sourceEnd).toBe(96);
		});

		it('handles speed-ramped clips, linked audio companions and transitions on the cut', () => {
			const rampedLeft: TimelineItem = {
				id: 'v-left',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm1',
				label: 'Ramped',
				linkedGroupId: 'grp-1',
				from: 0,
				durationInFrames: 56,
				sourceStart: 0,
				sourceEnd: 84,
				sourceDuration: 300,
				sourceFps: 30,
				speedRamp: [
					{ id: 'p1', sourceFrame: 0, speed: 1, easing: 'linear' },
					{ id: 'p2', sourceFrame: 84, speed: 2, easing: 'linear' }
				]
			};
			const audioLeft: TimelineItem = {
				id: 'a-left',
				type: 'audio',
				trackId: 'a1',
				mediaId: 'm1',
				label: 'Ramped Audio',
				linkedGroupId: 'grp-1',
				from: 0,
				durationInFrames: 56,
				sourceStart: 0,
				sourceEnd: 84,
				sourceDuration: 300,
				sourceFps: 30,
				speedRamp: [
					{ id: 'ap1', sourceFrame: 0, speed: 1, easing: 'linear' },
					{ id: 'ap2', sourceFrame: 84, speed: 2, easing: 'linear' }
				]
			};
			const rightVideo: TimelineItem = {
				id: 'v-right',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm2',
				label: 'Next Video',
				linkedGroupId: 'grp-2',
				from: 56,
				durationInFrames: 64,
				sourceStart: 30,
				sourceEnd: 94,
				sourceDuration: 300,
				sourceFps: 30
			};
			const rightAudio: TimelineItem = {
				id: 'a-right',
				type: 'audio',
				trackId: 'a1',
				mediaId: 'm2',
				label: 'Next Audio',
				linkedGroupId: 'grp-2',
				from: 56,
				durationInFrames: 64,
				sourceStart: 30,
				sourceEnd: 94,
				sourceDuration: 300,
				sourceFps: 30
			};
			const transition: TimelineTransition = {
				id: 'tr-1',
				type: 'crossfade',
				fromItemId: 'v-left',
				toItemId: 'v-right',
				durationInFrames: 12,
				timing: 'linear',
				presentation: 'fade'
			};
			timelineStore._setTracks([videoTrack, audioTrack]);
			timelineStore._setItems([rampedLeft, audioLeft, rightVideo, rightAudio]);
			transitionsStore.setAll([transition]);

			const res = snapExistingCutsToBeatsAtomic({
				beatFrames: [0, 30, 60, 90, 120],
				maxShiftFrames: 10
			});
			expect(res.changed).toBe(true);
			expect(timelineStore.itemById.get('v-left')!.durationInFrames).toBe(60);
			expect(timelineStore.itemById.get('v-right')!.from).toBe(60);
			// Linked audio tracks rolled together with video.
			expect(timelineStore.itemById.get('a-left')!.durationInFrames).toBe(60);
			expect(timelineStore.itemById.get('a-right')!.from).toBe(60);
			// Transition on the cut stayed intact.
			expect(transitionsStore.list).toHaveLength(1);
		});

		it('never leaves a clip shorter than max(0.2s, half its length) when neighbouring cuts snap', () => {
			// Middle clip is 16 frames (0.53s) from frame 54 to 70.
			// Cut 1 at 54 snaps forward to beat 60 (+6), leaving middle clip at 10 frames (min safe is 8).
			// Cut 2 at 70 tries to snap back to beat 60 (-10), which would crush middle clip to 0 frames -> must skip!
			const c1: TimelineItem = {
				id: 'c1',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm1',
				label: 'C1',
				from: 0,
				durationInFrames: 54,
				sourceStart: 0,
				sourceEnd: 54,
				sourceDuration: 300,
				sourceFps: 30
			};
			const c2: TimelineItem = {
				id: 'c2',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm2',
				label: 'Middle',
				from: 54,
				durationInFrames: 16,
				sourceStart: 30,
				sourceEnd: 46,
				sourceDuration: 300,
				sourceFps: 30
			};
			const c3: TimelineItem = {
				id: 'c3',
				type: 'video',
				trackId: 'v1',
				mediaId: 'm3',
				label: 'C3',
				from: 70,
				durationInFrames: 60,
				sourceStart: 30,
				sourceEnd: 90,
				sourceDuration: 300,
				sourceFps: 30
			};
			timelineStore._setTracks([videoTrack]);
			timelineStore._setItems([c1, c2, c3]);

			const res = snapExistingCutsToBeatsAtomic({
				beatFrames: [0, 60, 120],
				maxShiftFrames: 15
			});
			expect(res.moved_cuts).toHaveLength(1);
			expect(res.skipped_cuts.some((s) => s.item_id === 'c2')).toBe(true);
			// Middle clip stayed >= max(6 frames [0.2s], 8 frames [half of 16]).
			expect(timelineStore.itemById.get('c2')!.durationInFrames).toBeGreaterThanOrEqual(8);
		});
	});
});
