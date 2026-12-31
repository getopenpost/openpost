/*
 * The pauses of a recording as it is cut now, and how much of each one stays. A pause lies between
 * two sounds of speech, wherever the transcript says the words end, and may cross cuts. Pure.
 */
import type { TimelineItem } from '../project/types';
import type { SourceRange } from '../timeline/source-range';
import { sourceSecondsToTimelineFrame } from '../timeline/utils/media-item-frames';
import { sourceInterval, type Interval } from './recording-review';
import type { TranscriptSourceWord } from './source-transcript-model';
import { peakDb, type SoundLevels } from './sound-levels';

/** Seconds of quiet that stay, by where the pause is. */
export interface PausePace {
	/** Inside a sentence. */
	inside: number;
	/** After a sentence. */
	sentence: number;
	/** Where the subject changes. */
	topic: number;
}

/**
 * What a carefully edited two hour lecture keeps: about the same after a sentence as inside one,
 * and well over a second where a new subject starts.
 */
export const PAUSE_PACE: PausePace = { inside: 0.3, sentence: 0.35, topic: 1.2 };

/** With less than this between them two words run together, and the start of the second is lost. */
const LEAST_KEPT_SECONDS = 0.1;

/** Quiet left before the first and after the last word. */
const LEAD_IN_SECONDS = 0.2;
const LEAD_OUT_SECONDS = 0.3;

/** Sound this close to a word belongs to it: a released "t", or the start the transcript missed. */
const JOINED_SECONDS = 0.12;
/** Words are timed late by up to this, and can end this much too early. */
const WORD_EARLY_SECONDS = 0.25;
const WORD_TAIL_SECONDS = 0.35;
/** A word the signal hears nothing of may be spoken softly. This much of it is left alone. */
const SOFT_WORD_SECONDS = 0.6;
const CLICK_SECONDS = 0.06;
/** A rest beside a cut goes with its pause up to this length. A syllable is longer. */
const SCRAP_SECONDS = 0.1;
const LONGEST_BREATH_SECONDS = 0.7;
/** A breath is at least this much softer than speech. */
const BREATH_BELOW_DB = 16;
/** Saving less than this is not worth a jump in the picture. */
const LEAST_CUT_FRAMES = 2;
/** A shorter piece of another take would only flash by. */
const LEAST_PIECE_FRAMES = 4;

/** A new subject needs a real rest in the recording, and some talk since the last one. */
const TOPIC_REST_SECONDS = 0.9;
/** A transcript often misses a full stop. A rest this long before such a word stands in for one. */
const LONG_REST_SECONDS = 2;
const TOPIC_APART_SECONDS = 20;
/** Shorter than this, a full stop is the transcript's and not the speaker's. */
const SENTENCE_REST_SECONDS = 0.25;

export type PausePlace = keyof PausePace | 'start' | 'end';

export interface PausePart extends SourceRange {
	sourceItemId: string;
	/** Timeline frames. */
	from: number;
	to: number;
	reversed: boolean;
}

export interface SpeechPause {
	place: PausePlace;
	fps: number;
	/** Timeline frames. */
	from: number;
	to: number;
	/** Breaths inside it. A cut takes a whole one or leaves it. */
	breaths: readonly Interval[];
	/** Frames beside each word that its own clip plays. */
	roomAfter: number;
	roomBefore: number;
	parts: readonly PausePart[];
	after?: TranscriptSourceWord;
	before?: TranscriptSourceWord;
}

export interface SpeechPausesInput {
	/** Clips that carry speech. Those without words are included. */
	clips: readonly TimelineItem[];
	fps: number;
	words: readonly TranscriptSourceWord[];
	/** Quiet source ranges of a clip. */
	quiet: (clip: TimelineItem) => readonly SourceRange[];
	levels?: (mediaId: string) => SoundLevels | undefined;
	/** Seconds a topic keeps. A cut pause of that length was left by an earlier cleanup. */
	topicSeconds?: number;
}

