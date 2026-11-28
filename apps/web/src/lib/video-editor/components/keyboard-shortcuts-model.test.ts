import { describe, expect, it } from 'vitest';
import { resolveEditorShortcuts } from '@openpost/editor-shared/settings';
import {
	commandsByKeyOnLayer,
	conflictingShortcutIds,
	keyboardRows,
	visibleShortcutGroups
} from './keyboard-shortcuts-model';

const plain = {
	label: (id: string) => id.toLowerCase().replaceAll('_', ' '),
	format: (binding: string) => binding
};

describe('keyboard shortcuts model', () => {
	it('places a binding only on the layer with exactly its modifiers', () => {
		const bindings = resolveEditorShortcuts();
		expect(commandsByKeyOnLayer(bindings, []).get('c')).toEqual(['RAZOR_TOOL']);
		expect(commandsByKeyOnLayer(bindings, ['shift']).get('c')).toEqual(['SPLIT_AT_CURSOR']);
		expect(commandsByKeyOnLayer(bindings, ['mod']).get('c')).toEqual(['COPY']);
		expect(commandsByKeyOnLayer(bindings, ['alt']).get('c')).toEqual(['SPLIT_AT_PLAYHEAD']);
		expect(commandsByKeyOnLayer(bindings, ['shift', 'mod']).get('z')).toEqual(['REDO']);
		expect(commandsByKeyOnLayer(bindings, ['shift']).get('z')).toBeUndefined();
	});

	it('follows custom bindings and leaves unbound commands off the keyboard', () => {
		const bindings = resolveEditorShortcuts({
			RAZOR_TOOL: 'shift+q',
			SELECTION_TOOL: ''
		});
		expect(commandsByKeyOnLayer(bindings, ['shift']).get('q')).toEqual(['RAZOR_TOOL']);
		expect(commandsByKeyOnLayer(bindings, []).get('c')).toBeUndefined();
		expect(commandsByKeyOnLayer(bindings, []).get('v')).toBeUndefined();
	});

	it('reports conflicts only between commands that share a scope', () => {
		expect(conflictingShortcutIds(resolveEditorShortcuts()).size).toBe(0);
		const conflicts = conflictingShortcutIds(resolveEditorShortcuts({ RAZOR_TOOL: 'v' }));
		expect([...conflicts].sort()).toEqual(['RAZOR_TOOL', 'SELECTION_TOOL']);
	});

	it('filters groups by search, custom, conflicts and key', () => {
		const overrides = { RAZOR_TOOL: 'v' } as const;
		const bindings = resolveEditorShortcuts(overrides);
		const conflicts = conflictingShortcutIds(bindings);
		const ids = (
			filter: 'all' | 'custom' | 'conflicts',
			search = '',
			binding: string | null = null
		) =>
			visibleShortcutGroups(bindings, overrides, conflicts, {
				...plain,
				filter,
				search,
				binding
			}).map((group) => group.primaryId);
		expect(ids('custom')).toEqual(['RAZOR_TOOL']);
		expect(ids('conflicts')).toEqual(['RAZOR_TOOL', 'SELECTION_TOOL']);
		expect(ids('all', 'razor')).toEqual(['RAZOR_TOOL']);
		expect(ids('all', '', 'shift+c')).toEqual(['SPLIT_AT_CURSOR']);
		// Alternates stay inside their primary's row.
		expect(ids('all', '', 'b')).toEqual(['SPLIT_AT_PLAYHEAD']);
	});

	it('keeps every main row 15 units wide on both platforms', () => {
		for (const mac of [true, false]) {
			for (const row of keyboardRows(mac)) {
				const width = row.main.reduce((sum, key) => sum + (key.width ?? 1), 0);
				expect(width).toBe(15);
			}
		}
	});
});
