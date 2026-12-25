<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { useImageEditorCommands } from '../command-context';
	import type { ImageEditorCommandID } from '../commands';
	import { useImageEditor } from '../editor.svelte';
	import {
		IMAGE_EDITOR_ALIGN_ACTIONS,
		imageEditorAlignActionEnabled,
		runImageEditorAlignAction
	} from '../layer-align';

	/**
	 * One layer menu for the canvas, the Layers list and the "…" beside a selection.
	 * Items act on the current selection through the shell's command registry, so labels,
	 * shortcuts and disabled states match the menubar.
	 */
	interface Props {
		kind?: 'context' | 'dropdown';
		/** Layers under the pointer, for the "Select layer" submenu when they overlap. */
		stackedLayerIDs?: readonly string[];
		/** Locked layer directly under the pointer when no unlocked layer was hit. */
		lockedLayerID?: string;
		onRename?: () => void;
	}

	let { kind = 'context', stackedLayerIDs = [], lockedLayerID = '', onRename }: Props = $props();

	const Menu = $derived<typeof ContextMenu | typeof DropdownMenu>(
		kind === 'dropdown' ? DropdownMenu : ContextMenu
	);
	const editor = useImageEditor();
	const commands = useImageEditorCommands();

	const single = $derived(editor.selectedLayers.length === 1 ? editor.selectedLayers[0] : null);
	const groupDestinations = $derived(single ? editor.groupDestinationsForLayer(single.id) : []);
	const hasImage = $derived(editor.selectedLayers.some((layer) => layer.type === 'image'));

	const groups: ImageEditorCommandID[][] = [
		['cut', 'copy', 'paste', 'duplicate'],
		['group', 'ungroup'],
		['bring_to_front', 'bring_forward', 'send_backward', 'send_to_back']
	];

	function layerName(id: string): string {
		return editor.activePage?.layers.find((layer) => layer.id === id)?.name ?? id;
	}
</script>

{#snippet commandItem(id: ImageEditorCommandID, variant: 'default' | 'destructive' = 'default')}
	{#if commands}
		<Menu.Item
			{variant}
			disabled={!commands.enabled(id)}
			reason={commands.disabledReason(id) || undefined}
			onSelect={() => commands.execute(id)}
		>
			{commands.label(id)}
			{#if commands.shortcut(id)}
				<Menu.Shortcut>{commands.shortcut(id)}</Menu.Shortcut>
			{/if}
		</Menu.Item>
	{/if}
{/snippet}

{#if lockedLayerID && editor.canEdit}
	<Menu.Item
		onSelect={() => {
			editor.updateLayer(lockedLayerID, { locked: false });
			editor.selectLayer(lockedLayerID);
		}}
	>
		{m.image_editor_unlock_layer({ name: layerName(lockedLayerID) })}
	</Menu.Item>
	<Menu.Separator />
{/if}
{#if stackedLayerIDs.length > 1}
	<Menu.Sub>
		<Menu.SubTrigger>{m.image_editor_select_layer()}</Menu.SubTrigger>
		<Menu.SubContent class="max-w-64 min-w-44">
			{#each stackedLayerIDs as id (id)}
				<Menu.Item onSelect={() => editor.selectLayer(id)}>
					<span class="min-w-0 flex-1 truncate">{layerName(id)}</span>
				</Menu.Item>
			{/each}
		</Menu.SubContent>
	</Menu.Sub>
	<Menu.Separator />
{/if}
{#each groups as group, index (index)}
	{#if index > 0}<Menu.Separator />{/if}
	{#each group as id (id)}
		{@render commandItem(id)}
	{/each}
	{#if index === 1}
		{#if single && groupDestinations.length > 0}
			<Menu.Sub>
				<Menu.SubTrigger disabled={editor.isLayerLocked(single.id)}
					>{m.image_editor_move_into_group()}</Menu.SubTrigger
				>
				<Menu.SubContent class="max-w-64 min-w-44">
					{#each groupDestinations as destination (destination.id)}
						<Menu.Item onSelect={() => editor.moveLayerToGroup(single.id, destination.id)}>
							<span class="min-w-0 flex-1 truncate">{destination.name}</span>
						</Menu.Item>
					{/each}
				</Menu.SubContent>
			</Menu.Sub>
		{/if}
		{#if single?.parent_id}
			<Menu.Item
				disabled={editor.isLayerLocked(single.id)}
				onSelect={() => editor.moveLayerOutOfGroup(single.id)}
			>
				{m.image_editor_move_out_of_group()}
			</Menu.Item>
		{/if}
	{/if}
{/each}
<Menu.Sub>
	<Menu.SubTrigger disabled={!editor.canEdit || editor.selectedLayers.length === 0}
		>{m.image_editor_align()}</Menu.SubTrigger
	>
	<Menu.SubContent class="min-w-44">
		{#each IMAGE_EDITOR_ALIGN_ACTIONS as action (action.id)}
			{#if action.separatorBefore}<Menu.Separator />{/if}
			<Menu.Item
				disabled={!imageEditorAlignActionEnabled(editor, action)}
				onSelect={() => runImageEditorAlignAction(editor, action)}
			>
				<ProtectedIcon icon={action.icon} />{action.label()}
			</Menu.Item>
		{/each}
	</Menu.SubContent>
</Menu.Sub>
<Menu.Separator />
{@render commandItem('toggle_visibility')}
{@render commandItem('toggle_lock')}
{#if onRename && single}
	<Menu.Item disabled={!editor.canEdit} onSelect={onRename}>
		{m.image_editor_rename_layer()}
	</Menu.Item>
{/if}
{#if hasImage}
	<Menu.Separator />
	{@render commandItem('replace_image')}
	{@render commandItem('tool_crop')}
	{@render commandItem('fill_page')}
	{@render commandItem('remove_background')}
	{@render commandItem('cut_out_subject')}
{/if}
<Menu.Separator />
{@render commandItem('delete', 'destructive')}
