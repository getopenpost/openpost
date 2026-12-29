/*
 * User-editable keyboard commands for OpenPost Video Editor.
 * Binding normalization and preset migration follow FreeCut's MIT-licensed
 * hotkey configuration while the command set stays tied to OpenPost actions.
 */

export const DEFAULT_EDITOR_SHORTCUTS = {
	PLAY_PAUSE: 'space',
	PREVIOUS_FRAME: 'left',
	NEXT_FRAME: 'right',
	GO_TO_START: 'home',
	GO_TO_END: 'end',
	NEXT_SNAP_POINT: 'down',
	PREVIOUS_SNAP_POINT: 'up',
	SHUTTLE_REVERSE: 'j',
	SHUTTLE_PAUSE: 'k',
	SHUTTLE_FORWARD: 'l',
	MARK_IN: 'i',
	MARK_OUT: 'o',
	CLEAR_IN_OUT: 'alt+x',
	EXTRACT_IN_OUT: 'quote',
	INSERT_EDIT: 'comma',
	OVERWRITE_EDIT: 'period',
	SPLIT_AT_PLAYHEAD: 'alt+c',
	SPLIT_AT_PLAYHEAD_ALT: 'b',
	SPLIT_AT_CURSOR: 'shift+c',
	JOIN_ITEMS: 'shift+j',
	CLEAR_KEYFRAMES: 'shift+a',
	DELETE_SELECTED: 'backspace',
	DELETE_SELECTED_ALT: 'shift+backspace',
	RIPPLE_DELETE: 'delete',
	RIPPLE_DELETE_ALT: 'mod+delete',
	FREEZE_FRAME: 'shift+f',
	TOGGLE_CLIP_ENABLED: 'shift+e',
	LINK_AUDIO_VIDEO: 'mod+alt+l',
	UNLINK_AUDIO_VIDEO: 'alt+shift+l',
	TOGGLE_LINKED_SELECTION: 'shift+l',
	// Canvas-pixel nudge (1 px, 10 px with Mod) while the Program monitor has
	// focus. Everywhere else Shift+Arrow steps the playhead ten frames.
	NUDGE_LEFT: 'shift+left',
	NUDGE_RIGHT: 'shift+right',
	NUDGE_UP: 'shift+up',
	NUDGE_DOWN: 'shift+down',
	NUDGE_LEFT_LARGE: 'mod+shift+left',
	NUDGE_RIGHT_LARGE: 'mod+shift+right',
	NUDGE_UP_LARGE: 'mod+shift+up',
	NUDGE_DOWN_LARGE: 'mod+shift+down',
	COPY: 'mod+c',
	CUT: 'mod+x',
	PASTE: 'mod+v',
	COMPOSITION_SELECT_ALL: 'mod+a',
	TRACK_RENAME: 'f2',
	TRACK_MOVE_UP: 'alt+up',
	TRACK_MOVE_DOWN: 'alt+down',
	UNDO: 'mod+z',
	REDO: 'mod+shift+z',
	ZOOM_IN: 'mod+equal',
	ZOOM_OUT: 'mod+minus',
	ZOOM_TO_FIT: 'backslash',
	ZOOM_TO_100: 'shift+backslash',
	ZOOM_TO_100_ALT: 'mod+0',
	RATE_STRETCH_TOOL: 'r',
	RAZOR_TOOL: 'c',
	SELECTION_TOOL: 'v',
	SLIP_TOOL: 'y',
	SLIDE_TOOL: 'u',
	SAVE: 'mod+s',
	EXPORT: 'mod+shift+e',
	OPEN_SETTINGS: 'mod+comma',
	SHOW_SHORTCUTS: 'shift+slash',
	OPEN_SCENE_BROWSER: 'mod+shift+f',
	TOGGLE_PERFORMANCE_OVERLAY: 'alt+shift+p',
	TOGGLE_SNAP: 's',
	TOGGLE_CANVAS_SNAP: 'shift+s',
	TOGGLE_LEFT_SIDEBAR: 'mod+b',
	TOGGLE_RIGHT_SIDEBAR: 'mod+shift+b',
	EXPAND_LEFT_SIDEBAR: 'mod+alt+left',
	EXPAND_RIGHT_SIDEBAR: 'mod+alt+right',
	TOGGLE_THEATER_MODE: 't',
	WORKSPACE_EDIT: 'alt+1',
	WORKSPACE_COLOR: 'alt+2',
	ADD_MARKER: 'm',
	REMOVE_MARKER: 'shift+m',
	PREVIOUS_MARKER: 'bracketleft',
	NEXT_MARKER: 'bracketright',
	GRAPH_SELECT_ALL: 'mod+a',
	GRAPH_CLEAR_SELECTION: 'escape',
	GRAPH_NUDGE_LEFT: 'left',
	GRAPH_NUDGE_RIGHT: 'right',
	GRAPH_NUDGE_UP: 'up',
	GRAPH_NUDGE_DOWN: 'down',
	GRAPH_NUDGE_LEFT_FAST: 'shift+left',
	GRAPH_NUDGE_RIGHT_FAST: 'shift+right',
	GRAPH_NUDGE_UP_FAST: 'shift+up',
	GRAPH_NUDGE_DOWN_FAST: 'shift+down',
	KEYFRAME_EDITOR_GRAPH: '1',
	KEYFRAME_EDITOR_DOPESHEET: '2',
	KEYFRAME_EDITOR_SPLIT: '3',
	EDIT_KEYFRAME_ADD: 'k',
	KEYFRAME_PREVIOUS: 'alt+bracketleft',
	KEYFRAME_NEXT: 'alt+bracketright',
	KEYFRAME_TOGGLE_AUTO: 'a',
	KEYFRAME_FIT: 'f',
	TOGGLE_KEYFRAME_EDITOR: 'shift+k'
} as const;

