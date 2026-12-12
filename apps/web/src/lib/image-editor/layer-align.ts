import { m } from '#lib/paraglide/messages.js';
import type { ProtectedIconRole } from '@openpost/ui/themes/icons/protected-icon';
import type { ImageEditorController } from './editor.svelte';

export interface ImageEditorAlignAction {
	id:
		| 'left'
		| 'center_x'
		| 'right'
		| 'top'
		| 'center_y'
		| 'bottom'
		| 'distribute_horizontal'
		| 'distribute_vertical';
	icon: ProtectedIconRole;
	label: () => string;
	separatorBefore?: boolean;
}

/** One list for the inspector row, the Layer menu and the canvas context menu. */
export const IMAGE_EDITOR_ALIGN_ACTIONS: readonly ImageEditorAlignAction[] = [
	{
		id: 'left',
		icon: 'editor-align-left',
		label: () => m.image_editor_align_layers_left()
	},
	{
		id: 'center_x',
		icon: 'editor-align-center-horizontal',
		label: () => m.image_editor_align_layers_center()
	},
	{
		id: 'right',
		icon: 'editor-align-right',
		label: () => m.image_editor_align_layers_right()
	},
	{
		id: 'top',
		icon: 'editor-align-top',
		label: () => m.image_editor_align_layers_top()
	},
	{
		id: 'center_y',
		icon: 'editor-align-center-vertical',
		label: () => m.image_editor_align_layers_middle()
	},
	{
		id: 'bottom',
		icon: 'editor-align-bottom',
		label: () => m.image_editor_align_layers_bottom()
	},
	{
		id: 'distribute_horizontal',
		icon: 'editor-distribute-horizontal',
		label: () => m.common_distribute_horizontally(),
		separatorBefore: true
	},
	{
		id: 'distribute_vertical',
		icon: 'editor-distribute-vertical',
		label: () => m.common_distribute_vertically()
	}
];

export function imageEditorAlignActionEnabled(
	editor: ImageEditorController,
	action: ImageEditorAlignAction
): boolean {
	const layers = editor.selectedLayers;
	if (!editor.canEdit || layers.some((layer) => editor.isLayerLocked(layer.id))) return false;
	const distribute = action.id === 'distribute_horizontal' || action.id === 'distribute_vertical';
	return distribute ? layers.length >= 3 : layers.length >= 1;
}

/** Why an align or distribute action is unavailable, or empty when it can run. */
export function imageEditorAlignActionDisabledReason(
	editor: ImageEditorController,
	action: ImageEditorAlignAction
): string {
	if (imageEditorAlignActionEnabled(editor, action)) return '';
	if (!editor.canEdit) return m.image_editor_read_only();
	const distribute = action.id === 'distribute_horizontal' || action.id === 'distribute_vertical';
	return distribute
		? m.image_editor_distribute_requires_three()
		: m.image_editor_command_requires_unlocked_layer();
}

export function runImageEditorAlignAction(
	editor: ImageEditorController,
	action: ImageEditorAlignAction
): void {
	if (!imageEditorAlignActionEnabled(editor, action)) return;
	if (action.id === 'distribute_horizontal') editor.distributeSelected('horizontal');
	else if (action.id === 'distribute_vertical') editor.distributeSelected('vertical');
	else editor.alignSelected(action.id);
}