const SENTENCE_END = /[.!?…。！？]["'”’»)\]]*$/u;
/** No sentence ends in these, whatever the transcript says. */
const NEVER_LAST = new Set(
	(
		'a o e as os um uma de do da dos das no na nos nas em ao aos ou se que por com para pelo pela ' +
		'el la los las un una del al en y con the an and or of to in on at is as by for with from'
	).split(' ')
);
/** How people open a new subject. */
const OPENERS = new Set(
	(
		'agora entao voltando vamos segundo primeiro terceiro proximo passemos ' +
		'ahora entonces volviendo segundo primero tercero siguiente pasemos ' +
		'now so next lets second first third finally back'
	).split(' ')
);
/** These open one too, but also run on inside a sentence. */
const QUESTION_OPENERS = new Set(
	(
		'por porque como quando quanto quantos qual quais imagina outra outro tudo falta resta ' +
		'cuando cuanto cual que why how what when imagine another'
	).split(' ')
);

function plain(text: string): string {
	return text
		.normalize('NFD')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, '');
}

interface Run extends Interval {
	speech: boolean;
}

/** Back-to-back clips of one track. A pause may cross their cuts. */
function laneRuns(clips: readonly TimelineItem[]): TimelineItem[][] {
	const runs: TimelineItem[][] = [];
	for (const lane of Map.groupBy(clips, (clip) => clip.trackId).values()) {
		let end = Number.NaN;
		for (const clip of lane.toSorted((left, right) => left.from - right.from)) {
			if (clip.from === end) runs.at(-1)!.push(clip);
			else runs.push([clip]);
			end = clip.from + clip.durationInFrames;
		}
	}
	return runs;
}

/** Which stretches of a run are speech; the others are quiet, breaths and scraps. */
function soundRuns(
	clips: readonly TimelineItem[],
	words: readonly TranscriptSourceWord[],
	{ fps, quiet, levels }: SpeechPausesInput
): Run[] {
	const first = clips[0]!.from;
	const last = clips.at(-1)!;
	const end = last.from + last.durationInFrames;
	const loud = new Uint8Array(end - first).fill(1);
	for (const clip of clips)
		for (const range of quiet(clip)) {
			const edges = [range.start, range.end].map((seconds) =>
				sourceSecondsToTimelineFrame(clip, seconds, fps)
			);
			const from = Math.max(clip.from, Math.min(...edges));
			const to = Math.min(clip.from + clip.durationInFrames, Math.max(...edges));
			if (to > from) loud.fill(0, from - first, to - first);
		}
	const runs: Run[] = [];
	for (let index = 0; index < loud.length; index += 1) {
		if (!loud[index]) continue;
		const start = index;
		while (index < loud.length && loud[index]) index += 1;
		runs.push({ start: start + first, end: index + first, speech: false });
	}
	const frames = (seconds: number) => Math.round(seconds * fps);
	const length = (run: Interval) => run.end - run.start;
	const peak = (run: Interval) =>
		Math.max(
			-100,
			...clips.flatMap((clip) => {
				const known = clip.mediaId ? levels?.(clip.mediaId) : undefined;
				const from = Math.max(run.start, clip.from);
				const to = Math.min(run.end, clip.from + clip.durationInFrames);
				if (to <= from) return [];
				const range = known && sourceInterval(clip, { start: from, end: to }, fps);
				return [range ? peakDb(known, range) - known.loudDb : 0];
			})
		);
	const soft = runs.map(
		(run) => length(run) <= frames(LONGEST_BREATH_SECONDS) && peak(run) <= -BREATH_BELOW_DB
	);
	const cuts = new Set(clips.flatMap((clip) => [clip.from, clip.from + clip.durationInFrames]));
	cuts.delete(first);
	cuts.delete(end);

	// Each word claims the sounds it plays over, or else the nearest one it may have been timed off.
	const early = frames(WORD_EARLY_SECONDS);
	let low = 0;
	const silent: Run[] = [];
	for (const word of words) {
		const from = word.timelineStartFrame;
		const to = Math.max(from + 1, word.timelineEndFrame);
		while (low < runs.length && runs[low]!.end < from - early) low += 1;
		const near: number[] = [];
		for (let index = low; index < runs.length && runs[index]!.start < to + fps; index += 1)
			near.push(index);
		const over = near.filter((index) => runs[index]!.end > from && runs[index]!.start < to);
		const firm = over.filter((index) => !soft[index]);
		const claimed = firm.length
			? firm
			: over.length
				? over
				: near.filter(
						(index) =>
							runs[index]!.end > from - early && runs[index]!.start < to + frames(WORD_TAIL_SECONDS)
					);
		for (const index of claimed) runs[index]!.speech = true;
		if (claimed.length === 0)
			silent.push({
				start: from,
				end: Math.min(to, from + frames(SOFT_WORD_SECONDS)),
				speech: true
			});
	}
	for (const [index, run] of runs.entries()) {
		if (run.speech || soft[index] || length(run) < frames(CLICK_SECONDS)) continue;
		// A short rest of a word that an earlier cut removed.
		if (length(run) < frames(SCRAP_SECONDS) && (cuts.has(run.start) || cuts.has(run.end))) continue;
		run.speech = true;
	}
	const joined = Math.max(1, frames(JOINED_SECONDS));
	for (let index = 1; index < runs.length; index += 1)
		if (runs[index - 1]!.speech && runs[index]!.start - runs[index - 1]!.end <= joined)
			runs[index]!.speech ||= length(runs[index]!) <= joined || !soft[index];
	for (let index = runs.length - 2; index >= 0; index -= 1)
		if (runs[index + 1]!.speech && runs[index + 1]!.start - runs[index]!.end <= 1)
			runs[index]!.speech = true;
	return [...runs, ...silent].sort((left, right) => left.start - right.start);
}

