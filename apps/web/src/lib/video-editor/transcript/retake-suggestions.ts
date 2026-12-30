/*
 * Finds the takes of a sentence that someone said again. Works from the end of a recording back to
 * its start, so what an attempt is compared with is always the last take, never one that goes too.
 *
 * An attempt goes only when the words after it say the same again: its words are aligned with the
 * later take, allowing for other spellings, numbers written as words and small rewording. What the
 * later take does not repeat decides: nothing much makes the choice sure, some makes it a question
 * for whoever edits, a lot means these are two different sentences.
 */
import type { TranscriptSourceWord } from './speech-cleanup';

/** Most words in one attempt, and between it and the take that replaces it. */
const MAX_ATTEMPT_WORDS = 90;
/** A later take may use this many more words than the attempt it replaces. */
const EXTRA_TAKE_WORDS = 8;
/** Whisper word timings can overlap by a few hundredths; that is still one run of speech. */
const WORD_OVERLAP_TOLERANCE_SECONDS = 0.1;
const RESTART_PADDING_SECONDS = 0.08;
/** A restart follows a breath of at least this, or a boundary the transcript punctuates. */
const RESTART_PAUSE_SECONDS = 0.3;
/** Someone who stops talking this long inside a sentence gave up on it. */
const ABANDONED_PAUSE_SECONDS = 0.7;
/** Weight of a short word such as "de" or "the" beside a longer one. */
const SHORT_WORD_WEIGHT = 0.3;
const MAX_DOUBTFUL_LOSS = 0.4;
const MIN_SURE_MATCH = 1.8;
const LONG_TAKE_MATCH = 7;
/** A shorter phrase that ends one sentence and starts the next is how people link the two. */
const MIN_MID_SENTENCE_MATCH = 4;
const MIN_DOUBTFUL_MATCH = 1.2;
const MIN_PHRASE_MATCH = 2.5;
const MAX_NOTE_WORDS = 10;
const SENTENCE_END = /[.!?…。！？]["'”’)]*$/u;
const CLAUSE_END = /[,;:.!?…、，。！？]["'”’)]*$/u;

export interface RetakeSuggestion {
	id: string;
	mediaId: string;
	sourceItemId: string;
	/** Source seconds of the attempt that goes. */
	start: number;
	end: number;
	/** What goes, without the words after it that no take says again. */
	repeatedText: string;
	/** Whether it can go without anyone reading it. */
	sure: boolean;
	/** Why, in a few words an agent or a person can check. */
	why: string;
	/** Word ids of the attempt, and of the take that stays. */
	wordIds: string[];
	keepWordIds: string[];
}

/** Small numbers people say and transcripts write either way, in Portuguese, Spanish and English. */
const NUMBER_WORDS = new Map(
	Object.entries({
		0: 'zero cero',
		1: 'one',
		2: 'dois duas dos two',
		3: 'tres three',
		4: 'quatro cuatro four',
		5: 'cinco five',
		6: 'seis six',
		7: 'sete siete seven',
		8: 'oito ocho eight',
		9: 'nove nueve nine',
		10: 'dez diez ten',
		11: 'onze once eleven',
		12: 'doze doce twelve',
		20: 'vinte veinte twenty',
		30: 'trinta treinta thirty',
		40: 'quarenta cuarenta forty',
		50: 'cinquenta cincuenta fifty',
		100: 'cem cien hundred',
		1000: 'mil thousand'
	}).flatMap(([digits, words]) => words.split(' ').map((word) => [word, digits] as const))
);
const ONE = new Set(['1', 'um', 'uma', 'un', 'una', 'uno', 'an']);
const NEGATIONS = new Set(
	'nao nem nunca sem no ni nunca sin not never without dont doesnt isnt cant wont'.split(' ')
);
/** Small words of grammar. Any other word counts in full, however short: "oak" is not "the". */
const GRAMMAR_WORDS = new Set(
	(
		'a o e as os um uma de do da dos das no na nos nas em ao aos ou se que por com ja so ha ' +
		'eu tu ele ela me te lhe foi ser sao era vai tem teu tua seu sua meu isto ' +
		'el la los las un una lo le al del en y u es su sus tu mi con son ' +
		'the an and or of to in on at is it its as by for was are be we you he she i so if my our ' +
		'that this'
	).split(' ')
);
/** Words that link sentences or belong to a number, and carry nothing that would be lost. */
const LINKING_WORDS = new Set(
	(
		'entao depois portanto assim agora entonces despues luego ahora then well now okay ' +
		'actually sorry wait desculpa desculpem perdon perdona cento ciento percent'
	).split(' ')
);
/** What people say to whoever edits, never to the audience. */
const EDITOR_NOTES = [
	'apaga aquilo',
	'apaga isto',
	'apaga isso',
	'corta aquilo',
	'corta isto',
	'corta isso',
	'vou repetir',
	'deixa me repetir',
	'vou dar uma pausa',
	'ok continuando',
	'enganei me',
	'borra eso',
	'corta eso',
	'corta esto',
	'voy a repetir',
	'dejame repetir',
	'cut that',
	'scratch that',
	'delete that',
	'let me say that again',
	'let me start over',
	'let me start again',
	'let me try that again',
	'let me redo that'
].map((note) => note.split(' '));

function plain(text: string): string {
	return text
		.toLowerCase()
		.normalize('NFD')
		.replace(/[^\p{L}\p{N}]+/gu, '');
}

/** How a word sounds more than how it is written, so two spellings of a term meet. */
function soundKey(text: string): string {
	const folded = plain(text);
	const digits = NUMBER_WORDS.get(folded);
	if (digits) return digits;
	if (/\p{N}/u.test(folded)) return folded;
	return folded
		.replace(/ph/g, 'f')
		.replace(/[ckq]u?(?=[aeiou])|[ckq]/g, 'k')
		.replace(/[zx]/g, 's')
		.replace(/y/g, 'i')
		.replace(/w/g, 'u')
		.replace(/(?!^)h/g, '')
		.replace(/(.)\1+/gu, '$1');
}

function editDistanceAtMost(left: string, right: string, limit: number): boolean {
	if (Math.abs(left.length - right.length) > limit) return false;
	let row = Array.from({ length: right.length + 1 }, (_, index) => index);
	for (let i = 1; i <= left.length; i += 1) {
		const next = [i];
		let best = i;
		for (let j = 1; j <= right.length; j += 1) {
			const cost = left[i - 1] === right[j - 1] ? 0 : 1;
			const value = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + cost);
			next.push(value);
			if (value < best) best = value;
		}
		if (best > limit) return false;
		row = next;
	}
	return row[right.length]! <= limit;
}

/**
 * Two spellings or forms of one word. The first letter has to agree: it is what tells "interno"
 * from "externo" and "valid" from "invalid". Numbers and short names have to be the same.
 */
function similar(left: string, right: string): boolean {
	if (left === right) return true;
	if (left === '1' || right === '1') return ONE.has(left) && ONE.has(right);
	const length = Math.max(left.length, right.length);
	if (length < 4 || left[0] !== right[0] || /\p{N}/u.test(left + right)) return false;
	let shared = 1;
	while (shared < length && left[shared] === right[shared]) shared += 1;
	if (shared >= Math.max(4, length * 0.6)) return true;
	return editDistanceAtMost(left, right, Math.max(1, Math.floor(length * 0.34)));
}

interface Run {
	words: TranscriptSourceWord[];
	keys: string[];
	/** A number per different key, and the answers of `similar` for pairs of them. */
	ids: Int32Array;
	alike: Map<number, boolean>;
	/** How often each different key is said. */
	uses: Int32Array;
	/** First letter of each key. */
	letters: Uint32Array;
	weights: Float64Array;
	/** Quiet seconds before each word. */
	gaps: Float64Array;
	/** Words spoken to whoever edits. */
	notes: Uint8Array;
	/** 1 once a word belongs to a take that goes. */
	gone: Uint8Array;
}

/** `similar` for two words of a run. */
function agree(run: Run, left: number, right: number): boolean {
	const a = run.ids[left]!;
	const b = run.ids[right]!;
	if (a === b) return true;
	const pair = a * run.ids.length + b;
	let answer = run.alike.get(pair);
	if (answer === undefined) {
		answer = similar(run.keys[left]!, run.keys[right]!);
		run.alike.set(pair, answer);
	}
	return answer;
}

/**
 * Two words that are alike and still say different things: "filho" and "filha", or two words the
 * recording uses more than once each. A word the model misheard is rarely misheard twice.
 */
function mayDiffer(run: Run, left: number, right: number): boolean {
	const a = run.keys[left]!;
	const b = run.keys[right]!;
	return (
		(a.slice(0, -1) === b.slice(0, -1) && /[oa]$/.test(a) && /[oa]$/.test(b)) ||
		(run.uses[run.ids[left]!]! > 1 && run.uses[run.ids[right]!]! > 1)
	);
}

/** Words of one clip that play forward, whatever the quiet between them. */
function sourceRuns(words: readonly TranscriptSourceWord[]): TranscriptSourceWord[][] {
	const runs: TranscriptSourceWord[][] = [];
	for (const instance of Map.groupBy(
		words.filter((word) => word.sourceItemId),
		(word) => `${word.mediaId}\0${word.sourceItemId}`
	).values()) {
		let run: TranscriptSourceWord[] = [];
		for (const word of instance) {
			const previous = run.at(-1);
			const usable = word.start >= 0 && word.end > word.start && plain(word.text) !== '';
			if (!usable || (previous && word.start < previous.end - WORD_OVERLAP_TOLERANCE_SECONDS)) {
				if (run.length) runs.push(run);
				run = [];
			}
			if (usable) run.push(word);
		}
		if (run.length) runs.push(run);
	}
	return runs;
}

function prepareRun(words: TranscriptSourceWord[]): Run {
	const plains = words.map((word) => plain(word.text));
	const keys = words.map((word) => soundKey(word.text));
	const weights = Float64Array.from(words, (word, index) =>
		GRAMMAR_WORDS.has(plains[index]!) && !/^\p{Lu}{2}/u.test(word.text)
			? SHORT_WORD_WEIGHT
			: LINKING_WORDS.has(plains[index]!)
				? SHORT_WORD_WEIGHT
				: 1
	);
	const gaps = Float64Array.from(words, (word, index) =>
		index === 0 ? Number.POSITIVE_INFINITY : word.start - words[index - 1]!.end
	);
	const notes = new Uint8Array(words.length);
	for (let index = 0; index < words.length; index += 1)
		for (const note of EDITOR_NOTES)
			if (note.every((part, offset) => plains[index + offset] === part)) {
				notes.fill(1, index, index + note.length);
				break;
			}
	const known = new Map<string, number>();
	const ids = Int32Array.from(keys, (key) => {
		const id = known.get(key) ?? known.size;
		known.set(key, id);
		return id;
	});
	const uses = new Int32Array(known.size);
	for (const id of ids) uses[id]! += 1;
	const letters = Uint32Array.from(keys, (key) => key.codePointAt(0)!);
	const alike = new Map<number, boolean>();
	return {
		words,
		keys,
		ids,
		alike,
		uses,
		letters,
		weights,
		gaps,
		notes,
		gone: new Uint8Array(words.length)
	};
}

interface Alignment {
	/** Share of the attempt's weight that the other take does not say. */
	loss: number;
	matched: number;
	/** Indexes of words only the attempt has, without short ones. */
	lost: number[];
	/** How many words, short ones aside, only the other take has before the last one they share. */
	added: number;
	/** How many shared words are spelled differently. */
	respelled: number;
	/** Changes that can turn a sentence into another one: a number, a "not". */
	meaning: boolean;
	/** Positions after the last shared word. */
	attemptEnd: number;
	takeEnd: number;
}

const DELETE = 1;
const INSERT = 2;
const MATCH = 3;
const JOIN_ATTEMPT = 4;
const JOIN_TAKE = 5;
const MIN_EXACT_SHARE = 0.35;
const INSERT_COST = 0.35;
const RESPELLED_COST = 0.1;

/**
 * Aligns the whole attempt with the start of the take; both are indexes into the run. Null as soon
 * as too much of the attempt is missing from the take.
 */
function align(run: Run, attempt: readonly number[], take: readonly number[]): Alignment | null {
	const { keys, weights, notes, letters, ids } = run;
	const n = attempt.length;
	const m = take.length;
	const width = m + 1;
	const costs = new Float64Array((n + 1) * width);
	const steps = new Uint8Array((n + 1) * width);
	const weightOf = (index: number) => (notes[index] ? 0 : weights[index]!);
	let total = 0;
	for (const index of attempt) total += weightOf(index);
	// Most pairs share a few short words and nothing else: see that without aligning them.
	const inTake = new Set(take.map((index) => ids[index]!));
	let exact = 0;
	for (const index of attempt) if (inTake.has(ids[index]!)) exact += weightOf(index);
	if (exact < total * MIN_EXACT_SHARE) return null;
	const hopeless = total * MAX_DOUBTFUL_LOSS + 1.5;
	// "piggy backing" and "piggybacking" are one word written two ways.
	const joined = (words: readonly number[]) =>
		words.map((index, at) => (at === 0 ? '' : keys[words[at - 1]!]! + keys[index]!));
	const attemptPairs = joined(attempt);
	const takePairs = joined(take);
	for (let j = 1; j <= m; j += 1) {
		costs[j] = costs[j - 1]! + weights[take[j - 1]!]! * INSERT_COST;
		steps[j] = INSERT;
	}
	for (let i = 1; i <= n; i += 1) {
		const a = attempt[i - 1]!;
		const weight = weightOf(a);
		costs[i * width] = costs[(i - 1) * width]! + weight;
		steps[i * width] = DELETE;
		let lowest = costs[i * width]!;
		for (let j = 1; j <= m; j += 1) {
			const b = take[j - 1]!;
			const at = i * width + j;
			let cost = costs[at - width]! + weight;
			let step = DELETE;
			const insert = costs[at - 1]! + weights[b]! * INSERT_COST;
			if (insert < cost) {
				cost = insert;
				step = INSERT;
			}
			const same = ids[a] === ids[b];
			const match = costs[at - width - 1]! + (same ? 0 : RESPELLED_COST);
			if (match < cost && (same || agree(run, a, b))) {
				cost = match;
				step = MATCH;
			}
			if (i > 1 && letters[attempt[i - 2]!] === letters[b] && keys[b]!.length > 5) {
				const pair = costs[at - 2 * width - 1]! + RESPELLED_COST;
				if (pair < cost && similar(attemptPairs[i - 1]!, keys[b]!)) {
					cost = pair;
					step = JOIN_ATTEMPT;
				}
			}
			if (j > 1 && letters[take[j - 2]!] === letters[a] && keys[a]!.length > 5) {
				const pair = costs[at - width - 2]! + RESPELLED_COST;
				if (pair < cost && similar(keys[a]!, takePairs[j - 1]!)) {
					cost = pair;
					step = JOIN_TAKE;
				}
			}
			costs[at] = cost;
			steps[at] = step;
			if (cost < lowest) lowest = cost;
		}
		if (lowest > hopeless) return null;
	}
	let j = 0;
	for (let end = 1; end <= m; end += 1)
		if (costs[n * width + end]! < costs[n * width + j]! - 1e-9) j = end;
	const takeEnd = j;
	let attemptEnd = 0;
	let i = n;
	let missing = 0;
	let added = 0;
	let respelled = 0;
	let meaning = false;
	const lost: number[] = [];
	const changesMeaning = (index: number) =>
		/^\d/.test(keys[index]!) || NEGATIONS.has(plain(run.words[index]!.text));
	while (i > 0 || j > 0) {
		const step = steps[i * width + j]!;
		if (step === DELETE) {
			const index = attempt[(i -= 1)]!;
			missing += weightOf(index);
			if (weightOf(index) > 0 && changesMeaning(index)) meaning = true;
			if (weightOf(index) > SHORT_WORD_WEIGHT) lost.unshift(index);
		} else if (step === INSERT) {
			const index = take[(j -= 1)]!;
			if (weights[index]! > SHORT_WORD_WEIGHT) added += 1;
			if (NEGATIONS.has(plain(run.words[index]!.text))) meaning = true;
		} else {
			const [a, b] = [attempt[i - 1]!, take[j - 1]!];
			if (step !== MATCH || ids[a] !== ids[b]) {
				respelled += 1;
				if (step === MATCH && weights[a]! > SHORT_WORD_WEIGHT && mayDiffer(run, a, b))
					meaning = true;
			}
			attemptEnd ||= i;
			i -= step === JOIN_ATTEMPT ? 2 : 1;
			j -= step === JOIN_TAKE ? 2 : 1;
		}
	}
	return {
		loss: total > 0 ? missing / total : 1,
		matched: total - missing,
		lost,
		added,
		respelled,
		meaning,
		attemptEnd,
		takeEnd
	};
}

/** The next words still there from an index on. */
function remaining(run: Run, from: number, count: number): number[] {
	const result: number[] = [];
	for (let index = from; index < run.words.length && result.length < count; index += 1)
		if (!run.gone[index]) result.push(index);
	return result;
}

function isRestart(run: Run, index: number): boolean {
	return (
		run.gaps[index]! >= RESTART_PAUSE_SECONDS ||
		CLAUSE_END.test(run.words[index - 1]?.text ?? '') ||
		run.notes[index - 1] === 1
	);
}

const BACK_STEPS = [
	[1, 1],
	[2, 2],
	[1, 2],
	[2, 1],
	[3, 3],
	[1, 3],
	[3, 1]
] as const;

interface Choice {
	attempt: number[];
	/** Last word of the attempt that is said again. */
	repeatedTo: number;
	keep: number[];
	sure: boolean;
	why: string;
	score: number;
}

const quoted = (run: Run, indexes: readonly number[]) =>
	indexes.map((index) => run.words[index]!.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}%]+$/gu, ''));

