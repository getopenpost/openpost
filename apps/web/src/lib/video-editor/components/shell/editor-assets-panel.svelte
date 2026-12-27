<!--
	Left editor column: the rail, group tabs and the panel host. The media pool
	ships with the editor; every other gallery loads when it is first opened.
-->
<script lang="ts">
	import { reviewStore } from '../../review/review-store.svelte';
	import { segments } from '@openpost/ui/motion';
	import { inspectorView } from '#lib/video-editor/inspector/inspector-view.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, getTextDirection } from '#lib/paraglide/runtime.js';
	import { Button } from '@openpost/ui/components/button';
	import { EditorTabs, LazyPanel } from '#lib/components/editor-density/index.ts';
	import { List as TabsList, Trigger as TabsTrigger } from '@openpost/ui/components/tabs';
	import * as Tooltip from '@openpost/ui/components/tooltip';
	import PanelResizeHandle from '#lib/components/panel-resize-handle.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import {
		ProtectedIcon,
		ThemeIcon,
		type ProtectedIconRole
	} from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/contracts';
	import { formatShortcutBinding } from '@openpost/editor-shared/settings';
	import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import {
		leftGroupForPanel,
		type LeftPanel,
		type LeftRailGroup
	} from '#lib/video-editor/shell/editor-layout.svelte.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import MediaPoolList from '../media-pool-list.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import { stockAvailability } from '#lib/video-editor/media/stock-availability.svelte.ts';

	type RailOption<T extends string> = { value: T; label: string } & (
		| { iconKind: 'protected'; icon: ProtectedIconRole }
		| { iconKind: 'theme'; icon: ThemeIconRole }
	);
	type GroupTab = { panel: LeftPanel; label: string; view?: 'project' | 'scenes' };
	// Rail tooltips open toward the panel, which mirrors in right-to-left locales.
	const tooltipSide = getTextDirection(getLocale()) === 'rtl' ? 'left' : 'right';

	const shell = getEditorShell();
	const { layout } = shell;
	const sidebarShortcut = $derived(
		formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_LEFT_SIDEBAR)
	);
	const projectId = $derived(shell.env.projectId);
	const importAsset = $derived(shell.imports.projectAssetImporter);
	const scheduleAutosave = shell.scheduleAutosave;

	const railOptions = $derived<RailOption<LeftRailGroup>[]>([
		{
			value: 'media',
			label: m.common_media(),
			iconKind: 'protected',
			icon: 'editor-media'
		},
		{
			value: 'text',
			label: m.video_editor_tool_text(),
			iconKind: 'protected',
			icon: 'editor-text'
		},
		{
			value: 'speech',
			label: m.video_editor_tool_speech(),
			iconKind: 'protected',
			icon: 'editor-speech'
		},
		{
			value: 'effects',
			label: m.common_effects(),
			iconKind: 'protected',
			icon: 'editor-effects'
		},
		{
			value: 'elements',
			label: m.video_editor_tool_elements(),
			iconKind: 'protected',
			icon: 'editor-shapes'
		},
		{ value: 'notes', label: m.compose_ai_context_notes(), iconKind: 'theme', icon: 'feedback' }
	]);
	const count = $derived(reviewStore.openNotes.length);
	const activeGroup = $derived(leftGroupForPanel(layout.leftPanel));
	const heading = $derived(
		railOptions.find((option) => option.value === activeGroup)?.label ?? m.video_editor_assets()
	);
	const groupTabs = $derived.by((): GroupTab[] => {
		switch (activeGroup) {
			case 'media':
				return [
					{ panel: 'media', view: 'project', label: m.common_media() },
					{ panel: 'media', view: 'scenes', label: m.video_editor_scenes() },
					{ panel: 'generate', label: m.common_generate() },
					// Stock appears only when this instance has a stock provider.
					...(stockAvailability.configured || layout.leftPanel === 'stock'
						? [{ panel: 'stock' as const, label: m.video_editor_stock_assets() }]
						: [])
				];
			case 'effects':
				return [
					{ panel: 'effects', label: m.common_effects() },
					{ panel: 'transitions', label: m.video_editor_transitions() }
				];
			default:
				return [];
		}
	});
	let mobileTabs = $state<HTMLDivElement>();
	$effect(() => {
		if (layout.mobileEditPane !== 'assets' || layout.viewportWidth >= 1024) return;
		mobileTabs
			?.querySelector(`[data-left-panel-tab="${activeGroup}"]`)
			?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	});
	const selectedIds = $derived(editorSelection.ids);
	const selectedTextId = $derived(
		editorSelection.itemId && timelineStore.itemById.get(editorSelection.itemId)?.type === 'text'
			? editorSelection.itemId
			: null
	);

	$effect(() => {
		// Ask once, when Media first opens, whether a stock provider exists.
		if (activeGroup === 'media') stockAvailability.check();
	});

	const groupTabKey = (tab: GroupTab): string => tab.view ?? tab.panel;
	const activeGroupTab = $derived(
		layout.leftPanel === 'media' ? layout.mediaPanelView : layout.leftPanel
	);

	function openGroupTab(key: string): void {
		const tab = groupTabs.find((candidate) => groupTabKey(candidate) === key);
		if (!tab) return;
		if (tab.panel === 'media') layout.mediaPanelView = tab.view ?? 'project';
		layout.openLeftPanel(tab.panel);
	}

	function moveFocus(
		event: KeyboardEvent,
		value: LeftRailGroup,
		orientation: 'horizontal' | 'vertical'
	): void {
		const options = railOptions;
		const currentIndex = options.findIndex((option) => option.value === value);
		const forward = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
		const backward = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
		let nextIndex: number | null = null;
		if (event.key === 'Home') nextIndex = 0;
		if (event.key === 'End') nextIndex = options.length - 1;
		if (event.key === forward) nextIndex = (currentIndex + 1) % options.length;
		if (event.key === backward) nextIndex = (currentIndex - 1 + options.length) % options.length;
		if (nextIndex === null) return;
		const next = options[nextIndex];
		if (!next) return;
		event.preventDefault();
		if (activeGroup !== next.value) layout.openLeftGroup(next.value);
		if (orientation === 'vertical') layout.expandLeftSidebar();
		requestAnimationFrame(() => {
			document
				.querySelector<HTMLButtonElement>(
					`[data-left-panel-tab="${next.value}"][data-tab-orientation="${orientation}"]`
				)
				?.focus();
		});
	}

	function applyTransition(presentation: string, direction?: string): void {
		shell.run('transition.apply', { presentation, direction });
	}

	function onEffectEdit(): void {
		scheduleAutosave();
		inspectorView.revealSection('effects');
		layout.showInspector();
	}
