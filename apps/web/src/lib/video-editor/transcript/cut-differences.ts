/*
 * What listening again to a finished cut heard differently from the transcript, near the cuts.
 * Away from a cut nothing changed, so a difference there is the recogniser's and is left out. Pure.
 */

/** A word at sequence seconds. */
export interface SpokenWord {
	text: string;
	start: number;
	end: number;
}

/** Where the recording jumps: a moment, or a pause with a cut on both sides. */
export interface CutPlace {
	start: number;
	end: number;
}

export interface CutDifference {
	atSeconds: number;
	/** The words the transcript has there, the ones that differ in brackets. */
	expected: string;
	heard: string;
}

export interface CutClip {
	mediaId: string;
	/** Sequence seconds. */
	start: number;
	end: number;
	/** Source seconds played at `start` and at `end`. */
	sourceStart: number;
	sourceEnd: number;
}

/** Words this far around a cut are lined up, so the ones beside it find their partner. */
const CONTEXT_SECONDS = 4;
/** A word this close to a cut may have been touched by it: word times drift by about this much. */
const NEAR_SECONDS = 0.2;
/** Two recognised words further apart than this are never the same word. */
const SAME_WORD_SECONDS = 1.2;
const WORDS_AROUND = 2;
const CONTINUOUS_SECONDS = 0.02;

const middle = (word: SpokenWord) => (word.start + word.end) / 2;
const letters = (words: readonly SpokenWord[]) =>
	words
		.map((word) => word.text)
		.join('')
		.normalize('NFD')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, '');

/** Cuts the words can have been hurt by. A split that plays straight on is not one. */
export function cutPlaces(clips: readonly CutClip[], words: readonly SpokenWord[]): CutPlace[] {
	const starts = new Map(clips.map((clip) => [Math.round(clip.start * 1000), clip]));
	const continues = new Set(
		clips.flatMap((clip) => {
			const next = starts.get(Math.round(clip.end * 1000));
			return next?.mediaId === clip.mediaId &&
				Math.abs(next.sourceStart - clip.sourceEnd) < CONTINUOUS_SECONDS
				? [Math.round(clip.end * 1000)]
				: [];
		})
	);
	const moments = [
		...new Set(clips.flatMap((clip) => [clip.start, clip.end].map((at) => Math.round(at * 1000))))
	]
		.filter((at) => !continues.has(at))
		.sort((left, right) => left - right)
		.map((at) => at / 1000);
	const places: CutPlace[] = [];
	const middles = words.map(middle).sort((left, right) => left - right);
	let next = 0;
	for (const at of moments) {
		const last = places.at(-1);
		while (next < middles.length && middles[next]! < (last?.end ?? 0)) next += 1;
		if (last && !(middles[next]! < at)) last.end = at;
		else places.push({ start: at, end: at });
	}
	return places;
}

function editDistance(left: string, right: string): number {
	let row = Array.from({ length: right.length + 1 }, (_, index) => index);
	for (let i = 1; i <= left.length; i += 1) {
		const next = [i];
		for (let j = 1; j <= right.length; j += 1)
			next[j] = Math.min(
				row[j]! + 1,
				next[j - 1]! + 1,
				row[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1)
			);
		row = next;
	}
	return row[right.length]!;
}

interface Pair {
	expected?: SpokenWord;
	heard?: SpokenWord;
}

/** Line both up by what the words sound like, keeping their order. */
function align(expected: readonly SpokenWord[], heard: readonly SpokenWord[]): Pair[] {
	const cost = (left: SpokenWord, right: SpokenWord) => {
		if (Math.abs(middle(left) - middle(right)) > SAME_WORD_SECONDS) return Infinity;
		const a = letters([left]);
		const b = letters([right]);
		return a === b ? 0 : 0.4 + editDistance(a, b) / Math.max(a.length, b.length, 1);
	};
	const width = heard.length + 1;
	const best = new Float64Array((expected.length + 1) * width);
	const step = new Uint8Array(best.length);
	for (let i = expected.length; i >= 0; i -= 1) {
		for (let j = heard.length; j >= 0; j -= 1) {
			const at = i * width + j;
			if (i === expected.length && j === heard.length) continue;
			const both =
				i < expected.length && j < heard.length
					? cost(expected[i]!, heard[j]!) + best[at + width + 1]!
					: Infinity;
			const missing = i < expected.length ? 0.8 + best[at + width]! : Infinity;
			const extra = j < heard.length ? 0.8 + best[at + 1]! : Infinity;
			best[at] = Math.min(both, missing, extra);
			step[at] = best[at] === both ? 0 : best[at] === missing ? 1 : 2;
		}
	}
	const pairs: Pair[] = [];
	for (let i = 0, j = 0; i < expected.length || j < heard.length;) {
		const taken = step[i * width + j]!;
		pairs.push({
			...(taken !== 2 && { expected: expected[i++] }),
			...(taken !== 1 && { heard: heard[j++] })
		});
	}
	return pairs;
}

/** Words whose middle lies in a range. `words` are in order. */
function within(words: readonly SpokenWord[], from: number, to: number): SpokenWord[] {
	let low = 0;
	let high = words.length;
	while (low < high) {
		const half = (low + high) >> 1;
		if (middle(words[half]!) < from) low = half + 1;
		else high = half;
	}
	let end = low;
	while (end < words.length && middle(words[end]!) <= to) end += 1;
	return words.slice(low, end);
}

export function cutDifferences(input: {
	/** Both in timeline order. */
	expected: readonly SpokenWord[];
	heard: readonly SpokenWord[];
	cuts: readonly CutPlace[];
}): CutDifference[] {
	const found = new Map<string, CutDifference>();
	for (const cut of input.cuts) {
		const range = [cut.start - CONTEXT_SECONDS, cut.end + CONTEXT_SECONDS] as const;
		const pairs = align(within(input.expected, ...range), within(input.heard, ...range));
		const same = pairs.map(
			(pair) => pair.expected && pair.heard && letters([pair.expected]) === letters([pair.heard])
		);
		for (let from = 0; from < pairs.length; from += 1) {
			if (same[from]) continue;
			let to = from;
			while (to < pairs.length && !same[to]) to += 1;
			const run = pairs.slice(from, to);
			const missed = run.flatMap((pair) => pair.expected ?? []);
			const extra = run.flatMap((pair) => pair.heard ?? []);
			const touched = [...missed, ...extra].filter(
				(word) => word.start <= cut.end + NEAR_SECONDS && word.end >= cut.start - NEAR_SECONDS
			);
			if (touched.length > 0 && letters(missed) !== letters(extra)) {
				const start = Math.min(...touched.map((word) => word.start));
				const around = (side: keyof Pair, words: readonly SpokenWord[]) =>
					[
						...pairs.slice(Math.max(0, from - WORDS_AROUND), from).map((pair) => pair[side]?.text),
						`[${words.map((word) => word.text).join(' ')}]`,
						...pairs.slice(to, to + WORDS_AROUND).map((pair) => pair[side]?.text)
					]
						.filter(Boolean)
						.join(' ');
				const key = `${missed[0]?.start}:${extra[0]?.start}`;
				if (!found.has(key))
					found.set(key, {
						atSeconds: Math.round(Math.min(cut.end, Math.max(cut.start, start)) * 100) / 100,
						expected: around('expected', missed),
						heard: around('heard', extra)
					});
			}
			from = to;
		}
	}
	return [...found.values()];
}
