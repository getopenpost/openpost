/*
 * Puts transcribed words on the sounds of the recording. Speech models write a word up to a third
 * of a second early or late, and often into the silence beside it. Cutting that silence would
 * take the word out of the transcript, the captions and every later cut while it is still heard.
 * Pure.
 */
import type { SourceRange } from '../timeline/source-range';

interface TimedWord {
	text: string;
	startSeconds: number;
	endSeconds: number;
}

/** A word hears its sound from this far away, before and after its written times. */
const REACH_SECONDS = 0.35;
/** The unwritten start or end of a sound this short belongs to the word beside it. */
const EDGE_SECONDS = 0.2;
/** Less sound than this under a word is the end of another one. */
const LEAST_SOUND_SECONDS = 0.05;
/** The shortest word anyone says. */
const LEAST_WORD_SECONDS = 0.08;

const length = ({ start, end }: SourceRange) => end - start;
const overlap = (left: SourceRange, right: SourceRange) =>
	Math.min(left.end, right.end) - Math.max(left.start, right.start);
const letters = (word: TimedWord) => word.text.replace(/[^\p{L}\p{N}]/gu, '').length || 1;

/** Index of the first sound that ends after a moment. */
function firstAfter(sounds: readonly SourceRange[], seconds: number): number {
	let low = 0;
	let high = sounds.length;
	while (low < high) {
		const half = (low + high) >> 1;
		if (sounds[half]!.end <= seconds) low = half + 1;
		else high = half;
	}
	return low;
}

/**
 * @param words in spoken order
 * @param sounds stretches in which somebody speaks, in order and apart
 */
export function wordsOnSounds<T extends TimedWord>(
	words: readonly T[],
	sounds: readonly SourceRange[]
): T[] {
	const heard = sounds.filter((sound) => length(sound) >= LEAST_SOUND_SECONDS);
	const near = (range: SourceRange, reach: number) => {
		const found: SourceRange[] = [];
		for (let index = firstAfter(heard, range.start - reach); index < heard.length; index += 1) {
			if (heard[index]!.start >= range.end + reach) break;
			found.push(heard[index]!);
		}
		return found;
	};
	// Words that play over a sound lose the silence they were written into.
	const placed = words.map((word): SourceRange | null => {
		const written = { start: word.startSeconds, end: word.endSeconds };
		const under = near(written, 0).filter(
			(sound) => overlap(sound, written) >= LEAST_SOUND_SECONDS
		);
		if (under.length === 0) return null;
		return {
			start: Math.max(written.start, under[0]!.start),
			end: Math.min(written.end, under.at(-1)!.end)
		};
	});
	// Words written into silence take the nearest sound: what is free of it, and a fair share of a
	// neighbour's when that is too little.
	for (const [index, word] of words.entries()) {
		if (placed[index]) continue;
		const written = { start: word.startSeconds, end: word.endSeconds };
		let nextIndex = index + 1;
		while (nextIndex < words.length && !placed[nextIndex]) nextIndex += 1;
		const before = placed[index - 1];
		const after = placed[nextIndex];
		const distance = (range: SourceRange) => Math.max(0, -overlap(range, written));
		const free = near(written, REACH_SECONDS)
			.map((sound) => ({
				start: Math.max(sound.start, before?.end ?? sound.start),
				end: Math.min(sound.end, after?.start ?? sound.end)
			}))
			.filter((range) => length(range) > 0);
		const nearest = [...free, ...(before ? [before] : []), ...(after ? [after] : [])]
			.filter((range) => distance(range) <= REACH_SECONDS)
			.sort((left, right) => distance(left) - distance(right))[0];
		if (!nearest) continue;
		const side =
			before && before.end >= nearest.start && before.start <= nearest.start
				? { at: index - 1, range: before, first: false }
				: after && after.start <= nearest.end
					? { at: nextIndex, range: after, first: true }
					: null;
		if (!side) {
			placed[index] = nearest;
			continue;
		}
		const start = Math.min(side.range.start, nearest.start);
		const end = Math.max(side.range.end, nearest.end);
		const fair = Math.max(
			(end - start) * (letters(word) / (letters(word) + letters(words[side.at]!))),
			Math.min(LEAST_WORD_SECONDS, (end - start) / 2)
		);
		const room = nearest === side.range ? 0 : length(nearest);
		const own = room >= LEAST_WORD_SECONDS ? room : fair;
		const split = side.first ? start + own : end - own;
		placed[index] = side.first ? { start, end: split } : { start: split, end };
		placed[side.at] = side.first ? { start: split, end } : { start, end: split };
	}
	// A sound starts with its first word and ends with its last one.
	for (const [index, range] of placed.entries()) {
		if (!range) continue;
		const sound = heard[firstAfter(heard, range.start)];
		const previous = placed[index - 1]?.end ?? words[index - 1]?.endSeconds ?? -Infinity;
		if (sound && range.start - sound.start <= EDGE_SECONDS && previous <= sound.start)
			range.start = Math.min(range.start, sound.start);
		const last = heard[firstAfter(heard, range.end - 1e-6)];
		const next = placed[index + 1]?.start ?? words[index + 1]?.startSeconds ?? Infinity;
		if (last && last.start < range.end && last.end - range.end <= EDGE_SECONDS && next >= last.end)
			range.end = Math.max(range.end, last.end);
	}
	return words.map((word, index) => {
		const range = placed[index];
		return range &&
			(range.start !== word.startSeconds || range.end !== word.endSeconds) &&
			range.end > range.start
			? { ...word, startSeconds: range.start, endSeconds: range.end }
			: word;
	});
}
