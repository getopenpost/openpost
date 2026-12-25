import { describe, expect, it } from 'vitest';
import { paletteScore } from './palette-score';
import {
	CommandPaletteState,
	commandPaletteRecentStorageKey,
	type CommandPaletteItem
} from './palette-store.svelte';
import { z } from 'zod';
import { DEFAULT_EDITOR_SHORTCUTS } from '@openpost/editor-shared/settings';
import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
import { IMAGE_EDITOR_COMMANDS } from '#lib/image-editor/commands.ts';
import { editorCommandBinding, editorCommandPaletteItem } from './video-editor-commands';
import { imageEditorPaletteItem } from './image-editor-commands';
import {
	mostRecentlyUpdated,
	postLabel,
	postMatchesSearch,
	postPaletteItem,
	type PalettePost
} from './post-commands';

describe('search ranking', () => {
	const rank = (search: string, rows: string[][]) =>
		rows
			.map((terms) => ({ label: terms[0], score: paletteScore(search, terms) }))
			.filter((row) => row.score > 0)
			.sort((a, b) => b.score - a.score)
			.map((row) => row.label);

	describe('paletteScore', () => {
		it('ranks label prefix, then word start, then keyword matches, and drops stray letters', () => {
			expect(
				rank('split', [
					['Duplicate', 'Video Editor', 'clip.duplicate'],
					['Auto-split at scene changes'],
					['Split at playhead'],
					['Delete selected items', 'split view'],
					['Settings']
				])
			).toEqual(['Split at playhead', 'Auto-split at scene changes', 'Delete selected items']);
		});

		it('ignores case and accents and keeps every row for an empty search', () => {
			expect(paletteScore('regl', ['Réglages'])).toBe(1);
			expect(paletteScore('  ', ['Anything'])).toBe(1);
		});

		it('still finds a label by its letters when nothing else matches', () => {
			expect(paletteScore('stngs', ['Settings'])).toBeGreaterThan(0);
		});
	});
});

describe('palette interactions', () => {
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
			palette.registerCommandProvider('app', () => [
				{ id: 'second', heading: 'Second', items: [] }
			]);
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
});

describe('editor commands', () => {
	const bindings = { ...DEFAULT_EDITOR_SHORTCUTS, SAVE: 'mod+s', SPLIT_AT_PLAYHEAD: '' };

	function command(
		overrides: Parameters<typeof defineEditorCommand>[0] extends infer C ? Partial<C> : never
	) {
		return defineEditorCommand({
			id: 'test.run',
			label: () => 'Test',
			scope: 'global',
			args: z.object({}),
			run: () => ({ ok: true }),
			...overrides
		});
	}

	describe('Video Editor palette items', () => {
		it('shows the label, the user binding and runs by id', () => {
			const invoked: string[] = [];
			const item = editorCommandPaletteItem(
				command({ id: 'project.save', label: () => 'Save', shortcuts: ['SAVE'] }),
				{ bindings, selectedItemId: null, invoke: (id) => void invoked.push(id) }
			);
			expect(item).toMatchObject({
				id: 'video-editor:project.save',
				label: 'Save',
				shortcut: 'mod+s'
			});
			item?.run();
			expect(invoked).toEqual(['project.save']);
		});

		it('falls back past unbound shortcuts to a fixed key', () => {
			expect(
				editorCommandBinding({ shortcuts: ['SPLIT_AT_PLAYHEAD'], keys: ['escape'] }, bindings)
			).toBe('escape');
			expect(editorCommandBinding({ shortcuts: ['SPLIT_AT_PLAYHEAD'] }, bindings)).toBeUndefined();
		});

		it('keeps a disabled command visible with its reason', () => {
			const item = editorCommandPaletteItem(command({ enabled: () => 'Select a clip first' }), {
				bindings,
				selectedItemId: null,
				invoke: () => undefined
			});
			expect(item).toMatchObject({ disabled: true, reason: 'Select a clip first' });
		});

		it('skips commands that need arguments, repeat on held keys or are keyboard gestures', () => {
			const options = { bindings, selectedItemId: 'clip', invoke: () => undefined };
			const needsArgs = command({ args: z.object({ itemId: z.string().min(1) }) });
			expect(editorCommandPaletteItem(needsArgs, options)).toBeNull();
			expect(editorCommandPaletteItem(command({ repeat: true }), options)).toBeNull();
			expect(editorCommandPaletteItem(command({ args: undefined }), options)).toBeNull();
			expect(
				editorCommandPaletteItem(command({ args: undefined, shortcuts: ['SAVE'] }), options)
			).not.toBeNull();
			expect(editorCommandPaletteItem(command({ palette: false }), options)).toBeNull();
		});

		it('runs a clip command on the selected clip and asks for one when nothing is selected', () => {
			const invoked: unknown[] = [];
			const clipCommand = command({
				id: 'zoom',
				palette: true,
				keywords: ['punch in'],
				args: z.object({ itemId: z.string().min(1) })
			});
			const invoke = (...call: [id: string, args: { itemId?: string }]) => void invoked.push(call);
			const item = editorCommandPaletteItem(clipCommand, {
				bindings,
				selectedItemId: 'clip-1',
				invoke
			});
			expect(item).toMatchObject({ disabled: false, keywords: ['zoom', 'punch in'] });
			item?.run();
			expect(invoked).toEqual([['zoom', { itemId: 'clip-1' }]]);
			expect(
				editorCommandPaletteItem(clipCommand, { bindings, selectedItemId: null, invoke })
			).toMatchObject({ disabled: true, reason: 'Select a clip first.' });
		});
	});

	describe('Image Editor palette items', () => {
		const save = IMAGE_EDITOR_COMMANDS.find((candidate) => candidate.id === 'save')!;
		const context = (enabled: boolean, ran: string[] = []) => ({
			visible: () => true,
			label: (id: string) => `label ${id}`,
			enabled: () => enabled,
			reason: () => 'Nothing to save',
			run: (id: string) => void ran.push(id)
		});

		it('maps the descriptor shortcut, label and run to the shell functions', () => {
			const ran: string[] = [];
			const item = imageEditorPaletteItem(save, context(true, ran));
			expect(item).toMatchObject({
				id: 'image-editor:save',
				label: 'label save',
				shortcut: 'mod+s',
				disabled: false,
				reason: undefined
			});
			item.run();
			expect(ran).toEqual(['save']);
		});

		it('carries the shell reason when a command is disabled', () => {
			expect(imageEditorPaletteItem(save, context(false))).toMatchObject({
				disabled: true,
				reason: 'Nothing to save'
			});
		});
	});
});