export type EditorShortcutId = keyof typeof DEFAULT_EDITOR_SHORTCUTS;
export type EditorShortcutBindingMap = Record<EditorShortcutId, string>;
export type EditorShortcutOverrideMap = Partial<Record<EditorShortcutId, string>>;
export type EditorShortcutSection = 'playback' | 'editing' | 'timeline' | 'project';

export interface EditorShortcutDefinition {
	id: EditorShortcutId;
	section: EditorShortcutSection;
}

export const EDITOR_SHORTCUT_DEFINITIONS: readonly EditorShortcutDefinition[] = [
	{ id: 'PLAY_PAUSE', section: 'playback' },
	{ id: 'PREVIOUS_FRAME', section: 'playback' },
	{ id: 'NEXT_FRAME', section: 'playback' },
	{ id: 'GO_TO_START', section: 'playback' },
	{ id: 'GO_TO_END', section: 'playback' },
	{ id: 'PREVIOUS_SNAP_POINT', section: 'playback' },
	{ id: 'NEXT_SNAP_POINT', section: 'playback' },
	{ id: 'SHUTTLE_REVERSE', section: 'playback' },
	{ id: 'SHUTTLE_PAUSE', section: 'playback' },
	{ id: 'SHUTTLE_FORWARD', section: 'playback' },
	{ id: 'MARK_IN', section: 'editing' },
	{ id: 'MARK_OUT', section: 'editing' },
	{ id: 'CLEAR_IN_OUT', section: 'editing' },
	{ id: 'EXTRACT_IN_OUT', section: 'editing' },
	{ id: 'INSERT_EDIT', section: 'editing' },
	{ id: 'OVERWRITE_EDIT', section: 'editing' },
	{ id: 'SPLIT_AT_PLAYHEAD', section: 'editing' },
	{ id: 'SPLIT_AT_PLAYHEAD_ALT', section: 'editing' },
	{ id: 'SPLIT_AT_CURSOR', section: 'editing' },
	{ id: 'JOIN_ITEMS', section: 'editing' },
	{ id: 'CLEAR_KEYFRAMES', section: 'editing' },
	{ id: 'DELETE_SELECTED', section: 'editing' },
	{ id: 'DELETE_SELECTED_ALT', section: 'editing' },
	{ id: 'RIPPLE_DELETE', section: 'editing' },
	{ id: 'RIPPLE_DELETE_ALT', section: 'editing' },
	{ id: 'FREEZE_FRAME', section: 'editing' },
	{ id: 'TOGGLE_CLIP_ENABLED', section: 'editing' },
	{ id: 'LINK_AUDIO_VIDEO', section: 'editing' },
	{ id: 'UNLINK_AUDIO_VIDEO', section: 'editing' },
	{ id: 'TOGGLE_LINKED_SELECTION', section: 'editing' },
	{ id: 'NUDGE_LEFT', section: 'editing' },
	{ id: 'NUDGE_RIGHT', section: 'editing' },
	{ id: 'NUDGE_UP', section: 'editing' },
	{ id: 'NUDGE_DOWN', section: 'editing' },
	{ id: 'NUDGE_LEFT_LARGE', section: 'editing' },
	{ id: 'NUDGE_RIGHT_LARGE', section: 'editing' },
	{ id: 'NUDGE_UP_LARGE', section: 'editing' },
	{ id: 'NUDGE_DOWN_LARGE', section: 'editing' },
	{ id: 'COPY', section: 'editing' },
	{ id: 'CUT', section: 'editing' },
	{ id: 'PASTE', section: 'editing' },
	{ id: 'COMPOSITION_SELECT_ALL', section: 'editing' },
	{ id: 'TRACK_RENAME', section: 'timeline' },
	{ id: 'TRACK_MOVE_UP', section: 'timeline' },
	{ id: 'TRACK_MOVE_DOWN', section: 'timeline' },
	{ id: 'UNDO', section: 'editing' },
	{ id: 'REDO', section: 'editing' },
	{ id: 'GRAPH_SELECT_ALL', section: 'editing' },
	{ id: 'GRAPH_CLEAR_SELECTION', section: 'editing' },
	{ id: 'GRAPH_NUDGE_LEFT', section: 'editing' },
	{ id: 'GRAPH_NUDGE_RIGHT', section: 'editing' },
	{ id: 'GRAPH_NUDGE_UP', section: 'editing' },
	{ id: 'GRAPH_NUDGE_DOWN', section: 'editing' },
	{ id: 'GRAPH_NUDGE_LEFT_FAST', section: 'editing' },
	{ id: 'GRAPH_NUDGE_RIGHT_FAST', section: 'editing' },
	{ id: 'GRAPH_NUDGE_UP_FAST', section: 'editing' },
	{ id: 'GRAPH_NUDGE_DOWN_FAST', section: 'editing' },
	{ id: 'KEYFRAME_EDITOR_GRAPH', section: 'editing' },
	{ id: 'KEYFRAME_EDITOR_DOPESHEET', section: 'editing' },
	{ id: 'KEYFRAME_EDITOR_SPLIT', section: 'editing' },
	{ id: 'EDIT_KEYFRAME_ADD', section: 'editing' },
	{ id: 'KEYFRAME_PREVIOUS', section: 'editing' },
	{ id: 'KEYFRAME_NEXT', section: 'editing' },
	{ id: 'KEYFRAME_TOGGLE_AUTO', section: 'editing' },
	{ id: 'KEYFRAME_FIT', section: 'editing' },
	{ id: 'TOGGLE_KEYFRAME_EDITOR', section: 'editing' },
	{ id: 'ZOOM_IN', section: 'timeline' },
	{ id: 'ZOOM_OUT', section: 'timeline' },
	{ id: 'ZOOM_TO_FIT', section: 'timeline' },
	{ id: 'ZOOM_TO_100', section: 'timeline' },
	{ id: 'ZOOM_TO_100_ALT', section: 'timeline' },
	{ id: 'RATE_STRETCH_TOOL', section: 'timeline' },
	{ id: 'RAZOR_TOOL', section: 'timeline' },
	{ id: 'SELECTION_TOOL', section: 'timeline' },
	{ id: 'SLIP_TOOL', section: 'timeline' },
	{ id: 'SLIDE_TOOL', section: 'timeline' },
	{ id: 'TOGGLE_SNAP', section: 'timeline' },
	{ id: 'TOGGLE_CANVAS_SNAP', section: 'timeline' },
	{ id: 'TOGGLE_LEFT_SIDEBAR', section: 'project' },
	{ id: 'TOGGLE_RIGHT_SIDEBAR', section: 'project' },
	{ id: 'EXPAND_LEFT_SIDEBAR', section: 'project' },
	{ id: 'EXPAND_RIGHT_SIDEBAR', section: 'project' },
	{ id: 'TOGGLE_THEATER_MODE', section: 'project' },
	{ id: 'ADD_MARKER', section: 'timeline' },
	{ id: 'REMOVE_MARKER', section: 'timeline' },
	{ id: 'PREVIOUS_MARKER', section: 'timeline' },
	{ id: 'NEXT_MARKER', section: 'timeline' },
	{ id: 'SAVE', section: 'project' },
	{ id: 'EXPORT', section: 'project' },
	{ id: 'OPEN_SETTINGS', section: 'project' },
	{ id: 'SHOW_SHORTCUTS', section: 'project' },
	{ id: 'OPEN_SCENE_BROWSER', section: 'project' },
	{ id: 'TOGGLE_PERFORMANCE_OVERLAY', section: 'project' },
	{ id: 'WORKSPACE_EDIT', section: 'project' },
	{ id: 'WORKSPACE_COLOR', section: 'project' }
] as const;

