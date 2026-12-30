import { describe, expect, it } from 'vitest';
import type { MixEntry } from '../../../media/mix-types';
import {
	buildCutCacheKey,
	CutCheckWordCache,
	mergeHeardWords,
	planCheckAudioWindows,
	type MediaFingerprint
} from './cut-check-planner';

function entry(
	partial: Partial<MixEntry> &
		Pick<MixEntry, 'whenSeconds' | 'durationSeconds' | 'sourceOffsetSeconds'>
): MixEntry {
	return {
		itemId: 'clip',
		mediaId: 'm1',
		playbackRate: 1,
		pitchShiftSemitones: 0,
		audioEqStages: [],
		audioEffects: [],
		reversed: false,
		gainPoints: [{ whenSeconds: partial.whenSeconds, value: 1 }],
		previewGainPoints: [],
		mixerTrackGain: 1,
		transitionGainSpans: [],
		...partial
	};
}

const mediaById = new Map<string, MediaFingerprint>([
	['m1', { mediaId: 'm1', fileSize: 10_000, fileLastModified: 1234 }]
]);
const selection = { model: 'parakeet-tdt-v3', language: 'pt', quantization: 'hybrid' } as const;

describe('buildCutCacheKey', () => {
	it('produces the exact same key when an earlier edit ripples this cut in timeline time', () => {
		const beforeEntries = [
			entry({ itemId: 'a', whenSeconds: 10, durationSeconds: 10, sourceOffsetSeconds: 100 }),
			entry({ itemId: 'b', whenSeconds: 20, durationSeconds: 10, sourceOffsetSeconds: 120 })
		];
		const keyBefore = buildCutCacheKey({
			cut: { start: 20, end: 20 },
			entries: beforeEntries,
			selection,
			mediaById,
			rangeStart: 0,
			rangeEnd: 100
		});

		// Earlier clip shortened by 3.5 s, rippling both clips and the cut left by 3.5 s.
		const afterEntries = [
			entry({ itemId: 'a', whenSeconds: 6.5, durationSeconds: 10, sourceOffsetSeconds: 100 }),
			entry({ itemId: 'b', whenSeconds: 16.5, durationSeconds: 10, sourceOffsetSeconds: 120 })
		];
		const keyAfter = buildCutCacheKey({
			cut: { start: 16.5, end: 16.5 },
			entries: afterEntries,
			selection,
			mediaById,
			rangeStart: 0,
			rangeEnd: 100
		});

		expect(keyAfter).toBe(keyBefore);
	});

	it('invalidates when the cut source offset, clip edge, or model changes', () => {
		const baseEntries = [
			entry({ itemId: 'a', whenSeconds: 10, durationSeconds: 10, sourceOffsetSeconds: 100 }),
			entry({ itemId: 'b', whenSeconds: 20, durationSeconds: 10, sourceOffsetSeconds: 120 })
		];
		const base = buildCutCacheKey({
			cut: { start: 20, end: 20 },
			entries: baseEntries,
			selection,
			mediaById,
			rangeStart: 0,
			rangeEnd: 100
		});
		const trimmed = buildCutCacheKey({
			cut: { start: 20, end: 20 },
			entries: [
				entry({ itemId: 'a', whenSeconds: 10, durationSeconds: 10, sourceOffsetSeconds: 100 }),
				entry({ itemId: 'b', whenSeconds: 20, durationSeconds: 10, sourceOffsetSeconds: 120.1 })
			],
			selection,
			mediaById,
			rangeStart: 0,
			rangeEnd: 100
		});
		const otherLang = buildCutCacheKey({
			cut: { start: 20, end: 20 },
			entries: baseEntries,
			selection: { ...selection, language: 'en' },
			mediaById,
			rangeStart: 0,
			rangeEnd: 100
		});

		expect(trimmed).not.toBe(base);
		expect(otherLang).not.toBe(base);
	});
});

describe('planCheckAudioWindows', () => {
	it('merges nearby cut windows and skips long uncut stretches between distant cuts', () => {
		const cuts = [
			{ start: 10, end: 10 },
			{ start: 15, end: 15 },
			{ start: 80, end: 81 }
		];
		const windows = planCheckAudioWindows(cuts, [0, 1, 2], 0, 100, 4, 1);
		expect(windows).toEqual([
			{ start: 6, end: 19, cutIndices: [0, 1] },
			{ start: 76, end: 85, cutIndices: [2] }
		]);
	});
});

describe('CutCheckWordCache & mergeHeardWords', () => {
	it('shifts cached words to the new cut timestamp and deduplicates overlapping windows', () => {
		const cache = new CutCheckWordCache(2);
		cache.set('k1', 20, [
			{ text: 'ola', start: 19.5, end: 19.8 },
			{ text: 'mundo', start: 20.1, end: 20.5 }
		]);
		const shifted = cache.get('k1', 16.5)!;
		expect(shifted).toEqual([
			{ text: 'ola', start: 16, end: 16.3 },
			{ text: 'mundo', start: 16.6, end: 17 }
		]);

		const merged = mergeHeardWords([
			shifted,
			[
				{ text: 'mundo', start: 16.61, end: 17.01 },
				{ text: 'novo', start: 17.2, end: 17.6 }
			]
		]);
		expect(merged.map((w) => w.text)).toEqual(['ola', 'mundo', 'novo']);
	});
});
