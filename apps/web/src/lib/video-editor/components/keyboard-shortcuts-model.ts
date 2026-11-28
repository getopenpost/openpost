/*
 * Keyboard layout and modifier layers for the keyboard shortcuts dialog.
 * Adapted from FreeCut (MIT), src/features/settings/components/hotkey-editor.tsx
 * (ANSI keyboard rows with a navigation cluster); modifier layers replace
 * FreeCut's section layers so each key shows what it does with Shift, Cmd or Option.
 */
import {
	EDITOR_SHORTCUT_DEFINITIONS,
	EDITOR_SHORTCUT_GROUPS,
	findShortcutConflicts,
	normalizeShortcutBinding,
	splitShortcutBinding,
	type EditorShortcutBindingMap,
	type EditorShortcutGroup,
	type EditorShortcutId,
	type EditorShortcutOverrideMap,
	type EditorShortcutSection
} from '@openpost/editor-shared/settings';

export type ShortcutModifier = 'mod' | 'alt' | 'shift';
export const SHORTCUT_MODIFIERS: readonly ShortcutModifier[] = ['mod', 'alt', 'shift'];
const MODIFIER_SET = new Set<string>(SHORTCUT_MODIFIERS);

export interface KeyboardKey {
	id: string;
	/** Binding token; absent for keys the editor cannot bind (Caps, Ins, PgUp). */
	token?: string;
	/** Printed label for keys without a token. */
	label?: string;
	/** Width in key units. */
	width?: number;
	gap?: boolean;
}

export interface KeyboardRow {
	main: readonly KeyboardKey[];
	nav: readonly KeyboardKey[];
}

const keys = (tokens: string) => tokens.split('').map((token) => ({ id: token, token }));
const fn = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, index) => ({
		id: `f${from + index}`,
		token: `f${from + index}`
	}));

/** Main block rows add up to 15 units; the navigation cluster is 3 units wide. */
export function keyboardRows(mac: boolean): readonly KeyboardRow[] {
	const bottom: KeyboardKey[] = mac
		? [
				{ id: 'ctrl-left', label: 'Ctrl', width: 1.25 },
				{ id: 'alt-left', token: 'alt', width: 1.25 },
				{ id: 'mod-left', token: 'mod', width: 1.5 },
				{ id: 'space', token: 'space', width: 7 },
				{ id: 'mod-right', token: 'mod', width: 1.5 },
				{ id: 'alt-right', token: 'alt', width: 1.25 },
				{ id: 'ctrl-right', label: 'Ctrl', width: 1.25 }
			]
		: [
				{ id: 'mod-left', token: 'mod', width: 1.5 },
				{ id: 'alt-left', token: 'alt', width: 1.5 },
				{ id: 'space', token: 'space', width: 9 },
				{ id: 'alt-right', token: 'alt', width: 1.5 },
				{ id: 'mod-right', token: 'mod', width: 1.5 }
			];
	return [
		{
			main: [
				{ id: 'escape', token: 'escape' },
				{ id: 'gap-esc', gap: true, width: 1 },
				...fn(1, 4),
				{ id: 'gap-f4', gap: true, width: 0.5 },
				...fn(5, 8),
				{ id: 'gap-f8', gap: true, width: 0.5 },
				...fn(9, 12)
			],
			nav: []
		},
		{
			main: [
				{ id: 'backquote', token: 'backquote' },
				...keys('1234567890'),
				{ id: 'minus', token: 'minus' },
				{ id: 'equal', token: 'equal' },
				{ id: 'backspace', token: 'backspace', width: 2 }
			],
			nav: [
				{ id: 'insert', label: 'Ins' },
				{ id: 'home', token: 'home' },
				{ id: 'pageup', label: 'PgUp' }
			]
		},
		{
			main: [
				{ id: 'tab', token: 'tab', width: 1.5 },
				...keys('qwertyuiop'),
				{ id: 'bracketleft', token: 'bracketleft' },
				{ id: 'bracketright', token: 'bracketright' },
				{ id: 'backslash', token: 'backslash', width: 1.5 }
			],
			nav: [
				{ id: 'delete', token: 'delete' },
				{ id: 'end', token: 'end' },
				{ id: 'pagedown', label: 'PgDn' }
			]
		},
		{
			main: [
				{ id: 'caps', label: 'Caps', width: 1.75 },
				...keys('asdfghjkl'),
				{ id: 'semicolon', token: 'semicolon' },
				{ id: 'quote', token: 'quote' },
				{ id: 'enter', token: 'enter', width: 2.25 }
			],
			nav: []
		},
		{
			main: [
				{ id: 'shift-left', token: 'shift', width: 2.25 },
				...keys('zxcvbnm'),
				{ id: 'comma', token: 'comma' },
				{ id: 'period', token: 'period' },
				{ id: 'slash', token: 'slash' },
				{ id: 'shift-right', token: 'shift', width: 2.75 }
			],
			nav: [
				{ id: 'gap-up-left', gap: true },
				{ id: 'up', token: 'up' },
				{ id: 'gap-up-right', gap: true }
			]
		},
		{
			main: bottom,
			nav: [
				{ id: 'left', token: 'left' },
				{ id: 'down', token: 'down' },
				{ id: 'right', token: 'right' }
			]
		}
	];
}

