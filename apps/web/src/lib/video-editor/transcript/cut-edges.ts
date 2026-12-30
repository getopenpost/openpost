/*
 * Where a cut beside a kept word should fall: the quiet spot between the two words that meet, not
 * the time the transcript wrote down. Pure.
 */
import type { SourceRange } from '../timeline/source-range';
import type { SoundLevels } from './sound-levels';

/** How far from the written times a cut may move into either word. */
const REACH_SECONDS = 0.12;
/** How far a rest is followed into the time of the removed word. */
const REST_REACH_SECONDS = 0.35;
/** A removed word can be heard this much before and after its written times. */
const WORD_EARLY_SECONDS = 0.35;
const WORD_LATE_SECONDS = 0.45;
/** A cut never takes more than the outer two thirds of a kept word's written time. */
const WORD_SHARE = 0.35;
/** Or less than this much of it: the times of a very short word are the least exact. */
const LEAST_WORD_SECONDS = 0.1;
/** A shorter rest without words beside another cut goes too. */
const SCRAP_SECONDS = 0.15;
/** Quiet this long is a rest between words; a shorter dip can be a "t" or a "p" inside one. */
const REST_SECONDS = 0.05;
/** Quiet the kept word keeps, when the recording has it. */
const KEPT_REST_SECONDS = 0.2;
/** Left beside the sound of the other word: cuts fall on whole frames, up to half a frame off. */
const MARGIN_SECONDS = 0.035;
/** A cut inside the kept word has to be this much quieter, per second it goes in. */
const INTO_KEPT_DB = 150;
/** One that leaves a piece of the removed word less so. */
const INTO_REMOVED_DB = 80;

/**
 * The quietest moment to stop at.
 * @param kept where the kept word ends by the transcript, in source seconds
 * @param removed where the removed word starts
 * @param side whether the kept word is before the cut or after it
 */
export function cutEdge(
	{ db, step, quietDb }: SoundLevels,
	kept: number,
	removed: number,
	side: 'before' | 'after'
): number {
	const low = Math.min(kept, removed);
	const high = Math.max(kept, removed);
	// Sound further from the removed word is not part of it, with or without a word of its own.
	const first = side === 'before' ? removed - WORD_EARLY_SECONDS : 0;
	const last = side === 'after' ? removed + WORD_LATE_SECONDS : Infinity;
	const from = Math.max(0, Math.round(Math.max(low - REACH_SECONDS, first) / step));
	const to = Math.min(db.length - 1, Math.round(Math.min(high + REACH_SECONDS, last) / step));
	if (to <= from) return removed;
	// The rest that belongs to the kept word, so its pause stays and nothing of the other one does.
	const rests: SourceRange[] = [];
	for (let index = from, start = -1; index <= to + 1; index += 1) {
		if (index <= to && db[index]! <= quietDb) {
			if (start < 0) start = index;
			continue;
		}
		if (start >= 0 && (index - start) * step >= REST_SECONDS - 1e-6)
			rests.push({ start: start * step, end: index * step });
		start = -1;
	}
	const rest = side === 'before' ? rests.at(0) : rests.at(-1);
	// A word that claims the quiet beside it hides how long the rest really is.
	const furthest = REST_REACH_SECONDS - REACH_SECONDS;
	for (let more = step; rest && more <= furthest; more += step) {
		const at = side === 'before' ? rest.end : rest.start - step;
		if ((db[Math.round(at / step)] ?? 0) > quietDb) break;
		if (side === 'before') rest.end += step;
		else rest.start -= step;
	}
	if (rest) {
		// Both words lose nothing here. The written time is as good a place as any, as long as the
		// kept word still has some quiet beside it.
		const middle = (rest.start + rest.end) / 2;
		return side === 'before'
			? Math.min(
					Math.max(removed, rest.start + KEPT_REST_SECONDS),
					Math.max(middle, rest.end - MARGIN_SECONDS)
				)
			: Math.max(
					Math.min(removed, rest.end - KEPT_REST_SECONDS),
					Math.min(middle, rest.start + MARGIN_SECONDS)
				);
	}
	let best = removed;
	let least = Infinity;
	for (let index = from; index <= to; index += 1) {
		const seconds = index * step;
		const into = side === 'before' ? kept - seconds : seconds - kept;
		const left = side === 'before' ? seconds - removed : removed - seconds;
		const cost =
			Math.max(db[index]!, db[index - 1] ?? -100) +
			Math.max(0, into) * INTO_KEPT_DB +
			Math.max(0, left) * INTO_REMOVED_DB;
		if (cost < least) {
			least = cost;
			best = seconds;
		}
	}
	return best;
}

/**
 * Move the edges of cuts in one clip to quiet spots.
 * @param kept words of the clip that stay, by source time
 * @param span what the clip plays, for an end that meets another cut
 */
export function quietCutRanges(
	ranges: readonly SourceRange[],
	kept: readonly SourceRange[],
	span: Partial<SourceRange>,
	levels: SoundLevels
): SourceRange[] {
	const middle = ({ start, end }: SourceRange) => (start + end) / 2;
	const keptLength = ({ start, end }: SourceRange) =>
		Math.max((end - start) * WORD_SHARE, Math.min(end - start, LEAST_WORD_SECONDS));
	const words = kept.toSorted((left, right) => left.start - right.start);
	return ranges.flatMap((range) => {
		const before = words.findLast((word) => middle(word) < middle(range));
		const after = words.find((word) => middle(word) >= middle(range));
		let { start, end } = range;
		if (before)
			start = Math.max(
				before.start + keptLength(before),
				cutEdge(levels, before.end, range.start, 'before')
			);
		else if (span.start !== undefined && start - span.start < SCRAP_SECONDS) start = span.start;
		if (after)
			end = Math.min(
				after.end - keptLength(after),
				cutEdge(levels, after.start, range.end, 'after')
			);
		else if (span.end !== undefined && span.end - end < SCRAP_SECONDS) end = span.end;
		return end > start ? [{ start, end }] : [];
	});
}
