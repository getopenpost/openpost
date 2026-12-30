/**
 * The transcript belongs to source media. Words are stored per media file in source seconds
 * (`workspace-fs/source-transcripts.ts`) and mapped through each clip's trim, speed and direction
 * to timeline frames here. Every transcript consumer (the transcript view, edit-by-text cuts,
 * cleanup, caption generation and agents) reads words through `timelineTranscriptWords`, so a
 * project without captions still edits by text, and deleting captions never loses the text.
 *
 * Pure functions only: the reactive facade is `timeline-transcript.svelte.ts`.
 */
import type { TimelineItem } from '../project/types';
import type { SourceRange } from '../timeline/source-range';
import {
	getItemSourceSpanSeconds,
	sourceSecondsToTimelineFrame
} from '../timeline/utils/media-item-frames';
import {
	captionFramesToSourceRange,
	resolveTranscriptCaptionTiming
} from './caption-source-mapping';
import type { TranscriptWord } from './cues';

/** One transcript word placed on the timeline through the clip that plays it. */
export interface TranscriptSourceWord {
	/** Stable for the same clip and source word while neither changes. */
	id: string;
	mediaId: string;
	/** Place in the recording's transcript, from 1. Cuts never change it. */
	number: number;
	/** The audio or video clip whose trim maps this word to the timeline. */
	sourceItemId: string;
	text: string;
	/** Source-media seconds. */
	start: number;
	end: number;
	timelineStartFrame: number;
	timelineEndFrame: number;
}

/** Media id to its words in source seconds, sorted by start. */
export type SourceWordsByMedia = ReadonlyMap<string, readonly TranscriptWord[]>;

const MERGE_EPSILON_SECONDS = 1e-6;

interface WordSpanIndex {
	sorted: boolean;
	/** Running maximum of `endSeconds` up to each index, for exact binary search with overlaps. */
	prefixMaxEnd: Float64Array;
}

const wordSpanIndexCache = new WeakMap<readonly TranscriptWord[], WordSpanIndex>();

function getWordSpanIndex(words: readonly TranscriptWord[]): WordSpanIndex {
	let cached = wordSpanIndexCache.get(words);
	if (cached) return cached;
	let sorted = true;
	const prefixMaxEnd = new Float64Array(words.length);
	let maxEnd = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < words.length; i += 1) {
		const word = words[i]!;
		if (i > 0 && word.startSeconds < words[i - 1]!.startSeconds) sorted = false;
		if (word.endSeconds > maxEnd) maxEnd = word.endSeconds;
		prefixMaxEnd[i] = maxEnd;
	}
	cached = { sorted, prefixMaxEnd };
	wordSpanIndexCache.set(words, cached);
	return cached;
}

/**
 * Call `visit` for every word overlapping `(start, end)` in O(log W + k) when sorted by
 * `startSeconds`, falling back to a linear pass for unsorted inputs.
 */
export function forEachWordInSourceSpan(
	words: readonly TranscriptWord[],
	start: number,
	end: number,
	visit: (word: TranscriptWord, index: number) => void
): void {
	if (words.length === 0 || !(end > start)) return;
	const index = getWordSpanIndex(words);
	if (!index.sorted) {
		for (let i = 0; i < words.length; i += 1) {
			const word = words[i]!;
			if (word.endSeconds > start && word.startSeconds < end) visit(word, i);
		}
		return;
	}
	// First index whose prefix max end exceeds `start`; no earlier word can reach `start`.
	const maxEnd = index.prefixMaxEnd;
	let low = 0;
	let high = words.length;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (maxEnd[mid]! <= start) low = mid + 1;
		else high = mid;
	}
	for (let i = low; i < words.length; i += 1) {
		const word = words[i]!;
		if (word.startSeconds >= end) break;
		if (word.endSeconds > start) visit(word, i);
	}
}

/** What a speech model writes for a sound outside its vocabulary, sometimes thousands in a row. */
const UNKNOWN_TOKEN = /<unk>/g;

/** Whisper emits words with a leading space. Stored text is trimmed and never empty. */
export function normalizeTranscriptWords(words: readonly TranscriptWord[]): TranscriptWord[] {
	return words
		.map((word) => ({
			...word,
			text: word.text.replace(UNKNOWN_TOKEN, '').replace(/\s+/g, ' ').trim()
		}))
		.filter(
			(word) =>
				word.text &&
				Number.isFinite(word.startSeconds) &&
				Number.isFinite(word.endSeconds) &&
				word.endSeconds > word.startSeconds
		)
		.toSorted((left, right) => left.startSeconds - right.startSeconds);
}

export function mergeSourceRanges(ranges: readonly SourceRange[], joinGap = 0): SourceRange[] {
	const merged: SourceRange[] = [];
	for (const range of ranges.toSorted((left, right) => left.start - right.start)) {
		if (!(range.end > range.start)) continue;
		const previous = merged.at(-1);
		if (previous && range.start <= previous.end + joinGap)
			previous.end = Math.max(previous.end, range.end);
		else merged.push({ start: range.start, end: range.end });
	}
	return merged;
}

