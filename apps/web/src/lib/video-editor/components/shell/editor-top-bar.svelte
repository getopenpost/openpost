<!--
	Editor header, shared in shape with the Image Editor: back, a menubar led by
	the project name, the Edit and Color pages in the middle, then Assistant,
	save state, Undo, Redo and Export. Menu entries run editor commands by id,
	so a disabled entry carries the command's reason as its tooltip.
-->
<script lang="ts">
	import { MediaQuery } from 'svelte/reactivity';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import * as Menubar from '#lib/components/ui/menubar/index.ts';
	import EditorHeader from '#lib/components/editor-header.svelte';
	import EditorMenubar from '#lib/components/editor-menubar.svelte';
	import EditorTitleMenu from '#lib/components/editor-title-menu.svelte';
	import EditorWorkspaceTabs from '#lib/components/editor-workspace-tabs.svelte';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { editorWorkspace } from '#lib/video-editor/workspaces/editor-workspace.svelte.ts';
	import { LAYOUT_PRESETS, type LayoutPreset } from '#lib/video-editor/shell/panel-sizing.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import ExportButton from './export-button.svelte';
	import EditorStatusChip from './editor-status-chip.svelte';

	const shell = getEditorShell();
	const { layout } = shell;
	const project = $derived(shell.env.project);
	// Below the laptop breakpoint only the project menu stays; it then carries View and Help.
	const wide = new MediaQuery('(min-width: 1024px)');
	const presetLabels = {
		balanced: m.video_editor_layout_preset_balanced,
		preview: m.video_editor_layout_preset_preview,
		timeline: m.video_editor_layout_preset_timeline
	} satisfies Record<LayoutPreset, () => string>;

	function enabled(id: string): true | string {
		const command = editorCommands.get(id);
		if (!command) return m.video_editor_command_reason_unavailable();
		return command.enabled?.({ source: 'menu' }, {}) ?? true;
	}

	function shortcut(id: EditorShortcutId | undefined): string {
		const binding = id ? keyboardShortcuts.bindings[id] : undefined;
		return binding ? formatShortcutBinding(binding) : '';
	}

	function commandShortcut(id: string): string {
		return shortcut(editorCommands.get(id)?.shortcuts?.[0]);
	}

	function commandLabel(id: string): string {
		return editorCommands.get(id)?.label() ?? id;
	}
</script>