/** Whether the words from one index on are the first take of what comes again at another. */
function compare(run: Run, attempt: number[], restart: number): Choice | null {
	const take = remaining(run, restart, Math.ceil(attempt.length * 1.4) + EXTRA_TAKE_WORDS);
	const result = align(run, attempt, take);
	if (!result || result.loss > MAX_DOUBTFUL_LOSS || result.matched < MIN_DOUBTFUL_MATCH)
		return null;
	// Two or three words that come again among others are two sentences about one thing.
	if (result.matched < MIN_PHRASE_MATCH && result.added > 0) return null;
	// One extra word makes a short sentence another one and a long one a better take.
	const same =
		result.lost.length === 0 &&
		result.added <= (result.matched >= LONG_TAKE_MATCH ? result.matched * 0.15 : 0);
	const exact = same && result.loss === 0 && result.respelled === 0;
	// Words that run on without a breath repeat by design more often than by mistake.
	if (attempt.length < 2 || (!isRestart(run, restart) && !(exact && attempt.length >= 3)))
		return null;
	const keep = take.slice(0, Math.max(1, result.takeEnd));
	const sure =
		same &&
		!result.meaning &&
		attempt.length >= 3 &&
		result.matched >= MIN_SURE_MATCH &&
		result.respelled <= Math.max(1, result.matched * 0.25) &&
		(isRestart(run, attempt[0]!) ||
			result.matched >= MIN_MID_SENTENCE_MATCH ||
			// Stopped inside a clause: that is no way to end one sentence and start the next.
			(result.matched >= MIN_PHRASE_MATCH && !CLAUSE_END.test(run.words[restart - 1]!.text)));
	const only = quoted(run, result.lost);
	const why = only.length
		? `only said here: ${only.slice(0, 6).join(', ')}${only.length > 6 ? ', …' : ''}`
		: result.meaning
			? 'said again, but one word may mean something else'
			: exact
				? 'said again word for word'
				: result.added === 0
					? 'said again, almost the same words'
					: 'said again with more words';
	return {
		attempt,
		repeatedTo: attempt[result.attemptEnd - 1]!,
		keep,
		sure,
		why,
		score: result.matched * (1 - 2 * result.loss) + (sure ? 100 : 0)
	};
}

