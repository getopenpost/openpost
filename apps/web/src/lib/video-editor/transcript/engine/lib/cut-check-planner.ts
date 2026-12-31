import type { TranscriptionSelection } from '@openpost/editor-shared/transcript';
import type { MixEntry } from '../../../media/mix-types';
import type { CutPlace, SpokenWord } from '../../cut-differences';

/** Margin around each cut decoded & transcribed so alignment context matches a full-timeline pass. */
export const CUT_CHECK_AUDIO_MARGIN_SECONDS = 4.25;
/** Words within this distance of a cut are retained in the per-cut cache. */
export const CUT_CHECK_CONTEXT_SECONDS = 4;
/** Merge adjacent cut audio windows separated by less than this gap. */
const WINDOW_MERGE_GAP_SECONDS = 1.0;
const MAX_CACHE_ENTRIES = 5_000;

export interface MediaFingerprint {
	mediaId: string;
	fileSize: number;
	fileLastModified?: number;
	contentHash?: string;
}

export interface TimelineAudioWindow {
	start: number;
	end: number;
	cutIndices: number[];
}

function roundMs(seconds: number): number {
	return Math.round(seconds * 1000);
}

function round4(value: number): number {
	return Math.round(value * 10_000) / 10_000;
}

/**
 * Compute a deterministic fingerprint for the exact audio played around a cut, expressed
 * relative to `cut.start`. Rippling earlier clips shifts `cut.start` and every clip inside the
 * window by the same offset, so unchanged cuts keep the exact same key and hit the cache.
 */
export function buildCutCacheKey(input: {
	cut: CutPlace;
	entries: readonly MixEntry[];
	selection: TranscriptionSelection;
	mediaById: ReadonlyMap<string, MediaFingerprint>;
	rangeStart: number;
	rangeEnd: number;
	marginSeconds?: number;
}): string {
	const margin = input.marginSeconds ?? CUT_CHECK_AUDIO_MARGIN_SECONDS;
	const winStart = Math.max(input.rangeStart, input.cut.start - margin);
	const winEnd = Math.min(input.rangeEnd, input.cut.end + margin);
	const origin = input.cut.start;

	const overlapping: unknown[] = [];
	for (const entry of input.entries) {
		const entryStart = entry.whenSeconds;
		const entryEnd = entry.whenSeconds + entry.durationSeconds;
		if (entryEnd <= winStart || entryStart >= winEnd) continue;

		const sliceStart = Math.max(winStart, entryStart);
		const sliceEnd = Math.min(winEnd, entryEnd);
		const trimStart = sliceStart - entryStart;
		const sliceDur = sliceEnd - sliceStart;
		if (sliceDur <= 0) continue;

		const fp = input.mediaById.get(entry.mediaId);
		const effectiveSourceOffset = entry.reversed
			? entry.sourceOffsetSeconds - trimStart * entry.playbackRate
			: entry.sourceOffsetSeconds + trimStart * entry.playbackRate;

		const gainPoints = entry.gainPoints
			.filter(
				(point) => point.whenSeconds >= sliceStart - 0.001 && point.whenSeconds <= sliceEnd + 0.001
			)
			.map((point) => [roundMs(point.whenSeconds - origin), round4(point.value)]);

		const transitions = entry.transitionGainSpans
			.filter(
				(span) =>
					span.startSeconds + span.durationSeconds > sliceStart && span.startSeconds < sliceEnd
			)
			.map((span) => [
				roundMs(span.startSeconds - origin),
				roundMs(span.durationSeconds),
				span.isIncoming ? 1 : 0,
				span.dipToSilence ? 1 : 0
			]);

		const rateCurve = entry.playbackRateCurve?.map((point) => [
			roundMs(point.atSeconds - origin),
			round4(point.rate)
		]);

		overlapping.push([
			fp?.mediaId ?? entry.mediaId,
			fp?.fileSize ?? 0,
			fp?.fileLastModified ?? null,
			fp?.contentHash ?? null,
			entry.audioStreamIndex ?? null,
			roundMs(sliceStart - origin),
			roundMs(sliceEnd - origin),
			roundMs(effectiveSourceOffset),
			round4(entry.playbackRate),
			round4(entry.pitchShiftSemitones),
			entry.reversed ? 1 : 0,
			entry.tone
				? [round4(entry.tone.frequency), roundMs(entry.tone.seconds), round4(entry.tone.volume)]
				: null,
			entry.sourceWindowStartSeconds !== undefined ? roundMs(entry.sourceWindowStartSeconds) : null,
			entry.sourceWindowEndSeconds !== undefined ? roundMs(entry.sourceWindowEndSeconds) : null,
			gainPoints,
			transitions,
			rateCurve ?? null
		]);
	}

	return JSON.stringify([
		input.selection.model,
		input.selection.language ?? '',
		input.selection.quantization,
		roundMs(winStart - origin),
		roundMs(winEnd - origin),
		roundMs(input.cut.end - origin),
		overlapping
	]);
}