<!-- A registry command as a menu row; the label defaults to the command's own. -->
{#snippet item(id: string, label?: string)}
	{#if editorCommands.get(id)}
		{@const state = enabled(id)}
		<Menubar.Item
			disabled={state !== true}
			reason={state === true ? undefined : state}
			data-command={id}
			onSelect={() => shell.run(id)}
		>
			<span class="min-w-0 flex-1 truncate">{label ?? commandLabel(id)}</span>
			{#if commandShortcut(id)}
				<Menubar.Shortcut>{commandShortcut(id)}</Menubar.Shortcut>
			{/if}
		</Menubar.Item>
	{/if}
{/snippet}

<!-- A registry toggle as a checked row, so the menu shows what is on. -->
{#snippet toggle(id: string, label: string, checked: boolean)}
	{#if editorCommands.get(id)}
		{@const state = enabled(id)}
		<Menubar.CheckboxItem
			{checked}
			disabled={state !== true}
			reason={state === true ? undefined : state}
			data-command={id}
			onCheckedChange={() => shell.run(id)}
		>
			<span class="min-w-0 flex-1 truncate">{label}</span>
			{#if commandShortcut(id)}
				<Menubar.Shortcut>{commandShortcut(id)}</Menubar.Shortcut>
			{/if}
		</Menubar.CheckboxItem>
	{/if}
{/snippet}

{#snippet viewItems()}
	<Menubar.RadioGroup
		value={editorWorkspace.current}
		onValueChange={(page) => shell.run(page === 'color' ? 'workspace.color' : 'workspace.edit')}
	>
		<Menubar.RadioItem value="edit">
			<span class="flex-1">{m.video_editor_menu_edit_page()}</span>
			<Menubar.Shortcut>{shortcut('WORKSPACE_EDIT')}</Menubar.Shortcut>
		</Menubar.RadioItem>
		<Menubar.RadioItem value="color">
			<span class="flex-1">{m.video_editor_menu_color_page()}</span>
			<Menubar.Shortcut>{shortcut('WORKSPACE_COLOR')}</Menubar.Shortcut>
		</Menubar.RadioItem>
	</Menubar.RadioGroup>
	<Menubar.Separator />
	{@render toggle(
		'view.toggleLeftSidebar',
		m.video_editor_menu_media_panel(),
		!layout.leftSidebarCollapsed
	)}
	{@render toggle(
		'view.toggleRightSidebar',
		m.video_editor_menu_inspector(),
		!layout.rightSidebarCollapsed
	)}
	{@render toggle('view.toggleTheater', m.video_editor_theater_mode(), layout.theaterMode)}
	<Menubar.CheckboxItem
		checked={layout.leftSidebarFullColumn}
		onCheckedChange={() => shell.run('view.expandLeftColumn')}
	>
		{m.video_editor_menu_media_full_height()}
	</Menubar.CheckboxItem>
	<Menubar.CheckboxItem
		checked={layout.rightSidebarFullColumn}
		onCheckedChange={() => shell.run('view.expandRightColumn')}
	>
		{m.video_editor_menu_inspector_full_height()}
	</Menubar.CheckboxItem>
	<Menubar.Sub>
		<Menubar.SubTrigger>{m.video_editor_menu_layout_presets()}</Menubar.SubTrigger>
		<Menubar.SubContent class="video-editor-theme w-48">
			<Menubar.RadioGroup
				value={layout.activePreset ?? ''}
				onValueChange={(preset) => shell.run('view.layoutPreset', { preset })}
			>
				{#each LAYOUT_PRESETS as preset (preset)}
					<Menubar.RadioItem value={preset}>{presetLabels[preset]()}</Menubar.RadioItem>
				{/each}
			</Menubar.RadioGroup>
		</Menubar.SubContent>
	</Menubar.Sub>
	{@render item('view.resetLayout', m.video_editor_menu_reset_layout())}
{/snippet}

{#snippet helpItems()}
	{@render item('editor.shortcuts', m.video_editor_menu_keyboard_shortcuts())}
	{@render item('editor.settings', m.video_editor_settings_title())}
	{@render item('editor.feedback', m.feedback_open())}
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
		{#if project}
			<EditorMenubar ariaLabel={m.video_editor_menus()}>
				<EditorTitleMenu
					name={project.name}
					menuLabel={m.video_editor_project_menu()}
					nameLabel={m.video_editor_project_name()}
					bind:renaming={() => shell.renaming, (renaming) => (shell.renaming = renaming)}
					onrename={(name) => editorSession.renameProject(name)}
					class="text-[var(--video-editor-text)]"
					contentClass="video-editor-theme w-64"
				>
					{@render item('project.rename', m.common_rename())}
					{@render item('project.duplicate', m.video_editor_menu_duplicate())}
					{@render item('project.settings', m.video_editor_menu_project_settings())}
					{@render item('project.history', m.video_editor_history())}
					<Menubar.Separator />
					{@render item('media.import')}
					{@render item('media.record')}
					<Menubar.Separator />
					{@render item('project.export')}
					{#if layout.quickTrim}
						{@render item('project.exportOptions')}
					{/if}
					{@render item('project.exportFile', m.video_editor_menu_export_file())}
					{@render item('project.sendToOpenPost', m.video_editor_send_to_openpost())}
					{#if !wide.current}
						<Menubar.Separator />
						<Menubar.Group>
							<Menubar.GroupHeading class="text-xs font-normal text-[var(--video-editor-muted)]"
								>{m.video_editor_menu_view()}</Menubar.GroupHeading
							>
							{@render viewItems()}
						</Menubar.Group>
						<Menubar.Separator />
						{@render helpItems()}
					{/if}
				</EditorTitleMenu>
				{#if wide.current}
					<Menubar.Menu value="edit">
						<Menubar.Trigger>{m.video_editor_menu_edit()}</Menubar.Trigger>
						<Menubar.Content class="video-editor-theme min-w-56" align="start">
							{@render item('history.undo')}
							{@render item('history.redo')}
							<Menubar.Separator />
							{@render item('clipboard.cut')}
							{@render item('clipboard.copy')}
							{@render item('clipboard.paste')}
							{@render item('clip.duplicate')}
							<Menubar.Separator />
							{@render item('clip.delete', m.video_editor_menu_delete())}
							{@render item('clip.rippleDelete', m.video_editor_ripple_delete())}
							<Menubar.Separator />
							{@render item('clip.copyAttributes')}
							{@render item('clip.pasteAttributes')}
							{@render item('clip.resetAttributes', m.video_editor_menu_reset_attributes())}
						</Menubar.Content>
					</Menubar.Menu>
					<!-- Quick trim edits through its range list; clip and timeline tools wait for the full editor. -->
					{#if !layout.quickTrim}
						<Menubar.Menu value="clip">
							<Menubar.Trigger>{m.video_editor_menu_clip()}</Menubar.Trigger>
							<Menubar.Content class="video-editor-theme min-w-56" align="start">
								{@render item('clip.split')}
								{@render item('clip.trimToPlayhead')}
								{@render item('clip.join')}
								<Menubar.Separator />
								{@render item('clip.reverse')}
								{@render item('clip.freezeFrame')}
								{@render item('clip.splitScenes')}
								<Menubar.Separator />
								{@render item('clip.detachAudio')}
								{@render item('clip.link')}
								{@render item('clip.unlink')}
								<Menubar.Separator />
								{@render item('clip.createCompound')}
								{@render item('clip.dissolveCompound')}
								<Menubar.Separator />
								{@render item('transition.addCrossfade')}
								{@render item('clip.toggleDisabled')}
							</Menubar.Content>
						</Menubar.Menu>
						<Menubar.Menu value="timeline">
							<Menubar.Trigger>{m.video_editor_menu_timeline()}</Menubar.Trigger>
							<Menubar.Content class="video-editor-theme min-w-56" align="start">
								{@render item('text.add')}
								{@render item('adjustment.add')}
								{@render item('marker.toggle')}
								{@render item('track.add')}
								<Menubar.Separator />
								{@render item('gap.close')}
								{@render item('speech.openPanel')}
								<Menubar.Separator />
								{@render item('sequence.create')}
								{@render item('sequence.duplicate', m.video_editor_menu_duplicate_sequence())}
								<Menubar.Separator />
								{@render item('preview.saveFrame')}
								{@render item('preview.copyFrame')}
							</Menubar.Content>
						</Menubar.Menu>
					{/if}
					<Menubar.Menu value="view">
						<Menubar.Trigger>{m.video_editor_menu_view()}</Menubar.Trigger>
						<Menubar.Content class="video-editor-theme min-w-56" align="start">
							{@render viewItems()}
						</Menubar.Content>
					</Menubar.Menu>
					<Menubar.Menu value="help">
						<Menubar.Trigger>{m.video_editor_menu_help()}</Menubar.Trigger>
						<Menubar.Content class="video-editor-theme min-w-56" align="start">
							{@render helpItems()}
						</Menubar.Content>
					</Menubar.Menu>
				{/if}
			</EditorMenubar>
		{/if}
	{/snippet}
	{#snippet workspaces()}
		{#if project && !layout.quickTrim}
			<EditorWorkspaceTabs
				value={editorWorkspace.current}
				options={[
					{
						id: 'edit',
						label: m.video_editor_workspace_edit(),
						emblem: { kind: 'theme', role: 'edit' }
					},
					{
						id: 'color',
						label: m.video_editor_workspace_color(),
						emblem: { kind: 'theme', role: 'appearance' }
					}
				]}
				ariaLabel={m.editor_workspaces()}
				idPrefix="video-editor-workspace-tab"
				panelId="editor-workspace-panel"
				onvaluechange={(page) => shell.run(page === 'color' ? 'workspace.color' : 'workspace.edit')}
			/>
		{/if}
	{/snippet}
	{#snippet actions()}
		{#if project}
			<Tip label={m.video_editor_rail_assistant()} hint={m.video_editor_assistant_hint()}>
				{#snippet trigger(props)}
					<Button
						{...props}
						type="button"
						variant={layout.leftPanel === 'ai' ? 'secondary' : 'ghost'}
						size="icon-sm"
						aria-label={m.video_editor_rail_assistant()}
						aria-pressed={layout.leftPanel === 'ai'}
						onclick={() => layout.toggleLeftPanel('ai')}
					>
						<ThemeIcon role="assistant" />
					</Button>
				{/snippet}
			</Tip>
		{/if}
		{#if project || editorSession.saveError}
			<EditorStatusChip />
		{/if}
		<Tip label={m.video_editor_undo()} shortcut={shortcut('UNDO')}>
			{#snippet trigger(props)}
				<Button
					{...props}
					type="button"
					variant="ghost"
					size="icon-sm"
					class="hidden sm:inline-flex"
					disabled={!commandHistory.canUndo}
					aria-label={m.video_editor_undo()}
					onclick={() => shell.run('history.undo')}
				>
					<ThemeIcon role="undo" />
				</Button>
			{/snippet}
		</Tip>
		<Tip label={m.video_editor_redo()} shortcut={shortcut('REDO')}>
			{#snippet trigger(props)}
				<Button
					{...props}
					type="button"
					variant="ghost"
					size="icon-sm"
					class="hidden sm:inline-flex"
					disabled={!commandHistory.canRedo}
					aria-label={m.video_editor_redo()}
					onclick={() => shell.run('history.redo')}
				>
					<ThemeIcon role="redo" />
				</Button>
			{/snippet}
		</Tip>
		<!--
			Export slot: the one filled header action, with the running-export pill
			and the queue and previous exports popover.
		-->
		<div class="ms-1 flex items-center" data-export-slot>
			<ExportButton />
		</div>
	{/snippet}
</EditorHeader>
