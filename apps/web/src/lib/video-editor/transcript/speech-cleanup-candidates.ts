/**
 * Cleanup suggestions for the Speech panel, its Review sheet and agents: filler words, pauses,
 * repeated starts and sounds the transcript has no words for. Pure: words come from the timeline
 * transcript and the sound from the caller, so the chips, the review and `speech.*` commands always
 * agree on what would be cut.
 *
 * Pauses come from the sound (`speech-pauses`), never from transcript gaps alone, and every
 * suggestion passes the linked-recording protection of `recording-review`.
 */
import type { TimelineItem, TimelineTrack } from '../project/types';
import type { SourceRange } from '../timeline/source-range';
import {
	getItemSourceSpanSeconds,
	sourceSecondsToTimelineFrame
} from '../timeline/utils/media-item-frames';
import {
	protectRecordingRanges,
	selectedRecordingDuration,
	type Interval
} from './recording-review';
import { subtractSourceRanges } from './source-transcript-model';
import { suggestRetakes, type RetakeSuggestion } from './retake-suggestions';
import {
	detectFillerRanges,
	FILLER_REMOVAL_PRESETS,
	fillerSettingsFor,
	type CleanupSensitivity
} from './speech-cleanup';
import { quietRanges, type SoundLevels } from './sound-levels';
import {
	isLonger,
	keptFrames,
	narrowedPause,
	PAUSE_PACE,
	pauseCut,
	pauseSourceRanges,
	speechPauses,
	type PausePace,
	type SpeechPause
} from './speech-pauses';
import type { TranscriptSourceWord } from './source-transcript-model';

/** Kinds safe to cut in one step. */
export type SpeechCutKind = 'filler' | 'pause' | 'repeat';
/** A `sound` may be a hesitation, a breath or a missed word, so someone always picks it. */
export type SpeechCleanupKind = SpeechCutKind | 'sound';
export type { CleanupPauseMethod, CleanupSensitivity } from './speech-cleanup';
export const SPEECH_CUT_KINDS = ['filler', 'pause', 'repeat'] as const satisfies SpeechCutKind[];
export const SPEECH_CLEANUP_KINDS = [
	...SPEECH_CUT_KINDS,
	'sound'
] as const satisfies SpeechCleanupKind[];

/** A transcript can end a word this much too early, so the sound right after one is its own. */
const WORD_TAIL_SECONDS = 0.35;

/** Word timings drift by less than this, so a longer sound without a word is one of its own. */
const MIN_SOUND_SECONDS = 0.35;

/** The careful setting leaves all but long pauses alone, unless a length is asked for. */
const LONG_PAUSE_SECONDS = 1.2;

/** Seconds of quiet that stay in a pause: one length, or one per place. */
export type PauseKeep = number | PausePace;

export interface SpeechCleanupCandidate {
	id: string;
	kind: SpeechCleanupKind;
	/** The clip that plays the range; cuts reach its linked tracks. */
	sourceItemId: string;
	mediaId: string;
	/** Source-media seconds. */
	start: number;
	end: number;
	/** The filler or repeated words, or the words around a sound; empty for pauses. */
	text: string;
	/** Timeline words the candidate covers, for inline highlighting. */
	wordIds: string[];
	/** Timeline frame where the candidate starts. */
	timelineFrame: number;
	/**
	 * Every clip piece the cut covers, in timeline order. A repeat can span pieces of one
	 * recording that an earlier cut split; `sourceItemId`, `start` and `end` are the first piece.
	 */
	parts: readonly CleanupPart[];
	/** A repeat that needs no second look. The others wait for someone to choose. */
	sure?: boolean;
	/** Why a repeat goes. */
	why?: string;
	/** Words of the take that stays instead of a repeat. */
	keepWordIds?: string[];
	pause?: SpeechPause;
}

export interface CleanupPart {
	sourceItemId: string;
	/** Source-media seconds. */
	start: number;
	end: number;
}

