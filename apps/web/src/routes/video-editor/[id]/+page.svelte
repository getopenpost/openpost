<!--
	Video Editor route: loads the project, wires the editor shell and its
	command registry, and composes the workspace layout. Behaviour lives in
	`#lib/video-editor/shell` and `$lib/video-editor/commands`; rarely used
	workspaces, panels and dialogs load on demand.
-->
<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import '#lib/components/editor-density/editor-density.css';
	import { onMount, untrack } from 'svelte';
	import { get } from 'svelte/store';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, getTextDirection } from '#lib/paraglide/runtime.js';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Button } from '@openpost/ui/components/button';
	import PanelResizeHandle from '#lib/components/panel-resize-handle.svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { routeToastsTo, showToast } from '#lib/toast.ts';
	import { Toaster } from '@openpost/ui/components/sonner';
	import { toUserMessage } from '#lib/errors.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		connectEditorAgent,
		type EditorAgentConnection,
		type EditorAgentRequest
	} from '#lib/editor-agent/browser-relay.ts';
	import type { ChatEditor } from '#lib/editor-agent/chat/types.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { registerCommandProvider } from '#lib/components/command-palette/palette-store.svelte.ts';
	import { createVideoEditorCommandProvider } from '#lib/components/command-palette/video-editor-commands.ts';
	import { demoCommands } from '#lib/video-editor/commands/demo-commands.ts';
	import { motionCommands } from '#lib/video-editor/commands/motion-commands.ts';
	import { motionSession } from '#lib/video-editor/motion/motion-session.svelte.ts';
	import { inspectorView } from '#lib/video-editor/inspector/inspector-view.svelte.ts';
	import { cancelActivity, demoSession } from '#lib/video-editor/demo/session.svelte.ts';
	import { timelineCommands } from '#lib/video-editor/commands/timeline-commands.ts';
	import { contentCommands } from '#lib/video-editor/commands/content-commands.ts';
	import { cutCommands } from '#lib/video-editor/commands/cut-commands.ts';
	import { multicamCommands } from '#lib/video-editor/commands/multicam-commands.ts';
	import { assemblyCommands } from '#lib/video-editor/commands/assembly-commands.ts';
	import { placeTimelineCommand } from '#lib/video-editor/commands/place-commands.ts';
	import { checkTimelineCommand } from '#lib/video-editor/commands/check-commands.ts';
	import { mapExportTimeCommand } from '#lib/video-editor/commands/export-map-commands.ts';
	import { layoutCommands } from '#lib/video-editor/commands/layout-commands.ts';
	import { speechCommands } from '#lib/video-editor/commands/speech-commands.ts';
	import { syncCommands } from '#lib/video-editor/commands/sync-commands.ts';
	import { mixCheckCommands } from '#lib/video-editor/commands/mix-check-commands.ts';
	import { beatCommands } from '#lib/video-editor/commands/beat-commands.ts';
	import { mediaAnalysisCommands } from '#lib/video-editor/commands/media-analysis-commands.ts';
	import { inspectorCommands } from '#lib/video-editor/commands/inspector-commands.ts';
	import { keyframeCommands } from '#lib/video-editor/commands/keyframe-commands.ts';
	import { definitionCommands } from '#lib/video-editor/commands/definition-commands.ts';
	import { colorMatchCommands } from '#lib/video-editor/commands/color-match-commands.ts';
	import { lookCommands } from '#lib/video-editor/commands/look-commands.ts';
	import { watchProjectFiles } from '#lib/video-editor/media/watch-files.svelte.ts';
	import { watchReview } from '#lib/video-editor/review/review-notices.svelte.ts';
	import { reviewStore } from '#lib/video-editor/review/review-store.svelte.ts';
	import { reviewCommands } from '#lib/video-editor/commands/review-commands.ts';
	import { pinPictureCommands } from '#lib/video-editor/commands/pin-picture-commands.ts';
	import { projectCommands } from '#lib/video-editor/commands/project-commands.ts';
	import { createTemplateCommand } from '#lib/video-editor/commands/template-create-command.ts';
	import { createShellCommands } from '#lib/video-editor/commands/shell-commands.ts';
	import { EditorShell, setEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import { provideEditorBrandKit } from '#lib/video-editor/shell/editor-brand-kit.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { renderQueueStore } from '#lib/video-editor/export/render-queue-store.ts';
	import { renderAheadController } from '#lib/video-editor/export/render-ahead/controller.svelte.ts';
	import { editorWorkspace } from '#lib/video-editor/workspaces/editor-workspace.svelte.ts';
	import { videoLibrary } from '#lib/video-editor/library/library-store.svelte.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import { SEQUENCE_SCOPE_SAMPLE_ID } from '#lib/video-editor/effects/scope-samples.svelte.ts';
	import {
		colorGradeTargetAtFrame,
		colorSelectionSpansFrame
	} from '#lib/video-editor/timeline/color-playhead-selection.ts';
	import { transcriptionService } from '#lib/video-editor/transcript/transcription-service.svelte.ts';
	import { mediaTasks } from '#lib/video-editor/media/media-tasks.svelte.ts';
	import { previewPlaybackSettings } from '#lib/video-editor/preview/playback-settings.svelte.ts';
	import { voiceoverRecorder } from '#lib/video-editor/recorder/voiceover-recorder.svelte.ts';
	import { createWorkspaceGate } from '#lib/video-editor/gate/workspace-gate.svelte.ts';
	import WorkspaceGatePanel from '#lib/video-editor/components/workspace-gate-panel.svelte';
	import EditorTopBar from '#lib/video-editor/components/shell/editor-top-bar.svelte';
	import EditorAssetsPanel from '#lib/video-editor/components/shell/editor-assets-panel.svelte';
	import QuickTrimPanel from '#lib/video-editor/components/shell/quick-trim-panel.svelte';
	import { camerasView } from '#lib/video-editor/multicam/cameras-view.svelte.ts';
	import { offerToCloseGaps } from '#lib/video-editor/shell/gap-offer.svelte.ts';
	import { offerReframeOnPlacement } from '#lib/video-editor/shell/reframe-offer.svelte.ts';
	import { quickTrimCommands } from '#lib/video-editor/commands/quick-trim-commands.ts';
	import { keptRanges, quickTrimMedia } from '#lib/video-editor/timeline/actions/quick-trim.ts';
	import EditorInspectorPanel from '#lib/video-editor/components/shell/editor-inspector-panel.svelte';
	import EditorMobileNav from '#lib/video-editor/components/shell/editor-mobile-nav.svelte';
	import EditorDialogHost from '#lib/video-editor/components/shell/editor-dialog-host.svelte';
	import EditorFileDrop from '#lib/video-editor/components/shell/editor-file-drop.svelte';
	import StageStart from '#lib/video-editor/components/stage-start.svelte';
	import PreviewPlayer from '#lib/video-editor/components/preview-player.svelte';
	import TransportBar from '#lib/video-editor/components/transport-bar.svelte';
	import TimelinePanel from '#lib/video-editor/components/timeline-panel.svelte';

	const projectId = $derived(page.params.id ?? '');
	const cloudStorage = $derived(page.url.searchParams.get('storage') === 'cloud');
	const requestedWorkspace = $derived(page.url.searchParams.get('workspace'));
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
	const { layout, dialogs, tasks } = shell;
	offerReframeOnPlacement(() => projectId);
	watchReview(shell);
	offerToCloseGaps();
	provideEditorBrandKit({
		get projectId() {
			return projectId;
		},
		get cloudStorage() {
			return cloudStorage;
		}
	});

	const activeWorkspace = $derived(editorWorkspace.current);
	// Quick trim keeps its one source in the source monitor.
	const quickTrimSource = $derived(layout.quickTrim ? quickTrimMedia() : undefined);
	const quickTrimKept = $derived(quickTrimSource ? keptRanges(quickTrimSource.id) : []);
	const sourceMonitorMediaId = $derived(
		layout.quickTrim ? (quickTrimSource?.id ?? null) : layout.sourceMediaId
	);
	let sourceMonitor = $state<{ seekToSeconds(seconds: number): void }>();
	const showSourceMonitor = $derived(activeWorkspace === 'edit' && sourceMonitorMediaId !== null);
	const showCameras = $derived(
		camerasView.open && activeWorkspace === 'edit' && !layout.quickTrim && !showSourceMonitor
	);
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

	/** Runs an agent's request in this tab, whether it came through the relay or the Assistant. */
	async function handleAgentRequest(
		request: EditorAgentRequest,
		workspaceID: string | undefined,
		storage: 'cloud' | 'local'
	): ReturnType<EditorAgentConnection['handle']> {
		const { handleVideoAgentRequest } = await import('#lib/editor-agent/video-executor.svelte.ts');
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
	}

	async function loadChatEditor(): Promise<ChatEditor> {
		const { createVideoChatEditor } =
			await import('#lib/editor-agent/chat/video-chat-editor.svelte.ts');
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		const storage = cloudStorage ? 'cloud' : 'local';
		return createVideoChatEditor({
			projectID: agentProjectID,
			workspaceID: workspaceID ?? '',
			importMedia: (id, signal) =>
				shell.imports.importWorkspaceMedia(id, { workspaceId: workspaceID, signal }),
			handle: (request) => handleAgentRequest(request, workspaceID, storage),
			importFiles: (files) => shell.imports.importFiles(files)
		});
	}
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
				const { videoAgentRevision } = await import('#lib/editor-agent/video-revision.svelte.ts');
				return {
					projectName: editorSession.project?.name ?? '',
					revision: editorSession.loading ? undefined : await videoAgentRevision()
				};
			},
			handle: async (request) => {
				const { withShortIDs } = await import('#lib/editor-agent/short-ids.svelte.ts');
				return withShortIDs(request, (whole) => handleAgentRequest(whole, workspaceID, storage));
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
				...contentCommands,
				...demoCommands,
				...motionCommands,
				...cutCommands,
				...assemblyCommands,
				...multicamCommands,
				placeTimelineCommand,
				checkTimelineCommand,
				mapExportTimeCommand,
				...layoutCommands,
				...speechCommands,
				...syncCommands,
				...mixCheckCommands,
				...beatCommands,
				...mediaAnalysisCommands,
				...inspectorCommands,
				...keyframeCommands,
				...projectCommands,
				...lookCommands,
				...reviewCommands,
				...pinPictureCommands,
				...colorMatchCommands,
				...definitionCommands,
				createTemplateCommand,
				...quickTrimCommands
			])
		);
		return () => {
			cancelActivity();
			demoSession.target = null;
			motionSession.reset();
			unregister();
			editorCommands.setPresenter(null);
		};
	});

	let handledHideToolKey = '';
	$effect(() => {
		if (!projectOpen || page.url.searchParams.get('tool') !== 'hide') {
			handledHideToolKey = '';
			return;
		}
		const key = `${displayedProject?.id ?? ''}:hide`;
		if (handledHideToolKey === key) return;
		const firstVideo = timelineStore.items.find((item) => item.type === 'video');
		if (!firstVideo) return;
		handledHideToolKey = key;
		untrack(() => {
			editorSelection.selectItem(firstVideo.id);
			inspectorView.revealSection('hide');
		});
	});

	// The command palette lists the open project's commands first.
	$effect(() =>
		projectOpen
			? registerCommandProvider(
					'video-editor',
					createVideoEditorCommandProvider(
						editorCommands,
						() => keyboardShortcuts.bindings,
						() => editorSelection.itemId
					),
					{ order: -10 }
				)
			: undefined
	);

	// Project lifecycle -------------------------------------------------------------

	// Editor toasts sit at the bottom right above the inspector, never over the timeline.
	const EDITOR_TOASTER_ID = 'video-editor';
	const rightToLeft = getTextDirection(getLocale()) === 'rtl';
	const TOAST_GAP_PX = 12;
	/** Toasts sit in the timeline's lower corner, clear of the transport and the scrollbar. */
	const TIMELINE_SCROLLBAR_PX = 28;
	/** The source monitor's timecode, scrubber, transport and Keep range rows in Quick trim. */
	const QUICK_TRIM_TRANSPORT_PX = 160;
	onMount(() => {
		layout.measureViewport();
		return routeToastsTo(EDITOR_TOASTER_ID);
	});

	// Closing or reloading the tab warns while edits are not stored yet, and a
	// hidden or closing page saves at once instead of waiting for autosave.
	onMount(() => {
		const flush = () => {
			editorSession.flushSequenceView();
			void editorSession.flushAutosave().catch(() => undefined);
		};
		const beforeUnload = (event: BeforeUnloadEvent) => {
			if (!editorSession.hasUnsavedWork) return;
			flush();
			event.preventDefault();
			event.returnValue = '';
		};
		const visibilityChange = () => {
			if (document.visibilityState === 'hidden') flush();
		};
		window.addEventListener('beforeunload', beforeUnload);
		window.addEventListener('pagehide', flush);
		document.addEventListener('visibilitychange', visibilityChange);
		return () => {
			window.removeEventListener('beforeunload', beforeUnload);
			window.removeEventListener('pagehide', flush);
			document.removeEventListener('visibilitychange', visibilityChange);
		};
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
		// Read the value, not the URL: closing a dialog on a phone replaces the URL object,
		// and loading the project again would stop a running export.
		const openEdit = requestedWorkspace === 'edit';
		untrack(() => {
			editorSelection.clear();
			reviewStore.reset();
			if (openEdit) shell.changeWorkspace('edit');
			void editorSession.load(projectId, workspaceId);
		});
		return () => {
			editorSession.pausePlayback();
			editorSession.cancelLoad();
			editorSession.stopAutosaveTimers();
			void editorSession.flushAutosave().catch(() => undefined);
		};
	});
	watchProjectFiles(() => projectId);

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
		reviewStore.clearDraft();
		reviewStore.selectedId = null;
		untrack(shell.syncTabSelection);
	});

	// Text someone just added is typed in the inspector, so the inspector has to be there.
	$effect(() => {
		if (inspectorView.typeOver) untrack(() => layout.showInspector());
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

	// Saving replaces the project object, and must not start the prepared work over.
	const displayedProjectId = $derived(displayedProject?.id);
	$effect(() => {
		if (!displayedProjectId) return;
		const workspaceId = cloudStorage ? workspaceCtx.currentWorkspace?.id : undefined;
		return untrack(() =>
			renderAheadController.attach({
				project: () => shell.buildRenderProject(),
				media: () => mediaPool.mediaList,
				workspaceId: () => workspaceId,
				isBusy: () =>
					editorSession.loading ||
					editorSession.isPlaying ||
					shell.agent.relay === 'working' ||
					mediaTasks.count > 0 ||
					transcriptionService.jobs.length > 0 ||
					Boolean(get(renderQueueStore).activeJobId)
			})
		);
	});

	// Preempt background render-ahead immediately when an agent command, media task, or export starts.
	$effect(() => {
		const busy =
			shell.agent.relay === 'working' ||
			mediaTasks.count > 0 ||
			transcriptionService.jobs.length > 0 ||
			Boolean($renderQueueStore.activeJobId);
		if (busy) renderAheadController.preemptIdle();
		else renderAheadController.noteActivity();
	});

	// Reset the 2 s quiet window when timeline content, media, or project definitions change.
	$effect(() => {
		void timelineStore.items;
		void timelineStore.tracks;
		void transitionsStore.list;
		void sequenceStore.compositions;
		void mediaPool.mediaList;
		void displayedProject?.definitions;
		void displayedProject?.fontAssets;
		renderAheadController.noteContentChange();
	});

	$effect(() => () => {
		tasks.dispose();
		shell.agent.dispose();
		renderAheadController.detach();
	});
</script>

<svelte:head>
	<title>{editorSession.project?.name ?? appBranding.title(m.video_editor_title())}</title>
</svelte:head>

<svelte:window
	onresize={() => layout.measureViewport()}
	onpointerdown={() => renderAheadController.noteActivity()}
	onpointermove={(e) => {
		if (e.buttons !== 0) renderAheadController.noteActivity();
	}}
	onkeydown={() => renderAheadController.noteActivity()}
	onwheel={() => renderAheadController.noteActivity()}
/>

<!-- Panels follow the document direction; time-based surfaces (timeline,
	ruler, transport, preview) stay left to right, as in every NLE. -->
<div
	class="video-editor-theme editor-density flex h-dvh flex-col bg-[var(--video-editor-canvas)] text-[var(--video-editor-text)]"
	data-agent-status={shell.agent.state}
>
	<EditorTopBar {agentSessionId} {loadChatEditor} />
	<!-- Quick trim has no timeline, so its toasts rise above the source transport instead. -->
	<Toaster
		id={EDITOR_TOASTER_ID}
		position={rightToLeft ? 'bottom-left' : 'bottom-right'}
		offset={{
			bottom: (layout.quickTrim ? QUICK_TRIM_TRANSPORT_PX : TIMELINE_SCROLLBAR_PX) + TOAST_GAP_PX,
			[rightToLeft ? 'left' : 'right']: TOAST_GAP_PX
		}}
		visibleToasts={1}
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
				role="tabpanel"
				aria-labelledby={`video-editor-workspace-tab-${activeWorkspace}`}
				data-workspace={activeWorkspace}
				class="flex min-h-0 flex-1 flex-col {layout.assistantDocked ? 'me-80' : ''}"
			>
				<div
					class="flex min-h-0 w-full min-w-0 flex-1 flex-col {activeWorkspace === 'edit'
						? 'lg:grid lg:grid-rows-[minmax(0,1fr)_var(--timeline-height)]'
						: ''}"
					bind:clientHeight={layout.workAreaHeight}
					style:--asset-browser-width={`${layout.effectiveAssetBrowserWidth}px`}
					style:--inspector-panel-width={`${layout.effectiveInspectorPanelWidth}px`}
					style:--timeline-height={layout.quickTrim ? '0px' : `${layout.effectiveTimelineHeight}px`}
					style:grid-template-columns={layout.editGridColumns}
				>
					<div
						class="flex min-h-0 flex-1 {activeWorkspace === 'edit'
							? 'flex-col lg:contents'
							: 'flex-row'}"
					>
						{#if activeWorkspace === 'edit'}
							{#if layout.quickTrim}
								<QuickTrimPanel onseek={(seconds) => sourceMonitor?.seekToSeconds(seconds)} />
							{:else}
								<EditorAssetsPanel />
							{/if}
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
									: showSourceMonitor || showCameras
										? 'flex flex-col xl:flex-row'
										: 'flex'}"
							>
								{#if showSourceMonitor && sourceMonitorMediaId}
									<!-- Quick trim is the source monitor alone; the full editor adds the program beside it. -->
									<div
										class={layout.quickTrim
											? 'relative flex min-h-0 w-full min-w-0 flex-1'
											: 'relative flex h-[min(44%,22rem)] min-h-0 w-full shrink-0 xl:h-auto xl:w-[var(--source-monitor-width)] xl:max-w-[calc(100%_-_300px)]'}
										style:--source-monitor-width={`${layout.effectiveSourceMonitorWidth}px`}
									>
										{#key sourceMonitorMediaId}
											{#await import('#lib/video-editor/components/source-monitor.svelte') then { default: SourceMonitor }}
												<SourceMonitor
													bind:this={sourceMonitor}
													mediaId={sourceMonitorMediaId}
													onclose={() => layout.closeSourceMonitor()}
													onedit={shell.scheduleAutosave}
													oninserted={(itemIds) => editorSelection.selectItems(itemIds)}
													onmounted={(monitor) => layout.sourceMonitorMounted(monitor)}
													rangeAction={layout.quickTrim
														? {
																mode: layout.quickTrimMode,
																run: (range) =>
																	shell.run(
																		layout.quickTrimMode === 'keep'
																			? 'quickTrim.keepRange'
																			: 'quickTrim.removeRange',
																		range
																	)
															}
														: undefined}
													ranges={quickTrimKept}
												/>
											{/await}
										{/key}
										{#if !layout.quickTrim}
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
										{/if}
									</div>
								{/if}
								{#if showCameras}
									<div
										class="flex h-[min(50%,24rem)] min-h-0 w-full shrink-0 border-b border-[var(--video-editor-border)] xl:h-auto xl:w-[42%] xl:border-e xl:border-b-0"
									>
										{#await import('#lib/video-editor/components/cameras-panel.svelte') then { default: CamerasPanel }}
											<CamerasPanel />
										{/await}
									</div>
								{/if}
								<section
									hidden={layout.quickTrim}
									id="video-editor-program-panel"
									dir="ltr"
									data-video-preview
									class="fullscreen:h-screen fullscreen:w-screen @container/program relative flex min-w-0 flex-1 flex-col bg-[var(--video-editor-canvas)]"
								>
									{#if showSourceMonitor}
										<div
											class="flex h-8 shrink-0 items-center gap-1 border-b border-[var(--video-editor-border)] px-3 text-xs font-medium text-[var(--video-editor-muted)]"
										>
											<span class="min-w-0 flex-1 truncate">
												{m.video_editor_program_monitor()}
											</span>
										</div>
									{/if}
									{#key sequenceStore.activeTimelineKey}
										<PreviewPlayer
											openNotes={() => layout.showLeftPanel('notes')}
											bind:selectedItemId={editorSelection.itemId}
											bind:selectedItemIds={editorSelection.itemIds}
											showTransformControls={activeWorkspace !== 'color'}
											ondeselect={() => editorSelection.clear()}
											onedit={shell.scheduleAutosave}
										>
											{#snippet start()}<StageStart />{/snippet}
										</PreviewPlayer>
									{/key}
									{#if activeWorkspace === 'color'}
										{#await import('#lib/video-editor/components/color-compare-overlay.svelte') then { default: ColorCompareOverlay }}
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
											{#await import('#lib/video-editor/components/color-scopes.svelte') then { default: ColorScopes }}
												<ColorScopes embedded itemId={scopeItemId} />
											{/await}
										</div>
									</aside>
								{/if}
							</div>
						</div>

						{#if activeWorkspace === 'edit' && !layout.quickTrim}
							<EditorInspectorPanel />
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
							{#await import('#lib/video-editor/components/color-grading-dock.svelte') then { default: ColorGradingDock }}
								<ColorGradingDock
									itemId={selectedSupportsEffects ? editorSelection.itemId : null}
									itemIds={editorSelection.itemIds}
									onselectitems={(itemIds, primaryId) =>
										editorSelection.selectItems(itemIds, primaryId)}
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
					{#if activeWorkspace !== 'color' && !layout.quickTrim}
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
								class="!top-0 [@media(pointer:coarse)]:!top-0 [@media(pointer:coarse)]:!h-4 [@media(pointer:coarse)]:!w-24"
								onresize={(value) => layout.resizeTimeline(value)}
								oncommit={(value) => layout.persistTimeline(value)}
							/>
							<div class="flex min-h-0 flex-1 flex-col">
								{#key sequenceStore.activeTimelineKey}
									<TimelinePanel
										openNotes={() => layout.showLeftPanel('notes')}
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
										ontransitionbreak={() => showToast(m.video_editor_transition_removed(), 'info')}
									/>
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
{#if displayedProject}<EditorFileDrop />{/if}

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