/**
 * A later take that stops early while the one before it is whole: the later one goes. `attempt`
 * runs up to the restart; the broken take ends at the next breath or sentence end.
 */
function brokenTake(run: Run, attempt: number[], restart: number): Choice | null {
	const broken: number[] = [];
	for (const index of remaining(run, restart, attempt.length)) {
		if (broken.length > 0 && run.gaps[index]! >= ABANDONED_PAUSE_SECONDS) break;
		broken.push(index);
		if (SENTENCE_END.test(run.words[index]!.text)) break;
	}
	const last = broken.at(-1)!;
	const whole = attempt.at(-1)!;
	const next = remaining(run, last + 1, 1)[0];
	if (
		broken.length < 4 ||
		next === undefined ||
		// A breath inside a sentence goes on in lower case.
		!(SENTENCE_END.test(run.words[last]!.text) || /^\p{Lu}/u.test(run.words[next]!.text)) ||
		!isRestart(run, restart) ||
		!isRestart(run, attempt[0]!) ||
		!SENTENCE_END.test(run.words[whole]!.text)
	)
		return null;
	const result = align(run, broken, attempt);
	const unsaid = attempt.slice(result?.takeEnd);
	if (
		!result ||
		result.lost.length > 0 ||
		result.added > 0 ||
		result.meaning ||
		result.matched < MIN_SURE_MATCH ||
		unsaid.filter((index) => run.weights[index]! > SHORT_WORD_WEIGHT).length < 2
	)
		return null;
	return {
		attempt: broken,
		repeatedTo: last,
		keep: attempt,
		sure: false,
		why: 'stops early, the take before it is whole',
		score: result.matched
	};
}