export interface EditorShortcutGroup {
	primaryId: EditorShortcutId;
	alternateIds: EditorShortcutId[];
	section: EditorShortcutSection;
}

const ALTERNATE_SHORTCUT_IDS = new Map<EditorShortcutId, EditorShortcutId>([
	['SPLIT_AT_PLAYHEAD_ALT', 'SPLIT_AT_PLAYHEAD'],
	['DELETE_SELECTED_ALT', 'DELETE_SELECTED'],
	['RIPPLE_DELETE_ALT', 'RIPPLE_DELETE'],
	['ZOOM_TO_100_ALT', 'ZOOM_TO_100']
]);

export const EDITOR_SHORTCUT_GROUPS: readonly EditorShortcutGroup[] =
	EDITOR_SHORTCUT_DEFINITIONS.flatMap((definition): EditorShortcutGroup[] => {
		if (ALTERNATE_SHORTCUT_IDS.has(definition.id)) return [];
		return [
			{
				primaryId: definition.id,
				alternateIds: EDITOR_SHORTCUT_DEFINITIONS.filter(
					(candidate) => ALTERNATE_SHORTCUT_IDS.get(candidate.id) === definition.id
				).map(({ id }) => id),
				section: definition.section
			}
		];
	});

const MODIFIERS = ['mod', 'alt', 'shift'] as const;
const FUNCTION_KEY_COUNT = 12;
const MODIFIER_SET = new Set<string>(MODIFIERS);
const MODIFIER_ORDER = new Map<string, number>(MODIFIERS.map((token, index) => [token, index]));