</script>

{#snippet railIcon(option: RailOption<LeftRailGroup>, className?: string)}
	{#if option.iconKind === 'protected'}
		<ProtectedIcon icon={option.icon} class={className} />
	{:else}
		<ThemeIcon role={option.icon} class={className} />
	{/if}
{/snippet}

<aside
	id="video-editor-assets-panel"
	class="relative h-auto min-h-0 w-full min-w-0 flex-1 flex-col border-b border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] lg:col-start-1 lg:row-start-1 {layout.leftFullColumn
		? 'lg:row-span-2'
		: 'lg:row-span-1'} lg:flex lg:h-auto lg:min-h-0 {layout.leftSidebarRail
		? `${layout.railLabels ? 'lg:w-14' : 'lg:w-11'} lg:overflow-hidden`
		: 'lg:w-auto'} lg:border-e lg:border-b-0 {layout.mobileEditPane === 'assets'
		? 'flex'
		: 'hidden'}"
	class:editor-panel-sheet={layout.mobileEditPane === 'assets'}
	aria-label={m.video_editor_assets()}
>
	<div class="flex min-h-0 flex-1">
		<nav
			class="hidden {layout.railLabels
				? 'w-14'
				: 'w-11'} shrink-0 flex-col border-e border-[var(--video-editor-border)] bg-[var(--video-editor-canvas)] lg:flex"
			aria-label={m.video_editor_assets()}
		>
			<div
				class="flex min-h-0 flex-1 flex-col"
				aria-label={m.video_editor_assets()}
				aria-orientation="vertical"
				role="tablist"
			>
				<div class="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto py-2">
					{#each railOptions as option (option.value)}
						<Tooltip.Root disabled={layout.railLabels}>
							<Tooltip.Trigger>
								{#snippet child({ props })}
									<Button
										{...props}
										variant={activeGroup === option.value ? 'secondary' : 'ghost'}
										size="icon-sm"
										class="shrink-0 text-[var(--video-editor-muted)] data-[active=true]:text-[var(--video-editor-focus)] {layout.railLabels
											? 'h-11! w-13! flex-col gap-0.5 px-0 text-[10px] leading-3 font-normal'
											: ''}"
										data-active={activeGroup === option.value}
										data-left-panel-tab={option.value}
										data-tab-orientation="vertical"
										role="tab"
										tabindex={activeGroup === option.value ? 0 : -1}
										aria-controls="video-editor-left-tool-panel"
										aria-label={option.value === 'notes' && count
											? m.video_editor_notes_count({ count })
											: option.label}
										aria-selected={activeGroup === option.value}
										onclick={() => layout.toggleLeftGroup(option.value)}
										onkeydown={(event) => moveFocus(event, option.value, 'vertical')}
									>
										{#if option.value === 'notes' && count}
											<span
												class="flex items-center tabular-nums {layout.railLabels
													? 'gap-1'
													: 'flex-col'}"
												aria-hidden="true"
											>
												{@render railIcon(option, 'size-3.5')}
												<span class="text-xs leading-none">{count}</span>
											</span>
										{:else}
											{@render railIcon(option)}
										{/if}
										{#if layout.railLabels}
											<span class="max-w-full truncate px-0.5">{option.label}</span>
										{/if}
									</Button>
								{/snippet}
							</Tooltip.Trigger>
							<Tooltip.Content side={tooltipSide}>{option.label}</Tooltip.Content>
						</Tooltip.Root>
					{/each}
				</div>
			</div>
			{#if layout.leftSidebarRail}
				<div
					class="flex shrink-0 flex-col items-center gap-1 border-t border-[var(--video-editor-border)] py-2"
				>
					<Button
						size="icon-sm"
						variant="ghost"
						class="shrink-0 text-[var(--video-editor-muted)]"
						aria-label={m.video_editor_expand_assets_panel()}
						aria-expanded={!layout.leftSidebarCollapsed}
						aria-controls="video-editor-assets-panel"
						data-layout-toggle="expand-left"
						onclick={() => layout.expandLeftSidebar()}
					>
						<ThemeIcon role="chevron-right" />
					</Button>
				</div>
			{/if}
		</nav>
		<div class="flex min-w-0 flex-1 flex-col {layout.leftSidebarRail ? 'lg:hidden' : ''}">
			{#if groupTabs.length > 1}
				<div
					class="flex h-8 shrink-0 items-center justify-between gap-1 border-b border-[var(--video-editor-border)] pe-1.5 [@media(pointer:coarse)]:h-11"
				>
					<h2 class="sr-only">{heading}</h2>
					<EditorTabs value={activeGroupTab} onValueChange={openGroupTab} class="min-w-0 flex-1">
						<TabsList aria-label={heading} class="h-8 border-b-0 [@media(pointer:coarse)]:h-11">
							{#each groupTabs as tab (groupTabKey(tab))}
								<TabsTrigger value={groupTabKey(tab)} data-left-group-tab={groupTabKey(tab)}>
									{tab.label}
								</TabsTrigger>
							{/each}
						</TabsList>
					</EditorTabs>
					<div class="hidden shrink-0 items-center gap-1 lg:flex">
						<Button
							size="icon-xs"
							variant="ghost"
							aria-label={m.video_editor_collapse_assets_panel()}
							aria-expanded={!layout.leftSidebarCollapsed}
							aria-controls="video-editor-assets-panel"
							data-layout-toggle="collapse-left"
							onclick={() => layout.toggleLeftSidebar()}
						>
							<ThemeIcon role="chevron-left" />
						</Button>
					</div>
				</div>
			{:else}
				<div
					class="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--video-editor-border)] ps-2.5 pe-1.5 [@media(pointer:coarse)]:h-11"
				>
					<h2 class="min-w-0 truncate text-xs font-semibold text-[var(--video-editor-text)]">
						{heading}
					</h2>
					<div class="hidden shrink-0 items-center gap-1 lg:flex">
						<Button
							size="icon-xs"
							variant="ghost"
							aria-label={m.video_editor_collapse_assets_panel()}
							aria-expanded={!layout.leftSidebarCollapsed}
							aria-controls="video-editor-assets-panel"
							data-layout-toggle="collapse-left"
							onclick={() => layout.toggleLeftSidebar()}
						>
							<ThemeIcon role="chevron-left" />
						</Button>
					</div>
				</div>
			{/if}
			<div
				class="segments flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--video-editor-border)] p-1 [--thumb-fill:var(--navigation-active)] [--thumb-shadow:none] lg:hidden"
				{@attach segments}
				aria-label={m.video_editor_assets()}
				aria-orientation="horizontal"
				bind:this={mobileTabs}
				role="tablist"
			>
				{#each railOptions as option (option.value)}
					<button
						type="button"
						class:active={activeGroup === option.value}
						class="relative flex min-h-8 shrink-0 items-center gap-1.5 rounded px-2 text-xs text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:text-navigation-active-foreground [@media(pointer:coarse)]:min-h-11"
						data-left-panel-tab={option.value}
						data-tab-orientation="horizontal"
						aria-label={option.value === 'notes' && count
							? m.video_editor_notes_count({ count })
							: option.label}
						role="tab"
						tabindex={activeGroup === option.value ? 0 : -1}
						aria-controls="video-editor-left-tool-panel"
						aria-selected={activeGroup === option.value}
						onclick={() => layout.toggleLeftGroup(option.value)}
						onkeydown={(event) => moveFocus(event, option.value, 'horizontal')}
					>
						{@render railIcon(option, 'size-3.5')}
						{option.label}
						{#if option.value === 'notes' && count}<span class="tabular-nums">{count}</span>{/if}
					</button>
				{/each}
			</div>
			<div
				id="video-editor-left-tool-panel"
				class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
				role="tabpanel"
				aria-label={heading}
			>
				{#if layout.stockPanelMounted}
					<div
						class="contents"
						hidden={layout.leftPanel !== 'stock'}
						inert={layout.leftPanel !== 'stock'}
					>
						{#if stockAvailability.configured === false}
							<div class="p-2">
								<EmptyState
									themeIconRole="image"
									title={m.stock_media_unavailable()}
									description={m.video_editor_stock_not_configured()}
									variant="muted"
									size="sm"
									headingLevel={3}
								/>
							</div>
						{:else}
							<LazyPanel
								load={() => import('../stock-browser-panel.svelte')}
								rows={6}
								skeleton="gallery"
							>
								{#snippet children({ default: StockBrowserPanel })}
									<StockBrowserPanel
										{projectId}
										oninserted={shell.selectInserted}
										importProjectAsset={importAsset}
									/>
								{/snippet}
							</LazyPanel>
						{/if}
					</div>
				{/if}
				{#if layout.generatePanelMounted}
					<div
						class="contents"
						hidden={layout.leftPanel !== 'generate'}
						inert={layout.leftPanel !== 'generate'}
					>
						<LazyPanel load={() => import('../local-ai-panel.svelte')}>
							{#snippet children({ default: LocalAiPanel })}
								<LocalAiPanel
									{projectId}
									oninserted={shell.onGeneratedAudioInserted}
									textVoiceRequest={shell.textVoiceRequest}
									importProjectAsset={importAsset}
								/>
							{/snippet}
						</LazyPanel>
					</div>
				{/if}
				{#if layout.leftPanel === 'media' && layout.mediaPanelView === 'project'}
					{#if shell.imports.sourceImportBusy}
						<p role="status" class="mx-2 mt-2 shrink-0 text-xs text-[var(--video-editor-muted)]">
							{m.video_editor_source_import_loading()}
						</p>
					{:else if shell.imports.sourceImportError}
						<InlineNotice
							tone="error"
							size="compact"
							class="mx-2 mt-2 shrink-0"
							message={shell.imports.sourceImportError}
							dismissLabel={m.common_dismiss()}
							onDismiss={() => (shell.imports.sourceImportError = '')}
						>
							{#snippet actions()}
								<Button
									size="sm"
									variant="outline"
									onclick={() => shell.imports.retryRequestedSource()}>{m.common_retry()}</Button
								>
							{/snippet}
						</InlineNotice>
					{/if}
					<MediaPoolList
						{projectId}
						deleteProjectMedia={shell.env.cloudStorage
							? shell.imports.deleteCloudProjectMedia
							: undefined}
						onUnsupportedAudio={shell.dialogs.requestUnsupportedAudioDecision}
						renameCloudMedia={shell.env.cloudStorage
							? shell.imports.renameCloudProjectMedia
							: undefined}
						onsequenceopen={shell.syncTabSelection}
						onsourceopen={(mediaId) => layout.openSourceMonitor(mediaId)}
						onextractsubtitles={(media) => shell.dialogs.openEmbeddedSubtitles(media)}
						onfindclips={(media) => shell.dialogs.openFindClips(media)}
						onimport={() => shell.run('media.import')}
						onimportfolder={() => shell.run('media.importFolderPicker')}
						onrecord={() => shell.run('media.record')}
						importProjectAsset={importAsset}
					/>
				{:else if layout.leftPanel === 'media'}
					<LazyPanel
						load={() => import('../scene-browser-panel.svelte')}
						rows={6}
						skeleton="gallery"
					>
						{#snippet children({ default: SceneBrowserPanel })}
							<SceneBrowserPanel />
						{/snippet}
					</LazyPanel>
				{:else if layout.leftPanel === 'text'}
					<LazyPanel load={() => import('../text-gallery.svelte')} rows={6} skeleton="gallery">
						{#snippet children({ default: TextGallery })}
							<TextGallery
								{importAsset}
								selectedTextItemId={selectedTextId}
								onapplied={scheduleAutosave}
								oninserted={shell.onTextInserted}
							/>
						{/snippet}
					</LazyPanel>
				{:else if layout.leftPanel === 'elements'}
					<LazyPanel load={() => import('../elements-gallery.svelte')} rows={6} skeleton="gallery">
						{#snippet children({ default: ElementsGallery })}
							<ElementsGallery {projectId} oninserted={shell.selectInserted} {importAsset} />
						{/snippet}
					</LazyPanel>
				{:else if layout.leftPanel === 'effects'}
					<LazyPanel load={() => import('../effects-gallery.svelte')} rows={6} skeleton="gallery">
						{#snippet children({ default: EffectsGallery })}
							<EffectsGallery
								selectedItemIds={selectedIds}
								oninserted={shell.selectInserted}
								onedit={onEffectEdit}
							/>
						{/snippet}
					</LazyPanel>
				{:else if layout.leftPanel === 'transitions'}
					<LazyPanel
						load={() => import('../transitions-gallery.svelte')}
						rows={6}
						skeleton="gallery"
					>
						{#snippet children({ default: TransitionsGallery })}
							<TransitionsGallery onapply={applyTransition} />
						{/snippet}
					</LazyPanel>
				{:else if layout.leftPanel === 'notes'}
					<LazyPanel load={() => import('../../review/notes-panel.svelte')}>
						{#snippet children({ default: NotesPanel })}
							<NotesPanel {layout} />
						{/snippet}
					</LazyPanel>
				{:else if layout.leftPanel === 'speech'}
					<LazyPanel load={() => import('../speech/speech-panel.svelte')}>
						{#snippet children({ default: SpeechPanel })}
							<SpeechPanel />
						{/snippet}
					</LazyPanel>
				{/if}
			</div>
		</div>
	</div>
	{#if !layout.leftSidebarRail}
		<PanelResizeHandle
			edge="right"
			value={layout.assetsPanelWidth}
			minimum={layout.assetsPanelBounds.min}
			maximum={layout.assetsPanelBounds.max}
			defaultValue={layout.panelDefaults.assets}
			label={m.video_editor_resize_media_panel()}
			onresize={(value) => layout.resizePanel('assets', value)}
			oncommit={(value) => layout.commitPanel('assets', value)}
		/>
	{/if}
</aside>