export interface SpeechCleanupCandidates {
	filler: SpeechCleanupCandidate[];
	pause: SpeechCleanupCandidate[];
	repeat: SpeechCleanupCandidate[];
	sound: SpeechCleanupCandidate[];
	/** Every pause heard, short ones included. */
	heard: SpeechPause[];
	/** Pauses longer than asked that no cut may shorten. */
	held: SpeechPause[];
	/** Clips whose sound is not known yet, so their pauses are missing or only rough. */
	pausesPending: boolean;
}

export interface SpeechCleanupInput {
	/** Timeline items, with clips of media that has no audio marked `audioDetached`. */
	items: readonly TimelineItem[];
	tracks: readonly TimelineTrack[];
	fps: number;
	/** Timeline transcript words of the clips in scope. */
	words: readonly TranscriptSourceWord[];
	/** Clips in scope. Those an earlier cut left without words are only found through this. */
	clipIds?: readonly string[];
	/** Quiet source ranges of a media file, or undefined while unknown. */
	quietRanges: (mediaId: string) => readonly SourceRange[] | undefined;
	/** Loudness of a media file, which finds pauses exactly. */
	levels?: (mediaId: string) => SoundLevels | undefined;
	/** Whether that loudness is still to be measured. */
	levelsPending?: (mediaId: string) => boolean;
	/** What pauses are shortened to; only longer ones are suggested. */
	pauseKeep?: PauseKeep;
	/** Language a media file was transcribed in, or undefined when it was detected. */
	language?: (mediaId: string) => string | undefined;
	sensitivity: CleanupSensitivity;
}

type ReviewKind = 'pause' | 'filler' | 'retake' | 'sound';

interface RawRange {
	sourceItemId: string;
	mediaId: string;
	start: number;
	end: number;
	kind: ReviewKind;
	text: string;
	/** Ranges with the same group form one candidate. */
	group: string;
	retake?: RetakeSuggestion;
	pause?: SpeechPause;
}

const EPSILON = 1e-3;

/**
 * Clips in timeline order that play one recording forward, so a take an earlier cut split
 * still reads as one run of speech. Each chain lists the clip ids that carry words.
 */
function recordingChains(
	grouped: ReadonlyMap<string, readonly TranscriptSourceWord[]>,
	byId: ReadonlyMap<string, TimelineItem>,
	fps: number
): string[][] {
	const clips = [...grouped.keys()]
		.map((id) => byId.get(id))
		.filter((item): item is TimelineItem => !!item)
		.toSorted((left, right) => left.from - right.from);
	const chains: string[][] = [];
	const open = new Map<string, { ids: string[]; end: number; sourceEnd: number }>();
	for (const item of clips) {
		const mediaId = grouped.get(item.id)?.[0]?.mediaId;
		const span = getItemSourceSpanSeconds(item, fps);
		if (!mediaId || !span) continue;
		const key = `${mediaId}:${item.trackId}`;
		const chain = open.get(key);
		if (chain && item.from >= chain.end && span.start >= chain.sourceEnd - EPSILON) {
			chain.ids.push(item.id);
			chain.end = item.from + item.durationInFrames;
			chain.sourceEnd = span.end;
			continue;
		}
		const next = { ids: [item.id], end: item.from + item.durationInFrames, sourceEnd: span.end };
		open.set(key, next);
		chains.push(next.ids);
	}
	return chains;
}

function wordsBySource(
	words: readonly TranscriptSourceWord[]
): Map<string, TranscriptSourceWord[]> {
	const result = new Map<string, TranscriptSourceWord[]>();
	for (const word of words) {
		const list = result.get(word.sourceItemId) ?? [];
		list.push(word);
		result.set(word.sourceItemId, list);
	}
	return result;
}

function candidateKind(kind: ReviewKind): SpeechCleanupKind {
	return kind === 'retake' ? 'repeat' : kind;
}

/** Whether a candidate can go without a second look: a doubtful repeat and a sound cannot. */
export function isSureCut(candidate: SpeechCleanupCandidate): boolean {
	return candidate.kind !== 'sound' && candidate.sure !== false;
}