const TOKEN_ALIASES = new Map<string, string>([
	['cmd', 'mod'],
	['command', 'mod'],
	['ctrl', 'mod'],
	['control', 'mod'],
	['option', 'alt'],
	['return', 'enter'],
	['esc', 'escape'],
	['del', 'delete'],
	['=', 'equal'],
	['equals', 'equal'],
	['-', 'minus'],
	['arrowleft', 'left'],
	['arrowright', 'right'],
	['arrowup', 'up'],
	['arrowdown', 'down']
]);

const KEY_LABELS = new Map<string, string>([
	['space', 'Space'],
	['comma', ','],
	['period', '.'],
	['bracketleft', '['],
	['bracketright', ']'],
	['minus', '-'],
	['equal', '='],
	['plus', '+'],
	['slash', '/'],
	['backslash', '\\'],
	['semicolon', ';'],
	['quote', "'"],
	['backquote', '`'],
	['left', 'Left'],
	['right', 'Right'],
	['up', 'Up'],
	['down', 'Down'],
	['home', 'Home'],
	['end', 'End'],
	['delete', 'Delete'],
	['backspace', 'Backspace'],
	['escape', 'Esc'],
	['tab', 'Tab'],
	['enter', 'Enter']
]);

for (let index = 1; index <= FUNCTION_KEY_COUNT; index += 1)
	KEY_LABELS.set(`f${index}`, `F${index}`);

const CODE_TOKENS = new Map<string, string>([
	['Space', 'space'],
	['Comma', 'comma'],
	['Period', 'period'],
	['BracketLeft', 'bracketleft'],
	['BracketRight', 'bracketright'],
	['Minus', 'minus'],
	['Equal', 'equal'],
	['Slash', 'slash'],
	['Backslash', 'backslash'],
	['Semicolon', 'semicolon'],
	['Quote', 'quote'],
	['Backquote', 'backquote'],
	['ArrowLeft', 'left'],
	['ArrowRight', 'right'],
	['ArrowUp', 'up'],
	['ArrowDown', 'down'],
	['Home', 'home'],
	['End', 'end'],
	['Delete', 'delete'],
	['Backspace', 'backspace'],
	['Escape', 'escape'],
	['Tab', 'tab'],
	['Enter', 'enter']
]);

for (let index = 1; index <= FUNCTION_KEY_COUNT; index += 1)
	CODE_TOKENS.set(`F${index}`, `f${index}`);

export interface ShortcutEventData {
	key?: string;
	code?: string;
	ctrlKey?: boolean;
	metaKey?: boolean;
	altKey?: boolean;
	shiftKey?: boolean;
	isComposing?: boolean;
	getModifierState?(key: string): boolean;
}

export interface BrowserShortcutConflict {
	binding: string;
	browserAction: string;
}

const BROWSER_CONFLICTS: readonly BrowserShortcutConflict[] = [
	{ binding: 'alt+left', browserAction: 'Back navigation' },
	{ binding: 'alt+right', browserAction: 'Forward navigation' },
	{ binding: 'f5', browserAction: 'Reload page' },
	{ binding: 'mod+r', browserAction: 'Reload page' },
	{ binding: 'mod+shift+r', browserAction: 'Hard reload page' },
	{ binding: 'mod+t', browserAction: 'New tab' },
	{ binding: 'mod+shift+t', browserAction: 'Reopen closed tab' },
	{ binding: 'mod+w', browserAction: 'Close tab' },
	{ binding: 'mod+n', browserAction: 'New window' },
	{ binding: 'mod+l', browserAction: 'Focus address bar' },
	{ binding: 'mod+d', browserAction: 'Bookmark page' },
	{ binding: 'mod+p', browserAction: 'Print page' },
	{ binding: 'mod+f', browserAction: 'Find in page' },
	{ binding: 'mod+equal', browserAction: 'Browser zoom in' },
	{ binding: 'mod+minus', browserAction: 'Browser zoom out' },
	{ binding: 'mod+0', browserAction: 'Reset browser zoom' }
] as const;

const BROWSER_CONFLICT_MAP = new Map(BROWSER_CONFLICTS.map((entry) => [entry.binding, entry]));

function normalizeToken(token: string): string {
	const normalized = token.trim().toLowerCase();
	return TOKEN_ALIASES.get(normalized) ?? normalized;
}

export function splitShortcutBinding(binding: string): string[] {
	return binding.split('+').map(normalizeToken).filter(Boolean);
}

export function normalizeShortcutBinding(binding: string): string {
	const modifiers = new Set<string>();
	const keys: string[] = [];
	for (const token of splitShortcutBinding(binding)) {
		if (MODIFIER_SET.has(token)) modifiers.add(token);
		else if (!keys.includes(token)) keys.push(token);
	}
	return [
		...Array.from(modifiers).sort(
			(left, right) => (MODIFIER_ORDER.get(left) ?? 99) - (MODIFIER_ORDER.get(right) ?? 99)
		),
		...keys
	].join('+');
}

