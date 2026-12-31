import { describe, expect, it } from 'vitest';
import { suggestRetakes } from './retake-suggestions.ts';
import type { TranscriptSourceWord } from './source-transcript-model.ts';

/** Spoken words 0.4 s apart. `/` is a breath of 0.6 s, `//` a silence of 40 s. */
function spoken(script: string): TranscriptSourceWord[] {
	const words: TranscriptSourceWord[] = [];
	let time = 0;
	for (const text of script.split(/\s+/)) {
		if (text === '/' || text === '//') {
			time += text === '/' ? 0.6 : 40;
			continue;
		}
		const number = words.length + 1;
		words.push({
			id: `w${number}`,
			mediaId: 'take',
			number,
			sourceItemId: 'clip',
			text,
			start: time,
			end: time + 0.35,
			timelineStartFrame: Math.round(time * 30),
			timelineEndFrame: Math.round((time + 0.35) * 30)
		});
		time += 0.4;
	}
	return words;
}

/** What is left after the sure cuts, and the text of the doubtful ones. */
function edit(script: string) {
	const words = spoken(script);
	const found = suggestRetakes(words);
	const gone = new Set(found.filter((take) => take.sure).flatMap((take) => take.wordIds));
	const textOf = (ids: readonly string[]) =>
		words
			.filter((word) => ids.includes(word.id))
			.map((word) => word.text)
			.join(' ');
	return {
		left: words
			.filter((word) => !gone.has(word.id))
			.map((word) => word.text)
			.join(' '),
		doubtful: found.filter((take) => !take.sure).map((take) => textOf(take.wordIds)),
		why: found.map((take) => take.why),
		stays: found.map((take) => textOf(take.keepWordIds))
	};
}

describe('takes that surely go', () => {
	it.each([
		[
			'a sentence started four times',
			'The garden needs / The garden needs water / The garden needs water every / The garden needs water every single morning.',
			'The garden needs water every single morning.'
		],
		[
			'a restart in the middle of a sentence',
			'Every spring we paint the wooden fence with blue / paint the wooden fence with green colours.',
			// Another colour is another fact, so this one is a question.
			'Every spring we paint the wooden fence with blue paint the wooden fence with green colours.'
		],
		[
			'a restart in the middle that says the same',
			'Every spring we paint the wooden fence / paint the wooden fence before the rain comes.',
			'Every spring we paint the wooden fence before the rain comes.'
		],
		[
			'takes a long silence apart',
			'The baker opens the shop at dawn. // The baker opens the shop at dawn and sells bread.',
			'The baker opens the shop at dawn and sells bread.'
		],
		[
			'terms and numbers the transcript spells in two ways, in Portuguese',
			'O barco leva três caixas de Kubernettes no porão. / O barco leva 3 caixas de Cubernetes no porão, todos os dias.',
			'O barco leva 3 caixas de Cubernetes no porão, todos os dias.'
		],
		[
			'one word written as two',
			'We keep the green house warm in winter. / We keep the greenhouse warm in winter with straw.',
			'We keep the greenhouse warm in winter with straw.'
		],
		[
			'other forms of the words, in Spanish',
			'Los pescadores salieron temprano del puerto / Los pescadores salieron tempranos del puerto y volvieron tarde.',
			'Los pescadores salieron tempranos del puerto y volvieron tarde.'
		],
		[
			'words to the editor between two takes',
			'A padaria abre muito cedo ao domingo. Apaga isto. / A padaria abre muito cedo ao domingo e fecha tarde.',
			'A padaria abre muito cedo ao domingo e fecha tarde.'
		]
	])('%s', (_name, script, left) => {
		expect(edit(script).left).toBe(left);
	});
});

describe('speech that is said only once', () => {
	it.each([
		'The red door opens to the garden. / The blue door opens to the garden.',
		'If the oven is cold, wait ten minutes. / If the oven is hot, start with the bread.',
		'O gato dorme na cama. / O gato não dorme na cama.',
		'Turn left after 200 meters. / Turn left after 300 meters.',
		'No verão a loja abre cedo. / No inverno a loja abre tarde.',
		'Walk down to the old harbour. / The old harbour was built by monks.',
		'Mas que o rio sobe. / Mas que o vento muda de lado.',
		'El tren interno para en la plaza. / El tren externo para en la plaza.',
		'O filho mora perto do rio. / A filha mora perto do rio.',
		'Escolhe o melhor caminho para casa. / Escolhe o menor caminho para casa. / Nem sempre o melhor ganha ao menor.'
	])('stays: %s', (script) => {
		expect(edit(script).left).toBe(script.replaceAll(' / ', ' '));
	});

	it('is never cut because a sentence comes back much later', () => {
		const between = Array.from({ length: 120 }, (_, index) => `topic${index}x`).join(' ');
		const script = `The baker opens the shop at dawn. / ${between}. / The baker opens the shop at dawn.`;
		expect(suggestRetakes(spoken(script))).toEqual([]);
	});
});