/** Short sentences spoken to whoever edits, such as "cut that". */
function editorNotes(run: Run): Choice[] {
	const notes: Choice[] = [];
	for (let index = 0; index < run.words.length; index += 1) {
		if (!run.notes[index] || run.gone[index]) continue;
		let from = index;
		const starts = (at: number) =>
			run.gaps[at]! >= RESTART_PAUSE_SECONDS || CLAUSE_END.test(run.words[at - 1]?.text ?? '');
		while (from > 0 && !starts(from) && index - from < MAX_NOTE_WORDS) from -= 1;
		let to = index;
		while (
			to + 1 < run.words.length &&
			(run.notes[to + 1] || !starts(to + 1)) &&
			to - from < MAX_NOTE_WORDS
		)
			to += 1;
		const attempt = remaining(run, from, to - from + 1).filter((each) => each <= to);
		notes.push({
			attempt,
			repeatedTo: to,
			keep: [],
			sure: false,
			why: 'sounds like a note to the editor',
			score: 0
		});
		index = to;
	}
	return notes;
}

/** Suggest the takes that go, with the one that stays, in the order they are spoken. */
export function suggestRetakes(words: readonly TranscriptSourceWord[]): RetakeSuggestion[] {
	return sourceRuns(words).flatMap((run) => retakesInRun(prepareRun(run)));
}

