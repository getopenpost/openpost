import { describe, expect, it, beforeEach } from 'vitest';
import { BeatAnalyzer } from './analyzer';
import type { TimelineItem, TimelineTrack } from '#lib/video-editor/project/types.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { planBeatSync, syncTracksToBeatMarkersAtomic } from './beat-sync';

describe('detecting beats', () => {
	const SAMPLE_RATE = 48_000;

	/**
	 * A kick pulse: a decaying 60 Hz burst every `interval` seconds, starting at
	 * `firstKick`, over a steady tone.
	 */
	function kickPulse(durationSeconds: number, interval: number, firstKick: number): Float32Array {
		const samples = new Float32Array(Math.round(durationSeconds * SAMPLE_RATE));
		for (let i = 0; i < samples.length; i++) {
			const time = i / SAMPLE_RATE;
			const sinceKick = (time - firstKick) % interval;
			const kick =
				time < firstKick ? 0 : Math.exp(-sinceKick * 18) * Math.sin(2 * Math.PI * 60 * sinceKick);
			const tone = 0.15 * Math.sin(2 * Math.PI * 440 * time);
			samples[i] = 0.5 * kick + tone;
		}
		return samples;
	}

	describe('BeatAnalyzer', () => {
		it('finds every kick of a 120 BPM pulse', async () => {
			const duration = 10;
			const result = await new BeatAnalyzer().analyzeChannelData(
				kickPulse(duration, 0.5, 0.25),
				SAMPLE_RATE,
				duration
			);

			expect(result.bpm).toBe(120);
			expect(result.beats).toHaveLength(20);
			result.beats.forEach((beat, index) => {
				expect(beat.time).toBeCloseTo(0.25 + index * 0.5, 1);
				expect(beat.strength).toBe(1);
			});
		});

		it('finds no beats in a steady tone', async () => {
			const duration = 5;
			const tone = new Float32Array(duration * SAMPLE_RATE).map((_, i) =>
				Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE)
			);
			const result = await new BeatAnalyzer().analyzeChannelData(tone, SAMPLE_RATE, duration);

			expect(result.beats).toEqual([]);
		});
	});
});

describe('fitting clips to beats', () => {
	function track(id: string, locked = false): TimelineTrack {
		return {
			id,
			name: id,
			kind: id.includes('audio') ? 'audio' : 'video',
			height: 96,
			locked,
			visible: true,
			muted: false,
			solo: false,
			volume: 1,
			order: 0
		};
	}

	function clip(id: string, overrides: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id,
			trackId: 'visual',
			from: 0,
			durationInFrames: 40,
			label: id,
			type: 'video',
			mediaId: `media-${id}`,
			sourceStart: 0,
			sourceEnd: 40,
			sourceDuration: 300,
			sourceFps: 30,
			speed: 1,
			...overrides
		};
	}

	describe('beat sync planning', () => {
		it('fits clips to an independently defined beat grid in every mode', () => {
			const clips = [
				clip('first', { from: 12, durationInFrames: 62 }),
				clip('second', { from: 100, durationInFrames: 28 })
			];
			const beats = [0, 30, 60, 90, 120, 150];

			expect(
				planBeatSync(clips, beats, {
					mode: 'smart',
					cadence: 1,
					offsetFrames: 0
				})
			).toEqual([
				expect.objectContaining({ id: 'first', from: 0, durationInFrames: 60 }),
				expect.objectContaining({ id: 'second', from: 60, durationInFrames: 30 })
			]);
			expect(
				planBeatSync(clips, beats, {
					mode: 'one-per-beat',
					cadence: 1,
					offsetFrames: 0
				})
			).toEqual([
				expect.objectContaining({ id: 'first', from: 0, durationInFrames: 30 }),
				expect.objectContaining({ id: 'second', from: 30, durationInFrames: 30 })
			]);
			expect(
				planBeatSync(clips, beats, {
					mode: 'preserve-duration',
					cadence: 2,
					offsetFrames: 5
				})
			).toEqual([
				expect.objectContaining({ id: 'first', from: 5, durationInFrames: 62 }),
				expect.objectContaining({ id: 'second', from: 65, durationInFrames: 28 })
			]);
		});
	});

	describe('beat sync timeline actions', () => {
		beforeEach(() => {
			timelineStore.__resetForTesting();
			commandHistory.clearHistory();
		});

		it('does not extend a retimed media clip beyond its available source', () => {
			timelineStore._setTracks([track('visual')]);
			timelineStore._setItems([
				clip('short-source', {
					durationInFrames: 10,
					sourceEnd: 10,
					sourceDuration: 20
				})
			]);

			syncTracksToBeatMarkersAtomic({
				trackIds: ['visual'],
				beatFrames: [0, 30],
				config: { mode: 'one-per-beat', cadence: 1, offsetFrames: 0 }
			});

			expect(timelineStore.itemById.get('short-source')).toMatchObject({
				durationInFrames: 20,
				sourceEnd: 20
			});
		});

		it('ends a short clip on the last beat its footage reaches, leaving no gap', () => {
			timelineStore._setTracks([track('visual')]);
			// 126 frames of footage round to eight 16-frame beats (128), two more than exist.
			timelineStore._setItems([
				clip('short-tail', { durationInFrames: 126, sourceEnd: 126, sourceDuration: 126 }),
				clip('next', { from: 126, durationInFrames: 60, sourceEnd: 60 })
			]);

			syncTracksToBeatMarkersAtomic({
				trackIds: ['visual'],
				beatFrames: Array.from({ length: 20 }, (_, index) => index * 16),
				config: { mode: 'smart', cadence: 1, offsetFrames: 0 }
			});

			const first = timelineStore.itemById.get('short-tail')!;
			const second = timelineStore.itemById.get('next')!;
			expect(first).toMatchObject({ from: 0, durationInFrames: 112 });
			expect(second.from).toBe(first.from + first.durationInFrames);
		});

		it('does not partly retime a linked pair when either track is locked', () => {
			timelineStore._setTracks([track('visual'), track('audio', true)]);
			timelineStore._setItems([
				clip('visual-a', { from: 10, linkedGroupId: 'pair' }),
				clip('audio-a', {
					trackId: 'audio',
					type: 'audio',
					from: 10,
					linkedGroupId: 'pair'
				})
			]);

			expect(
				syncTracksToBeatMarkersAtomic({
					trackIds: ['visual'],
					beatFrames: [0, 30],
					config: { mode: 'preserve-duration', cadence: 1, offsetFrames: 0 }
				})
			).toEqual({ changed: 0, skippedLocked: 2, skippedUnavailable: 0 });
			expect(timelineStore.itemById.get('visual-a')?.from).toBe(10);
			expect(commandHistory.canUndo).toBe(false);
		});
	});
});