export function hasShortcutPrimaryToken(binding: string): boolean {
	return splitShortcutBinding(binding).some((token) => !MODIFIER_SET.has(token));
}

function isShortcutId(value: string): value is EditorShortcutId {
	return Object.hasOwn(DEFAULT_EDITOR_SHORTCUTS, value);
}

export function sanitizeShortcutOverrides(
	value: EditorShortcutOverrideMap | Record<string, string>
): EditorShortcutOverrideMap {
	const entries: Array<[EditorShortcutId, string]> = [];
	for (const [rawId, rawBinding] of Object.entries(value)) {
		if (!isShortcutId(rawId) || rawBinding === undefined) continue;
		if (rawBinding.trim() === '') {
			entries.push([rawId, '']);
			continue;
		}
		const binding = normalizeShortcutBinding(rawBinding);
		if (!binding || !hasShortcutPrimaryToken(binding)) continue;
		if (binding !== DEFAULT_EDITOR_SHORTCUTS[rawId]) entries.push([rawId, binding]);
	}
	// SAFETY: every entry key passed isShortCutId and every value is a normalized string.
	return Object.fromEntries(entries) as EditorShortcutOverrideMap;
}

export function resolveEditorShortcuts(overrides: EditorShortcutOverrideMap = {}) {
	return {
		...DEFAULT_EDITOR_SHORTCUTS,
		...sanitizeShortcutOverrides(overrides)
	};
}

function isTextInput(event: ShortcutEventData): boolean {
	return Boolean(
		event.isComposing ||
		event.key === 'Process' ||
		event.key === 'Dead' ||
		event.getModifierState?.('AltGraph')
	);
}

export function shortcutPrimaryToken(event: ShortcutEventData): string | null {
	if (isTextInput(event)) return null;
	return primaryToken(event);
}

function primaryToken(event: ShortcutEventData): string | null {
	const code = event.code ?? '';
	const codeToken = CODE_TOKENS.get(code);
	if (codeToken) return codeToken;
	if (code.startsWith('Key') && code.length === 4) return code.slice(3).toLowerCase();
	if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
	if (code.startsWith('Numpad') && code.length === 7) return code.slice(6);
	if (event.key === ' ') return 'space';
	const key = normalizeToken(event.key ?? '');
	if (!key || MODIFIER_SET.has(key)) return null;
	if (key.length === 1 && /^[a-z0-9]$/.test(key)) return key;
	return KEY_LABELS.has(key) ? key : null;
}

export function shortcutBindingFromEvent(event: ShortcutEventData): string | null {
	if (isTextInput(event)) return null;
	const tokens: string[] = [];
	if (event.ctrlKey || event.metaKey) tokens.push('mod');
	if (event.altKey) tokens.push('alt');
	if (event.shiftKey) tokens.push('shift');
	const primary = primaryToken(event);
	if (primary) tokens.push(primary);
	return tokens.length > 0 ? normalizeShortcutBinding(tokens.join('+')) : null;
}

export function eventMatchesShortcut(event: ShortcutEventData, binding: string): boolean {
	if (!binding) return false;
	return shortcutBindingFromEvent(event) === normalizeShortcutBinding(binding);
}

export type EditorDeleteMode = 'lift' | 'ripple';

export function editorDeleteModeForEvent(
	event: ShortcutEventData,
	bindings: EditorShortcutBindingMap
): EditorDeleteMode | null {
	if (
		eventMatchesShortcut(event, bindings.RIPPLE_DELETE) ||
		eventMatchesShortcut(event, bindings.RIPPLE_DELETE_ALT)
	) {
		return 'ripple';
	}
	if (
		eventMatchesShortcut(event, bindings.DELETE_SELECTED) ||
		eventMatchesShortcut(event, bindings.DELETE_SELECTED_ALT)
	) {
		return 'lift';
	}
	return null;
}

export function findShortcutConflicts(
	bindings: EditorShortcutBindingMap,
	binding: string,
	currentId?: EditorShortcutId
): EditorShortcutId[] {
	const normalized = normalizeShortcutBinding(binding);
	if (!normalized || !hasShortcutPrimaryToken(normalized)) return [];
	const currentScope = currentId ? shortcutConflictScope(currentId) : null;
	return EDITOR_SHORTCUT_DEFINITIONS.map(({ id }) => id).filter(
		(id) =>
			id !== currentId &&
			(currentScope === null || shortcutConflictScope(id) === currentScope) &&
			normalizeShortcutBinding(bindings[id]) === normalized
	);
}

type ShortcutConflictScope = 'editor' | 'composition' | 'graph' | 'keyframe' | 'track' | 'canvas';

function shortcutConflictScope(id: EditorShortcutId): ShortcutConflictScope {
	if (id.startsWith('COMPOSITION_')) return 'composition';
	if (id.startsWith('GRAPH_')) return 'graph';
	if (id.startsWith('KEYFRAME_') || id === 'EDIT_KEYFRAME_ADD') return 'keyframe';
	if (id.startsWith('TRACK_')) return 'track';
	if (id.startsWith('NUDGE_')) return 'canvas';
	return 'editor';
}

