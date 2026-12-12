<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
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
	 * One layer menu for the canvas and the Layers list (Figma and Canva convention).
	 * Items act on the current selection through the shell's command registry, so labels,
	 * shortcuts and disabled states match the menubar.
	 */
	interface Props {
		/** Layers under the pointer, for the "Select layer" submenu when they overlap. */
		stackedLayerIDs?: readonly string[];
		/** Locked layer directly under the pointer when no unlocked layer was hit. */
		lockedLayerID?: string;
		onRename?: () => void;
	}

	let { stackedLayerIDs = [], lockedLayerID = '', onRename }: Props = $props();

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
		<ContextMenu.Item
			{variant}
			disabled={!commands.enabled(id)}
			reason={commands.disabledReason(id) || undefined}
			onSelect={() => commands.execute(id)}
		>
			{commands.label(id)}
			{#if commands.shortcut(id)}
				<ContextMenu.Shortcut>{commands.shortcut(id)}</ContextMenu.Shortcut>
			{/if}
		</ContextMenu.Item>
	{/if}
{/snippet}

{#if lockedLayerID && editor.canEdit}
	<ContextMenu.Item
		onSelect={() => {
			editor.updateLayer(lockedLayerID, { locked: false });
			editor.selectLayer(lockedLayerID);
		}}
	>
		{m.image_editor_unlock_layer({ name: layerName(lockedLayerID) })}
	</ContextMenu.Item>
	<ContextMenu.Separator />
{/if}
{#if stackedLayerIDs.length > 1}
	<ContextMenu.Sub>
		<ContextMenu.SubTrigger>{m.image_editor_select_layer()}</ContextMenu.SubTrigger>
		<ContextMenu.SubContent class="max-w-64 min-w-44">
			{#each stackedLayerIDs as id (id)}
				<ContextMenu.Item onSelect={() => editor.selectLayer(id)}>
					<span class="min-w-0 flex-1 truncate">{layerName(id)}</span>
				</ContextMenu.Item>
			{/each}
		</ContextMenu.SubContent>
	</ContextMenu.Sub>
	<ContextMenu.Separator />
{/if}
{#each groups as group, index (index)}
	{#if index > 0}<ContextMenu.Separator />{/if}
	{#each group as id (id)}
		{@render commandItem(id)}
	{/each}
	{#if index === 1}
		{#if single && groupDestinations.length > 0}
			<ContextMenu.Sub>
				<ContextMenu.SubTrigger disabled={editor.isLayerLocked(single.id)}
					>{m.image_editor_move_into_group()}</ContextMenu.SubTrigger
				>
				<ContextMenu.SubContent class="max-w-64 min-w-44">
					{#each groupDestinations as destination (destination.id)}
						<ContextMenu.Item onSelect={() => editor.moveLayerToGroup(single.id, destination.id)}>
							<span class="min-w-0 flex-1 truncate">{destination.name}</span>
						</ContextMenu.Item>
					{/each}
				</ContextMenu.SubContent>
			</ContextMenu.Sub>
		{/if}
		{#if single?.parent_id}
			<ContextMenu.Item
				disabled={editor.isLayerLocked(single.id)}
				onSelect={() => editor.moveLayerOutOfGroup(single.id)}
			>
				{m.image_editor_move_out_of_group()}
			</ContextMenu.Item>
		{/if}
	{/if}
{/each}
<ContextMenu.Sub>
	<ContextMenu.SubTrigger disabled={!editor.canEdit || editor.selectedLayers.length === 0}
		>{m.image_editor_align()}</ContextMenu.SubTrigger
	>
	<ContextMenu.SubContent class="min-w-44">
		{#each IMAGE_EDITOR_ALIGN_ACTIONS as action (action.id)}
			{#if action.separatorBefore}<ContextMenu.Separator />{/if}
			<ContextMenu.Item
				disabled={!imageEditorAlignActionEnabled(editor, action)}
				onSelect={() => runImageEditorAlignAction(editor, action)}
			>
				<ProtectedIcon icon={action.icon} />{action.label()}
			</ContextMenu.Item>
		{/each}
	</ContextMenu.SubContent>
</ContextMenu.Sub>
<ContextMenu.Separator />
{@render commandItem('toggle_visibility')}
{@render commandItem('toggle_lock')}
{#if onRename && single}
	<ContextMenu.Item disabled={!editor.canEdit} onSelect={onRename}>
		{m.image_editor_rename_layer()}
	</ContextMenu.Item>
{/if}
{#if hasImage}
	<ContextMenu.Separator />
	{@render commandItem('fill_page')}
	{@render commandItem('remove_background')}
	{@render commandItem('cut_out_subject')}
{/if}
<ContextMenu.Separator />
{@render commandItem('delete', 'destructive')}
