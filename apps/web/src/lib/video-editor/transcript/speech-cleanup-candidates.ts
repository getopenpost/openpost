/**
 * Cleanup suggestions for the Speech panel, its Review sheet and agents: filler words, pauses
 * and repeated starts. Pure: words come from the timeline transcript and quiet audio from the
 * caller, so the chips, the review and `speech.*` commands always agree on what would be cut.
 *
 * Pauses are quiet audio intersected with transcript gaps, never transcript gaps alone, and
 * every suggestion passes the linked-recording protection of `recording-review`.
 */
import type { TimelineItem, TimelineTrack } from '../project/types';
import type { SourceRange } from '../timeline/source-range';
import {
	getItemSourceSpanSeconds,
	sourceSecondsToTimelineFrame
} from '../timeline/utils/media-item-frames';
import { protectRecordingRanges, selectedRecordingDuration } from './recording-review';
import { suggestRetakes } from './retake-suggestions';
import {
	detectFillerRanges,
	FILLER_REMOVAL_PRESETS,
	type CleanupSensitivity
} from './speech-cleanup';
import { detectPauseCandidates } from './speech-coverage';
import type { TranscriptSourceWord } from './source-transcript-model';

export type SpeechCleanupKind = 'filler' | 'pause' | 'repeat';
export type { CleanupPauseMethod, CleanupSensitivity } from './speech-cleanup';
export const SPEECH_CLEANUP_KINDS: readonly SpeechCleanupKind[] = ['filler', 'pause', 'repeat'];

/** What "Shorten pauses" leaves between words, in seconds. */
export const SHORTENED_PAUSE_SECONDS = 0.3;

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
	/** The filler or repeated words; empty for pauses. */
	text: string;
	/** Timeline words the candidate covers, for inline highlighting. */
	wordIds: string[];
	/** Timeline frame where the candidate starts. */
	timelineFrame: number;
}

export interface SpeechCleanupCandidates {
	filler: SpeechCleanupCandidate[];
	pause: SpeechCleanupCandidate[];
	repeat: SpeechCleanupCandidate[];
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
	/** Quiet source ranges of a media file, or undefined while unknown. */
	quietRanges: (mediaId: string) => readonly SourceRange[] | undefined;
	sensitivity: CleanupSensitivity;
}

type ReviewKind = 'pause' | 'filler' | 'retake';

interface RawRange {
	sourceItemId: string;
	mediaId: string;
	start: number;
	end: number;
	kind: ReviewKind;
	text: string;
}

const EPSILON = 1e-3;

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

/** Every cleanup suggestion for the words in scope, grouped by kind and in timeline order. */
export function speechCleanupCandidates(input: SpeechCleanupInput): SpeechCleanupCandidates {
	const { items, tracks, fps } = input;
	const byId = new Map(items.map((item) => [item.id, item]));
	const grouped = wordsBySource(input.words);
	const fillerSettings = FILLER_REMOVAL_PRESETS.find(
		(preset) => preset.id === input.sensitivity
	)!.settings;
	const minSilenceMs = MIN_PAUSE_MS[input.sensitivity];
	const raw: RawRange[] = [];
	let pausesPending = false;
	for (const [sourceItemId, clipWords] of grouped) {
		const item = byId.get(sourceItemId);
		const mediaId = clipWords[0]?.mediaId;
		if (!item || !mediaId) continue;
		for (const filler of Object.values(detectFillerRanges(clipWords, fillerSettings)).flat())
			raw.push({
				sourceItemId,
				mediaId,
				start: filler.start,
				end: filler.end,
				kind: 'filler',
				text: filler.text
			});
		for (const retake of suggestRetakes(clipWords))
			raw.push({
				sourceItemId,
				mediaId,
				start: retake.start,
				end: retake.end,
				kind: 'retake',
				text: retake.repeatedText
			});
		const quiet = input.quietRanges(mediaId);
		const span = getItemSourceSpanSeconds(item, fps);
		if (!quiet) {
			pausesPending = true;
			continue;
		}
		const { pauses } = detectPauseCandidates({
			quietRanges: quiet,
			wordRanges: clipWords,
			spans: span ? [span] : [],
			// No padding: shortening keeps its own breathing room on both sides.
			settings: { minSilenceMs, paddingStartMs: 0, paddingEndMs: 0 }
		});
		for (const pause of pauses)
			raw.push({
				sourceItemId,
				mediaId,
				start: pause.start,
				end: pause.end,
				kind: 'pause',
				text: ''
			});
	}
	const protectedRanges = protectRecordingRanges(items, tracks, [...grouped.keys()], fps, raw);
	const result: SpeechCleanupCandidates = { filler: [], pause: [], repeat: [], pausesPending };
	for (const range of protectedRanges) {
		const item = byId.get(range.sourceItemId);
		if (!item) continue;
		const kind = candidateKind(range.kind);
		const wordIds =
			kind === 'pause'
				? []
				: (grouped.get(range.sourceItemId) ?? [])
						.filter(
							(word) => word.start >= range.start - EPSILON && word.end <= range.end + EPSILON
						)
						.map((word) => word.id);
		const first = sourceSecondsToTimelineFrame(item, range.start, fps);
		const last = sourceSecondsToTimelineFrame(item, range.end, fps);
		result[kind].push({
			id: `${kind}:${range.sourceItemId}:${range.start.toFixed(3)}`,
			kind,
			sourceItemId: range.sourceItemId,
			mediaId: range.mediaId,
			start: range.start,
			end: range.end,
			text: range.text,
			wordIds,
			timelineFrame: Math.min(first, last)
		});
	}
	for (const kind of SPEECH_CLEANUP_KINDS)
		result[kind].sort((left, right) => left.timelineFrame - right.timelineFrame);
	return result;
}

/**
 * The source range a cut removes for a candidate. A pause keeps `keepSeconds` of quiet, split
 * evenly around the cut, so speech never butts against speech; null when nothing would go.
 */
export function cleanupCutRange(
	candidate: SpeechCleanupCandidate,
	keepSeconds = SHORTENED_PAUSE_SECONDS
): SourceRange | null {
	if (candidate.kind !== 'pause') return { start: candidate.start, end: candidate.end };
	const keep = Math.max(0, keepSeconds) / 2;
	const start = candidate.start + keep;
	const end = candidate.end - keep;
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
		const range = cleanupCutRange(candidate, pauseKeepSeconds);
		return range
			? [
					{
						...range,
						sourceItemId: candidate.sourceItemId,
						kind:
							candidate.kind === 'repeat'
								? ('retake' as const)
								: candidate.kind === 'filler'
									? ('filler' as const)
									: ('pause' as const)
					}
				]
			: [];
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
