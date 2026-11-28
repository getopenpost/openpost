<!--
	Editor header: back, the project title as the project menu, one status
	chip, Undo, Redo and Export. Menu entries run editor commands by id, so a
	disabled entry shows the command's reason. The export dialog loads on
	first use.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import EditorHeader from '$lib/components/editor-header.svelte';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { ThemeIcon } from '$lib/themes/icons';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import { showToast } from '$lib/toast';
	import { toUserMessage } from '$lib/video-editor/errors';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { editorCommands } from '$lib/video-editor/commands/registry';
	import { keyboardShortcuts } from '$lib/video-editor/settings/keyboard-shortcuts.svelte';
	import { commandHistory } from '$lib/video-editor/timeline/commands/command-store.svelte';
	import { editorWorkspace } from '$lib/video-editor/workspaces/editor-workspace.svelte';
	import { LAYOUT_PRESETS, type LayoutPreset } from '$lib/video-editor/shell/panel-sizing';
	import { getEditorShell } from '$lib/video-editor/shell/editor-shell.svelte';
	import RenderQueueController from '../render-queue-controller.svelte';
	import RenderQueuePanel from '../render-queue-panel.svelte';
	import EditorStatusChip from './editor-status-chip.svelte';

	const shell = getEditorShell();
	const { layout, dialogs } = shell;
	const project = $derived(shell.env.project);
	const renderProject = $derived(shell.renderTarget);
	const loadExportDialog = () => import('../export-dialog.svelte');
	const presetLabels = {
		balanced: m.video_editor_layout_preset_balanced,
		preview: m.video_editor_layout_preset_preview,
		timeline: m.video_editor_layout_preset_timeline
	} satisfies Record<LayoutPreset, () => string>;

	let exportDialog = $state<{ openExportDialog(): void }>();
	let handledExportRequest = 0;
	// The dialog module loads on the first request; open it once it has mounted.
	$effect(() => {
		const request = dialogs.exportRequest;
		const dialog = exportDialog;
		if (!dialog || request === handledExportRequest) return;
		handledExportRequest = request;
		untrack(() => dialog.openExportDialog());
	});

	// Inline rename -----------------------------------------------------------------

	let titleTrigger = $state<HTMLButtonElement | null>(null);

	/** Starts the inline name field from the current name, selected. */
	function startRename(node: HTMLInputElement): void {
		node.value = project?.name ?? '';
		// The closing menu restores focus first; take it back on the next frame.
		requestAnimationFrame(() => {
			node.focus();
			node.select();
		});
	}

	function finishRename(input: HTMLInputElement, commit: boolean): void {
		if (!shell.renaming) return;
		const name = input.value.trim();
		if (commit && name && name !== project?.name) editorSession.renameProject(name);
		shell.renaming = false;
		requestAnimationFrame(() => titleTrigger?.focus());
	}

	// Commands ---------------------------------------------------------------------

	function enabled(id: string): true | string {
		const command = editorCommands.get(id);
		if (!command) return m.video_editor_command_reason_unavailable();
		return command.enabled?.({ source: 'menu' }, {}) ?? true;
	}

	function shortcut(id: EditorShortcutId): string {
		const binding = keyboardShortcuts.bindings[id];
		return binding ? formatShortcutBinding(binding) : '';
	}
</script>