/** Parts of `ranges` not covered by `remove`. Both inputs may be unsorted. */
export function subtractSourceRanges(
	ranges: readonly SourceRange[],
	remove: readonly SourceRange[]
): SourceRange[] {
	const cuts = mergeSourceRanges(remove);
	const result: SourceRange[] = [];
	for (const range of mergeSourceRanges(ranges)) {
		let cursor = range.start;
		for (const cut of cuts) {
			if (cut.end <= cursor || cut.start >= range.end) continue;
			if (cut.start > cursor) result.push({ start: cursor, end: cut.start });
			cursor = Math.max(cursor, cut.end);
		}
		if (range.end > cursor) result.push({ start: cursor, end: range.end });
	}
	return result;
}

export function intersectSourceRanges(
	left: readonly SourceRange[],
	right: readonly SourceRange[]
): SourceRange[] {
	const a = mergeSourceRanges(left);
	const b = mergeSourceRanges(right);
	const result: SourceRange[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		const start = Math.max(a[i]!.start, b[j]!.start);
		const end = Math.min(a[i]!.end, b[j]!.end);
		if (end > start) result.push({ start, end });
		if (a[i]!.end < b[j]!.end) i += 1;
		else j += 1;
	}
	return result;
}

export function totalSeconds(ranges: readonly SourceRange[]): number {
	return mergeSourceRanges(ranges).reduce((sum, range) => sum + range.end - range.start, 0);
}

/** Whether every part of `window` was transcribed. */
export function coversWindow(covered: readonly SourceRange[], window: SourceRange): boolean {
	return (
		subtractSourceRanges([window], covered).reduce(
			(sum, range) => sum + range.end - range.start,
			0
		) <= MERGE_EPSILON_SECONDS
	);
}

export interface MergedTranscript {
	words: TranscriptWord[];
	coveredRanges: SourceRange[];
}

/**
 * Replace the words inside a freshly transcribed window and keep the rest of the media's
 * transcript. A word straddling the window edge belongs to the new pass.
 */
export function mergeTranscriptWindow(
	existing: { words: readonly TranscriptWord[]; coveredRanges: readonly SourceRange[] },
	window: SourceRange,
	words: readonly TranscriptWord[]
): MergedTranscript {
	const kept = existing.words.filter(
		(word) => word.endSeconds <= window.start || word.startSeconds >= window.end
	);
	return {
		words: normalizeTranscriptWords([...kept, ...words]),
		coveredRanges: mergeSourceRanges([...existing.coveredRanges, window], MERGE_EPSILON_SECONDS)
	};
}

function isTranscribableClip(item: TimelineItem): boolean {
	return (item.type === 'video' || item.type === 'audio') && Boolean(item.mediaId);
}

/** The clips without the pictures whose sound comes from another file, which has the words. */
export function withoutReplacedSound(items: readonly TimelineItem[]): readonly TimelineItem[] {
	const silent = items.filter(
		(item) => item.type === 'video' && item.audioDetached && item.linkedGroupId
	);
	if (silent.length === 0) return items;
	const sounds = new Map<string, string>();
	for (const item of items)
		if (item.type === 'audio' && item.linkedGroupId && item.mediaId)
			sounds.set(item.linkedGroupId, item.mediaId);
	const replaced = new Set(
		silent.filter((item) => {
			const sound = sounds.get(item.linkedGroupId!);
			return sound !== undefined && sound !== item.mediaId;
		})
	);
	return replaced.size > 0 ? items.filter((item) => !replaced.has(item)) : items;
}

/**
 * Words of every clip in scope, in timeline order. Linked video and audio halves of the same
 * recording produce each word once, through the first of them. `scope` holds clip ids; caption
 * items in scope select their source clip.
 */
export function timelineTranscriptWords(
	items: readonly TimelineItem[],
	wordsByMedia: SourceWordsByMedia,
	timelineFps: number,
	scope?: readonly string[]
): TranscriptSourceWord[] {
	const scoped = scope ? scopeClipIds(items, scope) : null;
	const seen = new Set<string>();
	const words: TranscriptSourceWord[] = [];
	for (const item of items) {
		if (!isTranscribableClip(item) || (scoped && !scoped.has(item.id))) continue;
		const mediaWords = wordsByMedia.get(item.mediaId!);
		const span = getItemSourceSpanSeconds(item, timelineFps);
		if (!mediaWords?.length || !span) continue;
		const minClippedSpan = Math.abs(item.speed ?? 1) / timelineFps;
		forEachWordInSourceSpan(mediaWords, span.start, span.end, (word, index) => {
			const start = Math.max(span.start, word.startSeconds);
			const end = Math.min(span.end, word.endSeconds);
			if (end <= start) return;
			// A word a cut clipped to under a frame no longer plays; `deleted-words` shows it.
			const clipped = start > word.startSeconds || end < word.endSeconds;
			if (clipped && end - start < minClippedSpan) return;
			const first = sourceSecondsToTimelineFrame(item, start, timelineFps);
			const second = sourceSecondsToTimelineFrame(item, end, timelineFps);
			const timelineStartFrame = Math.max(item.from, Math.min(first, second));
			const timelineEndFrame = Math.min(
				item.from + item.durationInFrames,
				Math.max(timelineStartFrame + 1, Math.max(first, second))
			);
			if (timelineEndFrame <= timelineStartFrame) return;
			const key = `${item.mediaId}:${timelineStartFrame}:${timelineEndFrame}:${word.text}`;
			if (seen.has(key)) return;
			seen.add(key);
			words.push({
				id: `${item.id}:${Math.round(word.startSeconds * 1000)}`,
				mediaId: item.mediaId!,
				number: index + 1,
				sourceItemId: item.id,
				text: word.text,
				start,
				end,
				timelineStartFrame,
				timelineEndFrame
			});
		});
	}
	return words.toSorted(
		(left, right) =>
			left.timelineStartFrame - right.timelineStartFrame ||
			left.timelineEndFrame - right.timelineEndFrame ||
			left.start - right.start
	);
}

