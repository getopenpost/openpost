<!--
	Right editor column: the inspector (`InspectorPanel`) for the selected
	clip, transition or project, with the column's resize and collapse
	controls. The Animate tab panel loads on first use.
-->
<script lang="ts">
	import { LazyPanel } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import PanelResizeHandle from '#lib/components/panel-resize-handle.svelte';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatShortcutBinding } from '@openpost/editor-shared/settings';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import InspectorPanel from '../inspector/inspector-panel.svelte';

	const shell = getEditorShell();
	const { layout, tasks } = shell;
	const scheduleAutosave = shell.scheduleAutosave;
	const toggleShortcut = $derived(
		formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_RIGHT_SIDEBAR)
	);
	const itemId = $derived(editorSelection.itemId);
	const item = $derived(itemId ? timelineStore.itemById.get(itemId) : undefined);
	const transition = $derived(
		editorSelection.transitionId
			? transitionsStore.list.find((candidate) => candidate.id === editorSelection.transitionId)
			: undefined
	);
	const isText = $derived(item?.type === 'text');
	let warmedMotionPresets = false;
	let warmedTextMotion = false;
	// Warm the Animate tab during idle time after selection, so clip clicks never
	// compete with module download/parse while tab switches still stay fast.
	$effect(() => {
		if (!itemId) return;
		const needMotion = !warmedMotionPresets;
		const needText = isText && !warmedTextMotion;
		if (!needMotion && !needText) return;
		const warm = () => {
			if (needMotion) {
				warmedMotionPresets = true;
				void import('../motion-presets-panel.svelte');
			}
			if (needText) {
				warmedTextMotion = true;
				void import('../text-motion-panel.svelte');
			}
		};
		if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
			const handle = window.requestIdleCallback(warm, { timeout: 1000 });
			return () => window.cancelIdleCallback(handle);
		}
		const timer = setTimeout(warm, 300);
		return () => clearTimeout(timer);
	});
	const headingText = $derived.by(() => {
		if (editorSelection.transitionId) return m.video_editor_transition();
		if (editorSelection.itemIds.length > 1)
			return m.video_editor_items_selected({ count: editorSelection.itemIds.length });
		if (item) return item.label.trim() || m.video_editor_clip();
		return (
			sequenceStore.activeSequence?.name ??
			(shell.env.project?.name.trim() || m.video_editor_shortcuts_section_project())
		);
	});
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
	aria-label={m.video_editor_menu_inspector()}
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
				aria-expanded={!layout.rightSidebarCollapsed}
				aria-controls="video-editor-tools-panel"
				data-layout-toggle="expand-right"
				onclick={() => layout.expandRightSidebar()}
			>
				<ThemeIcon role="chevron-left" />
			</Button>
		</div>
	{/if}
	<InspectorPanel
		class={layout.rightSidebarRail ? 'lg:hidden' : ''}
		{itemId}
		itemIds={editorSelection.itemIds}
		hasTransition={transition !== undefined}
		onedit={scheduleAutosave}
		oncreatevoice={shell.openTextVoice}
		onbrowsetextstyles={() => layout.showLeftPanel('text')}
	>
		{#snippet heading()}
			<h2 class="min-w-0 truncate text-sm font-medium text-[var(--video-editor-text)]">
				{headingText}
			</h2>
		{/snippet}
		{#snippet headerEnd()}
			{#if transition}
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props: menuProps })}
							<Button
								{...menuProps}
								size="icon-xs"
								variant="ghost"
								aria-label={m.common_more_actions()}
							>
								<ThemeIcon role="more-horizontal" />
							</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content class="video-editor-theme w-56" align="end">
						<DropdownMenu.Item onclick={() => shell.run('transition.remove')}>
							{m.video_editor_break_transition()}
						</DropdownMenu.Item>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			{/if}
			<div class="hidden shrink-0 items-center gap-1 lg:flex">
				<Button
					size="icon-xs"
					variant="ghost"
					aria-label={m.video_editor_collapse_tools_panel()}
					aria-expanded={!layout.rightSidebarCollapsed}
					aria-controls="video-editor-tools-panel"
					data-layout-toggle="collapse-right"
					onclick={() => layout.toggleRightSidebar()}
				>
					<ThemeIcon role="chevron-right" />
				</Button>
			</div>
		{/snippet}
		{#snippet status()}
			{#if tasks.scanningScenes}
				<div
					role="status"
					class="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-xs text-muted-foreground"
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
		{/snippet}
		{#snippet transitionProperties()}
			{#if transition}
				<LazyPanel load={() => import('../transition-properties-panel.svelte')}>
					{#snippet children({ default: TransitionPropertiesPanel })}
						<TransitionPropertiesPanel
							transitionId={transition.id}
							onedit={scheduleAutosave}
							onremove={() => editorSelection.selectTransition(null)}
						/>
					{/snippet}
				</LazyPanel>
			{/if}
		{/snippet}
		{#snippet animate()}
			{#if itemId}
				{#if isText}
					<LazyPanel load={() => import('../text-motion-panel.svelte')}>
						{#snippet children({ default: TextMotionPanel })}
							<TextMotionPanel
								{itemId}
								itemIds={editorSelection.itemIds}
								onedit={scheduleAutosave}
							/>
						{/snippet}
					</LazyPanel>
				{/if}
				<LazyPanel load={() => import('../motion-presets-panel.svelte')}>
					{#snippet children({ default: MotionPresetsPanel })}
						<MotionPresetsPanel
							{itemId}
							itemIds={editorSelection.itemIds}
							frameWidth={sequenceStore.activeWidth}
							frameHeight={sequenceStore.activeHeight}
							fps={timelineStore.fps}
							animationPresets={editorSession.project?.animationPresets ?? []}
							defaultPresetsOpen={!isText}
							onsavepreset={(preset) => editorSession.saveAnimationPreset(preset)}
							ondeletepreset={(presetId) => editorSession.deleteAnimationPreset(presetId)}
							onmotionclip={shell.animateSelection}
							onedit={scheduleAutosave}
						/>
					{/snippet}
				</LazyPanel>
			{/if}
		{/snippet}
	</InspectorPanel>
</aside>
