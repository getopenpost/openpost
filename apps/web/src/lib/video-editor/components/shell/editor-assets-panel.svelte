<!--
	Left editor column: the rail, group tabs and the panel host. The media pool
	ships with the editor; every other gallery loads when it is first opened.
-->
<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import PanelResizeHandle from '$lib/components/panel-resize-handle.svelte';
	import InlineNotice from '$lib/components/inline-notice.svelte';
	import { ProtectedIcon, ThemeIcon, type ProtectedIconRole } from '$lib/themes/icons';
	import type { ThemeIconRole } from '$lib/themes/contracts';
	import { formatShortcutBinding } from '@openpost/editor-shared/settings';
	import { editorSelection } from '$lib/video-editor/editor-selection.svelte';
	import { keyboardShortcuts } from '$lib/video-editor/settings/keyboard-shortcuts.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import {
		leftGroupForPanel,
		type LeftPanel,
		type LeftRailGroup
	} from '$lib/video-editor/shell/editor-layout.svelte';
	import { getEditorShell } from '$lib/video-editor/shell/editor-shell.svelte';
	import MediaPoolList from '../media-pool-list.svelte';
	import MediaTaskProgress from '../media-task-progress.svelte';
	import SelectedTranscriptionControls from './selected-transcription-controls.svelte';

	let {
		agentStatus,
		agentSessionId
	}: {
		agentStatus: 'connected' | 'disconnected' | 'working';
		agentSessionId: string | null;
	} = $props();

	type RailOption<T extends string> = { value: T; label: string } & (
		| { iconKind: 'protected'; icon: ProtectedIconRole }
		| { iconKind: 'theme'; icon: ThemeIconRole }
	);
	type GroupTab = { panel: LeftPanel; label: string; view?: 'project' | 'scenes' };

	const shell = getEditorShell();
	const { layout } = shell;
	const projectId = $derived(shell.env.projectId);
	const importAsset = $derived(shell.imports.projectAssetImporter);
	const scheduleAutosave = shell.scheduleAutosave;

	const railOptions = $derived<RailOption<LeftRailGroup>[]>([
		{
			value: 'media',
			label: m.video_editor_tool_media(),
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
			value: 'transcript',
			label: m.video_editor_tool_captions(),
			iconKind: 'protected',
			icon: 'editor-captions'
		},
		{
			value: 'effects',
			label: m.video_editor_effects(),
			iconKind: 'protected',
			icon: 'editor-effects'
		},
		{
			value: 'elements',
			label: m.video_editor_tool_elements(),
			iconKind: 'protected',
			icon: 'editor-shapes'
		},
		{ value: 'library', label: m.video_editor_library(), iconKind: 'theme', icon: 'favorite' }
	]);
	const utilityOptions = $derived<RailOption<'ai'>[]>([
		{ value: 'ai', label: m.video_editor_local_ai(), iconKind: 'theme', icon: 'sparkles' }
	]);
	const allOptions = $derived<RailOption<LeftRailGroup | 'ai'>[]>([
		...railOptions,
		...utilityOptions
	]);
	const activeGroup = $derived(leftGroupForPanel(layout.leftPanel));
	const heading = $derived(
		activeGroup === 'ai'
			? m.video_editor_local_ai()
			: (railOptions.find((option) => option.value === activeGroup)?.label ??
					m.video_editor_assets())
	);
	const groupTabs = $derived.by((): GroupTab[] => {
		switch (activeGroup) {
			case 'media':
				return [
					{ panel: 'media', view: 'project', label: m.video_editor_media_tab() },
					{ panel: 'media', view: 'scenes', label: m.video_editor_scenes() },
					{ panel: 'stock', label: m.video_editor_stock_assets() }
				];
			case 'effects':
				return [
					{ panel: 'effects', label: m.video_editor_effects() },
					{ panel: 'transitions', label: m.video_editor_transition() }
				];
			case 'elements':
				return [
					// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- This generated message names geometric drawing elements, not an object structure.
					{ panel: 'shapes', label: m.video_editor_shapes() },
					{ panel: 'backgrounds', label: m.video_editor_backgrounds_title() },
					{ panel: 'stickers', label: m.video_editor_stickers() },
					{ panel: 'lottie', label: m.video_editor_animations() },
					{ panel: 'timers', label: m.video_editor_timers() }
				];
			default:
				return [];
		}
	});
	const selectedIds = $derived(editorSelection.ids);
	const selectedIsMedia = $derived.by(() => {
		const type = editorSelection.itemId
			? timelineStore.itemById.get(editorSelection.itemId)?.type
			: undefined;
		return type === 'video' || type === 'audio';
	});
	const selectedTextId = $derived(
		editorSelection.itemId && timelineStore.itemById.get(editorSelection.itemId)?.type === 'text'
			? editorSelection.itemId
			: null
	);

	function groupTabActive(tab: GroupTab): boolean {
		if (tab.panel === 'media')
			return layout.leftPanel === 'media' && layout.mediaPanelView === (tab.view ?? 'project');
		return layout.leftPanel === tab.panel;
	}

	function openGroupTab(tab: GroupTab): void {
		if (tab.panel === 'media') layout.mediaPanelView = tab.view ?? 'project';
		layout.openLeftPanel(tab.panel);
	}

	function moveFocus(
		event: KeyboardEvent,
		value: LeftRailGroup | 'ai',
		orientation: 'horizontal' | 'vertical'
	): void {
		const options = allOptions;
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
		if (next.value === 'ai') {
			if (layout.leftPanel !== 'ai') layout.openLeftPanel('ai');
		} else if (activeGroup !== next.value) layout.openLeftGroup(next.value);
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
		shell.editInspectorTab = 'effects';
		layout.showInspector();
	}