function retakesInRun(run: Run): RetakeSuggestion[] {
	const { words, keys, gone } = run;
	/** Places of each word key to the right of the current one, nearest last. */
	const places = new Map<string, number[]>();
	const found: Choice[] = [];
	/** Pairs of starts already compared since the last take went. */
	const judged = new Map<number, Choice | null>();
	for (let index = words.length - 1; index >= 0; index -= 1) {
		const key = keys[index]!;
		const later = places.get(key);
		let best: Choice | null = null;
		if (later) {
			const ahead = remaining(run, index, MAX_ATTEMPT_WORDS + 1);
			for (let place = later.length - 1; place >= 0; place -= 1) {
				const restart = later[place]!;
				if (gone[restart]) continue;
				const length = ahead.indexOf(restart);
				if (length < 0) break;
				if (length < 2 || !startsAlike(run, index, restart)) continue;
				for (const starts of takeStarts(run, index, restart)) {
					const id = starts.attempt * words.length + starts.take;
					let choice = judged.get(id);
					if (choice === undefined) {
						const attempt = remaining(run, starts.attempt, MAX_ATTEMPT_WORDS).filter(
							(each) => each < starts.take
						);
						choice = compare(run, attempt, starts.take);
						if (!choice?.sure) choice = brokenTake(run, attempt, starts.take) ?? choice;
						judged.set(id, choice);
					}
					if (choice && (!best || choice.score > best.score)) best = choice;
				}
			}
		}
		if (best) {
			for (const each of best.attempt) gone[each] = 1;
			found.push(best);
			judged.clear();
		}
		if (later) later.push(index);
		else places.set(key, [index]);
	}
	found.push(...editorNotes(run));
	const owner = new Map<number, Choice>();
	for (const choice of found) for (const each of choice.attempt) owner.set(each, choice);
	// A take is only as sure as what goes inside it and between it and the one that stays: turning
	// that down would leave the end of one attempt beside the start of another.
	for (const choice of found) {
		const until = Math.max(choice.attempt.at(-1)! + 1, choice.keep[0] ?? 0);
		for (let index = choice.attempt[0]!; choice.sure && index < until; index += 1)
			if (owner.get(index)?.sure === false) choice.sure = false;
	}
	const spans = found
		.map((choice) => ({ ...choice, from: choice.attempt[0]!, to: choice.attempt.at(-1)! }))
		.toSorted((left, right) => left.from - right.from || right.to - left.to);
	const result: RetakeSuggestion[] = [];
	let covered = -1;
	for (const choice of spans) {
		// A stutter inside a take that goes anyway needs no line of its own.
		if (choice.to <= covered) continue;
		if (choice.sure) covered = choice.to;
		// The take it was compared with may have gone in favour of another one since.
		let keep = choice.keep;
		for (let next = owner.get(keep[0] ?? -1); next && next.keep !== keep;) {
			keep = next.keep;
			next = owner.get(keep[0] ?? -1);
		}
		const first = words[choice.from]!;
		const last = words[choice.to]!;
		const next = words[choice.to + 1];
		const going = words.slice(choice.from, choice.to + 1);
		result.push({
			id: `${first.sourceItemId}:${first.id}:${next?.id ?? ''}`,
			mediaId: first.mediaId,
			sourceItemId: first.sourceItemId,
			start: first.start,
			end: next ? Math.max(last.end, next.start - RESTART_PADDING_SECONDS) : last.end,
			repeatedText: words
				.slice(choice.from, choice.repeatedTo + 1)
				.map((word) => word.text)
				.join(' '),
			sure: choice.sure,
			why: choice.why,
			wordIds: going.map((word) => word.id),
			keepWordIds: keep.map((each) => words[each]!.id)
		});
	}
	return result;
}

