<!--
	Video Editor route: loads the project, wires the editor shell and its
	command registry, and composes the workspace layout. Behaviour lives in
	`$lib/video-editor/shell` and `$lib/video-editor/commands`; rarely used
	workspaces, panels and dialogs load on demand.
-->
<script lang="ts">
	import { appBranding } from '$lib/app-branding.svelte';
	import { onMount, untrack } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import { getLocale, getTextDirection } from '$lib/paraglide/runtime';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '$lib/app-path';
	import { Button } from '$lib/components/ui/button';
	import PanelResizeHandle from '$lib/components/panel-resize-handle.svelte';
	import { ProtectedIcon } from '$lib/themes/icons';
	import { routeToastsTo, showToast } from '$lib/toast';
	import { Toaster } from '$lib/components/ui/sonner';
	import { toUserMessage } from '$lib/video-editor/errors';
	import { auth } from '$lib/stores/auth';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { connectEditorAgent } from '$lib/editor-agent/browser-relay';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { editorSelection } from '$lib/video-editor/editor-selection.svelte';
	import { editorCommands } from '$lib/video-editor/commands/registry';
	import { timelineCommands } from '$lib/video-editor/commands/timeline-commands';
	import { cutCommands } from '$lib/video-editor/commands/cut-commands';
	import { speechCommands } from '$lib/video-editor/commands/speech-commands';
	import { inspectorCommands } from '$lib/video-editor/commands/inspector-commands';
	import { keyframeCommands } from '$lib/video-editor/commands/keyframe-commands';
	import { lookCommands } from '$lib/video-editor/commands/look-commands';
	import { projectCommands } from '$lib/video-editor/commands/project-commands';
	import { createShellCommands } from '$lib/video-editor/commands/shell-commands';
	import { EditorShell, setEditorShell } from '$lib/video-editor/shell/editor-shell.svelte';
	import { provideEditorBrandKit } from '$lib/video-editor/shell/editor-brand-kit.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { sequenceStore } from '$lib/video-editor/sequences/sequence-store.svelte';
	import { editorWorkspace } from '$lib/video-editor/workspaces/editor-workspace.svelte';
	import { videoLibrary } from '$lib/video-editor/library/library-store.svelte';
	import { colorPreviewStore } from '$lib/video-editor/effects/color-preview-store.svelte';
	import { editorSettings } from '$lib/video-editor/settings/editor-settings.svelte';
	import { SEQUENCE_SCOPE_SAMPLE_ID } from '$lib/video-editor/effects/scope-samples.svelte';
	import {
		colorGradeTargetAtFrame,
		colorSelectionSpansFrame
	} from '$lib/video-editor/timeline/color-playhead-selection';
	import { transcriptionService } from '$lib/video-editor/transcript/transcription-service.svelte';
	import { mediaTasks } from '$lib/video-editor/media/media-tasks.svelte';
	import { previewPlaybackSettings } from '$lib/video-editor/preview/playback-settings.svelte';
	import { voiceoverRecorder } from '$lib/video-editor/recorder/voiceover-recorder.svelte';
	import { createWorkspaceGate } from '$lib/video-editor/gate/workspace-gate.svelte';
	import WorkspaceGatePanel from '$lib/video-editor/components/workspace-gate-panel.svelte';
	import EditorTopBar from '$lib/video-editor/components/shell/editor-top-bar.svelte';
	import EditorAssetsPanel from '$lib/video-editor/components/shell/editor-assets-panel.svelte';
	import EditorInspectorPanel from '$lib/video-editor/components/shell/editor-inspector-panel.svelte';
	import EditorMobileNav from '$lib/video-editor/components/shell/editor-mobile-nav.svelte';
	import EditorDialogHost from '$lib/video-editor/components/shell/editor-dialog-host.svelte';
	import PreviewPlayer from '$lib/video-editor/components/preview-player.svelte';
	import TransportBar from '$lib/video-editor/components/transport-bar.svelte';
	import TimelinePanel from '$lib/video-editor/components/timeline-panel.svelte';
	import SequenceSwitcher from '$lib/video-editor/components/sequence-switcher.svelte';

	const projectId = $derived(page.params.id ?? '');
	const cloudStorage = $derived(page.url.searchParams.get('storage') === 'cloud');
	const displayedProject = $derived(
		!editorSession.loading && !editorSession.loadError && editorSession.project?.id === projectId
			? editorSession.project
			: null
	);
	const gate = createWorkspaceGate();
	const shell = setEditorShell(
		new EditorShell({
			get projectId() {
				return projectId;
			},
			get cloudStorage() {
				return cloudStorage;
			},
			get workspaceId() {
				return workspaceCtx.currentWorkspace?.id;
			},
			get url() {
				return page.url;
			},
			get project() {
				return displayedProject;
			}
		})
	);
	const { layout, dialogs, motion, tasks } = shell;
	provideEditorBrandKit({
		get projectId() {
			return projectId;
		},
		get cloudStorage() {
			return cloudStorage;
		}
	});

	const activeWorkspace = $derived(editorWorkspace.current);
	const showSourceMonitor = $derived(activeWorkspace === 'edit' && layout.sourceMediaId !== null);
	const selectedSupportsEffects = $derived(
		editorSelection.itemId !== null &&
			timelineStore.itemById.get(editorSelection.itemId)?.type !== 'audio'
	);
	const scopeItemId = $derived(
		shell.colorGradeScope === 'sequence'
			? SEQUENCE_SCOPE_SAMPLE_ID
			: selectedSupportsEffects
				? editorSelection.itemId
				: null
	);
	const transcriptionPendingItemIds = $derived(transcriptionService.jobs.map((job) => job.itemId));

	// Agent relay -----------------------------------------------------------------

	let agentSessionId = $state<string | null>(null);
	// The relay reconnects only when the open project changes, not on every project edit:
	// a reconnect would interrupt the request the editor is working on.
	const agentProjectID = $derived(displayedProject?.id ?? '');
	$effect(() => {
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		const connectedProjectID = agentProjectID;
		if (!workspaceID || !connectedProjectID) return;
		const storage = untrack(() => (cloudStorage ? 'cloud' : 'local'));
		return connectEditorAgent({
			workspaceID,
			projectID: connectedProjectID,
			kind: 'video',
			storage,
			state: async () => {
				const { videoAgentRevision } = await import('$lib/editor-agent/video-revision.svelte');
				return {
					projectName: editorSession.project?.name ?? '',
					revision: editorSession.loading ? undefined : await videoAgentRevision()
				};
			},
			handle: async (request) => {
				const { handleVideoAgentRequest } = await import('$lib/editor-agent/video-executor.svelte');
				return handleVideoAgentRequest(request, {
					revealItem: (itemID) => editorSelection.selectItem(itemID),
					importAsset: shell.imports.projectAssetImporter,
					workspaceID,
					storage,
					openProject: (projectID, target) =>
						void goto(
							resolveAppPath(
								`/video-editor/${encodeURIComponent(projectID)}${target === 'cloud' ? '?storage=cloud' : ''}`
							)
						)
				});
			},
			onSession: (sessionID) => (agentSessionId = sessionID),
			onStatus: shell.agent.onRelayStatus
		});
	});

	// Commands and the keyboard dispatcher -----------------------------------------

	const projectOpen = $derived(displayedProject !== null);
	$effect(() => {
		if (!projectOpen) return;
		editorCommands.setPresenter((_command, result) => shell.presentCommandResult(result));
		const unregister = untrack(() =>
			editorCommands.register([
				...createShellCommands(shell),
				...timelineCommands,
				...cutCommands,
				...speechCommands,
				...inspectorCommands,
				...keyframeCommands,
				...projectCommands,
				...lookCommands
			])
		);
		return () => {
			unregister();
			editorCommands.setPresenter(null);
		};
	});

	// Project lifecycle -------------------------------------------------------------

	// Editor toasts sit at the bottom right above the inspector, never over the timeline.
	const EDITOR_TOASTER_ID = 'video-editor';
	const rightToLeft = getTextDirection(getLocale()) === 'rtl';
	const TOAST_GAP_PX = 12;
	onMount(() => {
		layout.measureViewport();
		return routeToastsTo(EDITOR_TOASTER_ID);
	});

	$effect(() => {
		if (!projectId) return;
		previewPlaybackSettings.resetZoom();
		return () => {
			transcriptionService.reset();
			mediaTasks.reset();
		};
	});

	$effect(() => {
		voiceoverRecorder.reconcileProject(projectId, shell.imports.projectAssetImporter);
		const workspaceId = cloudStorage ? (workspaceCtx.currentWorkspace?.id ?? '') : '';
		if (!projectId || (cloudStorage ? !workspaceId : gate.state !== 'ready')) return;
		const requestedWorkspace = page.url.searchParams.get('workspace');
		untrack(() => {
			editorSelection.clear();
			if (requestedWorkspace === 'edit') motion.changeWorkspace('edit');
			void editorSession.load(projectId, workspaceId);
		});
		return () => {
			editorSession.pausePlayback();
			editorSession.stopAutosaveTimers();
			void editorSession.flushAutosave().catch(() => undefined);
		};
	});

	$effect(() => {
		const scope = cloudStorage ? workspaceCtx.currentWorkspace?.id : 'local';
		if (scope)
			void videoLibrary
				.load(scope, workspaceCtx.currentWorkspace?.id, $auth.user?.id)
				.catch((error) =>
					showToast(toUserMessage(error, m.video_editor_library_failed()), 'error')
				);
	});

	$effect(() => {
		const project = displayedProject;
		void page.url.searchParams.get('source');
		void workspaceCtx.currentWorkspace?.id;
		if (project) untrack(() => shell.imports.importRequestedSource(project.id));
	});

	let restoredPanelProject: string | null = null;
	$effect(() => {
		if (!displayedProject || editorSession.loading) return;
		if (restoredPanelProject !== displayedProject.id) {
			layout.restoreLeftPanel(editorSession.restoredLeftPanel);
			restoredPanelProject = displayedProject.id;
		}
		editorSession.rememberActiveSequence(sequenceStore.activeSequenceId, layout.leftPanel);
	});

	let lastActiveTimelineKey = sequenceStore.activeTimelineKey;
	$effect(() => {
		const activeTimelineKey = sequenceStore.activeTimelineKey;
		if (activeTimelineKey === lastActiveTimelineKey) return;
		lastActiveTimelineKey = activeTimelineKey;
		untrack(shell.syncTabSelection);
	});

	// Phones follow the selection into the inspector and back to the program.
	let mobileToolsFollowSelection = false;
	$effect(() => {
		if (editorSelection.itemId && editorSelection.transitionId) editorSelection.transitionId = null;
		if (editorSelection.itemId || editorSelection.transitionId) {
			mobileToolsFollowSelection = true;
			layout.mobileEditPane = 'tools';
			return;
		}
		if (!mobileToolsFollowSelection) return;
		mobileToolsFollowSelection = false;
		layout.mobileEditPane = 'program';
	});

	$effect(() => {
		colorPreviewStore.setScopeSampleItemId(
			activeWorkspace === 'color' && layout.showColorScopes ? scopeItemId : null
		);
	});

	$effect(() => motion.reconcile());

	// The Color page grades the clip under the playhead when the selection leaves it.
	$effect(() => {
		const frame = timelineStore.currentFrame;
		if (
			activeWorkspace !== 'color' ||
			shell.colorGradeScope !== 'clip' ||
			colorSelectionSpansFrame(editorSelection.ids, timelineStore.itemById, frame)
		)
			return;
		const target = colorGradeTargetAtFrame(timelineStore.items, timelineStore.tracks, frame);
		if (target) editorSelection.selectItem(target.id);
	});

	$effect(() => () => {
		tasks.dispose();
		shell.agent.dispose();
	});