/**
 * Merge `[cut.start - margin, cut.end + margin]` windows for the requested cut indices into
 * disjoint ascending timeline audio spans so each second is decoded and transcribed at most once.
 */
export function planCheckAudioWindows(
	cuts: readonly CutPlace[],
	cutIndices: readonly number[],
	rangeStart: number,
	rangeEnd: number,
	marginSeconds = CUT_CHECK_AUDIO_MARGIN_SECONDS,
	mergeGapSeconds = WINDOW_MERGE_GAP_SECONDS
): TimelineAudioWindow[] {
	const sorted = [...cutIndices]
		.map((index) => {
			const cut = cuts[index]!;
			return {
				index,
				start: Math.max(rangeStart, cut.start - marginSeconds),
				end: Math.min(rangeEnd, cut.end + marginSeconds)
			};
		})
		.filter((w) => w.end > w.start)
		.sort((a, b) => a.start - b.start || a.end - b.end);

	const merged: TimelineAudioWindow[] = [];
	for (const item of sorted) {
		const prev = merged.at(-1);
		if (prev && item.start <= prev.end + mergeGapSeconds) {
			prev.end = Math.max(prev.end, item.end);
			prev.cutIndices.push(item.index);
		} else {
			merged.push({ start: item.start, end: item.end, cutIndices: [item.index] });
		}
	}
	return merged;
}

/**
 * Bounded LRU cache storing heard words per cut relative to `cut.start`.
 */
export class CutCheckWordCache {
	private readonly entries = new Map<string, readonly SpokenWord[]>();

	constructor(private readonly maxEntries = MAX_CACHE_ENTRIES) {}

	get(key: string, cutStart: number): SpokenWord[] | null {
		const relative = this.entries.get(key);
		if (!relative) return null;
		// Refresh LRU order.
		this.entries.delete(key);
		this.entries.set(key, relative);
		return relative.map((word) => ({
			text: word.text,
			start: word.start + cutStart,
			end: word.end + cutStart
		}));
	}

	set(key: string, cutStart: number, absoluteWords: readonly SpokenWord[]): void {
		const relative = absoluteWords.map((word) => ({
			text: word.text,
			start: word.start - cutStart,
			end: word.end - cutStart
		}));
		this.entries.delete(key);
		this.entries.set(key, relative);
		while (this.entries.size > this.maxEntries) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) break;
			this.entries.delete(oldest);
		}
	}

	clear(): void {
		this.entries.clear();
	}

	get size(): number {
		return this.entries.size;
	}
}

/**
 * Extract words whose midpoint lies in `[from, to]` from a timeline-ordered word list.
 */
export function wordsAroundCut(
	words: readonly SpokenWord[],
	cut: CutPlace,
	contextSeconds = CUT_CHECK_CONTEXT_SECONDS
): SpokenWord[] {
	const from = cut.start - contextSeconds;
	const to = cut.end + contextSeconds;
	return words.filter((word) => {
		const mid = (word.start + word.end) / 2;
		return mid >= from && mid <= to;
	});
}

/**
 * Merge heard words gathered from cached cuts and freshly transcribed windows, deduplicating
 * words shared across adjacent cut context windows.
 */
export function mergeHeardWords(wordGroups: readonly (readonly SpokenWord[])[]): SpokenWord[] {
	const all: SpokenWord[] = [];
	for (const group of wordGroups) {
		for (const word of group) all.push(word);
	}
	all.sort((a, b) => a.start - b.start || a.end - b.end);
	const merged: SpokenWord[] = [];
	for (const word of all) {
		const prev = merged.at(-1);
		if (
			prev &&
			prev.text === word.text &&
			Math.abs(prev.start - word.start) <= 0.04 &&
			Math.abs(prev.end - word.end) <= 0.04
		) {
			continue;
		}
		merged.push(word);
	}
	return merged;
}
