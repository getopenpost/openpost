<!--
	Editor project bar: back link, project details, workspace tabs, save state,
	history, the project menu and Export. Menu entries run editor commands by id;
	the export dialog loads on first use.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { m } from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import EditorTitleInput from '$lib/components/editor-title-input.svelte';
	import EditorHeader from '$lib/components/editor-header.svelte';
	import SaveIndicator from '$lib/components/save-indicator.svelte';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import * as Popover from '$lib/components/ui/popover';
	import { ThemeIcon } from '$lib/themes/icons';
	import EditorWorkspaceTabs from '$lib/components/editor-workspace-tabs.svelte';
	import { showToast } from '$lib/toast';
	import { toUserMessage } from '$lib/video-editor/errors';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import { mediaRecovery } from '$lib/video-editor/media/media-recovery.svelte';
	import { formatMediaDuration } from '$lib/video-editor/media/library-view';
	import { sequenceStore } from '$lib/video-editor/sequences/sequence-store.svelte';
	import { commandHistory } from '$lib/video-editor/timeline/commands/command-store.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { editorWorkspace } from '$lib/video-editor/workspaces/editor-workspace.svelte';
	import { getEditorShell } from '$lib/video-editor/shell/editor-shell.svelte';
	import RenderQueueController from '../render-queue-controller.svelte';
	import RenderQueuePanel from '../render-queue-panel.svelte';

	let {
		agentStatus
	}: {
		agentStatus: 'connected' | 'disconnected' | 'working';
	} = $props();

	const shell = getEditorShell();
	const { layout, dialogs } = shell;
	const project = $derived(shell.env.project);
	const renderProject = $derived(shell.renderProject);
	const loadExportDialog = () => import('../export-dialog.svelte');

	const projectSummary = $derived.by(() => {
		if (!renderProject) return '';
		return m.video_editor_project_summary({
			width: renderProject.metadata.width,
			height: renderProject.metadata.height,
			fps: renderProject.metadata.fps,
			duration: formatMediaDuration(
				sequenceStore.activeDurationInFrames / renderProject.metadata.fps
			),
			clips: timelineStore.items.length,
			media: mediaPool.mediaList.length,
			issues: mediaRecovery.issueCount
		});
	});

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
</script>