{#snippet commandItem(id: string, label: string, shortcutId?: EditorShortcutId)}
	{@const state = enabled(id)}
	<DropdownMenu.Item
		disabled={state !== true}
		title={state === true ? undefined : state}
		data-command={id}
		onSelect={() => shell.run(id)}
	>
		<span class="min-w-0 flex-1 truncate">{label}</span>
		{#if shortcutId && shortcut(shortcutId)}
			<DropdownMenu.Shortcut>{shortcut(shortcutId)}</DropdownMenu.Shortcut>
		{/if}
	</DropdownMenu.Item>
{/snippet}

<EditorHeader>
	{#snippet identity()}
		<a
			href="/video-editor"
			aria-label={m.video_editor_title()}
			class="flex size-8 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-9"
		>
			<ThemeIcon role="chevron-left" class="size-5" />
		</a>
		{#if project && shell.renaming}
			<input
				use:startRename
				class="h-8 w-56 min-w-0 rounded-md border border-[var(--video-editor-border)] bg-transparent px-2 text-sm font-medium text-[var(--video-editor-text)] outline-none focus-visible:border-[var(--video-editor-focus)]"
				aria-label={m.video_editor_project_name()}
				dir="auto"
				onkeydown={(event) => {
					if (event.key === 'Enter') {
						// Keep Enter from activating the title button that replaces the field.
						event.preventDefault();
						finishRename(event.currentTarget, true);
					} else if (event.key === 'Escape') {
						event.preventDefault();
						event.stopPropagation();
						finishRename(event.currentTarget, false);
					}
				}}
				onblur={(event) => finishRename(event.currentTarget, true)}
			/>
		{:else if project}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							bind:ref={titleTrigger}
							variant="ghost"
							size="sm"
							class="h-8 max-w-64 min-w-0 gap-1 px-2 text-sm font-medium text-[var(--video-editor-text)] hover:bg-[var(--video-editor-control)]"
							aria-label={`${m.video_editor_project_menu()}: ${project.name}`}
							data-project-menu
						>
							<span class="truncate" dir="auto">{project.name}</span>
							<ThemeIcon role="chevron-down" class="size-3.5 shrink-0 opacity-70" />
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content class="video-editor-theme w-64" align="start">
					{@render commandItem('project.rename', m.common_rename())}
					{@render commandItem('project.settings', m.video_editor_menu_project_settings())}
					{@render commandItem('project.history', m.video_editor_history())}
					{@render commandItem('project.duplicate', m.video_editor_menu_duplicate())}
					{@render commandItem('project.exportFile', m.video_editor_menu_export_file())}
					{@render commandItem('project.sendToOpenPost', m.video_editor_send_to_openpost())}
					{@render commandItem('speech.cleanup', m.recording_cleanup_action())}
					<DropdownMenu.Separator />
					<DropdownMenu.Group>
						<DropdownMenu.GroupHeading class="text-xs font-normal text-[var(--video-editor-muted)]"
							>{m.video_editor_menu_view()}</DropdownMenu.GroupHeading
						>
						<DropdownMenu.CheckboxItem
							checked={editorWorkspace.current === 'color'}
							onCheckedChange={(checked) =>
								shell.run(checked ? 'workspace.color' : 'workspace.edit')}
						>
							<span class="flex-1">{m.video_editor_menu_color_page()}</span>
							<DropdownMenu.Shortcut>{shortcut('WORKSPACE_COLOR')}</DropdownMenu.Shortcut>
						</DropdownMenu.CheckboxItem>
						<DropdownMenu.CheckboxItem
							checked={editorWorkspace.current === 'motion'}
							onCheckedChange={(checked) =>
								shell.run(checked ? 'workspace.motion' : 'workspace.edit')}
						>
							<span class="flex-1">{m.video_editor_menu_motion_page()}</span>
							<DropdownMenu.Shortcut>{shortcut('WORKSPACE_MOTION')}</DropdownMenu.Shortcut>
						</DropdownMenu.CheckboxItem>
						<DropdownMenu.CheckboxItem
							checked={layout.leftSidebarFullColumn}
							onCheckedChange={() => shell.run('view.expandLeftColumn')}
						>
							{m.video_editor_menu_media_full_height()}
						</DropdownMenu.CheckboxItem>
						<DropdownMenu.CheckboxItem
							checked={layout.rightSidebarFullColumn}
							onCheckedChange={() => shell.run('view.expandRightColumn')}
						>
							{m.video_editor_menu_inspector_full_height()}
						</DropdownMenu.CheckboxItem>
						<DropdownMenu.Sub>
							<DropdownMenu.SubTrigger
								>{m.video_editor_menu_layout_presets()}</DropdownMenu.SubTrigger
							>
							<DropdownMenu.SubContent class="video-editor-theme w-48">
								<DropdownMenu.RadioGroup
									value={layout.activePreset ?? ''}
									onValueChange={(preset) => shell.run('view.layoutPreset', { preset })}
								>
									{#each LAYOUT_PRESETS as preset (preset)}
										<DropdownMenu.RadioItem value={preset}
											>{presetLabels[preset]()}</DropdownMenu.RadioItem
										>
									{/each}
								</DropdownMenu.RadioGroup>
							</DropdownMenu.SubContent>
						</DropdownMenu.Sub>
						{@render commandItem('view.resetLayout', m.video_editor_menu_reset_layout())}
					</DropdownMenu.Group>
					<DropdownMenu.Separator />
					{@render commandItem(
						'editor.shortcuts',
						m.video_editor_menu_keyboard_shortcuts(),
						'SHOW_SHORTCUTS'
					)}
					{@render commandItem('editor.settings', m.video_editor_settings_title(), 'OPEN_SETTINGS')}
					{@render commandItem('editor.feedback', m.feedback_open())}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
		{#if project || editorSession.saveError}
			<EditorStatusChip />
		{/if}
	{/snippet}
	{#snippet workspaces()}
		{#if editorWorkspace.current !== 'edit'}
			<Button
				variant="outline"
				size="sm"
				class="h-7 gap-1.5 px-2.5 text-xs"
				title={`${m.video_editor_back_to_edit()} (Esc)`}
				onclick={() => shell.run('workspace.edit')}
			>
				<ThemeIcon role="arrow-left" class="size-3.5" />
				{m.video_editor_back_to_edit()}
			</Button>
		{/if}
	{/snippet}
	{#snippet actions()}
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="hidden sm:inline-flex"
			disabled={!commandHistory.canUndo}
			aria-label={m.video_editor_undo()}
			title={`${m.video_editor_undo()} (${shortcut('UNDO')})`}
			onclick={() => shell.run('history.undo')}
		>
			<ThemeIcon role="undo" />
		</Button>
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="hidden sm:inline-flex"
			disabled={!commandHistory.canRedo}
			aria-label={m.video_editor_redo()}
			title={`${m.video_editor_redo()} (${shortcut('REDO')})`}
			onclick={() => shell.run('history.redo')}
		>
			<ThemeIcon role="redo" />
		</Button>
		{#if renderProject}
			{#key renderProject.id}
				<RenderQueueController
					projectId={renderProject.id}
					onerror={(error) =>
						showToast(toUserMessage(error, m.video_editor_export_failed()), 'error')}
				/>
			{/key}
		{/if}
		<!--
			Export slot: the one filled header action. The export batch's Export
			button (running-export badge plus previous exports popover) replaces
			this button and the interim queue trigger, and keeps calling the
			`project.export` command.
		-->
		<div class="ms-1 flex items-center gap-1" data-export-slot>
			{#if project}
				<RenderQueuePanel projectId={project.id} compactTrigger />
			{/if}
			<Button
				size="sm"
				variant="default"
				class="size-8 px-0 sm:h-8 sm:w-auto sm:min-w-0 sm:px-2.5 [@media(pointer:coarse)]:size-9"
				disabled={!project}
				aria-label={m.common_export()}
				title={`${m.common_export()} (${shortcut('EXPORT')})`}
				onpointerenter={() => void loadExportDialog()}
				onfocus={() => void loadExportDialog()}
				onclick={() => shell.run('project.export')}
			>
				<ThemeIcon role="download" />
				<span class="hidden sm:inline">{m.common_export()}</span>
			</Button>
		</div>
		{#if dialogs.loaded('export')}
			{#await loadExportDialog() then { default: ExportDialog }}
				<ExportDialog
					bind:this={exportDialog}
					{project}
					ondone={(result) =>
						showToast(m.video_editor_export_done({ name: result.fileName }), 'success')}
					onerror={(error) =>
						showToast(toUserMessage(error, m.video_editor_export_failed()), 'error')}
				/>
			{/await}
		{/if}
	{/snippet}
</EditorHeader>
