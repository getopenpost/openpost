import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineItem, TimelineTrack } from '../project/types';
import type { TranscriptWord } from './cues';
import { deletedWordGaps } from './deleted-words';
import { protectRecordingRanges, recordingAnalysisItemIds } from './recording-review';
import { speechCleanupCandidates } from './speech-cleanup-candidates';
import { timelineTranscriptWords } from './source-transcript-model';
import { timelineDeletedWordGaps, timelineTranscript } from './timeline-transcript.svelte';
import { quietRangesFor, speechCleanup } from './speech-workflow.svelte';
import { mediaPool } from '../media/pool.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { transcriptionService } from './transcription-service.svelte';

function makeTrack(id: string, kind: 'video' | 'audio', order: number): TimelineTrack {
	return {
		id,
		name: id,
		kind,
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order
	};
}

function makeWords(count: number, stepSeconds = 1.0): TranscriptWord[] {
	const words: TranscriptWord[] = [];
	for (let i = 0; i < count; i += 1) {
		const startSeconds = i * stepSeconds;
		words.push({
			text: i % 15 === 0 ? 'um' : `word${i}`,
			startSeconds,
			endSeconds: startSeconds + 0.4
		});
	}
	return words;
}

/** Wraps an array with indexed getters to prove sub-linear binary-search access counts. */
function countedArray<T>(items: T[]) {
	let count = 0;
	const proxy: T[] = new Array<T>(items.length);
	for (let i = 0; i < items.length; i += 1) {
		const item = items[i]!;
		Object.defineProperty(proxy, i, {
			enumerable: true,
			get() {
				count += 1;
				return item;
			}
		});
	}
	return { proxy, reads: () => count };
}

