/*
 * Whether the sound at a cut is damaged, and the edit that repairs it. Listening again only gives
 * text, and a word heard differently is as often the recogniser's mistake as the cut's. Pure.
 */
import type { TimelineItem } from '../project/types';
import type { SourceRange } from '../timeline/source-range';
import {
	getItemSourceSpanSeconds,
	sourceSecondsToTimelineFrame
} from '../timeline/utils/media-item-frames';
import { loudShare, type SoundLevels } from './sound-levels';

export interface CutFix {
	command: 'clip.trim';
	args: { itemId: string; edge: 'start' | 'end'; frame: number; ripple: true };
}

/** Clip ends this close to a difference may have caused it. */
const NEAR_SECONDS = 0.3;
/** A sound this short between the cut and the first word is a piece of another one. */
const PIECE_SECONDS = 0.35;
/** A sound that words cover this much of is theirs. Written times drift, so it is not all of it. */
const WORD_SHARE = 0.4;
const DRIFT_SECONDS = 0.3;
const SILENT_SHARE = 0.25;
/** Left beside a sound, and less than anyone hears missing from it. */
const MARGIN_SECONDS = 0.02;
/** Nothing of a word is further away than this. */
const REACH_SECONDS = 0.5;

/** The sound playing at a moment, or null when it is quiet there. */
function soundAt({ db, step, quietDb }: SoundLevels, seconds: number): SourceRange | null {
	const loud = (index: number) => (db[index] ?? -100) > quietDb;
	const at = Math.round(seconds / step);
	if (!loud(at)) return null;
	let first = at;
	let last = at;
	while (loud(first - 1)) first -= 1;
	while (loud(last + 1)) last += 1;
	return { start: first * step, end: (last + 1) * step };
}

/** Where an end of a clip should be, in source seconds, or null when the sound there is whole. */
function repairedEdge(
	levels: SoundLevels,
	at: number,
	edge: 'start' | 'end',
	words: readonly SourceRange[]
): number | null {
	const into = edge === 'start' ? 1 : -1;
	const spoken = (sound: SourceRange) => {
		const covered = words.reduce(
			(sum, { start, end }) =>
				sum + Math.max(0, Math.min(end, sound.end) - Math.max(start, sound.start)),
			0
		);
		return (
			covered >= (sound.end - sound.start) * WORD_SHARE ||
			// A word written down where nothing sounds is the sound beside it.
			words.some(
				(word) =>
					word.start - sound.end < DRIFT_SECONDS &&
					sound.start - word.end < DRIFT_SECONDS &&
					loudShare(levels, word) < SILENT_SHARE
			)
		);
	};
	const far = (sound: SourceRange) => (edge === 'start' ? sound.end : sound.start);
	const near = (sound: SourceRange) => (edge === 'start' ? sound.start : sound.end);
	const past = (sound: SourceRange) => far(sound) + into * MARGIN_SECONDS;
	const cut = soundAt(levels, at + into * levels.step);
	if (cut) {
		if (!spoken(cut)) return Math.abs(far(cut) - at) <= REACH_SECONDS ? past(cut) : null;
		const missing = (at - near(cut)) * into;
		return missing > MARGIN_SECONDS && missing <= REACH_SECONDS
			? near(cut) - into * MARGIN_SECONDS
			: null;
	}
	for (let away = levels.step; away <= PIECE_SECONDS; away += levels.step) {
		const sound = soundAt(levels, at + into * away);
		if (!sound) continue;
		return !spoken(sound) && sound.end - sound.start <= PIECE_SECONDS ? past(sound) : null;
	}
	return null;
}

/** The edit that repairs the sound at a cut, or null when both sides of it are whole. */
export function cutFix(input: {
	/** Sequence seconds of the cut. */
	atSeconds: number;
	/** Clips that carry speech. */
	clips: readonly TimelineItem[];
	fps: number;
	/** Words a clip plays, in source seconds. */
	words: (clipId: string) => readonly SourceRange[];
	levels: (mediaId: string) => SoundLevels | undefined;
}): CutFix | null {
	const { atSeconds, clips, fps } = input;
	const edges = clips
		.flatMap((clip) => [
			{ clip, edge: 'start' as const, frame: clip.from },
			{ clip, edge: 'end' as const, frame: clip.from + clip.durationInFrames }
		])
		.map((one) => ({ ...one, away: Math.abs(one.frame / fps - atSeconds) }))
		.filter(({ away }) => away <= NEAR_SECONDS)
		.sort((left, right) => left.away - right.away);
	for (const { clip, edge } of edges) {
		const levels = clip.mediaId ? input.levels(clip.mediaId) : undefined;
		const span = getItemSourceSpanSeconds(clip, fps);
		if (!levels || !span || clip.isReversed) continue;
		const target = repairedEdge(levels, span[edge], edge, input.words(clip.id));
		if (target === null || target < 0) continue;
		const exact = sourceSecondsToTimelineFrame(clip, target, fps);
		if (exact !== (edge === 'start' ? clip.from : clip.from + clip.durationInFrames))
			return {
				command: 'clip.trim',
				args: { itemId: clip.id, edge, frame: exact, ripple: true }
			};
	}
	return null;
}