/** Every pause of the clips, in timeline order. */
export function speechPauses(input: SpeechPausesInput): SpeechPause[] {
	const { fps, topicSeconds = PAUSE_PACE.topic } = input;
	const byClip = Map.groupBy(input.words, (word) => word.sourceItemId);
	const pauses: SpeechPause[] = [];
	for (const clips of laneRuns(input.clips)) {
		const words = clips
			.flatMap((clip) => byClip.get(clip.id) ?? [])
			.sort((left, right) => left.timelineStartFrame - right.timelineStartFrame);
		const runs = soundRuns(clips, words, input);
		const speech = runs.filter((run) => run.speech);
		if (speech.length === 0) continue;
		const first = clips[0]!.from;
		const last = clips.at(-1)!.from + clips.at(-1)!.durationInFrames;
		const gaps: Interval[] = [];
		let end = first;
		for (const run of [...speech, { start: last, end: last }]) {
			if (run.start > end) gaps.push({ start: end, end: run.start });
			end = Math.max(end, run.end);
		}
		let next = 0;
		let clipIndex = 0;
		let runIndex = 0;
		let topicAt = -Infinity;
		for (const gap of gaps) {
			const middle = (gap.start + gap.end) / 2;
			const at = (word: TranscriptSourceWord) =>
				(word.timelineStartFrame + word.timelineEndFrame) / 2;
			while (next < words.length && at(words[next]!) < middle) next += 1;
			const after = gap.start > first ? words[next - 1] : undefined;
			const before = gap.end < last ? words[next] : undefined;
			while (clips[clipIndex]!.from + clips[clipIndex]!.durationInFrames <= gap.start)
				clipIndex += 1;
			const over: TimelineItem[] = [];
			for (let index = clipIndex; index < clips.length && clips[index]!.from < gap.end; index += 1)
				over.push(clips[index]!);
			const parts = over.flatMap((clip): PausePart[] => {
				const from = Math.max(gap.start, clip.from);
				const to = Math.min(gap.end, clip.from + clip.durationInFrames);
				const range = to > from && sourceInterval(clip, { start: from, end: to }, fps);
				return range
					? [{ ...range, sourceItemId: clip.id, from, to, reversed: clip.isReversed === true }]
					: [];
			});
			if (parts.length === 0) continue;
			while (runIndex < runs.length && runs[runIndex]!.end <= gap.start) runIndex += 1;
			const breaths: Interval[] = [];
			for (let index = runIndex; index < runs.length && runs[index]!.start < gap.end; index += 1)
				if (!runs[index]!.speech)
					breaths.push({ start: runs[index]!.start, end: runs[index]!.end });
			const seconds = (gap.end - gap.start) / fps;
			let place: PausePlace = 'inside';
			if (gap.start === first) place = 'start';
			else if (gap.end === last) place = 'end';
			else if (after && before) {
				const stop = SENTENCE_END.test(after.text);
				const ended = !NEVER_LAST.has(plain(after.text)) && seconds >= SENTENCE_REST_SECONDS;
				if (stop && ended) place = 'sentence';
				const opener = plain(before.text);
				const opens =
					OPENERS.has(opener) ||
					(stop && (QUESTION_OPENERS.has(opener) || /[?？]/u.test(after.text)));
				const left =
					parts.length > 1 && Math.abs(seconds - topicSeconds) * fps <= LEAST_CUT_FRAMES + 0.5;
				const rests =
					seconds >= (stop ? TOPIC_REST_SECONDS : LONG_REST_SECONDS) &&
					gap.start - topicAt >= TOPIC_APART_SECONDS * fps;
				if (ended && opens && (left || rests)) place = 'topic';
			}
			if (place === 'topic' || place === 'start') topicAt = gap.end;
			const wordClip = clips.find(
				(clip) => clip.from < gap.start && clip.from + clip.durationInFrames >= gap.start
			);
			const nextClip = parts.at(-1)!.to === gap.end ? over.at(-1) : undefined;
			pauses.push({
				place,
				fps,
				from: gap.start,
				to: gap.end,
				breaths,
				roomAfter: wordClip
					? Math.min(gap.end, wordClip.from + wordClip.durationInFrames) - gap.start
					: 0,
				roomBefore:
					nextClip && nextClip.from + nextClip.durationInFrames > gap.end
						? gap.end - Math.max(gap.start, nextClip.from)
						: 0,
				parts,
				after,
				before
			});
		}
	}
	return pauses.sort((left, right) => left.from - right.from);
}