/** Every cleanup suggestion for the words in scope, grouped by kind and in timeline order. */
export function speechCleanupCandidates(input: SpeechCleanupInput): SpeechCleanupCandidates {
	const { items, tracks, fps } = input;
	const byId = new Map(items.map((item) => [item.id, item]));
	const grouped = wordsBySource(input.words);
	const transcribed = new Set(input.words.map((word) => word.mediaId));
	for (const id of input.clipIds ?? []) {
		const mediaId = byId.get(id)?.mediaId;
		if (mediaId && transcribed.has(mediaId) && !grouped.has(id)) grouped.set(id, []);
	}
	const mediaWords = Map.groupBy(input.words, (word) => word.mediaId);
	const fillerSettings = FILLER_REMOVAL_PRESETS.find(
		(preset) => preset.id === input.sensitivity
	)!.settings;
	const pauseClips: TimelineItem[] = [];
	const raw: RawRange[] = [];
	let pausesPending = false;
	for (const [sourceItemId, clipWords] of grouped) {
		const item = byId.get(sourceItemId);
		const mediaId = clipWords[0]?.mediaId ?? item?.mediaId;
		if (!item || !mediaId) continue;
		const fillers = detectFillerRanges(
			clipWords,
			fillerSettingsFor(fillerSettings, input.language?.(mediaId), mediaWords.get(mediaId) ?? [])
		);
		for (const filler of Object.values(fillers).flat())
			raw.push({
				sourceItemId,
				mediaId,
				start: filler.start,
				end: filler.end,
				kind: 'filler',
				text: filler.text,
				group: `${sourceItemId}:${filler.start}`
			});
		pauseClips.push(item);
		if (input.levelsPending?.(mediaId)) pausesPending = true;
		const quiet = input.quietRanges(mediaId);
		const span = getItemSourceSpanSeconds(item, fps);
		if (!quiet) {
			pausesPending = true;
			continue;
		}
		const sounds = span ? soundsWithoutWords(span, quiet, clipWords) : [];
		for (const sound of sounds)
			raw.push({
				sourceItemId,
				mediaId,
				...sound,
				kind: 'sound',
				group: `${sourceItemId}:${sound.start}`
			});
	}
	const quietByMedia = new Map<string, readonly SourceRange[]>();
	const quiet = (clip: TimelineItem) => {
		const mediaId = clip.mediaId!;
		let ranges = quietByMedia.get(mediaId);
		if (!ranges) {
			const levels = input.levels?.(mediaId);
			ranges = levels ? quietRanges(levels) : (input.quietRanges(mediaId) ?? []);
			quietByMedia.set(mediaId, ranges);
		}
		return ranges;
	};
	const pauses = speechPauses({
		clips: pauseClips,
		fps,
		words: input.words,
		quiet,
		levels: input.levels,
		topicSeconds: typeof input.pauseKeep === 'object' ? input.pauseKeep.topic : undefined
	});
	for (const [index, pause] of pauses.entries())
		for (const { sourceItemId, start, end } of pause.parts)
			raw.push({
				sourceItemId,
				mediaId: byId.get(sourceItemId)!.mediaId!,
				start,
				end,
				kind: 'pause',
				text: '',
				group: String(index),
				pause
			});
	for (const chain of recordingChains(grouped, byId, fps)) {
		const [first] = chain;
		const chainWords = chain.flatMap((id) => grouped.get(id) ?? []);
		const mediaId = chainWords[0]?.mediaId;
		if (!first || !mediaId) continue;
		// One run per chain: the pieces share a source clock, so a repeat may cross a cut.
		const runWords = chainWords.map((word) => ({ ...word, sourceItemId: first }));
		for (const retake of suggestRetakes(runWords))
			for (const id of chain) {
				const span = getItemSourceSpanSeconds(byId.get(id)!, fps);
				const start = Math.max(retake.start, span?.start ?? retake.start);
				const end = Math.min(retake.end, span?.end ?? retake.end);
				if (end - start > EPSILON)
					raw.push({
						sourceItemId: id,
						mediaId,
						start,
						end,
						kind: 'retake',
						text: retake.repeatedText,
						group: retake.id,
						retake
					});
			}
	}
	const protectedRanges = protectRecordingRanges(items, tracks, [...grouped.keys()], fps, raw);
	const result: SpeechCleanupCandidates = {
		filler: [],
		pause: [],
		repeat: [],
		sound: [],
		heard: pauses,
		held: [],
		pausesPending
	};
	const pauseKeep = input.pauseKeep ?? PAUSE_PACE;
	const shortest =
		input.sensitivity === 'conservative' && input.pauseKeep === undefined ? LONG_PAUSE_SECONDS : 0;
	const admitted = admittedPauses(protectedRanges, byId, fps);
	for (const pause of pauses) {
		const seconds = (pause.to - pause.from) / fps;
		const cuttable = admitted
			.get(pause)
			?.some((piece) => pauseCut(piece, keptFrames(piece, pauseKeep)));
		if (!cuttable && seconds >= shortest && isLonger(pause, keptFrames(pause, pauseKeep)))
			result.held.push(pause);
	}
	for (const pause of [...admitted.values()].flat()) {
		if ((pause.to - pause.from) / fps < shortest) continue;
		if (!pauseCut(pause, keptFrames(pause, pauseKeep))) continue;
		const first = pause.parts[0]!;
		result.pause.push({
			id: `pause:${first.sourceItemId}:${first.start.toFixed(3)}`,
			kind: 'pause',
			sourceItemId: first.sourceItemId,
			mediaId: byId.get(first.sourceItemId)!.mediaId!,
			start: first.start,
			end: first.end,
			text: '',
			wordIds: [],
			timelineFrame: pause.from,
			parts: pause.parts.map(({ sourceItemId, start, end }) => ({ sourceItemId, start, end })),
			pause
		});
	}
	const groups = new Map<string, RawRange[]>();
	for (const range of protectedRanges) {
		if (range.kind === 'pause' || !byId.has(range.sourceItemId)) continue;
		const key = range.kind === 'retake' ? range.group : `${range.group}:${range.start}`;
		const list = groups.get(key);
		if (list) list.push(range);
		else groups.set(key, [range]);
	}
	const retakeParts = new Map<string, number>();
	for (const range of raw)
		if (range.kind === 'retake')
			retakeParts.set(range.group, (retakeParts.get(range.group) ?? 0) + 1);
	const wordsInRange = (clipWords: readonly TranscriptSourceWord[], start: number, end: number) => {
		if (clipWords.length === 0) return [];
		const minStart = start - EPSILON;
		const maxEnd = end + EPSILON;
		// Reversed clips order timeline words by descending source seconds; fall back there.
		if (clipWords.length > 1 && clipWords[0]!.start > clipWords[clipWords.length - 1]!.start) {
			const ids: string[] = [];
			for (let i = 0; i < clipWords.length; i += 1) {
				const word = clipWords[i]!;
				if (word.start >= minStart && word.end <= maxEnd) ids.push(word.id);
			}
			return ids;
		}
		let low = 0;
		let high = clipWords.length;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (clipWords[mid]!.start < minStart) low = mid + 1;
			else high = mid;
		}
		const ids: string[] = [];
		for (let i = low; i < clipWords.length; i += 1) {
			const word = clipWords[i]!;
			if (word.start > maxEnd) break;
			if (word.end <= maxEnd) ids.push(word.id);
		}
		return ids;
	};
	for (const ranges of groups.values()) {
		const head = ranges[0]!;
		// A repeat that protection kept only in part would leave half a take behind.
		if (head.kind === 'retake' && ranges.length !== retakeParts.get(head.group)) continue;
		const kind = candidateKind(head.kind);
		const wordIds =
			kind === 'sound'
				? []
				: head.retake
					? head.retake.wordIds
					: ranges.flatMap((range) =>
							wordsInRange(grouped.get(range.sourceItemId) ?? [], range.start, range.end)
						);
		const frames = ranges.flatMap((range) => {
			const item = byId.get(range.sourceItemId)!;
			return [
				sourceSecondsToTimelineFrame(item, range.start, fps),
				sourceSecondsToTimelineFrame(item, range.end, fps)
			];
		});
		result[kind].push({
			id: `${kind}:${head.sourceItemId}:${head.start.toFixed(3)}`,
			kind,
			sourceItemId: head.sourceItemId,
			mediaId: head.mediaId,
			start: head.start,
			end: head.end,
			text: head.text,
			wordIds,
			timelineFrame: Math.min(...frames),
			parts: ranges.map(({ sourceItemId, start, end }) => ({ sourceItemId, start, end })),
			...(head.retake && {
				sure: head.retake.sure,
				why: head.retake.why,
				keepWordIds: head.retake.keepWordIds
			})
		});
	}
	for (const kind of SPEECH_CLEANUP_KINDS)
		result[kind].sort((left, right) => left.timelineFrame - right.timelineFrame);
	return result;
}