</script>

<svelte:head>
	<title>{editorSession.project?.name ?? appBranding.title(m.video_editor_title())}</title>
</svelte:head>

<svelte:window onresize={() => layout.measureViewport()} />

<!-- Panels follow the document direction; time-based surfaces (timeline,
	ruler, transport, preview) stay left to right, as in every NLE. -->
<div
	class="video-editor-theme flex h-dvh flex-col bg-[var(--video-editor-canvas)] text-[var(--video-editor-text)]"
	data-agent-status={shell.agent.state}
>
	<EditorTopBar />
	<Toaster
		id={EDITOR_TOASTER_ID}
		position={rightToLeft ? 'bottom-left' : 'bottom-right'}
		offset={{
			bottom: layout.effectiveTimelineHeight + TOAST_GAP_PX,
			[rightToLeft ? 'left' : 'right']: TOAST_GAP_PX
		}}
		richColors
		closeButton
	/>

	{#if !cloudStorage && gate.state !== 'ready'}
		<main class="flex flex-1 flex-col items-center justify-center px-4 py-10">
			<WorkspaceGatePanel {gate} />
		</main>
	{:else if editorSession.loading || (!editorSession.loadError && !displayedProject)}
		<main class="flex flex-1 items-center justify-center">
			<ProtectedIcon icon="loading" class="size-5 animate-spin motion-reduce:animate-none" />
			<span class="sr-only">{m.editors_loading()}</span>
		</main>
	{:else if editorSession.loadError}
		<main class="flex flex-1 flex-col items-center justify-center gap-3">
			<p class="text-sm text-[var(--video-editor-muted)]">
				{editorSession.loadError}
			</p>
			<Button variant="outline" href="/video-editor">{m.video_editor_go_back()}</Button>
		</main>
	{:else}
		{#key projectId}
			<div
				id="editor-workspace-panel"
				data-workspace={activeWorkspace}
				class="flex min-h-0 flex-1 flex-col"
			>
				<div
					class="flex min-h-0 w-full min-w-0 flex-1 flex-col {activeWorkspace === 'edit'
						? 'lg:grid lg:grid-rows-[minmax(0,1fr)_var(--timeline-height)]'
						: ''}"
					bind:clientHeight={layout.workAreaHeight}
					style:--asset-browser-width={`${layout.effectiveAssetBrowserWidth}px`}
					style:--inspector-panel-width={`${layout.effectiveInspectorPanelWidth}px`}
					style:--timeline-height={`${layout.effectiveTimelineHeight}px`}
					style:grid-template-columns={layout.editGridColumns}
				>
					<div
						class="flex min-h-0 flex-1 {activeWorkspace === 'motion' || activeWorkspace === 'edit'
							? activeWorkspace === 'edit'
								? 'flex-col lg:contents'
								: 'flex-col lg:flex-row'
							: 'flex-row'}"
					>
						{#if activeWorkspace === 'edit'}
							<EditorAssetsPanel {agentSessionId} />
						{/if}

						<div
							class="flex min-h-0 w-full min-w-0 flex-1 bg-[var(--video-editor-canvas)] {activeWorkspace ===
							'edit'
								? 'lg:col-start-2 lg:row-start-1'
								: ''}"
						>
							<div
								class="min-h-0 min-w-0 flex-1 bg-[var(--video-editor-canvas)] {activeWorkspace ===
								'color'
									? 'flex flex-col lg:flex-row'
									: showSourceMonitor
										? 'flex flex-col xl:flex-row'
										: 'flex'}"
							>
								{#if showSourceMonitor && layout.sourceMediaId}
									<div
										class="relative flex h-[min(44%,22rem)] min-h-0 w-full shrink-0 xl:h-auto xl:w-[var(--source-monitor-width)] xl:max-w-[calc(100%_-_300px)]"
										style:--source-monitor-width={`${layout.effectiveSourceMonitorWidth}px`}
									>
										{#key layout.sourceMediaId}
											{#await import('$lib/video-editor/components/source-monitor.svelte') then { default: SourceMonitor }}
												<SourceMonitor
													mediaId={layout.sourceMediaId}
													onclose={() => layout.closeSourceMonitor()}
													onedit={shell.scheduleAutosave}
													oninserted={(itemIds) => editorSelection.selectItems(itemIds)}
												/>
											{/await}
										{/key}
										<PanelResizeHandle
											edge="right"
											value={layout.effectiveSourceMonitorWidth}
											minimum={300}
											maximum={layout.sourceMonitorMaximum}
											defaultValue={480}
											label={m.video_editor_source_monitor()}
											visibleFrom="xl"
											onresize={(value) => (layout.sourceMonitorWidth = value)}
											oncommit={(value) => layout.persistPanelSize('sourceMonitorWidth', value)}
										/>
									</div>
								{/if}
								<section
									id="video-editor-program-panel"
									dir="ltr"
									data-video-preview
									class="fullscreen:h-screen fullscreen:w-screen @container/program relative flex min-w-0 flex-1 flex-col bg-[var(--video-editor-canvas)]"
								>
									{#if showSourceMonitor}
										<div
											class="flex h-8 shrink-0 items-center gap-1 border-b border-[var(--video-editor-border)] px-3 text-xs font-medium text-[var(--video-editor-muted)]"
										>
											<span class="min-w-0 flex-1 truncate">{m.video_editor_program_monitor()}</span
											>
										</div>
									{/if}
									{#if activeWorkspace === 'motion' && !motion.activeComposition}
										{#await import('$lib/video-editor/components/motion-workspace-empty.svelte') then { default: MotionWorkspaceEmpty }}
											<MotionWorkspaceEmpty
												width={editorSession.project?.metadata.width ?? 1920}
												height={editorSession.project?.metadata.height ?? 1080}
												fps={editorSession.project?.metadata.fps ?? 30}
												defaultName={`${m.video_editor_motion_composition_title()} ${motion.compositionCount + 1}`}
												oncreate={motion.createEmpty}
											/>
										{/await}
									{:else}
										{#key sequenceStore.activeTimelineKey}
											<PreviewPlayer
												bind:selectedItemId={editorSelection.itemId}
												bind:selectedItemIds={editorSelection.itemIds}
												showTransformControls={activeWorkspace !== 'color'}
												ondeselect={() => editorSelection.clear()}
												onedit={shell.scheduleAutosave}
											/>
										{/key}
										{#if activeWorkspace === 'color'}
											{#await import('$lib/video-editor/components/color-compare-overlay.svelte') then { default: ColorCompareOverlay }}
												<div class="pointer-events-none absolute inset-x-0 top-0 bottom-12">
													<div class="pointer-events-auto">
														<ColorCompareOverlay
															itemIds={editorSelection.itemIds.length > 0
																? editorSelection.itemIds
																: editorSelection.itemId
																	? [editorSelection.itemId]
																	: []}
															scopesVisible={layout.showColorScopes}
															ontogglescopes={() =>
																editorSettings.set('colorScopesVisible', !layout.showColorScopes)}
														/>
													</div>
												</div>
											{/await}
										{/if}
										<TransportBar
											workspaceId={cloudStorage ? workspaceCtx.currentWorkspace?.id : undefined}
											{projectId}
											importProjectAsset={shell.imports.projectAssetImporter}
											onvoiceoverinserted={shell.onVoiceoverInserted}
											theaterActive={layout.theaterActive}
											ontoggletheater={() => layout.setTheaterMode(!layout.theaterMode)}
										/>
									{/if}
								</section>
								{#if activeWorkspace === 'color' && layout.showColorScopes}
									<aside
										class="relative flex min-h-[180px] min-w-0 flex-col border-t border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] lg:min-h-0 lg:w-[var(--scopes-panel-width)] lg:shrink-0 lg:border-s lg:border-t-0"
										style:--scopes-panel-width={`${layout.effectiveScopesPanelWidth}px`}
										aria-label={m.video_editor_scopes()}
									>
										<PanelResizeHandle
											edge="left"
											value={layout.effectiveScopesPanelWidth}
											minimum={280}
											maximum={layout.scopesPanelMaximum}
											defaultValue={360}
											label={m.video_editor_scopes()}
											onresize={(value) => (layout.scopesPanelWidth = value)}
											oncommit={(value) => layout.persistPanelSize('scopesPanelWidth', value)}
										/>
										<div class="min-h-0 flex-1 overflow-hidden">
											{#await import('$lib/video-editor/components/color-scopes.svelte') then { default: ColorScopes }}
												<ColorScopes embedded itemId={scopeItemId} />
											{/await}
										</div>
									</aside>
								{/if}
							</div>
						</div>

						{#if activeWorkspace === 'edit'}
							<EditorInspectorPanel />
						{:else if activeWorkspace === 'motion' && motion.activeComposition}
							<div
								class="relative flex max-h-[32dvh] min-h-0 w-full shrink-0 lg:max-h-none lg:w-[var(--motion-panel-width)] [@media(max-height:600px)]:max-h-[22dvh]"
								style:--motion-panel-width={`${layout.effectiveMotionPanelWidth}px`}
							>
								<PanelResizeHandle
									edge="left"
									value={layout.effectiveMotionPanelWidth}
									minimum={300}
									maximum={layout.motionPanelMaximum}
									defaultValue={340}
									label={m.video_editor_workspace_motion()}
									onresize={(value) => (layout.motionPanelWidth = value)}
									oncommit={(value) => layout.persistPanelSize('motionPanelWidth', value)}
								/>
								{#await import('$lib/video-editor/components/motion-workspace-panel.svelte') then { default: MotionWorkspacePanel }}
									<MotionWorkspacePanel
										itemId={editorSelection.itemId}
										itemIds={editorSelection.itemIds}
										frameWidth={sequenceStore.activeWidth}
										frameHeight={sequenceStore.activeHeight}
										fps={timelineStore.fps}
										animationPresets={editorSession.project?.animationPresets ?? []}
										onsavepreset={(preset) => editorSession.saveAnimationPreset(preset)}
										ondeletepreset={(presetId) => editorSession.deleteAnimationPreset(presetId)}
										oncreatecomposition={motion.createFromSelection}
										onreturncomposition={motion.returnFromComposition}
										canreturncomposition={motion.returnStack.length > 0}
										onselectitem={(itemId) => editorSelection.selectItem(itemId)}
										onedit={shell.scheduleAutosave}
									/>
								{/await}
							</div>
						{/if}
					</div>

					{#if activeWorkspace === 'color'}
						<div
							class="relative h-[var(--color-dock-height)] min-h-0 shrink-0"
							style:--color-dock-height={`${layout.effectiveColorDockHeight}px`}
						>
							<PanelResizeHandle
								edge="top"
								value={layout.effectiveColorDockHeight}
								minimum={layout.colorDockMinimum}
								maximum={layout.colorDockMaximum}
								defaultValue={layout.colorDockDefault}
								label={m.video_editor_color_dock()}
								onresize={(value) => (layout.colorDockHeight = value)}
								oncommit={(value) => layout.persistPanelSize('colorDockHeight', value)}
							/>
							{#await import('$lib/video-editor/components/color-grading-dock.svelte') then { default: ColorGradingDock }}
								<ColorGradingDock
									itemId={selectedSupportsEffects ? editorSelection.itemId : null}
									itemIds={editorSelection.itemIds}
									onselectitem={(itemId) => editorSelection.selectItem(itemId)}
									oncreatesequencegrade={shell.createSequenceColorGrade}
									onscopechange={(scope) => (shell.colorGradeScope = scope)}
									colorScope={shell.colorGradeScope}
									sequenceName={sequenceStore.activeSequence?.name ??
										m.video_editor_main_sequence()}
									onedit={shell.scheduleAutosave}
								/>
							{/await}
						</div>
					{/if}
					{#if activeWorkspace !== 'color' && !(activeWorkspace === 'motion' && !motion.activeComposition)}
						<footer
							dir="ltr"
							class="relative flex shrink-0 flex-col overflow-hidden border-t border-[var(--video-editor-border)] bg-[var(--video-editor-canvas)] {activeWorkspace ===
							'edit'
								? `h-[36dvh] lg:row-start-2 lg:h-auto ${layout.leftFullColumn ? 'lg:col-start-2' : 'lg:col-start-1'} ${layout.rightFullColumn ? 'lg:col-end-3' : 'lg:col-end-4'}`
								: 'h-[28dvh] lg:h-[var(--timeline-height)] [@media(max-height:600px)]:h-[22dvh]'}"
						>
							<PanelResizeHandle
								edge="top"
								value={layout.effectiveTimelineHeight}
								minimum={layout.timelinePanelMinimum}
								maximum={layout.timelinePanelMaximum}
								defaultValue={layout.panelDefaults.timeline}
								label={m.video_editor_resize_timeline()}
								class="!top-0 [@media(pointer:coarse)]:!top-0"
								onresize={(value) => layout.resizeTimeline(value)}
								oncommit={(value) => layout.persistTimeline(value)}
							/>
							{#if activeWorkspace === 'edit' && sequenceStore.activeSequence?.editorKind === 'composite-2d'}
								<!-- The Edit timeline carries the switcher in its toolbar. -->
								<div
									class="flex h-9 shrink-0 items-center border-b border-[var(--video-editor-border)] px-2"
								>
									<SequenceSwitcher />
								</div>
							{/if}
							<div class="flex min-h-0 flex-1 flex-col">
								{#key sequenceStore.activeTimelineKey}
									{#if sequenceStore.activeSequence?.editorKind === 'composite-2d'}
										{#await import('$lib/video-editor/components/composition-timeline.svelte') then { default: CompositionTimeline }}
											<CompositionTimeline
												selectedItemId={editorSelection.itemId}
												onedit={shell.scheduleAutosave}
												onselectitem={(itemId) => editorSelection.selectItem(itemId)}
												oncompositionchange={motion.switchComposition}
											/>
										{/await}
									{:else}
										<TimelinePanel
											freezeFramePending={tasks.freezingItemId !== null}
											sceneScanPending={tasks.scanningScenes}
											{transcriptionPendingItemIds}
											canvasWidth={shell.renderTarget?.metadata.width ?? 1920}
											canvasHeight={shell.renderTarget?.metadata.height ?? 1080}
											{projectId}
											importProjectAsset={shell.imports.projectAssetImporter}
											onedit={shell.scheduleAutosave}
											onmixerlayoutchange={(open, height) => layout.setMixerLayout(open, height)}
											mixerMaximum={layout.mixerPanelMaximum}
											ontransitionbreak={() =>
												showToast(m.video_editor_transition_removed(), 'info')}
										/>
									{/if}
								{/key}
							</div>
						</footer>
					{/if}
					{#if activeWorkspace === 'edit'}
						<EditorMobileNav />
					{/if}
				</div>
			</div>
		{/key}
	{/if}
</div>

<EditorDialogHost />

<style>
	/* Phone sheets: panels float above the always-visible preview and timeline,
	   stacking above the bottom tab bar, until the layout reaches lg. */
	@media (max-width: 1023px) {
		:global(.editor-panel-sheet) {
			position: fixed;
			inset-inline: 0;
			bottom: 3.5rem;
			z-index: 45;
			max-height: 72dvh;
			overflow: hidden;
			border-top: 1px solid var(--video-editor-border);
			border-bottom: none;
			border-radius: 0.75rem 0.75rem 0 0;
			box-shadow: 0 -6px 24px rgb(0 0 0 / 0.2);
		}
	}
</style>