describe('takes that need a choice', () => {
	it('names what only the earlier take says', () => {
		const { doubtful, why, stays } = edit(
			'The old bridge carries forty lorries every hour. / The old bridge carries forty buses every hour.'
		);
		expect(doubtful).toEqual(['The old bridge carries forty lorries every hour.']);
		expect(why).toEqual(['only said here: lorries']);
		expect(stays).toEqual(['The old bridge carries forty buses every hour.']);
	});

	it('keeps the last complete take when a later one stops early', () => {
		const { left, doubtful, why } = edit(
			'The museum shows seven paintings from the northern islands. / The museum shows seven paintings... / Now we walk to the station.'
		);
		expect(left).toContain('from the northern islands.');
		expect(doubtful).toEqual(['The museum shows seven paintings...']);
		expect(why).toEqual(['stops early, the take before it is whole']);
	});

	it('asks about a whole attempt when its end needs a choice', () => {
		const { left, doubtful } = edit(
			'The ferry leaves the harbour before noon / and carries mostly apples. / The ferry leaves the harbour before noon and carries mostly pears.'
		);
		expect(left).toContain('and carries mostly apples.');
		expect(doubtful.join(' ')).toBe(
			'The ferry leaves the harbour before noon and carries mostly apples.'
		);
	});

	it('lists a note to the editor', () => {
		expect(
			edit('The soup needs more salt. / Vou dar uma pausa rápida. / Then we add rice.').doubtful
		).toEqual(['Vou dar uma pausa rápida.']);
	});
});

it('compares every take with the last one, not with one that goes too', () => {
	const { left, stays } = edit(
		'The farmer counts his sheep twice. / The farmer counts his / The farmer counts his sheep twice every evening.'
	);
	expect(left).toBe('The farmer counts his sheep twice every evening.');
	expect(new Set(stays.map((text) => text.split(' ').slice(0, 4).join(' ')))).toEqual(
		new Set(['The farmer counts his'])
	);
});

it('never cuts words inside a take that only a doubtful match covers', () => {
	const words = spoken(
		'We plant tulips / fourteen red candles / fourteen red ladders / We plant tulips in the garden.'
	);
	const found = suggestRetakes(words);
	const sure = new Set(found.filter((take) => take.sure).flatMap((take) => take.wordIds));
	expect(words.filter((word) => word.text === 'candles' && sure.has(word.id))).toEqual([]);
});

it('handles a 20,000-word transcript with bounded, non-overlapping retake spans', () => {
	let seed = 7;
	const next = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
	const words = Array.from({ length: 20_000 }, () =>
		next(3) === 0
			? ['de', 'o', 'que', 'a', 'para', 'um'][next(6)]!
			: `palavra${'abcdefghij'[next(10)]}${next(60)}`
	);
	const body = words.map((word, index) => (index % 12 ? word : `/ ${word}`)).join(' ');
	const transcript = spoken(
		`${body} / The baker opens the shop at dawn. / The baker opens the shop at dawn and sells bread.`
	);
	const wordById = new Map(transcript.map((word) => [word.id, word]));
	const suggestions = suggestRetakes(transcript);

	const seenWordIds = new Set<string>();
	let previousEnd = -Infinity;
	for (const suggestion of suggestions) {
		expect(suggestion.start).toBeLessThan(suggestion.end);
		expect(suggestion.start).toBeGreaterThanOrEqual(previousEnd);
		expect(suggestion.wordIds.length).toBeGreaterThan(0);
		expect(suggestion.wordIds.length).toBeLessThanOrEqual(90);
		expect(suggestion.keepWordIds.length).toBeGreaterThan(0);
		for (const id of suggestion.wordIds) {
			expect(wordById.has(id)).toBe(true);
			expect(seenWordIds.has(id)).toBe(false);
			seenWordIds.add(id);
		}
		previousEnd = suggestion.end;
	}

	const trailingRetake = suggestions.at(-1);
	expect(trailingRetake).toMatchObject({
		sure: true,
		repeatedText: 'The baker opens the shop at dawn.'
	});
});