/** Both places go on with the same words, give or take one. */
function startsAlike(run: Run, left: number, right: number): boolean {
	const after = remaining(run, right + 1, 2);
	return remaining(run, left + 1, 2).some((word) => after.some((other) => agree(run, word, other)));
}

/** The word before an index that is still there, or -1. */
function previous(run: Run, index: number): number {
	let at = index - 1;
	while (at >= 0 && run.gone[at]) at -= 1;
	return at;
}

interface TakeStarts {
	attempt: number;
	take: number;
}

/**
 * Two places that say the same can lie in the middle of both takes. Go back in step towards where
 * both begin, over words that one of them has more or that differ, and give every pair on the way
 * where the later one starts after a breath.
 */
function takeStarts(run: Run, left: number, right: number): TakeStarts[] {
	const starts: TakeStarts[] = [];
	let attempt = left;
	let take = right;
	for (let moved = true; moved;) {
		// "Two ports send…" and then "if two ports send…": the later take begins at its own breath.
		for (let back = take, step = 0; step <= 2 && back > attempt + 1; step += 1) {
			if (isRestart(run, back)) {
				starts.push({ attempt, take: back });
				break;
			}
			back = previous(run, back);
		}
		moved = false;
		for (const [skipLeft, skipRight] of BACK_STEPS) {
			let a = attempt;
			let b = take;
			for (let step = 0; step < skipLeft; step += 1) a = previous(run, a);
			for (let step = 0; step < skipRight; step += 1) b = previous(run, b);
			if (a < 0 || b <= left || !agree(run, a, b)) continue;
			// Two "de" with other words between them are no sign of the same sentence.
			if (skipLeft + skipRight > 2 && run.weights[a]! <= SHORT_WORD_WEIGHT) {
				const [c, d] = [previous(run, a), previous(run, b)];
				if (c < 0 || d <= left || !agree(run, c, d)) continue;
			}
			attempt = a;
			take = b;
			moved = true;
			break;
		}
	}
	// Without a breath only an exact repeat counts, and it starts where the two first agree.
	return starts.length > 0 ? starts : [{ attempt, take }];
}