export function browserShortcutConflict(binding: string): BrowserShortcutConflict | null {
	return BROWSER_CONFLICT_MAP.get(normalizeShortcutBinding(binding)) ?? null;
}

/** True on macOS and iOS, where shortcuts show ⌘ ⌥ ⇧ glyphs instead of Ctrl, Alt and Shift. */
export function isApplePlatform(platformValue?: string): boolean {
	const navigatorValue = globalThis.navigator as
		| (Navigator & { userAgentData?: { platform?: string } })
		| undefined;
	const platform = (
		platformValue ??
		(navigatorValue?.userAgentData?.platform ||
			navigatorValue?.platform ||
			navigatorValue?.userAgent ||
			'Windows')
	).toLowerCase();
	return platform.includes('mac') || platform.includes('iphone') || platform.includes('ipad');
}

/**
 * The one display format for keyboard shortcuts in menus, tooltips and help.
 * macOS: glyphs in Apple order with no separator (`⇧⌘E`, `⌥C`, `⌫`).
 * Elsewhere: `Ctrl+Shift+E`, `Alt+C`, `Backspace`.
 */
export function formatShortcutBinding(binding: string, platformValue?: string): string {
	return formatShortcutBindingWithLabels(binding, { platform: platformValue });
}

const ARIA_KEY_TOKENS = new Map<string, string>([
	['left', 'ArrowLeft'],
	['right', 'ArrowRight'],
	['up', 'ArrowUp'],
	['down', 'ArrowDown'],
	['escape', 'Escape'],
	['space', 'Space']
]);

export function formatShortcutAriaKey(binding: string, platformValue?: string): string {
	const mac = isApplePlatform(platformValue);
	return splitShortcutBinding(normalizeShortcutBinding(binding))
		.map((token) => {
			if (token === 'mod') return mac ? 'Meta' : 'Control';
			if (token === 'alt') return 'Alt';
			if (token === 'shift') return 'Shift';
			return ARIA_KEY_TOKENS.get(token) ?? KEY_LABELS.get(token) ?? token.toUpperCase();
		})
		.join('+');
}

export interface ShortcutBindingLabelOptions {
	platform?: string;
	labelForToken?: (token: string) => string | null;
}

const APPLE_MODIFIER_GLYPHS = new Map<string, string>([
	['alt', '⌥'],
	['shift', '⇧'],
	['mod', '⌘']
]);
const OTHER_MODIFIER_LABELS = new Map<string, string>([
	['mod', 'Ctrl'],
	['alt', 'Alt'],
	['shift', 'Shift']
]);
const APPLE_KEY_GLYPHS = new Map<string, string>([
	['backspace', '⌫'],
	['delete', '⌦'],
	['enter', '↩'],
	['tab', '⇥'],
	['left', '←'],
	['right', '→'],
	['up', '↑'],
	['down', '↓']
]);
const OTHER_KEY_GLYPHS = new Map<string, string>([
	['left', '←'],
	['right', '→'],
	['up', '↑'],
	['down', '↓']
]);

/** One token (modifier or key) in the shared display format. */
export function formatShortcutToken(
	token: string,
	options: ShortcutBindingLabelOptions = {}
): string {
	const mac = isApplePlatform(options.platform);
	const normalized = normalizeShortcutBinding(token) || token;
	const modifier = (mac ? APPLE_MODIFIER_GLYPHS : OTHER_MODIFIER_LABELS).get(normalized);
	if (modifier) return modifier;
	const layoutLabel = options.labelForToken?.(normalized);
	if (layoutLabel) return layoutLabel;
	const glyph = (mac ? APPLE_KEY_GLYPHS : OTHER_KEY_GLYPHS).get(normalized);
	if (glyph) return glyph;
	const label = KEY_LABELS.get(normalized);
	if (label) return label;
	return normalized.length === 1 ? normalized.toUpperCase() : normalized;
}

const APPLE_MODIFIER_ORDER = new Map<string, number>([
	['alt', 0],
	['shift', 1],
	['mod', 2]
]);

export function formatShortcutBindingWithLabels(
	binding: string,
	options: ShortcutBindingLabelOptions = {}
): string {
	const mac = isApplePlatform(options.platform);
	const tokens = splitShortcutBinding(normalizeShortcutBinding(binding));
	if (mac) {
		tokens.sort(
			(left, right) =>
				(APPLE_MODIFIER_ORDER.get(left) ?? 9) - (APPLE_MODIFIER_ORDER.get(right) ?? 9)
		);
	}
	return tokens.map((token) => formatShortcutToken(token, options)).join(mac ? '' : '+');
}

export const SHORTCUT_PRESET_SCHEMA = 'openpost-video-editor-shortcuts';
export const SHORTCUT_PRESET_VERSION = 1;

interface ParsedPresetCommand {
	id?: string;
	key?: string;
	binding?: string;
	shortcut?: string;
}

