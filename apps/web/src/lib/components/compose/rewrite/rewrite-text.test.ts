import { expect, it } from 'vitest';
import type { PostTextValue } from '@openpost/platform-text/mentions';
import { splitPost } from '../thread-edits';
import {
	carryMentions,
	changeHunks,
	mentionsIn,
	paragraphAt,
	trimRange,
	wholeWords
} from './rewrite-text';

const ana = { provider: 'bluesky', kind: 'person', id: 'did:plc:ana' } as const;
const family = '👨‍👩‍👧';

/** What the reader is left with once a change is kept. */
function applied(before: string, after: string, mentions: string[] = []) {
	let text = '';
	let at = 0;
	for (const { start, end, insert } of changeHunks(before, after, mentions)) {
		expect(start).toBeGreaterThanOrEqual(at);
		text += before.slice(at, start) + insert;
		at = end;
	}
	return text + before.slice(at);
}

it.each([
	['one word', 'We shipped the new kiln today', 'We fired the new kiln today'],
	['only words that go', 'We are really very happy to open', 'We are happy to open'],
	['only words that come', 'Doors open', 'Doors open at noon tomorrow'],
	['joined emoji', `Bring the ${family} along ❤️ today`, `Bring your ${family} along ❤️`],
	['right to left', 'نفتح الأبواب يوم السبت في الورشة', 'نفتح الأبواب السبت في الورشة'],
	['no spaces', '私たちは明日新しい窯を開きます', '明日新しい窯を開きます'],
	['lines', 'First line here\n\nSecond line is long', 'First line\n\nSecond line'],
	['nothing in common', 'Come and see us', 'Doors: noon']
])('the drawn change adds up to the new text: %s', (_name, before, after) => {
	expect(applied(before, after)).toBe(after);
});

it('strikes only the words that go', () => {
	expect(changeHunks('We shipped the new kiln today', 'We fired the new kiln today')).toEqual([
		{ start: 3, end: 10, insert: 'fired' }
	]);
});

it('shows a text that is mostly new as one change', () => {
	const before = 'Come and see us at the studio on Saturday';
	expect(changeHunks(before, 'Doors open at noon, bring your friends')).toHaveLength(1);
});

it('never cuts a link, a mention or a joined emoji', () => {
	const before = `See https://tejo.pt/a?b=1 with @ana.bsky.social ${family}`;
	const after = 'See https://tejo.pt/a with @ana ❤️';
	for (const { start, end } of changeHunks(before, after, ['@ana.bsky.social'])) {
		for (const whole of ['https://tejo.pt/a?b=1', '@ana.bsky.social', family]) {
			const from = before.indexOf(whole);
			for (const edge of [start, end])
				expect(edge <= from || edge >= from + whole.length, `${whole} at ${edge}`).toBe(true);
		}
	}
});

it('finds the paragraph around the caret', () => {
	const text = `Olá ${family}\nsecond line\n\n \nLast one`;
	const first = `Olá ${family}\nsecond line`;
	expect(paragraphAt(text, 2)).toEqual({ start: 0, end: first.length });
	expect(paragraphAt(text, first.length)).toEqual({ start: 0, end: first.length });
	expect(paragraphAt(text, first.length + 1)).toBeNull();
	expect(paragraphAt(text, text.length)).toEqual({ start: text.length - 8, end: text.length });
	expect(paragraphAt(' \n ', 1)).toBeNull();
	expect(trimRange(' two words ', { start: 0, end: 11 })).toEqual({ start: 1, end: 10 });
});

it('grows a selection that stops inside a word, a mention or a link', () => {
	const text = `${family} يسعدنا مع @ana.maria https://tejo.example/open-day now`;
	const grown = (from: string, to: string) => {
		const range = { start: text.indexOf(from), end: text.indexOf(to) + to.length };
		const { start, end } = wholeWords(text, range, ['@ana.maria']);
		return text.slice(start, end);
	};
	expect(grown('سعدنا', 'سعد')).toBe('يسعدنا');
	expect(grown('مع', 'ana')).toBe('مع @ana.maria');
	expect(grown('example', 'no')).toBe('https://tejo.example/open-day now');
	expect(grown('مع', 'مع ')).toBe('مع ');
});

it('carries a mention into the new words with byte offsets', () => {
	// "é" is two bytes and the family is 18, so string offsets would be wrong.
	const body = `Café ${family} with @ana today`;
	const at = new TextEncoder().encode(`Café ${family} with `).length;
	const value: PostTextValue = {
		body,
		mentions: [{ start: at, end: at + 4, text: '@ana', target: ana }]
	};
	const range = { start: 0, end: body.length };
	expect(mentionsIn(value, range)).toMatchObject([{ start: body.indexOf('@ana') }]);
	expect(mentionsIn(value, { start: 0, end: 5 })).toEqual([]);
	expect(carryMentions(value, range, 'É hoje, @ana')).toEqual({
		body: 'É hoje, @ana',
		mentions: [{ start: 9, end: 13, text: '@ana', target: ana }]
	});
});

it('keeps the identity on the same one of two equal names', () => {
	const body = '@ana and @ana';
	const value: PostTextValue = {
		body,
		mentions: [{ start: 9, end: 13, text: '@ana', target: ana }]
	};
	const range = { start: 0, end: body.length };
	expect(carryMentions(value, range, 'So @ana, @ana').mentions).toMatchObject([{ start: 9 }]);
	expect(carryMentions(value, range, 'Only @ana').mentions).toMatchObject([{ start: 5 }]);
});

it('leaves text without mention data without it', () => {
	expect(carryMentions({ body: 'one two' }, { start: 0, end: 7 }, 'one')).toEqual({ body: 'one' });
});

it('rewrites one part of a thread after it was split', () => {
	const content = 'Ask @ana first.\n\nThen ask @ana again';
	const spans = [
		{ start: 4, end: 8, text: '@ana', target: ana },
		{ start: 26, end: 30, text: '@ana', target: ana }
	];
	const post = { key: 'one', content, mentions: { version: 1 as const, spans }, mediaIds: [] };
	const second = splitPost([post], new Map(), 0, 17, 'two').posts[1];
	const value = { body: second.content, mentions: second.mentions?.spans };
	expect(carryMentions(value, { start: 0, end: value.body.length }, 'Ask @ana again')).toEqual({
		body: 'Ask @ana again',
		mentions: [{ start: 4, end: 8, text: '@ana', target: ana }]
	});
});