<EditorHeader>
	{#snippet identity()}
		<a
			href="/video-editor"
			aria-label={m.video_editor_title()}
			class="flex size-8 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-9"
		>
			<ThemeIcon role="chevron-left" class="size-5" />
		</a>
		{#if project}
			<Popover.Root>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="ghost"
							size="sm"
							class="hidden h-8 max-w-16 min-w-0 truncate px-2 text-sm font-medium text-[var(--video-editor-text)] hover:bg-[var(--video-editor-control)] md:inline-flex md:max-w-48"
							title={m.video_editor_project_details()}
							data-project-details
						>
							{project.name}
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content side="bottom" align="start" class="video-editor-theme w-64">
					<EditorTitleInput
						value={project.name}
						ariaLabel={m.video_editor_project_name()}
						class="mb-2 w-full"
						onchange={(value) => editorSession.renameProject(value)}
					/>
					{#if projectSummary}
						<p
							class="text-xs leading-relaxed text-[var(--video-editor-text)] tabular-nums"
							data-project-summary
							title={projectSummary}
						>
							{projectSummary}
						</p>
					{/if}
				</Popover.Content>
			</Popover.Root>
		{/if}
	{/snippet}
	{#snippet workspaces()}
		<div>
			<EditorWorkspaceTabs
				value={editorWorkspace.current}
				options={[
					{
						id: 'edit',
						label: m.video_editor_workspace_edit(),
						emblem: { kind: 'protected', role: 'editor-cut' }
					},
					{
						id: 'color',
						label: m.video_editor_workspace_color(),
						emblem: { kind: 'theme', role: 'appearance' }
					},
					{
						id: 'motion',
						label: m.video_editor_workspace_motion(),
						emblem: { kind: 'protected', role: 'editor-layers' }
					}
				]}
				ariaLabel={m.video_editor_workspaces()}
				idPrefix="editor-workspace-tab"
				panelId="editor-workspace-panel"
				onvaluechange={(workspace) => shell.run(`workspace.${workspace}`)}
			/>
		</div>
	{/snippet}
	{#snippet actions()}
		<Button
			variant="outline"
			size="sm"
			class="hidden size-8 xl:inline-flex 2xl:w-auto 2xl:px-2 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
			aria-label={m.recording_cleanup_action()}
			title={m.recording_cleanup_action()}
			disabled={dialogs.speechCleanupItemIds.length === 0}
			onclick={() => shell.run('speech.cleanup')}
		>
			<ThemeIcon role="sparkles" class="size-3.5" />
			<span class="hidden 2xl:inline">{m.recording_cleanup_action()}</span>
		</Button>
		{#if agentStatus !== 'disconnected'}
			<span class="sr-only" role="status"
				>{agentStatus === 'working'
					? m.editor_agent_status_working()
					: m.editor_agent_status_connected()}</span
			>
		{/if}
		{#if editorSession.saveError}
			<Button
				type="button"
				variant="ghost"
				size="icon-xs"
				class="h-7 text-destructive hover:text-destructive lg:w-auto lg:px-2"
				aria-label={editorSession.saveConflict
					? m.video_editor_conflict_title()
					: `${m.video_editor_save_failed()}. ${m.common_retry()}`}
				title={editorSession.saveError}
				onclick={() =>
					editorSession.saveConflict ? dialogs.openHistory() : void shell.retrySave()}
			>
				<ThemeIcon role="refresh" class="size-3.5" />
				<span class="hidden lg:inline">
					{editorSession.saveConflict
						? m.video_editor_conflict_title()
						: `${m.video_editor_save_failed()}. ${m.common_retry()}`}
				</span>
			</Button>
		{:else}
			<SaveIndicator
				saving={editorSession.saving}
				saved={Boolean(project && !timelineStore.isDirty && !editorSession.projectDirty)}
				savingLabel={m.video_editor_saving()}
				savedLabel={shell.env.cloudStorage
					? m.video_editor_saved_cloud()
					: m.image_editor_public_saved_device()}
				class="max-sm:px-0"
			/>
		{/if}
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="hidden sm:inline-flex"
			disabled={!commandHistory.canUndo}
			aria-label={m.video_editor_undo()}
			title={m.video_editor_undo()}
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
			title={m.video_editor_redo()}
			onclick={() => shell.run('history.redo')}
		>
			<ThemeIcon role="redo" />
		</Button>
		{#if project}
			<div class="hidden 2xl:block">
				{#await import('../preview-diagnostics-panel.svelte') then { default: PreviewDiagnosticsPanel }}
					<PreviewDiagnosticsPanel />
				{/await}
			</div>
		{/if}
		{#if renderProject}
			{#key renderProject.id}
				<RenderQueueController
					projectId={renderProject.id}
					onerror={(error) =>
						showToast(toUserMessage(error, m.video_editor_export_failed()), 'error')}
				/>
			{/key}
		{/if}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						type="button"
						disabled={!project}
						variant="ghost"
						size="icon-xs"
						aria-label={m.image_editor_more_actions()}
					>
						<ThemeIcon role="more-horizontal" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content class="video-editor-theme w-52" align="end">
				<EditorTitleInput
					value={project?.name ?? ''}
					ariaLabel={m.video_editor_project_name()}
					class="mb-1 w-full"
					disabled={!project}
					onchange={(value) => editorSession.renameProject(value)}
					onkeydown={(event) => {
						if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
					}}
				/>
				<DropdownMenu.Item onclick={() => shell.run('project.save')}
					>{m.common_save()}</DropdownMenu.Item
				>
				<DropdownMenu.Item
					disabled={!commandHistory.canUndo}
					onSelect={() => shell.run('history.undo')}
				>
					{m.video_editor_undo()}
				</DropdownMenu.Item>
				<DropdownMenu.Item
					disabled={!commandHistory.canRedo}
					onSelect={() => shell.run('history.redo')}
				>
					{m.video_editor_redo()}
				</DropdownMenu.Item>
				<DropdownMenu.Separator />
				<DropdownMenu.Item onclick={() => shell.run('editor.feedback')}>
					{m.feedback_open()}
				</DropdownMenu.Item>
				<DropdownMenu.Item
					disabled={dialogs.speechCleanupItemIds.length === 0}
					onclick={() => shell.run('speech.cleanup')}
				>
					{m.recording_cleanup_action()}
				</DropdownMenu.Item>
				<DropdownMenu.Separator />
				<DropdownMenu.Item onclick={() => shell.run('text.add')}>
					{m.video_editor_add_text()}
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => shell.run('adjustment.add')}>
					{m.video_editor_add_adjustment_layer()}
				</DropdownMenu.Item>
				<DropdownMenu.Separator />
				<DropdownMenu.Label>{m.video_editor_sequences()}</DropdownMenu.Label>
				<DropdownMenu.Item onclick={() => shell.run('sequence.create')}>
					{m.video_editor_new_sequence()}
				</DropdownMenu.Item>
				<DropdownMenu.Item
					disabled={!sequenceStore.activeSequence}
					onclick={() => shell.run('sequence.duplicate')}
				>
					{m.video_editor_sequence_duplicate()}
				</DropdownMenu.Item>
				<DropdownMenu.Separator />
				<DropdownMenu.Label>{m.image_editor_view()}</DropdownMenu.Label>
				<DropdownMenu.Item
					data-layout-toggle="expand-column-left"
					onclick={() => shell.run('view.expandLeftColumn')}
				>
					{layout.leftSidebarFullColumn
						? m.video_editor_restore_panel_layout()
						: m.video_editor_expand_assets_column()}
				</DropdownMenu.Item>
				<DropdownMenu.Item
					data-layout-toggle="expand-column-right"
					onclick={() => shell.run('view.expandRightColumn')}
				>
					{layout.rightSidebarFullColumn
						? m.video_editor_restore_panel_layout()
						: m.video_editor_expand_tools_column()}
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => shell.run('workspace.edit')}>
					{m.video_editor_workspace_edit()}
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => shell.run('workspace.color')}>
					{m.video_editor_workspace_color()}
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => shell.run('workspace.motion')}>
					{m.video_editor_workspace_motion()}
				</DropdownMenu.Item>
				{#if shell.env.cloudStorage}
					<DropdownMenu.Item onclick={() => shell.run('project.history')}>
						{m.video_editor_history()}
					</DropdownMenu.Item>
				{/if}
				<DropdownMenu.Item disabled={!project} onclick={() => shell.run('project.export')}>
					{m.common_export()}
				</DropdownMenu.Item>
				<DropdownMenu.Item
					disabled={shell.sending ||
						timelineStore.items.length === 0 ||
						!workspaceCtx.currentWorkspace}
					onclick={() => shell.run('project.sendToOpenPost')}
				>
					{m.video_editor_send_to_openpost()}
				</DropdownMenu.Item>
				{#if shell.sentExport}
					<DropdownMenu.Separator />
					<DropdownMenu.Item
						onclick={() => shell.sentExport && void goto(shell.sentExport.composerHref)}
					>
						{m.video_editor_open_composer()}
					</DropdownMenu.Item>
				{/if}
				<DropdownMenu.Separator />
				<DropdownMenu.Label>{m.image_editor_help()}</DropdownMenu.Label>
				<DropdownMenu.Item onclick={() => shell.run('editor.settings')}>
					{m.video_editor_settings_title()}
				</DropdownMenu.Item>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
		{#if project}
			<RenderQueuePanel projectId={project.id} compactTrigger />
		{/if}
		<Button
			size="sm"
			variant="default"
			class="size-8 px-0 sm:h-8 sm:w-auto sm:min-w-0 sm:px-2.5 [@media(pointer:coarse)]:size-9"
			disabled={!project}
			aria-label={m.common_export()}
			onpointerenter={() => void loadExportDialog()}
			onfocus={() => void loadExportDialog()}
			onclick={() => shell.run('project.export')}
		>
			<ThemeIcon role="download" />
			<span class="hidden sm:inline">{m.common_export()}</span>
		</Button>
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
