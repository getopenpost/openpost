<script lang="ts">
	/**
	 * Project settings for the start page and the editor.
	 *
	 *   Start page: <ProjectSettingsDialog bind:open target={{ kind: 'stored', projectId, storage, workspaceId }} onsaved={refresh} />
	 *   Editor:     <ProjectSettingsDialog bind:open target={{ kind: 'open' }} onsaved={scheduleAutosave} />
	 *
	 * `onsaved` runs after a change was saved (stored) or applied to the live
	 * project (open); it does not run when nothing changed.
	 */
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import ProjectSettingsForm, { type ProjectSettingsTarget } from './project-settings-form.svelte';

	let {
		open = $bindable(false),
		target,
		onsaved
	}: {
		open?: boolean;
		target: ProjectSettingsTarget | null;
		onsaved?: () => void | Promise<void>;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme w-[calc(100%_-_2rem)] max-w-[560px] border-border bg-popover text-popover-foreground sm:max-w-[560px]"
	>
		<Dialog.Header>
			<Dialog.Title>{m.video_editor_menu_project_settings()}</Dialog.Title>
		</Dialog.Header>
		{#if target}
			<ProjectSettingsForm
				{target}
				oncancel={() => (open = false)}
				onsaved={async () => {
					open = false;
					await onsaved?.();
				}}
			/>
		{/if}
	</Dialog.Content>
</Dialog.Root>
