<!--
	Right editor column: the inspector for the selected clip, transition or
	project canvas. The clip menu runs editor commands by id; tabs other than
	Properties load their panels on first use.
-->
<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import PanelResizeHandle from '$lib/components/panel-resize-handle.svelte';
	import { ProtectedIcon, ThemeIcon } from '$lib/themes/icons';
	import { formatShortcutBinding } from '@openpost/editor-shared/settings';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { editorSelection } from '$lib/video-editor/editor-selection.svelte';
	import { keyboardShortcuts } from '$lib/video-editor/settings/keyboard-shortcuts.svelte';
	import { sequenceStore } from '$lib/video-editor/sequences/sequence-store.svelte';
	import { transitionsStore } from '$lib/video-editor/timeline/actions/transitions.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { isTrackEffectivelyLocked } from '$lib/video-editor/timeline/utils/track-groups';
	import { aiCaptionService } from '$lib/video-editor/transcript/ai-caption-service.svelte';
	import { getEditorShell } from '$lib/video-editor/shell/editor-shell.svelte';
	import EditInspectorTabs from '../edit-inspector-tabs.svelte';
	import { resolveEditInspectorTabs } from '../edit-inspector-tabs';
	import ClipPropertiesPanel from '../clip-properties-panel.svelte';
	import ProjectCanvasPanel from '../project-canvas-panel.svelte';
	import SelectedTranscriptionControls from './selected-transcription-controls.svelte';

	const shell = getEditorShell();
	const { layout, tasks } = shell;
	const scheduleAutosave = shell.scheduleAutosave;
	const MOTION_TYPES = new Set([
		'video',
		'image',
		'lottie',
		'text',
		'subtitle',
		'shape',
		'composition'
	]);

	const itemId = $derived(editorSelection.itemId);
	const item = $derived(itemId ? timelineStore.itemById.get(itemId) : undefined);
	const transition = $derived(
		editorSelection.transitionId
			? transitionsStore.list.find((candidate) => candidate.id === editorSelection.transitionId)
			: undefined
	);
	const supportsEffects = $derived(itemId !== null && item?.type !== 'audio');
	const supportsMotion = $derived(itemId !== null && MOTION_TYPES.has(item?.type ?? ''));
	const isMedia = $derived(item?.type === 'video' || item?.type === 'audio');
	const isVideo = $derived(item?.type === 'video');
	const isText = $derived(item?.type === 'text');
	const isCompound = $derived(Boolean(item?.compositionId));
	const trackLocked = $derived(
		item ? isTrackEffectivelyLocked(item.trackId, timelineStore.tracks) : false
	);
	const tabs = $derived(
		resolveEditInspectorTabs({
			hasSelection: itemId !== null,
			supportsMotion,
			supportsEffects,
			isMedia
		})
	);
	// A tab that no longer applies to the selection falls back to the first one.
	const activeTab = $derived(
		tabs.includes(shell.editInspectorTab) ? shell.editInspectorTab : (tabs[0] ?? 'properties')
	);
	const aiCaptionJob = $derived(itemId ? aiCaptionService.jobForItem(itemId) : undefined);
	const heading = $derived.by(() => {
		if (editorSelection.transitionId) return m.video_editor_transition();
		if (editorSelection.itemIds.length > 1)
			return m.video_editor_items_selected({ count: editorSelection.itemIds.length });
		if (item) return item.label.trim() || m.video_editor_clip();
		return shell.env.project?.name.trim() || m.video_editor_shortcuts_section_project();
	});

	function resetScroll(node: HTMLElement, _key: string) {
		return {
			update() {
				node.scrollTop = 0;
			}
		};
	}
</script>

<aside
	id="video-editor-tools-panel"
	class="relative h-[min(44%,22rem)] min-h-0 w-full min-w-0 flex-none flex-col border-t border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] lg:col-start-3 lg:row-start-1 {layout.rightFullColumn
		? 'lg:row-span-2'
		: 'lg:row-span-1'} lg:flex lg:h-auto {layout.rightSidebarRail
		? 'lg:w-11 lg:overflow-hidden'
		: 'lg:w-auto'} lg:border-s lg:border-t-0 {layout.mobileEditPane === 'tools'
		? 'flex'
		: 'hidden'}"
	class:editor-panel-sheet={layout.mobileEditPane === 'tools'}
	aria-label={m.video_editor_inspector_panel()}