function scopeClipIds(items: readonly TimelineItem[], scope: readonly string[]): Set<string> {
	const requested = new Set(scope);
	const result = new Set<string>();
	for (const item of items) {
		if (!requested.has(item.id)) continue;
		result.add(
			item.type === 'subtitle' && item.captionSource?.type === 'transcript'
				? item.captionSource.clipId
				: item.id
		);
	}
	return result;
}

/**
 * Words for media that has no stored transcript, rebuilt from its transcript caption items.
 * Projects made before transcripts belonged to source media, and cloud projects opened on
 * another device, keep editing by text this way.
 */
export function captionDerivedSourceWords(
	items: readonly TimelineItem[],
	timelineFps: number
): Map<string, TranscriptWord[]> {
	const byMedia = new Map<string, TranscriptWord[]>();
	let byId: Map<string, TimelineItem> | null = null;
	let byOriginId: Map<string, TimelineItem> | null = null;
	for (const caption of items) {
		const source = caption.captionSource;
		if (caption.type !== 'subtitle' || source?.type !== 'transcript' || !source.mediaId) continue;
		if (!byId) {
			byId = new Map();
			byOriginId = new Map();
			for (const item of items) {
				byId.set(item.id, item);
				if (item.originId && !byOriginId.has(item.originId)) byOriginId.set(item.originId, item);
			}
		}
		const clip = byId.get(source.clipId) ?? byOriginId?.get(source.clipId) ?? null;
		const timing = resolveTranscriptCaptionTiming(source, clip, timelineFps);
		const words = byMedia.get(source.mediaId) ?? [];
		for (const cue of caption.cues ?? []) {
			for (const word of cue.words ?? []) {
				const range = captionFramesToSourceRange(
					word.startFrame,
					word.endFrame,
					timing,
					timelineFps
				);
				words.push({ text: word.text, startSeconds: range.start, endSeconds: range.end });
			}
		}
		byMedia.set(source.mediaId, words);
	}
	for (const [mediaId, words] of byMedia) {
		const seen = new Set<string>();
		byMedia.set(
			mediaId,
			normalizeTranscriptWords(words).filter((word) => {
				const key = `${word.startSeconds.toFixed(3)}:${word.text}`;
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			})
		);
	}
	return byMedia;
}

/**
 * Replace the selected words with corrected text. Timing survives when the word count is
 * unchanged; otherwise the new words share the selected span evenly. Media is never cut.
 */
export function correctSourceWords(
	words: readonly TranscriptWord[],
	selection: SourceRange,
	text: string
): TranscriptWord[] {
	const inside = (word: TranscriptWord) =>
		word.startSeconds < selection.end - MERGE_EPSILON_SECONDS &&
		word.endSeconds > selection.start + MERGE_EPSILON_SECONDS;
	const selected = words.filter(inside);
	if (selected.length === 0) return [...words];
	const tokens = text.trim() ? text.trim().split(/\s+/) : [];
	const start = Math.min(...selected.map((word) => word.startSeconds));
	const end = Math.max(...selected.map((word) => word.endSeconds));
	const replacement =
		tokens.length === selected.length
			? selected.map((word, index) => ({ ...word, text: tokens[index]! }))
			: tokens.map((token, index) => ({
					text: token,
					startSeconds: start + ((end - start) * index) / tokens.length,
					endSeconds: start + ((end - start) * (index + 1)) / tokens.length
				}));
	return normalizeTranscriptWords([...words.filter((word) => !inside(word)), ...replacement]);
}

/** Words inside a source window, timed from the window start (as caption cues are built). */
export function wordsInSourceWindow(
	words: readonly TranscriptWord[],
	sourceStartSeconds: number,
	sourceEndSeconds: number
): TranscriptWord[] {
	const result: TranscriptWord[] = [];
	forEachWordInSourceSpan(words, sourceStartSeconds, sourceEndSeconds, (word) => {
		const startSeconds = Math.max(0, word.startSeconds - sourceStartSeconds);
		const endSeconds = Math.min(sourceEndSeconds, word.endSeconds) - sourceStartSeconds;
		if (endSeconds > startSeconds) result.push({ ...word, startSeconds, endSeconds });
	});
	return result;
}
