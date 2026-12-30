/*
 * What a recording shows while an edit pauses it. A frozen picture without sound reads as a
 * fault, so a pause plays real quiet moments of the same recording: first what follows the last
 * word, then what leads into the next one, then the nearest quiet moments elsewhere.
 * Pure: times are source seconds and lengths are timeline frames.
 */
import { subtractSourceRanges } from '../transcript/source-transcript-model';
import type { SourceRange } from './source-range';

export interface PauseFootage {
	/** Frames the clip before the pause runs on for. */
	tail: number;
	/** Quiet moments from elsewhere, in playing order. */
	fillers: { start: number; frames: number }[];
	/** Frames the clip after the pause starts earlier by. */
	head: number;
	/** Frames no quiet footage was found for. */
	missing: number;
}

/** Breath and room before and after a word are not quiet yet. */
const WORD_MARGIN_SECONDS = 0.08;
/** A shorter piece flickers. */
const MIN_FILLER_SECONDS = 0.6;
const EPSILON = 1e-3;

export function pauseFootage(input: {
	/** Quiet moments of the recording, free of words. */
	quiet: readonly SourceRange[];
	/** Where the clip before the pause stops, and the one after it starts when it is the same recording. */
	at: number;
	resume?: number;
	frames: number;
	/** Source seconds one timeline frame plays. */
	secondsPerFrame: number;
	/** Footage earlier pauses of this edit already show. Grows with what this one takes. */
	used?: SourceRange[];
}): PauseFootage {
	const { quiet, at, resume, secondsPerFrame } = input;
	const wholeFrames = (seconds: number) =>
		Math.max(0, Math.floor((seconds + EPSILON) / secondsPerFrame));
	let left = input.frames;
	const around = (time: number, side: 'after' | 'before') =>
		quiet.find((range) =>
			side === 'after'
				? range.start <= time + EPSILON && range.end > time + EPSILON
				: range.start < time - EPSILON && range.end >= time - EPSILON
		);

	const skipped = resume !== undefined && resume > at + EPSILON;
	const joined = resume !== undefined && Math.abs(resume - at) <= EPSILON;
	const after = joined ? undefined : around(at, 'after');
	let tail = after
		? Math.min(left, wholeFrames((skipped ? Math.min(after.end, resume) : after.end) - at))
		: 0;
	left -= tail;
	const before = resume === undefined || joined ? undefined : around(resume, 'before');
	const head = before
		? Math.min(
				left,
				wholeFrames(
					resume! - (skipped ? Math.max(before.start, at + tail * secondsPerFrame) : before.start)
				)
			)
		: 0;
	left -= head;

	const minimum = Math.ceil(MIN_FILLER_SECONDS / secondsPerFrame);
	const used = input.used ?? [];
	const moments = (ranges: readonly SourceRange[]) =>
		ranges
			.map((range) => ({
				start: range.start + WORD_MARGIN_SECONDS,
				frames: wholeFrames(range.end - range.start - 2 * WORD_MARGIN_SECONDS)
			}))
			.filter((moment) => moment.frames >= Math.min(minimum, input.frames));
	const take = (start: number, frames: number) =>
		used.push({ start, end: start + frames * secondsPerFrame });
	if (head > 0) take(resume! - head * secondsPerFrame, head);
	if (tail > 0) take(at, tail);

	const fillers: PauseFootage['fillers'] = [];
	while (left > 0) {
		// Footage shown twice looks like a stutter, so only repeat when nothing else is left.
		const fresh = moments(subtractSourceRanges(quiet, used));
		const choices = fresh.length > 0 ? fresh : moments(quiet);
		if (choices.length === 0) break;
		if (left < minimum && fillers.length === 0) {
			const borrowed = Math.min(tail, minimum - left);
			tail -= borrowed;
			left += borrowed;
		}
		const fits = choices.filter((moment) => moment.frames >= left);
		const longest = Math.max(...choices.map((moment) => moment.frames));
		const choice = (
			fits.length > 0 ? fits : choices.filter((moment) => moment.frames === longest)
		).reduce((best, moment) =>
			Math.abs(moment.start - at) < Math.abs(best.start - at) ? moment : best
		);
		const frames = Math.min(left, choice.frames);
		const start = choice.start + ((choice.frames - frames) / 2) * secondsPerFrame;
		fillers.push({ start, frames });
		take(start, frames);
		left -= frames;
	}
	return { tail, fillers, head, missing: left };
}