</script>

{#snippet railIcon(option: RailOption<LeftRailGroup | 'ai'>, className?: string)}
	{#if option.iconKind === 'protected'}
		<ProtectedIcon icon={option.icon} class={className} />
	{:else}
		<ThemeIcon role={option.icon} class={className} />
	{/if}
{/snippet}

{#snippet agentDot(className: string)}
	<span
		class="absolute {className} size-1.5 rounded-full bg-[var(--video-editor-focus)] {agentStatus ===
		'working'
			? 'motion-safe:animate-pulse'
			: ''}"
		aria-hidden="true"
		data-agent-dot
	></span>
{/snippet}

<aside
	id="video-editor-assets-panel"
	class="relative h-auto min-h-0 w-full min-w-0 flex-1 flex-col border-b border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] lg:col-start-1 lg:row-start-1 {layout.leftFullColumn
		? 'lg:row-span-2'
		: 'lg:row-span-1'} lg:flex lg:h-auto lg:min-h-0 {layout.leftSidebarRail
		? 'lg:w-11 lg:overflow-hidden'
		: 'lg:w-auto'} lg:border-e lg:border-b-0 {layout.mobileEditPane === 'assets'
		? 'flex'
		: 'hidden'}"
	class:editor-panel-sheet={layout.mobileEditPane === 'assets'}
	aria-label={m.video_editor_assets()}
>
	<div class="flex min-h-0 flex-1">
		<nav
			class="hidden w-11 shrink-0 flex-col border-e border-[var(--video-editor-border)] bg-[var(--video-editor-canvas)] lg:flex"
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
						<Tooltip.Root>
							<Tooltip.Trigger>
								{#snippet child({ props })}
									<Button
										{...props}
										variant={activeGroup === option.value ? 'secondary' : 'ghost'}
										size="icon-sm"
										class="shrink-0 text-[var(--video-editor-muted)] data-[active=true]:text-[var(--video-editor-focus)]"
										data-active={activeGroup === option.value}
										data-left-panel-tab={option.value}
										data-tab-orientation="vertical"
										role="tab"
										tabindex={activeGroup === option.value ? 0 : -1}
										aria-controls="video-editor-left-tool-panel"
										aria-label={option.label}
										aria-selected={activeGroup === option.value}
										onclick={() => layout.toggleLeftGroup(option.value)}
										onkeydown={(event) => moveFocus(event, option.value, 'vertical')}
									>
										{@render railIcon(option)}
									</Button>
								{/snippet}
							</Tooltip.Trigger>
							<Tooltip.Content side="right">{option.label}</Tooltip.Content>
						</Tooltip.Root>
					{/each}
				</div>
				<div
					class="flex shrink-0 flex-col items-center gap-1 border-t border-[var(--video-editor-border)] py-2"
				>
					{#each utilityOptions as option (option.value)}
						<Tooltip.Root>
							<Tooltip.Trigger>
								{#snippet child({ props })}
									<Button
										{...props}
										variant={layout.leftPanel === option.value ? 'secondary' : 'ghost'}
										size="icon-sm"
										class="relative text-[var(--video-editor-muted)] data-[active=true]:text-[var(--video-editor-focus)]"
										data-active={layout.leftPanel === option.value}
										data-left-panel-tab={option.value}
										data-tab-orientation="vertical"
										role="tab"
										tabindex={layout.leftPanel === option.value ? 0 : -1}
										aria-controls="video-editor-left-tool-panel"
										aria-label={option.label}
										aria-selected={layout.leftPanel === option.value}
										onclick={() => layout.toggleLeftPanel(option.value)}
										onkeydown={(event) => moveFocus(event, option.value, 'vertical')}
									>
										{@render railIcon(option)}
										{#if agentStatus !== 'disconnected'}{@render agentDot('end-1 top-1')}{/if}
									</Button>
								{/snippet}
							</Tooltip.Trigger>
							<Tooltip.Content side="right">{option.label}</Tooltip.Content>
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
						title={`${m.video_editor_expand_assets_panel()} (${formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_LEFT_SIDEBAR)})`}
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
			<div
				class="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--video-editor-border)] px-2"
			>
				<h2 class="min-w-0 truncate text-sm font-medium text-[var(--video-editor-text)]">
					{heading}
				</h2>
				<div class="hidden shrink-0 items-center gap-1 lg:flex">
					<Button
						size="icon-xs"
						variant="ghost"
						aria-label={m.video_editor_collapse_assets_panel()}
						title={`${m.video_editor_collapse_assets_panel()} (${formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_LEFT_SIDEBAR)})`}
						aria-expanded={!layout.leftSidebarCollapsed}
						aria-controls="video-editor-assets-panel"
						data-layout-toggle="collapse-left"
						onclick={() => layout.toggleLeftSidebar()}
					>
						<ThemeIcon role="chevron-left" />
					</Button>
				</div>
			</div>
			<div
				class="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--video-editor-border)] p-1 lg:hidden"
				aria-label={m.video_editor_assets()}
				aria-orientation="horizontal"
				role="tablist"
			>
				{#each allOptions as option (option.value)}
					<button
						type="button"
						class:active={activeGroup === option.value}
						class="relative flex min-h-8 shrink-0 items-center gap-1.5 rounded px-2 text-xs text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:bg-navigation-active [&.active]:text-navigation-active-foreground [@media(pointer:coarse)]:min-h-11"
						data-left-panel-tab={option.value}
						data-tab-orientation="horizontal"
						role="tab"
						tabindex={activeGroup === option.value ? 0 : -1}
						aria-controls="video-editor-left-tool-panel"
						aria-selected={activeGroup === option.value}
						onclick={() => layout.activateLeftOption(option.value)}
						onkeydown={(event) => moveFocus(event, option.value, 'horizontal')}
					>
						{@render railIcon(option, 'size-3.5')}
						{option.label}
						{#if option.value === 'ai' && agentStatus !== 'disconnected'}
							{@render agentDot('end-0.5 top-0.5')}
						{/if}
					</button>
				{/each}
			</div>
			{#if groupTabs.length > 1}
				<div
					class="flex shrink-0 items-stretch gap-1 overflow-x-auto border-b border-[var(--video-editor-border)] px-2"
					role="tablist"
					aria-label={heading}
				>
					{#each groupTabs as tab (tab.label)}
						<button
							type="button"
							class="relative flex min-h-8 shrink-0 items-center gap-1.5 px-2 text-xs {groupTabActive(
								tab
							)
								? 'text-[var(--video-editor-text)]'
								: 'text-[var(--video-editor-muted)]'} focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
							role="tab"
							data-left-group-tab={tab.view ?? tab.panel}
							aria-selected={groupTabActive(tab)}
							onclick={() => openGroupTab(tab)}
						>
							{tab.label}
							{#if groupTabActive(tab)}
								<span
									class="absolute inset-x-1 -bottom-px h-0.5 rounded-full bg-navigation-active"
									aria-hidden="true"
								></span>
							{/if}
						</button>
					{/each}
				</div>
			{/if}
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
						{#await import('../stock-browser-panel.svelte') then { default: StockBrowserPanel }}
							<StockBrowserPanel
								{projectId}
								oninserted={shell.selectInserted}
								importProjectAsset={importAsset}
							/>
						{/await}
					</div>
				{/if}
				{#if layout.assistantPanelMounted}
					<div
						class="contents"
						hidden={layout.leftPanel !== 'ai'}
						inert={layout.leftPanel !== 'ai'}
					>
						{#await import('../editor-assistant-panel.svelte') then { default: EditorAssistantPanel }}
							<EditorAssistantPanel
								{projectId}
								sessionId={agentSessionId}
								oninserted={shell.onGeneratedAudioInserted}
								textVoiceRequest={shell.textVoiceRequest}
								importProjectAsset={importAsset}
							/>
						{/await}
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
						onsequenceopen={shell.syncTabSelection}
						onsourceopen={(mediaId) => layout.openSourceMonitor(mediaId)}
						onextractsubtitles={(media) => shell.dialogs.openEmbeddedSubtitles(media)}
						onimport={() => shell.run('media.import')}
						onrecord={() => shell.run('media.record')}
						importProjectAsset={importAsset}
					/>
				{:else if layout.leftPanel === 'media'}
					{#await import('../scene-browser-panel.svelte') then { default: SceneBrowserPanel }}
						<SceneBrowserPanel />
					{/await}
				{:else if layout.leftPanel === 'text'}
					{#await import('../text-template-browser.svelte') then { default: TextTemplateBrowser }}
						<TextTemplateBrowser
							{importAsset}
							selectedTextItemId={selectedTextId}
							onapplied={scheduleAutosave}
							oninserted={shell.selectInserted}
						/>
					{/await}
				{:else if layout.leftPanel === 'library'}
					{#await import('../reusable-library.svelte') then { default: ReusableLibrary }}
						<ReusableLibrary
							ontransition={applyTransition}
							{selectedIds}
							oninserted={(ids) => {
								editorSelection.selectItems(ids);
								scheduleAutosave();
							}}
							onedit={scheduleAutosave}
							{importAsset}
						/>
					{/await}
				{:else if layout.leftPanel === 'timers'}
					{#await import('../timer-browser.svelte') then { default: TimerBrowser }}
						<TimerBrowser oninserted={shell.selectInserted} {importAsset} />
					{/await}
				{:else if layout.leftPanel === 'shapes'}
					{#await import('../shape-panel.svelte') then { default: ShapePanel }}
						<ShapePanel oninserted={shell.selectInserted} />
					{/await}
				{:else if layout.leftPanel === 'backgrounds'}
					{#await import('../background-panel.svelte') then { default: BackgroundPanel }}
						<BackgroundPanel oninserted={shell.selectInserted} />
					{/await}
				{:else if layout.leftPanel === 'stickers'}
					{#await import('../sticker-browser-panel.svelte') then { default: StickerBrowserPanel }}
						<StickerBrowserPanel
							{projectId}
							oninserted={shell.selectInserted}
							importProjectAsset={importAsset}
						/>
					{/await}
				{:else if layout.leftPanel === 'effects'}
					{#await import('../effect-browser-panel.svelte') then { default: EffectBrowserPanel }}
						<EffectBrowserPanel
							selectedItemIds={selectedIds}
							oninserted={shell.selectInserted}
							onedit={onEffectEdit}
						/>
					{/await}
				{:else if layout.leftPanel === 'transitions'}
					{#await import('../transition-browser-panel.svelte') then { default: TransitionBrowserPanel }}
						<TransitionBrowserPanel onapply={applyTransition} />
					{/await}
				{:else if layout.leftPanel === 'lottie'}
					{#await import('../lottie-browser-panel.svelte') then { default: LottieBrowserPanel }}
						<LottieBrowserPanel
							{projectId}
							oninserted={shell.selectInserted}
							importProjectAsset={importAsset}
						/>
					{/await}
				{:else if layout.leftPanel === 'transcript'}
					{#if editorSelection.itemId && selectedIsMedia}
						<div class="shrink-0 p-1"><SelectedTranscriptionControls /></div>
					{/if}
					{#await import('../transcript-panel.svelte') then { default: TranscriptPanel }}
						<TranscriptPanel
							ontextinserted={shell.onTranscriptTextInserted}
							itemIds={selectedIds}
							showHeading={false}
							onedit={scheduleAutosave}
						/>
					{/await}
				{/if}
			</div>
			<MediaTaskProgress />
		</div>
	</div>
	{#if !layout.leftSidebarRail}
		<PanelResizeHandle
			edge="right"
			value={layout.effectiveAssetBrowserWidth}
			minimum={300}
			maximum={layout.assetBrowserMaximum}
			defaultValue={336}
			label={m.video_editor_assets()}
			onresize={(value) => (layout.assetBrowserWidth = value)}
			oncommit={(value) => layout.persistPanelSize('assetBrowserWidth', value)}
		/>
	{/if}
</aside>