describe('transcript performance invariants', () => {
	beforeEach(() => {
		timelineStore.__resetForTesting();
		transcriptionService.reset();
	});

	it('timelineTranscriptWords binary-searches sorted words in O(clips * log W + W) instead of O(clips * W)', () => {
		const wordCount = 6000;
		const clipCount = 200;
		const rawWords = makeWords(wordCount, 1.0);
		const { proxy: words, reads } = countedArray(rawWords);
		const items: TimelineItem[] = Array.from({ length: clipCount }, (_, i) => ({
			id: `clip-${i}`,
			type: 'video',
			trackId: 'v1',
			from: i * 900,
			durationInFrames: 900,
			label: `Clip ${i}`,
			mediaId: 'm1',
			sourceStart: i * 900,
			sourceEnd: (i + 1) * 900,
			sourceDuration: wordCount * 30,
			sourceFps: 30,
			speed: 1
		}));

		const result = timelineTranscriptWords(items, new Map([['m1', words]]), 30);
		expect(result.length).toBe(wordCount);
		// Naive scan reads clipCount * wordCount = 1,200,000 elements.
		// Indexed prefix-max build (6k) + binary search (200 * ~13) + matched words (6k) stays << 50k.
		expect(reads()).toBeLessThan(40_000);
	});

	it('deletedWordGaps binary-searches sorted words across hundreds of cuts', () => {
		const wordCount = 6000;
		const clipCount = 200;
		const rawWords = makeWords(wordCount, 1.0);
		const { proxy: words, reads } = countedArray(rawWords);
		// Each clip plays 25s and skips 5s (5 deleted words per cut).
		const items: TimelineItem[] = Array.from({ length: clipCount }, (_, i) => ({
			id: `clip-${i}`,
			type: 'video',
			trackId: 'v1',
			from: i * 750,
			durationInFrames: 750,
			label: `Clip ${i}`,
			mediaId: 'm1',
			sourceStart: i * 900,
			sourceEnd: i * 900 + 750,
			sourceDuration: wordCount * 30,
			sourceFps: 30,
			speed: 1
		}));

		const gaps = deletedWordGaps(items, new Map([['m1', words]]), 30);
		expect(gaps.length).toBe(clipCount - 1);
		expect(gaps[0]!.words.length).toBe(5);
		// Naive scan reads ~199 * 6000 = 1,194,000 elements; binary search stays << 30,000.
		expect(reads()).toBeLessThan(30_000);
	});

	it('recordingAnalysisItemIds and protectRecordingRanges preserve exact linked-pair deduplication at scale', () => {
		const pairCount = 200;
		const tracks = [makeTrack('v1', 'video', 0), makeTrack('a1', 'audio', 1)];
		const items: TimelineItem[] = [];
		for (let i = 0; i < pairCount; i += 1) {
			const group = `g-${i}`;
			items.push(
				{
					id: `v-${i}`,
					type: 'video',
					trackId: 'v1',
					from: i * 300,
					durationInFrames: 300,
					label: `V${i}`,
					mediaId: 'm1',
					sourceStart: i * 300,
					sourceEnd: (i + 1) * 300,
					sourceDuration: pairCount * 300,
					sourceFps: 30,
					speed: 1,
					linkedGroupId: group
				},
				{
					id: `a-${i}`,
					type: 'audio',
					trackId: 'a1',
					from: i * 300,
					durationInFrames: 300,
					label: `A${i}`,
					mediaId: 'm1',
					sourceStart: i * 300,
					sourceEnd: (i + 1) * 300,
					sourceDuration: pairCount * 300,
					sourceFps: 30,
					speed: 1,
					linkedGroupId: group
				}
			);
		}

		const ids = recordingAnalysisItemIds(
			items,
			items.map((item) => item.id)
		);
		// Each linked V+A pair shares one audio source, so only 200 clips return.
		expect(ids.length).toBe(pairCount);

		const words = timelineTranscriptWords(items, new Map([['m1', makeWords(2000, 1.0)]]), 30);
		const candidates = speechCleanupCandidates({
			items,
			tracks,
			fps: 30,
			words,
			quietRanges: () => [],
			language: () => 'en',
			sensitivity: 'balanced'
		});
		expect(candidates.filler.length).toBeGreaterThan(0);

		const protectedFillers = protectRecordingRanges(
			items,
			tracks,
			items.map((item) => item.id),
			30,
			candidates.filler.map((candidate) => ({
				sourceItemId: candidate.sourceItemId,
				start: candidate.start,
				end: candidate.end,
				kind: 'filler' as const
			}))
		);
		expect(protectedFillers.length).toBe(candidates.filler.length);
	});

	it('timelineTranscript keeps array identity across visual-only clip edits and updates on trim', () => {
		const tracks = [makeTrack('v1', 'video', 0), makeTrack('v2', 'video', 1)];
		const clip: TimelineItem = {
			id: 'c1',
			type: 'video',
			trackId: 'v1',
			from: 0,
			durationInFrames: 300,
			label: 'Clip',
			mediaId: 'm1',
			sourceStart: 0,
			sourceEnd: 300,
			sourceDuration: 600,
			sourceFps: 30,
			speed: 1
		};
		const caption: TimelineItem = {
			id: 'sub1',
			type: 'subtitle',
			trackId: 'v2',
			from: 0,
			durationInFrames: 300,
			label: 'Sub',
			cues: [
				{
					id: 'cue-1',
					startFrame: 0,
					endFrame: 90,
					text: 'hello world',
					words: [
						{ id: 'w-1', text: 'hello', startFrame: 0, endFrame: 30 },
						{ id: 'w-2', text: 'world', startFrame: 30, endFrame: 60 }
					]
				}
			],
			captionSource: {
				type: 'transcript',
				mediaId: 'm1',
				clipId: 'c1',
				sourceStartSeconds: 0,
				sourceEndSeconds: 10
			}
		};
		timelineStore.setAll({ tracks, items: [clip, caption], fps: 30 });

		const firstWords = timelineTranscript(['c1']);
		const firstGaps = timelineDeletedWordGaps();
		expect(firstWords.map((w) => w.text)).toEqual(['hello', 'world']);

		// Visual-only edit (transform.x) must reuse cached transcript results.
		timelineStore._updateItems([{ id: 'c1', patch: { transform: { x: 42 } } }]);
		expect(timelineTranscript(['c1'])).toBe(firstWords);
		expect(timelineDeletedWordGaps()).toBe(firstGaps);

		// Trimming the clip invalidates and updates the transcript words.
		timelineStore._updateItems([{ id: 'c1', patch: { durationInFrames: 30, sourceEnd: 30 } }]);
		const trimmedWords = timelineTranscript(['c1']);
		expect(trimmedWords).not.toBe(firstWords);
		expect(trimmedWords.map((w) => w.text)).toEqual(['hello']);
	});

	it('memoizes signal quietRangesFor and reuses speechCleanup across visual-only edits', () => {
		const tracks = [makeTrack('v1', 'video', 0)];
		const clip: TimelineItem = {
			id: 'c-sig',
			type: 'video',
			trackId: 'v1',
			from: 0,
			durationInFrames: 300,
			label: 'Clip',
			mediaId: 'm-sig',
			sourceStart: 0,
			sourceEnd: 300,
			sourceDuration: 300,
			sourceFps: 30,
			speed: 1
		};
		mediaPool.loadAll([
			{
				id: 'm-sig',
				storageType: 'workspace',
				fileName: 'sig.mp4',
				fileSize: 1024,
				mimeType: 'video/mp4',
				duration: 10,
				width: 1920,
				height: 1080,
				fps: 30,
				codec: 'avc1',
				bitrate: 1000,
				tags: ['video']
			}
		]);
		const stored = {
			schemaVersion: 1 as const,
			mediaId: 'm-sig',
			sourceFileSize: 1024,
			model: 'whisper-base' as const,
			resolvedModel: 'whisper-base' as const,
			language: 'en',
			quantization: 'q4' as const,
			words: makeWords(20, 0.4),
			speechRanges: [
				{ start: 0, end: 3 },
				{ start: 5, end: 9 }
			],
			createdAt: 1,
			updatedAt: 1
		};
		const spy = vi.spyOn(transcriptionService, 'storedTranscript').mockReturnValue(stored);
		try {
			timelineStore.setAll({ tracks, items: [clip], fps: 30 });
			const firstQuiet = quietRangesFor('m-sig', 'signal');
			const secondQuiet = quietRangesFor('m-sig', 'signal');
			expect(firstQuiet).toBeDefined();
			expect(secondQuiet).toBe(firstQuiet);

			const words = timelineTranscript(['c-sig']);
			const firstCleanup = speechCleanup(words, [], 'balanced', 'signal');

			// Visual-only edit must reuse the exact cached cleanup result
			timelineStore._updateItems([{ id: 'c-sig', patch: { transform: { x: 24 } } }]);
			const nextWords = timelineTranscript(['c-sig']);
			expect(nextWords).toBe(words);
			expect(speechCleanup(nextWords, [], 'balanced', 'signal')).toBe(firstCleanup);
		} finally {
			spy.mockRestore();
			mediaPool.clear();
		}
	});
});