interface ParsedPreset {
	schema?: string;
	version?: number;
	overrides?: Record<string, string>;
	commands?: ParsedPresetCommand[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStringRecord(value: unknown): Record<string, string> | null {
	if (!isPlainRecord(value)) return null;
	const out: Record<string, string> = {};
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry !== 'string') return null;
		out[key] = entry;
	}
	return out;
}

function parseOptionalString(value: unknown): { ok: true; value?: string } | { ok: false } {
	if (value === undefined) return { ok: true };
	return typeof value === 'string' ? { ok: true, value } : { ok: false };
}

function parsePresetCommand(value: unknown): ParsedPresetCommand | null {
	if (!isPlainRecord(value)) return null;
	const id = parseOptionalString(value.id);
	const key = parseOptionalString(value.key);
	const binding = parseOptionalString(value.binding);
	const shortcut = parseOptionalString(value.shortcut);
	if (!id.ok || !key.ok || !binding.ok || !shortcut.ok) return null;
	return { id: id.value, key: key.value, binding: binding.value, shortcut: shortcut.value };
}

function parseOptionalVersion(value: unknown): { ok: true; value?: number } | { ok: false } {
	if (value === undefined) return { ok: true };
	return typeof value === 'number' && Number.isFinite(value) ? { ok: true, value } : { ok: false };
}

function parseOptionalOverrides(
	value: unknown
): { ok: true; value?: Record<string, string> } | { ok: false } {
	if (value === undefined) return { ok: true };
	const parsed = parseStringRecord(value);
	return parsed ? { ok: true, value: parsed } : { ok: false };
}

function parsePresetCommands(
	value: unknown
): { ok: true; value?: ParsedPresetCommand[] } | { ok: false } {
	if (value === undefined) return { ok: true };
	if (!Array.isArray(value)) return { ok: false };
	const commands: ParsedPresetCommand[] = [];
	for (const item of value) {
		const parsedCommand = parsePresetCommand(item);
		if (!parsedCommand) return { ok: false };
		commands.push(parsedCommand);
	}
	return { ok: true, value: commands };
}

function parsePresetObject(value: unknown): ParsedPreset | null {
	if (!isPlainRecord(value)) return null;
	const schema = parseOptionalString(value.schema);
	const version = parseOptionalVersion(value.version);
	const overrides = parseOptionalOverrides(value.overrides);
	const commands = parsePresetCommands(value.commands);
	if (!schema.ok || !version.ok || !overrides.ok || !commands.ok) return null;
	return {
		schema: schema.value,
		version: version.value,
		overrides: overrides.value,
		commands: commands.value
	};
}

export const shortcutOverrideRecordSchema = {
	parse(value: unknown): Record<string, string> {
		const parsed = parseStringRecord(value);
		if (!parsed) throw new Error('Invalid shortcut override record');
		return parsed;
	},
	safeParse(
		value: unknown
	): { success: true; data: Record<string, string> } | { success: false; error: Error } {
		const parsed = parseStringRecord(value);
		return parsed
			? { success: true, data: parsed }
			: { success: false, error: new Error('Invalid shortcut override record') };
	}
};

export type ShortcutPresetJson =
	| null
	| boolean
	| number
	| string
	| ShortcutPresetJson[]
	| { [key: string]: ShortcutPresetJson };

export interface ShortcutPresetDocument {
	schema: typeof SHORTCUT_PRESET_SCHEMA;
	version: typeof SHORTCUT_PRESET_VERSION;
	exportedAt: string;
	overrides: EditorShortcutOverrideMap;
	commands: Array<{
		id: EditorShortcutId;
		binding: string;
		defaultBinding: string;
		isCustom: boolean;
	}>;
}

export interface ShortcutPresetImport {
	overrides: EditorShortcutOverrideMap;
	importedCount: number;
	ignoredCount: number;
	sourceSchema: string | null;
	sourceVersion: number | null;
}

export interface ShortcutImportReview {
	result: ShortcutPresetImport;
	changes: Array<{ id: EditorShortcutId; from: string; to: string }>;
	conflicts: Array<{ binding: string; ids: EditorShortcutId[] }>;
}

export function createShortcutPreset(
	overrides: EditorShortcutOverrideMap = {},
	now = new Date()
): ShortcutPresetDocument {
	const clean = sanitizeShortcutOverrides(overrides);
	const bindings = resolveEditorShortcuts(clean);
	return {
		schema: SHORTCUT_PRESET_SCHEMA,
		version: SHORTCUT_PRESET_VERSION,
		exportedAt: now.toISOString(),
		overrides: clean,
		commands: EDITOR_SHORTCUT_DEFINITIONS.map(({ id }) => ({
			id,
			binding: bindings[id],
			defaultBinding: DEFAULT_EDITOR_SHORTCUTS[id],
			isCustom: id in clean
		}))
	};
}

