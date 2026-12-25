import { formatShortcut, shortcutBinding } from '#lib/shortcuts.ts';
import type { ImageEditorTool } from './types';

export type ImageEditorCommandID = (typeof commands)[number]['id'];

export type ImageEditorCommandCategory =
	| 'file'
	| 'edit'
	| 'layer'
	| 'view'
	| 'select'
	| 'tools'
	| 'help';
export type ImageEditorCommandAvailability =
	| 'always'
	| 'editable'
	| 'undo'
	| 'redo'
	| 'selection'
	| 'pixel_selection'
	| 'layer_selection'
	| 'layer_selection_any'
	| 'layer_selection_unlocked'
	| 'multi_selection'
	| 'group_selection'
	| 'clipboard'
	| 'crop_target'
	| 'image_selection'
	| 'text_selection'
	| 'several_pages'
	| 'project_idle'
	| 'guides';
export type ImageEditorCommandMobileGroup = 'select' | 'draw' | 'retouch';
export type ImageEditorCommandRailSlot =
	| 'select'
	| 'crop'
	| 'text'
	| 'shape'
	| 'draw'
	| 'eyedropper'
	| 'view';

export interface ImageEditorCommandShortcut {
	key: string;
	/** Physical key fallback for punctuation whose character changes with Shift, such as ] and }. */
	code?: string;
	primary?: boolean;
	shift?: boolean;
	alt?: boolean;
}

export interface ImageEditorCommandDescriptor {
	id: ImageEditorCommandID;
	category: ImageEditorCommandCategory;
	shortcuts: readonly ImageEditorCommandShortcut[];
	availability: ImageEditorCommandAvailability;
	tool?: ImageEditorTool;
	mobileGroup?: ImageEditorCommandMobileGroup;
	railSlot?: ImageEditorCommandRailSlot;
	menuOrder?: number;
	separatorBefore?: boolean;
	menuKind?: 'item' | 'checkbox';
	audience?: 'all' | 'guest' | 'cloud';
}

function toolCommand<T extends ImageEditorTool>(
	tool: T,
	shortcuts: readonly ImageEditorCommandShortcut[],
	placement: {
		railSlot: ImageEditorCommandRailSlot;
		mobileGroup: ImageEditorCommandMobileGroup;
		availability?: ImageEditorCommandAvailability;
	}
) {
	return {
		id: `tool_${tool}`,
		category: 'tools',
		tool,
		shortcuts,
		availability: placement.availability ?? 'editable',
		railSlot: placement.railSlot,
		mobileGroup: placement.mobileGroup
	} as const;
}

