<script lang="ts">
	/**
	 * The one New video dialog: name (prefilled "Video, 28 Nov"), format, and
	 * where to save it. Every creation path uses it.
	 *
	 *   <NewVideoDialog bind:open initialFormat={preset} {gate} oncreated={(id, storage) => ...} />
	 *
	 * - `initialFormat` preselects a format each time the dialog opens.
	 * - `gate` is the page's workspace gate; without one the dialog creates its own.
	 * - `oncreated` runs after the project exists. Without it the dialog opens the
	 *   new project in the editor.
	 */
	import * as Dialog from '@openpost/ui/components/dialog';
	import { m } from '#lib/paraglide/messages.js';
	import type { WorkspaceGate } from '#lib/video-editor/gate/workspace-gate.svelte.ts';
	import type { CloudCreationDenied } from '#lib/video-editor/cloud/project-repository.ts';
	import type { ProjectStorage } from '#lib/video-editor/project/project-list.ts';
	import type { ProjectCreationSettings } from '#lib/video-editor/project/project-presets.ts';
	import NewVideoForm from './new-video-form.svelte';

	let {
		open = $bindable(false),
		initialFormat = null,
		denied,
		gate,
		oncreated
	}: {
		open?: boolean;
		/** A format to preselect, 'custom' to open the custom size fields, or null for the default. */
		initialFormat?: ProjectCreationSettings | 'custom' | null;
		denied?: CloudCreationDenied;
		gate?: WorkspaceGate;
		oncreated?: (projectId: string, storage: ProjectStorage) => void | Promise<void>;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme w-[calc(100%_-_2rem)] max-w-[560px] border-border bg-popover text-popover-foreground sm:max-w-[560px]"
	>
		<Dialog.Header>
			<Dialog.Title>{m.common_new_video()}</Dialog.Title>
		</Dialog.Header>
		<NewVideoForm
			{initialFormat}
			{denied}
			{gate}
			oncancel={() => (open = false)}
			oncreated={async (projectId, storage) => {
				open = false;
				await oncreated?.(projectId, storage);
			}}
			navigate={!oncreated}
		/>
	</Dialog.Content>
</Dialog.Root>
