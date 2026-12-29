import { defaultTheme } from '@openpost/ui/themes/builtins/default';
import { writeThemeFile } from '@openpost/ui/themes/transfer';
import { expect, test } from 'bun:test';
import { readShelf } from '../src/lib/theme/shelf.ts';

const start = writeThemeFile({ theme: defaultTheme, fonts: [] });
const renamed = writeThemeFile({ theme: { ...defaultTheme, name: 'Evening' }, fonts: [] });

test('an unchanged theme still starts at its original revision after a reload', () => {
	const [work] = readShelf(JSON.stringify({ file: start, start })).themes;
	expect(work.theme).toBe(work.start);
});

test('one damaged file does not discard other themes or change which one was open', () => {
	const { themes, open } = readShelf(
		JSON.stringify({
			open: 2,
			themes: [{ file: start, start }, { file: 'broken' }, { file: renamed, start }]
		})
	);
	expect(themes).toHaveLength(2);
	expect(themes[open].theme.name).toBe('Evening');
	expect(themes[open].start.name).toBe(defaultTheme.name);
});

test('a bad index, reset point or return address cannot break a usable theme', () => {
	const { themes, open } = readShelf(
		JSON.stringify({
			open: 1.5,
			themes: [{ file: renamed, start: '{', home: { origin: 'invalid url', themeID: 't' } }]
		})
	);
	expect(open).toBe(0);
	expect(themes[open].home).toBeUndefined();
	expect(themes[open].start.name).toBe('Evening');
});

test.each(['[]', 'garbage', 'null', '{"themes":[]}'])('no saved themes in %s', (value) => {
	expect(readShelf(value).themes).toHaveLength(0);
});