const commands = [
	{
		id: 'save',
		category: 'file',
		shortcuts: [{ key: 's', primary: true }],
		availability: 'editable',
		menuOrder: 10
	},
	{
		id: 'save_to_openpost',
		category: 'file',
		shortcuts: [],
		availability: 'always',
		audience: 'guest',
		menuOrder: 20
	},
	{
		id: 'version_history',
		category: 'file',
		shortcuts: [],
		availability: 'always',
		audience: 'cloud',
		menuOrder: 20
	},
	{
		id: 'create_checkpoint',
		category: 'file',
		shortcuts: [],
		availability: 'editable',
		audience: 'cloud',
		menuOrder: 30
	},
	{
		id: 'save_template',
		category: 'file',
		shortcuts: [],
		availability: 'editable',
		audience: 'cloud',
		menuOrder: 40
	},
	{
		id: 'resize_design',
		category: 'file',
		shortcuts: [],
		availability: 'editable',
		menuOrder: 50
	},
	{
		id: 'resize_into_copies',
		category: 'file',
		shortcuts: [],
		availability: 'editable',
		audience: 'cloud',
		menuOrder: 51
	},
	{
		id: 'export_project',
		category: 'file',
		shortcuts: [],
		availability: 'project_idle',
		separatorBefore: true,
		menuOrder: 60
	},
	{
		id: 'import_project',
		category: 'file',
		shortcuts: [],
		availability: 'project_idle',
		menuOrder: 70
	},
	{
		id: 'export_design',
		category: 'file',
		shortcuts: [{ key: 'e', primary: true, shift: true }],
		availability: 'always',
		separatorBefore: true,
		menuOrder: 80
	},
	{
		id: 'undo',
		category: 'edit',
		shortcuts: [{ key: 'z', primary: true }],
		availability: 'undo',
		menuOrder: 10
	},
	{
		id: 'redo',
		category: 'edit',
		shortcuts: [
			{ key: 'z', primary: true, shift: true },
			{ key: 'y', primary: true }
		],
		availability: 'redo',
		menuOrder: 20
	},
	{
		id: 'duplicate',
		category: 'edit',
		shortcuts: [{ key: 'j', primary: true }],
		availability: 'selection',
		menuOrder: 70
	},
	{
		id: 'group',
		category: 'layer',
		shortcuts: [{ key: 'g', primary: true }],
		availability: 'multi_selection',
		menuOrder: 10
	},
	{
		id: 'ungroup',
		category: 'layer',
		shortcuts: [{ key: 'g', primary: true, shift: true }],
		availability: 'group_selection',
		menuOrder: 20
	},
	{
		id: 'bring_to_front',
		category: 'layer',
		shortcuts: [{ key: ']', code: 'BracketRight', primary: true, shift: true }],
		availability: 'layer_selection_unlocked',
		separatorBefore: true,
		menuOrder: 22
	},
	{
		id: 'bring_forward',
		category: 'layer',
		shortcuts: [{ key: ']', code: 'BracketRight', primary: true }],
		availability: 'layer_selection_unlocked',
		menuOrder: 23
	},
	{
		id: 'send_backward',
		category: 'layer',
		shortcuts: [{ key: '[', code: 'BracketLeft', primary: true }],
		availability: 'layer_selection_unlocked',
		menuOrder: 24
	},
	{
		id: 'send_to_back',
		category: 'layer',
		shortcuts: [{ key: '[', code: 'BracketLeft', primary: true, shift: true }],
		availability: 'layer_selection_unlocked',
		menuOrder: 25
	},
	{
		id: 'toggle_visibility',
		category: 'layer',
		shortcuts: [{ key: 'h', primary: true, shift: true }],
		availability: 'layer_selection_any',
		separatorBefore: true,
		menuOrder: 26
	},
	{
		id: 'toggle_lock',
		category: 'layer',
		shortcuts: [{ key: 'l', primary: true, shift: true }],
		availability: 'layer_selection_any',
		menuOrder: 27
	},
	{
		id: 'replace_image',
		category: 'layer',
		shortcuts: [],
		availability: 'image_selection',
		separatorBefore: true,
		menuOrder: 28
	},
	{
		id: 'fill_page',
		category: 'layer',
		shortcuts: [],
		availability: 'image_selection',
		menuOrder: 29
	},
	{
		id: 'remove_background',
		mobileGroup: 'retouch',
		category: 'layer',
		shortcuts: [],
		availability: 'image_selection',
		menuOrder: 30
	},
	{
		id: 'cut_out_subject',
		mobileGroup: 'retouch',
		category: 'layer',
		shortcuts: [],
		availability: 'image_selection',
		menuOrder: 31
	},
	{
		id: 'rasterize',
		category: 'layer',
		shortcuts: [],
		availability: 'editable',
		separatorBefore: true,
		menuOrder: 40
	},
	{ id: 'merge_down', category: 'layer', shortcuts: [], availability: 'editable', menuOrder: 50 },
	{
		id: 'merge_selected',
		category: 'layer',
		shortcuts: [],
		availability: 'editable',
		menuOrder: 60
	},
	{ id: 'flatten_page', category: 'layer', shortcuts: [], availability: 'editable', menuOrder: 70 },
	{
		id: 'style_pages',
		category: 'layer',
		shortcuts: [],
		availability: 'several_pages',
		separatorBefore: true,
		menuOrder: 80
	},
	{
		id: 'select_all',
		category: 'select',
		shortcuts: [{ key: 'a', primary: true }],
		availability: 'always',
		menuOrder: 10
	},
	{
		id: 'deselect',
		category: 'select',
		shortcuts: [{ key: 'd', primary: true }],
		availability: 'selection',
		menuOrder: 20
	},
	{
		id: 'selection_invert',
		category: 'select',
		shortcuts: [{ key: 'i', primary: true, shift: true }],
		availability: 'pixel_selection',
		separatorBefore: true,
		menuOrder: 30
	},
	{
		id: 'selection_expand',
		category: 'select',
		shortcuts: [],
		availability: 'pixel_selection',
		menuOrder: 40
	},
	{
		id: 'selection_contract',
		category: 'select',
		shortcuts: [],
		availability: 'pixel_selection',
		menuOrder: 50
	},
	{
		id: 'selection_from_layer_alpha',
		category: 'select',
		shortcuts: [],
		availability: 'layer_selection',
		separatorBefore: true,
		menuOrder: 60
	},
	{
		id: 'copy',
		category: 'edit',
		shortcuts: [{ key: 'c', primary: true }],
		availability: 'selection',
		menuOrder: 40
	},
	{
		id: 'cut',
		category: 'edit',
		shortcuts: [{ key: 'x', primary: true }],
		availability: 'selection',
		separatorBefore: true,
		menuOrder: 30
	},
	{
		id: 'paste',
		category: 'edit',
		shortcuts: [{ key: 'v', primary: true }],
		availability: 'clipboard',
		menuOrder: 50
	},
	{
		id: 'delete',
		category: 'edit',
		shortcuts: [{ key: 'backspace' }, { key: 'delete' }],
		availability: 'selection',
		menuOrder: 60
	},
	{
		id: 'text_bold',
		category: 'edit',
		shortcuts: [{ key: 'b', primary: true }],
		availability: 'text_selection',
		separatorBefore: true,
		menuOrder: 80
	},
	{
		id: 'text_italic',
		category: 'edit',
		shortcuts: [{ key: 'i', primary: true }],
		availability: 'text_selection',
		menuOrder: 81
	},
	{
		id: 'text_underline',
		category: 'edit',
		shortcuts: [{ key: 'u', primary: true }],
		availability: 'text_selection',
		menuOrder: 82
	},
	{
		id: 'zoom_in',
		category: 'view',
		// Layouts type "+" with or without Shift, and "=" is the unshifted US key.
		shortcuts: [
			{ key: '+', primary: true },
			{ key: '+', primary: true, shift: true },
			{ key: '=', primary: true }
		],
		availability: 'always',
		separatorBefore: true,
		menuOrder: 92
	},
	{
		id: 'zoom_out',
		category: 'view',
		shortcuts: [{ key: '-', primary: true }],
		availability: 'always',
		menuOrder: 94
	},
	{
		id: 'fit_canvas',
		category: 'view',
		shortcuts: [{ key: '0', primary: true }],
		availability: 'always',
		menuOrder: 100
	},
	{
		id: 'zoom_100',
		category: 'view',
		shortcuts: [{ key: '1', primary: true }],
		availability: 'always',
		menuOrder: 110
	},
	{
		id: 'focus_canvas',
		category: 'view',
		shortcuts: [{ key: 'f' }],
		availability: 'always',
		menuOrder: 120
	},
	{
		id: 'toggle_inspector',
		category: 'view',
		shortcuts: [],
		availability: 'always',
		menuKind: 'checkbox',
		menuOrder: 10
	},
	{
		id: 'toggle_snapping',
		category: 'view',
		shortcuts: [],
		availability: 'always',
		menuKind: 'checkbox',
		separatorBefore: true,
		menuOrder: 20
	},
	{
		id: 'toggle_rulers',
		category: 'view',
		shortcuts: [],
		availability: 'always',
		menuKind: 'checkbox',
		menuOrder: 30
	},
	{
		id: 'toggle_guides',
		category: 'view',
		shortcuts: [],
		availability: 'always',
		menuKind: 'checkbox',
		menuOrder: 40
	},
	{
		id: 'toggle_grid',
		category: 'view',
		shortcuts: [],
		availability: 'always',
		menuKind: 'checkbox',
		menuOrder: 50
	},
	{
		id: 'toggle_snap_grid',
		category: 'view',
		shortcuts: [],
		availability: 'always',
		menuKind: 'checkbox',
		menuOrder: 60
	},
	{
		id: 'clear_guides',
		category: 'view',
		shortcuts: [],
		availability: 'guides',
		menuOrder: 80
	},
	{
		id: 'add_guide',
		category: 'view',
		shortcuts: [],
		availability: 'editable',
		menuOrder: 90
	},
	{
		id: 'open_help',
		category: 'help',
		shortcuts: [],
		availability: 'always',
		menuOrder: 10
	},
	toolCommand('select', [{ key: 'v' }], {
		railSlot: 'select',
		mobileGroup: 'select',
		availability: 'always'
	}),
	toolCommand('crop', [{ key: 'c' }], {
		railSlot: 'crop',
		mobileGroup: 'retouch',
		availability: 'crop_target'
	}),
	toolCommand('text', [{ key: 't' }], { railSlot: 'text', mobileGroup: 'draw' }),
	toolCommand('shape', [{ key: 'u' }], { railSlot: 'shape', mobileGroup: 'draw' }),
	toolCommand('marquee', [{ key: 'm' }], { railSlot: 'select', mobileGroup: 'select' }),
	toolCommand('ellipse_marquee', [{ key: 'm', shift: true }], {
		railSlot: 'select',
		mobileGroup: 'select'
	}),
	toolCommand('lasso', [{ key: 'l' }], { railSlot: 'select', mobileGroup: 'select' }),
	toolCommand('polygonal_lasso', [{ key: 'l', shift: true }], {
		railSlot: 'select',
		mobileGroup: 'select'
	}),
	toolCommand('magic_wand', [{ key: 'w' }], { railSlot: 'select', mobileGroup: 'select' }),
	toolCommand('pencil', [{ key: 'b' }, { key: 'p' }], { railSlot: 'draw', mobileGroup: 'draw' }),
	toolCommand('eraser', [{ key: 'e' }], { railSlot: 'draw', mobileGroup: 'retouch' }),
	toolCommand('magic_eraser', [{ key: 'e', shift: true }], {
		railSlot: 'draw',
		mobileGroup: 'retouch'
	}),
	toolCommand('bucket', [{ key: 'g', shift: true }], { railSlot: 'draw', mobileGroup: 'draw' }),
	toolCommand('gradient', [{ key: 'g' }], { railSlot: 'draw', mobileGroup: 'draw' }),
	toolCommand('eyedropper', [{ key: 'i' }], {
		railSlot: 'eyedropper',
		mobileGroup: 'select',
		availability: 'always'
	}),
	toolCommand('hand', [{ key: 'h' }], {
		railSlot: 'view',
		mobileGroup: 'select',
		availability: 'always'
	}),
	toolCommand('zoom', [{ key: 'z' }], {
		railSlot: 'view',
		mobileGroup: 'select',
		availability: 'always'
	})
] as const;