export function isModifierToken(token: string): token is ShortcutModifier {
	return MODIFIER_SET.has(token);
}

export interface BindingParts {
	modifiers: ShortcutModifier[];
	primary: string | null;
}

/** Splits a binding into its modifier set and its primary key. */
export function bindingParts(binding: string): BindingParts {
	const tokens = splitShortcutBinding(normalizeShortcutBinding(binding));
	return {
		modifiers: tokens.filter(isModifierToken),
		primary: tokens.find((token) => !isModifierToken(token)) ?? null
	};
}

/** The binding a key produces on a modifier layer, in normalized syntax. */
export function layerBinding(layer: readonly ShortcutModifier[], token: string): string {
	return normalizeShortcutBinding([...layer, token].join('+'));
}

/**
 * Commands bound on one modifier layer, keyed by primary key. A binding
 * belongs to a layer only when its modifiers match the layer exactly, so the
 * Shift layer shows Shift+C and not Cmd+Shift+C.
 */
export function commandsByKeyOnLayer(
	bindings: EditorShortcutBindingMap,
	layer: readonly ShortcutModifier[]
): Map<string, EditorShortcutId[]> {
	const wanted = normalizeShortcutBinding(layer.join('+'));
	const result = new Map<string, EditorShortcutId[]>();
	for (const { id } of EDITOR_SHORTCUT_DEFINITIONS) {
		const binding = bindings[id];
		if (!binding) continue;
		const { modifiers, primary } = bindingParts(binding);
		if (!primary || normalizeShortcutBinding(modifiers.join('+')) !== wanted) continue;
		result.set(primary, [...(result.get(primary) ?? []), id]);
	}
	return result;
}

const SECTION_BY_ID = new Map(EDITOR_SHORTCUT_DEFINITIONS.map(({ id, section }) => [id, section]));
const GROUP_BY_ID = new Map<EditorShortcutId, EditorShortcutGroup>(
	EDITOR_SHORTCUT_GROUPS.flatMap((group) =>
		[group.primaryId, ...group.alternateIds].map((id) => [id, group] as const)
	)
);

export function shortcutSection(id: EditorShortcutId): EditorShortcutSection {
	return SECTION_BY_ID.get(id) ?? 'editing';
}

export function shortcutGroup(id: EditorShortcutId): EditorShortcutGroup {
	const group = GROUP_BY_ID.get(id);
	if (!group) throw new Error(`Unknown shortcut ${id}`);
	return group;
}

/** Ids whose binding is also used by another command in the same scope. */
export function conflictingShortcutIds(bindings: EditorShortcutBindingMap): Set<EditorShortcutId> {
	const byBinding = new Map<string, EditorShortcutId[]>();
	for (const { id } of EDITOR_SHORTCUT_DEFINITIONS) {
		const binding = normalizeShortcutBinding(bindings[id]);
		if (binding) byBinding.set(binding, [...(byBinding.get(binding) ?? []), id]);
	}
	const result = new Set<EditorShortcutId>();
	for (const ids of byBinding.values()) {
		if (ids.length < 2) continue;
		for (const id of ids)
			if (findShortcutConflicts(bindings, bindings[id], id).length > 0) result.add(id);
	}
	return result;
}

export type ShortcutFilter = 'all' | 'custom' | 'conflicts';

export interface ShortcutQuery {
	search: string;
	filter: ShortcutFilter;
	/** Only groups with a slot bound to this binding. */
	binding: string | null;
	label: (id: EditorShortcutId) => string;
	format: (binding: string) => string;
}

/** Groups visible for the search, filter and key filter, in definition order. */
export function visibleShortcutGroups(
	bindings: EditorShortcutBindingMap,
	overrides: EditorShortcutOverrideMap,
	conflicts: ReadonlySet<EditorShortcutId>,
	query: ShortcutQuery
): EditorShortcutGroup[] {
	const search = query.search.trim().toLowerCase();
	const binding = query.binding ? normalizeShortcutBinding(query.binding) : null;
	return EDITOR_SHORTCUT_GROUPS.filter((group) => {
		const ids = [group.primaryId, ...group.alternateIds];
		if (query.filter === 'custom' && !ids.some((id) => id in overrides)) return false;
		if (query.filter === 'conflicts' && !ids.some((id) => conflicts.has(id))) return false;
		if (binding && !ids.some((id) => normalizeShortcutBinding(bindings[id]) === binding))
			return false;
		if (!search) return true;
		return ids.some(
			(id) =>
				query.label(id).toLowerCase().includes(search) ||
				(bindings[id] !== '' && query.format(bindings[id]).toLowerCase().includes(search))
		);
	});
}