>
	{#if !layout.rightSidebarRail}
		<PanelResizeHandle
			edge="left"
			value={layout.effectiveInspectorPanelWidth}
			minimum={layout.inspectorPanelBounds.min}
			maximum={layout.inspectorPanelBounds.max}
			defaultValue={layout.panelDefaults.inspector}
			label={m.video_editor_resize_inspector()}
			onresize={(value) => layout.resizePanel('inspector', value)}
			oncommit={(value) => layout.commitPanel('inspector', value)}
		/>
	{/if}
	{#if layout.rightSidebarRail}
		<div class="hidden w-full shrink-0 flex-col items-center gap-2 py-2 lg:flex">
			<Button
				size="icon-sm"
				variant="ghost"
				class="shrink-0 text-[var(--video-editor-muted)]"
				aria-label={m.video_editor_expand_tools_panel()}
				title={`${m.video_editor_expand_tools_panel()} (${formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_RIGHT_SIDEBAR)})`}
				aria-expanded={!layout.rightSidebarCollapsed}
				aria-controls="video-editor-tools-panel"
				data-layout-toggle="expand-right"
				onclick={() => layout.expandRightSidebar()}
			>
				<ThemeIcon role="chevron-left" />
			</Button>
		</div>
	{/if}
	<div
		class="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--video-editor-border)] px-2 {layout.rightSidebarRail
			? 'lg:hidden'
			: ''}"
	>
		<h2 class="min-w-0 truncate text-sm font-medium text-[var(--video-editor-text)]">
			{heading}
		</h2>
		<div class="hidden shrink-0 items-center gap-1 lg:flex">
			<Button
				size="icon-xs"
				variant="ghost"
				aria-label={m.video_editor_collapse_tools_panel()}
				title={`${m.video_editor_collapse_tools_panel()} (${formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_RIGHT_SIDEBAR)})`}
				aria-expanded={!layout.rightSidebarCollapsed}
				aria-controls="video-editor-tools-panel"
				data-layout-toggle="collapse-right"
				onclick={() => layout.toggleRightSidebar()}
			>
				<ThemeIcon role="chevron-right" />
			</Button>
		</div>
		{#if itemId || transition}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							size="icon-xs"
							variant="ghost"
							aria-label={m.image_editor_more_actions()}
						>
							<ThemeIcon role="more-horizontal" />
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content class="video-editor-theme w-56" align="end">
					{#if transition}
						<DropdownMenu.Item onclick={() => shell.run('transition.remove')}>
							{m.video_editor_break_transition()}
						</DropdownMenu.Item>
					{:else}
						<DropdownMenu.Item onclick={() => shell.run('clip.split')}>
							{m.video_editor_split()}
						</DropdownMenu.Item>
						{#if isVideo}
							<DropdownMenu.Item
								disabled={tasks.scanningScenes || trackLocked}
								onclick={() => shell.run('clip.splitScenes')}
							>
								{m.video_editor_scene_split()}
							</DropdownMenu.Item>
						{/if}
						<DropdownMenu.Item onclick={() => shell.run('transition.addCrossfade')}>
							{m.video_editor_crossfade()}
						</DropdownMenu.Item>
						<DropdownMenu.Item
							onclick={() =>
								shell.run(isCompound ? 'clip.dissolveCompound' : 'clip.createCompound')}
						>
							{isCompound ? m.video_editor_dissolve_compound() : m.video_editor_create_compound()}
						</DropdownMenu.Item>
						<DropdownMenu.Separator />
						<DropdownMenu.Item variant="destructive" onclick={() => shell.run('clip.delete')}>
							{m.video_editor_delete_leave_gap()}
						</DropdownMenu.Item>
						<DropdownMenu.Item variant="destructive" onclick={() => shell.run('clip.rippleDelete')}>
							{m.video_editor_ripple_delete()}
						</DropdownMenu.Item>
					{/if}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
	</div>
	<div class="contents {layout.rightSidebarRail ? 'lg:hidden' : ''}">
		{#if tabs.length > 0}
			<EditInspectorTabs
				{tabs}
				bind:value={() => activeTab, (tab) => (shell.editInspectorTab = tab)}
			/>
		{/if}
	</div>

	{#if tasks.scanningScenes}
		<div
			role="status"
			class="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-xs text-muted-foreground {layout.rightSidebarRail
				? 'lg:hidden'
				: ''}"
		>
			<ProtectedIcon
				icon="loading"
				class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
			/>
			<span class="min-w-0 flex-1">{m.video_editor_scene_split()}</span>
			<Button size="xs" variant="ghost" onclick={() => tasks.cancelSceneScan()}
				>{m.common_cancel()}</Button
			>
		</div>
	{/if}

	<div
		class="min-h-0 flex-1 overflow-y-auto p-2 {layout.rightSidebarRail ? 'lg:hidden' : ''}"
		use:resetScroll={`${activeTab}:${item?.type ?? 'none'}`}
	>
		{#if transition}
			{#await import('../transition-properties-panel.svelte') then { default: TransitionPropertiesPanel }}
				<TransitionPropertiesPanel
					transitionId={transition.id}
					onedit={scheduleAutosave}
					onremove={() => editorSelection.selectTransition(null)}
				/>
			{/await}
		{:else if itemId && activeTab === 'properties'}
			<ClipPropertiesPanel
				{itemId}
				itemIds={editorSelection.itemIds}
				onedit={scheduleAutosave}
				oncreatevoice={shell.openTextVoice}
				onbrowsetextstyles={() => layout.showLeftPanel('text')}
			/>
		{:else if itemId && activeTab === 'motion' && supportsMotion}
			{#await import('../motion-presets-panel.svelte') then { default: MotionPresetsPanel }}
				<MotionPresetsPanel
					{itemId}
					itemIds={editorSelection.itemIds}
					frameWidth={sequenceStore.activeWidth}
					frameHeight={sequenceStore.activeHeight}
					fps={timelineStore.fps}
					animationPresets={editorSession.project?.animationPresets ?? []}
					onsavepreset={(preset) => editorSession.saveAnimationPreset(preset)}
					ondeletepreset={(presetId) => editorSession.deleteAnimationPreset(presetId)}
					variant="edit"
					onmotionclip={shell.motion.editMotionClip}
					onedit={scheduleAutosave}
				/>
			{/await}
			{#if isText}
				{#await import('../text-motion-panel.svelte') then { default: TextMotionPanel }}
					<TextMotionPanel {itemId} itemIds={editorSelection.itemIds} onedit={scheduleAutosave} />
				{/await}
			{/if}
		{:else if itemId && activeTab === 'effects' && supportsEffects}
			{#await import('../effects-panel.svelte') then { default: EffectsPanel }}
				<EffectsPanel {itemId} itemIds={editorSelection.itemIds} onedit={scheduleAutosave} />
			{/await}
		{:else if itemId && activeTab === 'transcript' && isMedia}
			<SelectedTranscriptionControls />
			<div class="mt-1">
				{#await import('../ai-caption-controls.svelte') then { default: AiCaptionControls }}
					<AiCaptionControls
						canGenerate={isMedia}
						busy={aiCaptionJob !== undefined}
						status={aiCaptionJob?.status}
						queuePosition={aiCaptionJob ? aiCaptionService.queuePosition(aiCaptionJob.id) : null}
						queueTotal={aiCaptionService.jobs.length}
						progress={aiCaptionJob?.progress ?? null}
						error={tasks.aiCaptionError}
						onstart={() => shell.run('clip.aiCaptions')}
						oncancel={() => {
							if (itemId) aiCaptionService.cancelForItem(itemId);
						}}
					/>
				{/await}
			</div>
			<div class="mt-1">
				{#await import('../transcript-panel.svelte') then { default: TranscriptPanel }}
					<TranscriptPanel
						ontextinserted={shell.onTranscriptTextInserted}
						itemIds={editorSelection.ids}
						onedit={scheduleAutosave}
					/>
				{/await}
			</div>
			<Button
				size="sm"
				variant="outline"
				class="mt-2 w-full [@media(pointer:coarse)]:min-h-11"
				disabled={shell.dialogs.speechCleanupItemIds.length === 0}
				onclick={() => shell.run('speech.cleanup')}
			>
				<ThemeIcon role="sparkles" class="size-3.5" />
				{m.recording_cleanup_action()}
			</Button>
		{:else if sequenceStore.activeSequenceId === null}
			<ProjectCanvasPanel onedit={scheduleAutosave} />
		{:else}
			<p class="px-1 py-3 text-sm text-[var(--video-editor-muted)]">
				{m.video_editor_select_clip()}
			</p>
		{/if}
	</div>
</aside>