export const IMAGE_EDITOR_COMMANDS: readonly ImageEditorCommandDescriptor[] = commands;

const IMAGE_EDITOR_COMMAND_BY_ID = new Map(
	commands.map((command) => [command.id, command] as const)
);

export function imageEditorCommand(
	id: ImageEditorCommandID
): ImageEditorCommandDescriptor & (typeof commands)[number] {
	const command = IMAGE_EDITOR_COMMAND_BY_ID.get(id);
	if (!command) throw new Error(`Unknown Image Editor command: ${id}`);
	return command;
}

export function imageEditorCommandsForCategory(
	category: ImageEditorCommandCategory
): ImageEditorCommandDescriptor[] {
	return IMAGE_EDITOR_COMMANDS.filter((command) => command.category === category).sort(
		(left, right) => (left.menuOrder ?? 0) - (right.menuOrder ?? 0)
	);
}

export function imageEditorCommandsForMobileGroup(
	group: ImageEditorCommandMobileGroup
): ImageEditorCommandDescriptor[] {
	return IMAGE_EDITOR_COMMANDS.filter((command) => command.mobileGroup === group).sort(
		(left, right) => (left.menuOrder ?? 0) - (right.menuOrder ?? 0)
	);
}

/** Commands that also run while the text itself is being typed. */
export function isImageEditorTextCommand(
	id: ImageEditorCommandID
): id is 'text_bold' | 'text_italic' | 'text_underline' {
	return id === 'text_bold' || id === 'text_italic' || id === 'text_underline';
}