/** The part of a pause in which no other recording speaks. */
export function narrowedPause(pause: SpeechPause, span: Interval): SpeechPause {
	const from = Math.max(pause.from, span.start);
	const to = Math.min(pause.to, span.end);
	if (from === pause.from && to === pause.to) return pause;
	const parts = pause.parts.flatMap((part): PausePart[] =>
		pauseSourceRanges({ ...pause, parts: [part] }, { start: from, end: to }).map((range) => ({
			...part,
			...range,
			from: Math.max(part.from, from),
			to: Math.min(part.to, to)
		}))
	);
	return {
		...pause,
		from,
		to,
		parts,
		roomAfter: from === pause.from ? Math.min(pause.roomAfter, to - from) : parts[0]!.to - from,
		roomBefore: to === pause.to ? Math.min(pause.roomBefore, to - from) : to - parts.at(-1)!.from
	};
}

/** Whether pauses keep a length by their place instead of one length everywhere. */
export function isPace(keep: number | PausePace | undefined): keep is PausePace {
	return typeof keep === 'object';
}

/** Frames of a pause that stay, for one length everywhere or a pace. */
export function keptFrames(pause: SpeechPause, keep: number | PausePace = PAUSE_PACE): number {
	const seconds = isPace(keep)
		? { ...keep, start: LEAD_IN_SECONDS, end: LEAD_OUT_SECONDS }[pause.place]
		: keep;
	return Math.round(Math.max(LEAST_KEPT_SECONDS, seconds) * pause.fps);
}

