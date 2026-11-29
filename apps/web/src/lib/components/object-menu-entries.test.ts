import { expect, it } from 'vitest';
import { tidyMenuEntries, type ObjectMenuEntry } from './object-menu-entries.svelte';

const item = (id: string): ObjectMenuEntry => ({ kind: 'item', id, label: id, run: () => {} });
const separator = (id: string): ObjectMenuEntry => ({ kind: 'separator', id });

it('drops separators that lead, trail or repeat once actions are filtered out', () => {
	const tidy = tidyMenuEntries([
		separator('a'),
		item('details'),
		separator('b'),
		separator('c'),
		item('download'),
		separator('d')
	]);
	expect(tidy.map((entry) => entry.id)).toEqual(['details', 'b', 'download']);
});

it('keeps a menu with no separators untouched', () => {
	const entries = [item('one'), item('two')];
	expect(tidyMenuEntries(entries)).toEqual(entries);
});