export const IMAGE_EDITOR_COMPACT_MENU_CATEGORIES = [
	'edit',
	'layer',
	'select',
	'tools'
] as const satisfies readonly ImageEditorCommandCategory[];
export type ImageEditorCompactMenuCategory = (typeof IMAGE_EDITOR_COMPACT_MENU_CATEGORIES)[number];

export function imageEditorCommandsForCompactMenu(): ImageEditorCommandDescriptor[] {
	return IMAGE_EDITOR_COMPACT_MENU_CATEGORIES.flatMap((category) =>
		imageEditorCommandsForCategory(category)
	);
}

export function imageEditorCommandsForRail(): ImageEditorCommandDescriptor[] {
	const seen = new Set<ImageEditorCommandRailSlot>();
	return IMAGE_EDITOR_COMMANDS.filter((command) => {
		if (!command.railSlot || seen.has(command.railSlot)) return false;
		seen.add(command.railSlot);
		return true;
	});
}

export function imageEditorCommandsForRailSlot(
	slot: ImageEditorCommandRailSlot
): ImageEditorCommandDescriptor[] {
	return IMAGE_EDITOR_COMMANDS.filter((command) => command.railSlot === slot);
}

export function imageEditorCommandForKeyboardEvent(
	event: Pick<
		KeyboardEvent,
		'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing'
	> &
		Partial<Pick<KeyboardEvent, 'code'>>
): ImageEditorCommandID | null {
	if (event.isComposing) return null;
	const primary = event.metaKey || event.ctrlKey;
	// Keep Latin layouts character-based, including AZERTY/Dvorak. Only plain
	// tool keys fall back to their physical location under non-Latin layouts.
	const typedKey = event.key.toLowerCase();
	const physicalToolKey =
		!primary &&
		!event.altKey &&
		/^[\p{L}\p{M}]+$/u.test(typedKey) &&
		!/\p{Script=Latin}/u.test(typedKey) &&
		/^Key[A-Z]$/.test(event.code ?? '')
			? event.code!.slice(3).toLowerCase()
			: null;
	for (const command of IMAGE_EDITOR_COMMANDS) {
		for (const shortcut of command.shortcuts) {
			if (
				(shortcut.key === typedKey ||
					(shortcut.code !== undefined && shortcut.code === event.code) ||
					(command.tool && shortcut.key === physicalToolKey)) &&
				Boolean(shortcut.primary) === primary &&
				Boolean(shortcut.shift) === event.shiftKey &&
				Boolean(shortcut.alt) === event.altKey
			)
				return command.id;
		}
	}
	return null;
}

/** Menus and tooltips show the first binding in the shared shortcut format. */
export function imageEditorShortcutLabel(
	command: ImageEditorCommandDescriptor,
	platform?: string
): string {
	const shortcut = command.shortcuts[0];
	return shortcut ? formatShortcut(shortcutBinding(shortcut), platform) : '';
}