export function parseShortcutPreset(
	value: ShortcutPresetJson | ShortcutPresetDocument
): ShortcutPresetImport {
	const source = parsePresetObject(value);
	if (!source) throw new Error('Invalid shortcut preset');
	const raw: Record<string, string> = {};
	let ignoredCount = 0;
	if (source.overrides) Object.assign(raw, source.overrides);
	else {
		for (const command of source.commands ?? []) {
			const id = command.id ?? command.key;
			const binding = command.binding ?? command.shortcut;
			if (!id || binding === undefined) {
				ignoredCount += 1;
				continue;
			}
			raw[id] = binding;
		}
	}
	for (const id of Object.keys(raw)) if (!isShortcutId(id)) ignoredCount += 1;
	const overrides = sanitizeShortcutOverrides(raw);
	const importedCount = Object.keys(raw).filter(isShortcutId).length;
	return {
		overrides,
		importedCount,
		ignoredCount,
		sourceSchema: source.schema ?? null,
		sourceVersion: source.version ?? null
	};
}

export function createShortcutImportReview(
	result: ShortcutPresetImport,
	currentOverrides: EditorShortcutOverrideMap
): ShortcutImportReview {
	const current = resolveEditorShortcuts(currentOverrides);
	const next = resolveEditorShortcuts(result.overrides);
	const changes = EDITOR_SHORTCUT_DEFINITIONS.flatMap(({ id }) =>
		current[id] === next[id] ? [] : [{ id, from: current[id], to: next[id] }]
	);
	const idsByBinding = (bindings: EditorShortcutBindingMap) => {
		const result = new Map<string, { binding: string; ids: EditorShortcutId[] }>();
		for (const { id } of EDITOR_SHORTCUT_DEFINITIONS) {
			const binding = normalizeShortcutBinding(bindings[id]);
			if (!binding) continue;
			const key = `${shortcutConflictScope(id)}\0${binding}`;
			const current = result.get(key);
			result.set(key, { binding, ids: [...(current?.ids ?? []), id] });
		}
		return result;
	};
	const currentIdsByBinding = idsByBinding(current);
	const conflicts = [...idsByBinding(next).entries()].flatMap(([key, { binding, ids }]) => {
		if (ids.length < 2) return [];
		const previous = currentIdsByBinding.get(key)?.ids ?? [];
		return previous.length === ids.length && previous.every((id, index) => id === ids[index])
			? []
			: [{ binding, ids }];
	});
	return { result, changes, conflicts };
}

const ACTIVATION_CONTROL_SELECTOR =
	'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="checkbox"], [role="switch"], [role="option"], [role="tab"], [role="radio"]';
const ARROW_CONTROL_SELECTOR =
	'[role="slider"], [role="spinbutton"], [role="scrollbar"], [role="tab"], [role="radio"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="listbox"], [role="menu"], [role="menubar"], [role="tablist"], [role="radiogroup"], [role="tree"], [role="treeitem"], [role="grid"], [role="gridcell"]';
// Menus, dialogs and popovers keep every key (typeahead, their own buttons),
// so letters never edit the timeline behind an open overlay.
const OVERLAY_SELECTOR =
	'[role="dialog"], [role="alertdialog"], [role="menu"], [role="menubar"], [role="listbox"]';
const ARROW_KEYS = new Set([
	'ArrowLeft',
	'ArrowRight',
	'ArrowUp',
	'ArrowDown',
	'Home',
	'End',
	'PageUp',
	'PageDown'
]);

export interface EditorShortcutTargetOptions {
	/**
	 * Project commands (save, undo, redo) run even inside an overlay or on keys
	 * a focused control handles itself. Text entry still wins.
	 */
	allowControls?: boolean;
	/**
	 * The focused control got focus from a pointer click, so it shows no focus
	 * ring and Enter or Space mean the editor (Space plays) rather than
	 * activating the control again.
	 */
	pointerFocus?: boolean;
}

/**
 * Whether the event target keeps this key from editor shortcuts. Text entry,
 * surfaces that own their keys and open overlays keep every key. A focused button, slider,
 * tab or menu keeps only the keys it handles itself (Enter and Space to
 * activate, arrows to step or move), so B, K or I still edit after a click on
 * the transport, the ruler or a tab.
 */
export function editorShortcutTargetIsDisabled(
	target: EventTarget | null,
	event?: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>,
	{ allowControls = false, pointerFocus = false }: EditorShortcutTargetOptions = {}
): boolean {
	if (!(target instanceof Element)) return false;
	if (target instanceof HTMLElement && target.isContentEditable) return true;
	if (target.closest('[data-editor-shortcuts-disabled]')) return true;
	if (target.closest('input, textarea, select, [contenteditable="true"]')) return true;
	if (target.closest('[data-editor-shortcuts-enabled]')) return false;
	if (target.closest('[data-editor-shortcuts-owned]')) return true;
	if (target.closest(OVERLAY_SELECTOR)) return !allowControls;
	if (allowControls || !event) return false;
	if (event.ctrlKey || event.metaKey) return false;
	if (ARROW_KEYS.has(event.key)) return target.closest(ARROW_CONTROL_SELECTOR) !== null;
	if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
		return !pointerFocus && target.closest(ACTIVATION_CONTROL_SELECTOR) !== null;
	}
	return false;
}