export function isLonger(pause: SpeechPause, keep: number): boolean {
	return pause.to - pause.from - keep >= LEAST_CUT_FRAMES;
}

/**
 * The timeline frames that go so at least `keep` frames of a pause stay, or null when it is short
 * enough. The quiet beside the two words stays, half each, and never half a breath.
 */
export function pauseCut(pause: SpeechPause, keep: number): Interval | null {
	const { from, to, breaths, roomAfter, roomBefore } = pause;
	if (!isLonger(pause, keep)) return null;
	const inBreath = (frame: number) =>
		breaths.some(({ start, end }) => start < frame && frame < end);
	const middle = from + Math.ceil(keep / 2);
	const best = (fits: (frames: number, room: number) => boolean): Interval | null => {
		let found: Interval | null = null;
		for (let start = from; start <= to - LEAST_CUT_FRAMES; start += 1) {
			if (inBreath(start) || !fits(start - from, roomAfter)) continue;
			let end = Math.min(to, to - keep + start - from);
			while (end > start && (inBreath(end) || !fits(to - end, roomBefore))) end -= 1;
			const gain = end - start - (found ? found.end - found.start : LEAST_CUT_FRAMES - 1);
			if (
				gain > 0 ||
				(gain === 0 && found && Math.abs(start - middle) < Math.abs(found.start - middle))
			)
				found = { start, end };
		}
		return found;
	};
	return (
		best((frames, room) => frames <= room) ??
		best((frames, room) => frames <= room || frames - room >= LEAST_PIECE_FRAMES)
	);
}

/**
 * Everything before the first word, or after the last one, but a short lead: the quiet and any
 * sound that has no word.
 */
export function outerCuts(
	clips: readonly TimelineItem[],
	pauses: readonly SpeechPause[],
	side: 'start' | 'end'
): Array<SourceRange & { sourceItemId: string }> {
	// Nothing is said on the outer side of these, so the innermost one ends at a word that stays.
	const found =
		side === 'start'
			? pauses.findLast((pause) => pause.before && !pause.after)
			: pauses.find((pause) => pause.after && !pause.before);
	const run =
		found &&
		laneRuns(clips).find((items) => items.some(({ id }) => id === found.parts[0]!.sourceItemId));
	if (!run) return [];
	const lead = Math.round((side === 'start' ? LEAD_IN_SECONDS : LEAD_OUT_SECONDS) * found.fps);
	const last = run.at(-1)!;
	const cut =
		side === 'start'
			? { start: run[0]!.from, end: Math.max(found.from, found.to - lead) }
			: { start: Math.min(found.to, found.from + lead), end: last.from + last.durationInFrames };
	return run.flatMap((clip) => {
		const start = Math.max(cut.start, clip.from);
		const end = Math.min(cut.end, clip.from + clip.durationInFrames);
		const range = end > start && sourceInterval(clip, { start, end }, found.fps);
		return range ? [{ ...range, sourceItemId: clip.id }] : [];
	});
}

/** Source ranges of the clips a pause crosses, for frames of it. */
export function pauseSourceRanges(
	pause: SpeechPause,
	frames: Interval
): Array<SourceRange & { sourceItemId: string }> {
	return pause.parts.flatMap((part) => {
		const from = Math.max(frames.start, part.from);
		const to = Math.min(frames.end, part.to);
		if (to <= from) return [];
		const rate = (part.end - part.start) / (part.to - part.from);
		const [start, end] = part.reversed
			? [part.end - (to - part.from) * rate, part.end - (from - part.from) * rate]
			: [part.start + (from - part.from) * rate, part.start + (to - part.from) * rate];
		return [{ sourceItemId: part.sourceItemId, start: start!, end: end! }];
	});
}
