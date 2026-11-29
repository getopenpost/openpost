import { describe, expect, it } from 'vitest';
import {
	CommandPaletteState,
	commandPaletteRecentStorageKey,
	type CommandPaletteItem
} from './palette-store.svelte';

function memoryStorage(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value),
		values
	};
}

function item(id: string, ran: string[] = []): CommandPaletteItem {
	return { id, label: id, run: () => void ran.push(id) };
}

describe('command palette store', () => {
	it('lists provider groups by order and drops a provider once unregistered', () => {
		const palette = new CommandPaletteState(() => null);
		const removeApp = palette.registerCommandProvider('app', () => [
			{ id: 'nav', heading: 'Go to', items: [item('nav:posts')] }
		]);
		palette.registerCommandProvider(
			'editor',
			() => [{ id: 'editor', heading: 'Editor', items: [item('editor:split')] }],
			{ order: -10 }
		);

		expect(palette.groups().map((group) => group.id)).toEqual(['editor', 'nav']);
		removeApp();
		expect(palette.groups().map((group) => group.id)).toEqual(['editor']);
	});

	it('keeps a replacement provider when the stale unregister runs', () => {
		const palette = new CommandPaletteState(() => null);
		const removeFirst = palette.registerCommandProvider('app', () => [
			{ id: 'first', heading: 'First', items: [] }
		]);
		palette.registerCommandProvider('app', () => [{ id: 'second', heading: 'Second', items: [] }]);
		removeFirst();
		expect(palette.groups().map((group) => group.id)).toEqual(['second']);
	});

	it('runs an item, closes, and keeps the five most recent ids newest first', async () => {
		const storage = memoryStorage();
		const ran: string[] = [];
		const palette = new CommandPaletteState(() => storage);
		const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => item(id, ran));
		palette.registerCommandProvider('app', () => [{ id: 'all', heading: 'All', items }]);

		palette.open();
		palette.query = 'c';
		for (const next of items) await palette.run(next);
		await palette.run(items[2]);

		expect(palette.isOpen).toBe(false);
		expect(palette.query).toBe('');
		expect(ran).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'c']);
		expect(palette.recentItems().map((recent) => recent.id)).toEqual(['c', 'f', 'e', 'd', 'b']);
		expect(JSON.parse(storage.values.get(commandPaletteRecentStorageKey) ?? '[]')).toEqual([
			'c',
			'f',
			'e',
			'd',
			'b'
		]);
		// A fresh session reads Recent back and skips ids no provider offers now.
		const reloaded = new CommandPaletteState(() => storage);
		reloaded.registerCommandProvider('app', () => [
			{ id: 'all', heading: 'All', items: [items[1], items[5]] }
		]);
		expect(reloaded.recentItems().map((recent) => recent.id)).toEqual(['f', 'b']);
	});

	it('does not run disabled items', async () => {
		const ran: string[] = [];
		const palette = new CommandPaletteState(() => null);
		await palette.run({ ...item('locked', ran), disabled: true, reason: 'Connect an account' });
		expect(ran).toEqual([]);
		expect(palette.recentIds).toEqual([]);
	});

	it('works when storage throws or holds garbage', async () => {
		const throwing = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			}
		};
		const palette = new CommandPaletteState(() => throwing);
		await palette.run(item('a'));
		expect(palette.recentIds).toEqual(['a']);

		const garbage = new CommandPaletteState(() =>
			memoryStorage({ [commandPaletteRecentStorageKey]: '{not json' })
		);
		expect(garbage.recentIds).toEqual([]);
	});
});