describe('post search', () => {
	function post(overrides: Partial<PalettePost> = {}): PalettePost {
		return {
			id: 'pub 1',
			status: 'draft',
			title: '',
			source_text: 'Launch day is here\nSecond line',
			segments: [],
			created_at: '2026-11-01T10:00:00Z',
			updated_at: '2026-11-02T10:00:00Z',
			...overrides
		};
	}

	const options = {
		untitled: 'Untitled post',
		statusLabel: (status: string) => status.toUpperCase(),
		formatDate: (value: string) => value.slice(0, 10),
		open: () => undefined
	};

	describe('post search guard', () => {
		it('keeps posts whose text, thread or title contains the search, ignoring case', () => {
			expect(postMatchesSearch(post(), 'LAUNCH')).toBe(true);
			expect(
				postMatchesSearch(
					// SAFETY: the search guard reads only each segment's body.
					post({ source_text: '', segments: [{ body: 'A launch thread' }] as never }),
					'launch'
				)
			).toBe(true);
			expect(postMatchesSearch(post({ source_text: 'Product defaults' }), 'launch')).toBe(false);
		});

		it('finds a half remembered post by words that are apart, out of order or unaccented', () => {
			const draft = post({ source_text: 'A restaurant in Graça asked for plates in September' });
			expect(postMatchesSearch(draft, 'restaurant plates')).toBe(true);
			expect(postMatchesSearch(draft, 'plates graca')).toBe(true);
			expect(postMatchesSearch(draft, 'restaurant bowls')).toBe(false);
		});
	});

	describe('post palette items', () => {
		it('labels with the first non-empty line, truncated', () => {
			expect(postLabel(post({ source_text: '\n\n  First  \nSecond' }), 'Untitled')).toBe('First');
			expect(postLabel(post({ source_text: 'x'.repeat(100) }), 'Untitled', 10)).toBe(
				`${'x'.repeat(10)}…`
			);
		});

		it('falls back to the first segment, the title, then the untitled label', () => {
			// SAFETY: postLabel reads only each segment's body.
			const segments = [{ body: ' ' }, { body: 'Thread opener' }] as PalettePost['segments'];
			expect(postLabel(post({ source_text: '', segments }), 'Untitled')).toBe('Thread opener');
			expect(postLabel(post({ source_text: '', title: 'Title' }), 'Untitled')).toBe('Title');
			expect(postLabel(post({ source_text: ' ', title: '' }), 'Untitled')).toBe('Untitled');
		});

		it('shows status and date as context, prefers the schedule, and opens the post page', () => {
			const opened: string[] = [];
			const item = postPaletteItem(post({ scheduled_at: '2026-12-24T09:00:00Z' }), {
				...options,
				open: (href) => void opened.push(href)
			});
			expect(item).toMatchObject({
				id: 'post:pub 1',
				label: 'Launch day is here',
				context: 'DRAFT · 2026-12-24'
			});
			item.run();
			expect(opened).toEqual(['/publications/pub%201']);
		});

		it('keeps server matches visible by carrying the search text as a keyword', () => {
			expect(postPaletteItem(post(), { ...options, query: 'launch' }).keywords).toEqual(['launch']);
			expect(postPaletteItem(post(), options).keywords).toBeUndefined();
		});

		it('lists the most recently updated posts once each', () => {
			const posts = [
				post({ id: 'old', updated_at: '2026-01-01T00:00:00Z' }),
				post({ id: 'new', updated_at: '2026-11-20T00:00:00Z' }),
				post({ id: 'new', updated_at: '2026-11-20T00:00:00Z' }),
				post({ id: 'mid', updated_at: '2026-06-01T00:00:00Z' })
			];
			expect(mostRecentlyUpdated(posts, 2).map((candidate) => candidate.id)).toEqual([
				'new',
				'mid'
			]);
		});
	});
});
