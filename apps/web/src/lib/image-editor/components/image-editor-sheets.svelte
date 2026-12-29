<script lang="ts">
	import * as Sheet from '@openpost/ui/components/sheet';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { useImageEditor } from '../editor.svelte';
	import AssetPanel from './asset-panel.svelte';
	import LayerTree from './layer-tree.svelte';
	import PropertiesPanel from './properties-panel.svelte';

	let {
		mobileSheet = $bindable(),
		guestMode,
		onAIEdit,
		onOpenMedia,
		colorWorkspace,
		closeAddPanel,
		addChosenFiles
	}: {
		mobileSheet: 'assets' | 'layers' | 'properties' | null;
		guestMode: boolean;
		onAIEdit?: () => void;
		onOpenMedia: () => void;
		colorWorkspace: boolean;
		closeAddPanel: () => void;
		addChosenFiles: (files: File[], tagID?: string) => void;
	} = $props();
	const editor = useImageEditor();
</script>

<Sheet.Root
	open={mobileSheet === 'properties'}
	onOpenChange={(open) => {
		if (open) return;
		mobileSheet = null;
	}}
>
	<Sheet.Content
		side="bottom"
		modal={false}
		showCloseButton={false}
		data-density="editor"
		class="h-[62dvh]! w-full! rounded-t-2xl p-0"
	>
		<Sheet.Header class="sr-only">
			<Sheet.Title>{m.common_properties()}</Sheet.Title>
			<Sheet.Description>{m.image_editor_editing_controls()}</Sheet.Description>
		</Sheet.Header>
		<div class="relative min-h-0 flex-1 overflow-hidden">
			<Sheet.Close>
				{#snippet child({ props })}
					<Button
						{...props}
						variant="ghost"
						size="icon-sm"
						class="absolute end-1 top-0.5 z-20 [@media(pointer:coarse)]:top-0 [@media(pointer:coarse)]:size-11"
						aria-label={m.common_close()}
					>
						<ThemeIcon role="close" />
					</Button>
				{/snippet}
			</Sheet.Close>
			<PropertiesPanel {onAIEdit} {onOpenMedia} {colorWorkspace} />
		</div>
	</Sheet.Content>
</Sheet.Root>
<Sheet.Root
	open={mobileSheet === 'assets' || mobileSheet === 'layers'}
	onOpenChange={(open) => {
		if (open) return;
		closeAddPanel();
		mobileSheet = null;
	}}
>
	<Sheet.Content
		side={mobileSheet === 'layers' ? 'right' : 'bottom'}
		onCloseAutoFocus={(event) => {
			// Text added from the sheet is being typed; focus stays with it.
			if (editor.textEditing) event.preventDefault();
		}}
		showCloseButton={false}
		data-density="editor"
		class={mobileSheet === 'layers'
			? 'h-dvh! w-full! p-0 sm:max-w-sm!'
			: 'h-[62dvh]! w-full! rounded-t-2xl p-0'}
	>
		<Sheet.Header class="sr-only">
			<Sheet.Title
				>{mobileSheet === 'assets' ? m.common_add() : m.image_editor_layers()}</Sheet.Title
			>
			<Sheet.Description>{m.image_editor_editing_controls()}</Sheet.Description>
		</Sheet.Header>
		<div class="relative min-h-0 flex-1 overflow-hidden">
			<Sheet.Close>
				{#snippet child({ props })}
					<Button
						{...props}
						variant="ghost"
						size="icon-sm"
						class="absolute end-1 top-0.5 z-20 [@media(pointer:coarse)]:top-0 [@media(pointer:coarse)]:size-11"
						aria-label={m.common_close()}
					>
						<ThemeIcon role="close" />
					</Button>
				{/snippet}
			</Sheet.Close>
			{#if mobileSheet === 'assets'}
				<AssetPanel
					{guestMode}
					onclose={closeAddPanel}
					onfiles={addChosenFiles}
					ondone={closeAddPanel}
				/>
			{:else if mobileSheet === 'layers'}
				<LayerTree reserveEndSpace />
			{/if}
		</div>
	</Sheet.Content>
</Sheet.Root>
