/**
 * Cleanup suggestions for the Speech panel, its Review sheet and agents: filler words, pauses,
 * repeated starts and sounds the transcript has no words for. Pure: words come from the timeline transcript and quiet audio from the
 * caller, so the chips, the review and `speech.*` commands always agree on what would be cut.
 *
 * Pauses are quiet audio intersected with transcript gaps, never transcript gaps alone, and
 * every suggestion passes the linked-recording protection of `recording-review`.
 */
import type { TimelineItem, TimelineTrack } from '../project/types';
import type { SourceRange } from '../timeline/source-range';
import {
	getItemSourceSpanSeconds,
	getMediaSourceFps,
	sourceSecondsToTimelineFrame
} from '../timeline/utils/media-item-frames';
import { protectRecordingRanges, selectedRecordingDuration } from './recording-review';
import { subtractSourceRanges } from './source-transcript-model';
import { suggestRetakes, type RetakeSuggestion } from './retake-suggestions';
import {
	detectFillerRanges,
	FILLER_REMOVAL_PRESETS,
	fillerSettingsFor,
	type CleanupSensitivity
} from './speech-cleanup';
import { detectPauseCandidates } from './speech-coverage';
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

/** What "Shorten pauses" leaves between words, in seconds. */
export const SHORTENED_PAUSE_SECONDS = 0.3;

/** A wordless rest beside a cut goes with its pause up to this length. A syllable is longer. */
const CLIP_EDGE_SCRAP_SECONDS = 0.1;

/** A transcript can end a word this much too early, so the sound right after one is its own. */
const WORD_TAIL_SECONDS = 0.35;

/** Word timings drift by less than this, so a longer sound without a word is one of its own. */
const MIN_SOUND_SECONDS = 0.35;

/** Shortest pause worth suggesting at each sensitivity. */
const MIN_PAUSE_MS = {
	conservative: 1200,
	balanced: 800,
	aggressive: 500
} satisfies Record<CleanupSensitivity, number>;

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
	/** How a pause shares out the quiet it keeps, when it reaches an end of its clip. */
	keptQuiet?: KeptQuiet;
}

/** Shares, from 0 to 1, of the kept quiet that stay at each end of a pause. */
interface KeptQuiet {
	start: number;
	end: number;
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
	/** Clips whose quiet audio is not known yet, so their pauses are still missing. */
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
	const minSilenceMs = MIN_PAUSE_MS[input.sensitivity];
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
		// Without words the sound takes its whole clip with it, quiet edges included.
		if (clipWords.length === 0 && sounds.length > 0) continue;
		const { pauses } = detectPauseCandidates({
			quietRanges: quiet,
			wordRanges: clipWords,
			spans: span ? [span] : [],
			// No padding: shortening keeps its own breathing room on both sides.
			settings: { minSilenceMs, paddingStartMs: 0, paddingEndMs: 0 }
		});
		for (const pause of pauses) {
			const { start, end } = span ? pauseToClipEdges(pause, span, item, fps, clipWords) : pause;
			raw.push({
				sourceItemId,
				mediaId,
				start,
				end,
				kind: 'pause',
				text: '',
				group: `${sourceItemId}:${start}`
			});
		}
	}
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
		pausesPending
	};
	const groups = new Map<string, RawRange[]>();
	for (const range of protectedRanges) {
		if (!byId.has(range.sourceItemId)) continue;
		// Protection can split a pause around speech; each piece stays its own suggestion.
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
			kind === 'pause' || kind === 'sound'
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
		const span =
			kind === 'pause' ? getItemSourceSpanSeconds(byId.get(head.sourceItemId)!, fps) : null;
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
			}),
			...(span && { keptQuiet: keptQuiet(head, span, byId.get(head.sourceItemId)!, items) })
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

/**
 * A pause beside an earlier cut runs to the edge of its clip when only a scrap without words is
 * left there. The signal and the words rarely agree on the exact frame a removed word began. Where
 * the recording itself starts or ends nothing was removed, so a sound there stays.
 */
function pauseToClipEdges(
	pause: SourceRange,
	span: SourceRange,
	item: TimelineItem,
	fps: number,
	words: readonly TranscriptSourceWord[]
): SourceRange {
	const isScrap = (start: number, end: number) =>
		end - start < CLIP_EDGE_SCRAP_SECONDS &&
		!words.some((word) => word.end > start + EPSILON && word.start < end - EPSILON);
	const fileEnd = (item.sourceDuration ?? 0) / getMediaSourceFps(item, fps);
	const cutBefore = span.start > EPSILON;
	const cutAfter = span.end < fileEnd - EPSILON;
	return {
		start: cutBefore && isScrap(span.start, pause.start) ? span.start : pause.start,
		end: cutAfter && isScrap(pause.end, span.end) ? span.end : pause.end
	};
}

/**
 * Quiet is kept beside speech only. At an end of its clip a pause has speech on one side: half the
 * quiet stays there when another clip continues, all of it when the video starts or stops there.
 */
function keptQuiet(
	pause: SourceRange,
	span: SourceRange,
	item: TimelineItem,
	items: readonly TimelineItem[]
): KeptQuiet {
	const meets = (frame: number, edge: (other: TimelineItem) => number) =>
		items.some((other) => other.trackId === item.trackId && edge(other) === frame);
	const endFrame = (other: TimelineItem) => other.from + other.durationInFrames;
	if (pause.end >= span.end - EPSILON)
		return { start: meets(endFrame(item), (other) => other.from) ? 0.5 : 1, end: 0 };
	if (pause.start <= span.start + EPSILON)
		return { start: 0, end: meets(item.from, endFrame) ? 0.5 : 1 };
	return { start: 0.5, end: 0.5 };
}

/**
 * The source range a cut removes for a candidate. A pause keeps `keepSeconds` of quiet, split
 * around the cut so speech never butts against speech; null when nothing would go.
 */
export function cleanupCutRange(
	candidate: SpeechCleanupCandidate,
	keepSeconds = SHORTENED_PAUSE_SECONDS
): SourceRange | null {
	if (candidate.kind !== 'pause') return { start: candidate.start, end: candidate.end };
	const keep = Math.max(0, keepSeconds);
	const share = candidate.keptQuiet ?? { start: 0.5, end: 0.5 };
	const start = candidate.start + keep * share.start;
	const end = candidate.end - keep * share.end;
	return end - start > 0.04 ? { start, end } : null;
}

export interface CleanupCut extends SourceRange {
	sourceItemId: string;
	kind: ReviewKind;
}

/** The cuts for a set of candidates, with pauses shortened to `pauseKeepSeconds`. */
export function cleanupCuts(
	candidates: readonly SpeechCleanupCandidate[],
	pauseKeepSeconds = SHORTENED_PAUSE_SECONDS
): CleanupCut[] {
	return candidates.flatMap((candidate) => {
		const kind = candidate.kind === 'repeat' ? ('retake' as const) : candidate.kind;
		if (candidate.kind !== 'pause') return candidate.parts.map((part) => ({ ...part, kind }));
		const range = cleanupCutRange(candidate, pauseKeepSeconds);
		return range ? [{ ...range, sourceItemId: candidate.sourceItemId, kind }] : [];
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