/**
 * Sound a clip plays that its transcript has no words for: a hesitation, a breath, a noise or a
 * word the model missed. `text` holds the words on both sides, for whoever decides.
 */
function soundsWithoutWords(
	span: SourceRange,
	quiet: readonly SourceRange[],
	words: readonly TranscriptSourceWord[]
): Array<SourceRange & { text: string }> {
	const heard = subtractSourceRanges([span], quiet);
	const isLong = (range: SourceRange) => range.end - range.start >= MIN_SOUND_SECONDS;
	if (words.length === 0) return heard.some(isLong) ? [{ ...span, text: '' }] : [];
	const spoken = words.map(({ start, end }) => ({ start, end: end + WORD_TAIL_SECONDS }));
	return subtractSourceRanges(heard, spoken)
		.filter(isLong)
		.map((range) => {
			const before = words.findLast((word) => word.end <= range.start + EPSILON);
			const after = words.find((word) => word.start >= range.end - EPSILON);
			return { ...range, text: `${before?.text ?? ''} … ${after?.text ?? ''}`.trim() };
		});
}

/** The pauses that every recording playing there agrees on. One that speech interrupts is split. */
function admittedPauses(
	ranges: readonly RawRange[],
	byId: ReadonlyMap<string, TimelineItem>,
	fps: number
): Map<SpeechPause, SpeechPause[]> {
	const spans = new Map<SpeechPause, Interval[]>();
	for (const { pause, sourceItemId, start, end } of ranges) {
		if (!pause) continue;
		const list = spans.get(pause) ?? [];
		spans.set(pause, list);
		// The exact part answers for itself; only a shortened one is measured again.
		const part = pause.parts.find((own) => own.sourceItemId === sourceItemId)!;
		const whole = part.start === start && part.end === end;
		const item = byId.get(sourceItemId)!;
		const edges = whole
			? [part.from, part.to]
			: [start, end].map((seconds) => sourceSecondsToTimelineFrame(item, seconds, fps));
		const from = Math.max(part.from, Math.min(...edges));
		const to = Math.min(part.to, Math.max(...edges));
		const last = list.at(-1);
		if (last && from <= last.end) last.end = Math.max(last.end, to);
		else if (to > from) list.push({ start: from, end: to });
	}
	return new Map(
		[...spans].map(([pause, list]) => [pause, list.map((span) => narrowedPause(pause, span))])
	);
}

export interface CleanupCut extends SourceRange {
	sourceItemId: string;
	kind: ReviewKind;
}

/** The cuts for a set of candidates, with pauses shortened to `pauseKeep`. */
export function cleanupCuts(
	candidates: readonly SpeechCleanupCandidate[],
	pauseKeep: PauseKeep = PAUSE_PACE
): CleanupCut[] {
	return candidates.flatMap((candidate) => {
		const kind = candidate.kind === 'repeat' ? ('retake' as const) : candidate.kind;
		const { pause } = candidate;
		if (!pause) return candidate.parts.map((part) => ({ ...part, kind }));
		const cut = pauseCut(pause, keptFrames(pause, pauseKeep));
		return cut ? pauseSourceRanges(pause, cut).map((range) => ({ ...range, kind })) : [];
	});
}

/** Playback seconds the cuts remove, counting linked tracks once. */
export function cleanupCutSeconds(
	items: readonly TimelineItem[],
	fps: number,
	cuts: readonly CleanupCut[]
): number {
	return selectedRecordingDuration(
		items,
		[...new Set(cuts.map((cut) => cut.sourceItemId))],
		fps,
		cuts
	);
}
