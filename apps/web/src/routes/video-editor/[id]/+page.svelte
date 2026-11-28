<!--
THESIS: One editor changes layout for Edit, Color, and Motion; it refuses a one-size inspector.
OWN-WORLD: warm-black production chrome, dense measured controls, and orange only for action, selection, and the playhead.
STORY: Import, assemble, grade, animate, inspect, and export without leaving the project or losing timeline context.
FIRST VIEWPORT: persistent project bar above a task-specific workspace; Edit centers preview and timeline, Color pairs program scopes with filmstrip and grading lanes, Motion pairs layer controls with keyframe editing.
FORM: studio-workspace grammar with task-specific Edit, Color, and Motion layouts.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
-->
<script lang="ts">
	import { appBranding } from '$lib/app-branding.svelte';
	import { onMount, tick, untrack } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '$lib/app-path';
	import { Button } from '$lib/components/ui/button';
	import EditorTitleInput from '$lib/components/editor-title-input.svelte';
	import EditorHeader from '$lib/components/editor-header.svelte';
	import SaveIndicator from '$lib/components/save-indicator.svelte';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import * as Popover from '$lib/components/ui/popover';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { ProtectedIcon, ThemeIcon, type ProtectedIconRole } from '$lib/themes/icons';
	import type { ThemeIconRole } from '$lib/themes/contracts';
	import PanelResizeHandle from '$lib/components/panel-resize-handle.svelte';
	import { routeToastsTo, showToast } from '$lib/toast';
	import { Toaster } from '$lib/components/ui/sonner';
	import InlineNotice from '$lib/components/inline-notice.svelte';
	import { isAbortError, toUserMessage, UserFacingError } from '$lib/video-editor/errors';
	import { auth } from '$lib/stores/auth';
	import { ui } from '$lib/stores/ui.svelte';
	import FeedbackDialog from '$lib/components/feedback-dialog.svelte';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { connectEditorAgent } from '$lib/editor-agent/browser-relay';
	import { handleVideoAgentRequest } from '$lib/editor-agent/video-executor.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import {
		addAdjustmentLayer,
		addTextItem,
		removeItems,
		rippleDeleteItems,
		splitAtFrame,
		splitItemsAtFrame,
		splitAtScenes,
		removeMarker,
		setCurrentFrame,
		setInPoint,
		setOutPoint,
		toggleMarkerAtPlayhead,
		setItemSpeed,
		setItemsReversed
	} from '$lib/video-editor/timeline/actions/items';
	import { markerAfter, markerBefore } from '$lib/video-editor/timeline/markers';
	import { scanSceneCuts } from '$lib/video-editor/media/scene-scan';
	import { cutFramesForItem } from '$lib/video-editor/media/scene-math';
	import { insertFreezeFrame } from '$lib/video-editor/media/insert-freeze-frame.svelte';
	import {
		importFromPicker,
		type UnsupportedAudioImportRequest
	} from '$lib/video-editor/media/import.svelte';
	import {
		addTransition,
		removeTransition,
		transitionsStore,
		updateTransitionPresentation
	} from '$lib/video-editor/timeline/actions/transitions.svelte';
	import { resolveTransitionTargetFromSelection } from '$lib/video-editor/timeline/transition-drop';
	import type {
		Project,
		ProjectFontAsset,
		TransitionDirection
	} from '$lib/video-editor/project/types';
	import { getProject, updateProject } from '$lib/video-editor/workspace-fs/projects';
	import { CloudVideoProjectRepository } from '$lib/video-editor/cloud/project-repository';
	import { createCloudRecordingImportRuntime } from '$lib/video-editor/cloud/cloud-recording';
	import {
		importCloudProjectAssetsFromPicker,
		importCloudProjectAssetFile
	} from '$lib/video-editor/cloud/import-project-assets';
	import { addSubtitleItemFromSrt } from '$lib/video-editor/transcript/captions';
	import type { TranscriptionSelection } from '@openpost/editor-shared/transcript';
	import { transcriptionService } from '$lib/video-editor/transcript/transcription-service.svelte';
	import { aiCaptionService } from '$lib/video-editor/transcript/ai-caption-service.svelte';
	import { loadWorkspaceMediaFile } from '$lib/video-editor/media/workspace-source';
	import { insertMediaAtFrame } from '$lib/video-editor/timeline/actions/insert-media';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import type { ProjectAssetImporter } from '@openpost/editor-shared/media';
	import type { ProjectMediaDeleteResult } from '$lib/video-editor/media/project-media-delete';
	import ReusableLibrary from '$lib/video-editor/components/reusable-library.svelte';
	import { videoLibrary } from '$lib/video-editor/library/library-store.svelte';
	import TimerBrowser from '$lib/video-editor/components/timer-browser.svelte';
	import { formatMediaDuration } from '$lib/video-editor/media/library-view';
	import { mediaRecovery } from '$lib/video-editor/media/media-recovery.svelte';
	import { conformReversePreview } from '$lib/video-editor/media/reverse-conform-service';
	import {
		copyColorGradeFromItem,
		pasteColorGradeToItems
	} from '$lib/video-editor/effects/color-grade-clipboard';
	import { renderVideoExport } from '$lib/video-editor/media/render-execution';
	import { sendToOpenPost } from '$lib/video-editor/send-to-openpost';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { queryImageEditorBrandKit } from '$lib/query/image-editor';
	import {
		provideColorPickerPalette,
		type ColorPickerPreset
	} from '$lib/components/color-picker-context';
	import {
		provideEditorFontCatalog,
		type EditorFontSelection
	} from '$lib/components/editor-font-context';
	import {
		loadEditorBrandFontsWithReport,
		loadEditorFontAsset,
		type EditorBrandFont
	} from '$lib/editor-fonts';
	import { getAuthenticatedMediaURL } from '$lib/media-url';
	import { editorFontAssetFamily } from '$lib/editor-font-identity';
	import { importCollectedFont } from '$lib/video-editor/media/import.svelte';
	import { loadProjectFontAsset } from '$lib/video-editor/typography/project-font-assets';
	import { colorPreviewStore } from '$lib/video-editor/effects/color-preview-store.svelte';
	import { importCloudProjectFontFile } from '$lib/video-editor/cloud/import-project-assets';
	import MediaPoolList from '$lib/video-editor/components/media-pool-list.svelte';
	import EmbeddedSubtitlePicker from '$lib/video-editor/components/embedded-subtitle-picker.svelte';
	import SceneBrowserPanel from '$lib/video-editor/components/scene-browser-panel.svelte';
	import StockBrowserPanel from '$lib/video-editor/components/stock-browser-panel.svelte';
	import TextTemplateBrowser from '$lib/video-editor/components/text-template-browser.svelte';
	// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Shape is the editor's user-facing media type.
	import ShapePanel from '$lib/video-editor/components/shape-panel.svelte';
	import BackgroundPanel from '$lib/video-editor/components/background-panel.svelte';
	import StickerBrowserPanel from '$lib/video-editor/components/sticker-browser-panel.svelte';
	import EffectBrowserPanel from '$lib/video-editor/components/effect-browser-panel.svelte';
	import TransitionBrowserPanel from '$lib/video-editor/components/transition-browser-panel.svelte';
	import LottieBrowserPanel from '$lib/video-editor/components/lottie-browser-panel.svelte';
	import EditorAssistantPanel from '$lib/video-editor/components/editor-assistant-panel.svelte';
	import EffectsPanel from '$lib/video-editor/components/effects-panel.svelte';
	import MotionPresetsPanel from '$lib/video-editor/components/motion-presets-panel.svelte';
	import TextMotionPanel from '$lib/video-editor/components/text-motion-panel.svelte';
	import ClipPropertiesPanel from '$lib/video-editor/components/clip-properties-panel.svelte';
	import ProjectCanvasPanel from '$lib/video-editor/components/project-canvas-panel.svelte';
	import TransitionPropertiesPanel from '$lib/video-editor/components/transition-properties-panel.svelte';
	import ExportDialog from '$lib/video-editor/components/export-dialog.svelte';
	import RenderQueueController from '$lib/video-editor/components/render-queue-controller.svelte';
	import TranscriptPanel from '$lib/video-editor/components/transcript-panel.svelte';
	import TranscriptionControls from '$lib/video-editor/components/transcription-controls.svelte';
	import AiCaptionControls from '$lib/video-editor/components/ai-caption-controls.svelte';
	import MediaTaskProgress from '$lib/video-editor/components/media-task-progress.svelte';
	import SpeechCleanupDialog from '$lib/video-editor/components/speech-cleanup-dialog.svelte';
	import EditorSettingsDialog from '$lib/video-editor/components/editor-settings-dialog.svelte';
	import CloudProjectHistory from '$lib/video-editor/components/cloud-project-history.svelte';
	import PreviewDiagnosticsPanel from '$lib/video-editor/components/preview-diagnostics-panel.svelte';
	import EditorWorkspaceTabs from '$lib/components/editor-workspace-tabs.svelte';
	import ColorGradingDock from '$lib/video-editor/components/color-grading-dock.svelte';
	import ColorScopes from '$lib/video-editor/components/color-scopes.svelte';
	import { SEQUENCE_SCOPE_SAMPLE_ID } from '$lib/video-editor/effects/scope-samples.svelte';
	import MotionWorkspacePanel from '$lib/video-editor/components/motion-workspace-panel.svelte';
	import MotionWorkspaceEmpty from '$lib/video-editor/components/motion-workspace-empty.svelte';
	import MediaRecoveryDialog from '$lib/video-editor/components/media-recovery-dialog.svelte';
	import UnsupportedAudioImportDialog from '$lib/video-editor/components/unsupported-audio-import-dialog.svelte';
	import PreviewPlayer from '$lib/video-editor/components/preview-player.svelte';
	import SourceMonitor from '$lib/video-editor/components/source-monitor.svelte';
	import TransportBar from '$lib/video-editor/components/transport-bar.svelte';
	import TimelinePanel from '$lib/video-editor/components/timeline-panel.svelte';
	import CompositionTimeline from '$lib/video-editor/components/composition-timeline.svelte';
	import { voiceoverRecorder } from '$lib/video-editor/recorder/voiceover-recorder.svelte';
	import RecordingDialog from '$lib/video-editor/components/recording-dialog.svelte';
	import SequenceTabs from '$lib/video-editor/components/sequence-tabs.svelte';
	import { sequenceStore } from '$lib/video-editor/sequences/sequence-store.svelte';
	import {
		restoreTabSelection,
		stashTabSelection,
		tabSelectionKey
	} from '$lib/video-editor/sequences/tab-selection';
	import {
		createCompositeComposition,
		createCompoundClip,
		createSequence,
		duplicateSequence,
		dissolveCompoundClip,
		switchSequence,
		type CreateCompositeCompositionOptions
	} from '$lib/video-editor/sequences/sequence-actions';
	import {
		editorWorkspace,
		type EditorWorkspaceId
	} from '$lib/video-editor/workspaces/editor-workspace.svelte';
	import {
		colorGradeTargetAtFrame,
		colorSelectionSpansFrame
	} from '$lib/video-editor/timeline/color-playhead-selection';
	import { keyboardShortcuts } from '$lib/video-editor/settings/keyboard-shortcuts.svelte';
	import { editorSettings } from '$lib/video-editor/settings/editor-settings.svelte';
	import { previewDiagnostics } from '$lib/video-editor/preview/diagnostics.svelte';
	import {
		canExtractEmbeddedSubtitles,
		type EmbeddedSubtitleInsertResult
	} from '$lib/video-editor/media/embedded-subtitle-service';
	import {
		editorDeleteModeForEvent,
		createShortcutMatcher,
		formatShortcutBinding,
		handleGlobalPlayPauseShortcut,
		handleOpenSceneBrowserShortcut
	} from '@openpost/editor-shared/settings';
	import { commandHistory } from '$lib/video-editor/timeline/commands/command-store.svelte';
	import { itemClipboardStore } from '$lib/video-editor/timeline/stores/item-clipboard-store.svelte';
	import { pasteTimelineItemClipboard } from '$lib/video-editor/timeline/actions/item-clipboard';
	import { handleTranscriptClipboardCopy } from '$lib/video-editor/transcript/transcript-copy-bridge';
	import { expandSelectionWithLinkedItems } from '$lib/video-editor/timeline/utils/linked-items';
	import {
		effectiveMediaTracks,
		isTrackEffectivelyLocked
	} from '$lib/video-editor/timeline/utils/track-groups';
	import { snapshotTimelineState } from '$lib/video-editor/timeline/utils/state-snapshot.svelte';
	import { emitEditorSound } from '$lib/video-editor/sounds/editor-sounds';
	import { sourceHoverStore } from '$lib/video-editor/source-monitor/source-hover.svelte';
	import { shuttleScrubResume } from '$lib/video-editor/preview/shuttle-scrub-resume.svelte';
	import { previewPlaybackSettings } from '$lib/video-editor/preview/playback-settings.svelte';
	import { mediaTasks } from '$lib/video-editor/media/media-tasks.svelte';
	import type { TextVoiceRequest } from '$lib/video-editor/local-ai/types';
	import EditInspectorTabs from '$lib/video-editor/components/edit-inspector-tabs.svelte';
	import WorkspaceGatePanel from '$lib/video-editor/components/workspace-gate-panel.svelte';
	import { createWorkspaceGate } from '$lib/video-editor/gate/workspace-gate.svelte';
	import {
		resolveEditInspectorTabs,
		type EditInspectorTab
	} from '$lib/video-editor/components/edit-inspector-tabs';

	const projectId = $derived(page.params.id ?? '');
	const cloudStorage = $derived(page.url.searchParams.get('storage') === 'cloud');
	const displayedProject = $derived(
		!editorSession.loading && !editorSession.loadError && editorSession.project?.id === projectId
			? editorSession.project
			: null
	);
	const connectedAgentProjectID = $derived(displayedProject?.id ?? '');
	let agentConnectionStatus = $state<'connected' | 'disconnected' | 'working'>('disconnected');
	let agentSessionID = $state<string | null>(null);
	$effect(() => {
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		const connectedProjectID = connectedAgentProjectID;
		if (!workspaceID || !connectedProjectID) return;
		return connectEditorAgent({
			workspaceID,
			projectID: connectedProjectID,
			kind: 'video',
			handle: (request) =>
				handleVideoAgentRequest(request, {
					revealItem: (itemID) => {
						selectedItemId = itemID;
						selectedItemIds = [itemID];
					},
					importAsset: cloudStorage ? importCloudEditorProjectAsset : undefined,
					workspaceID
				}),
			onSession: (sessionID) => (agentSessionID = sessionID),
			onStatus: (status) => (agentConnectionStatus = status)
		});
	});
	const gate = createWorkspaceGate();
	let colorPickerBrandColors = $state.raw<ColorPickerPreset[]>([]);
	let editorBrandFonts = $state.raw<EditorBrandFont[]>([]);
	let brandColorRequest = 0;
	let reportedMissingFontAssets = '';
	provideColorPickerPalette({
		get brandColors() {
			return colorPickerBrandColors;
		}
	});
	provideEditorFontCatalog({
		get brandFonts() {
			const workspaceFonts = editorBrandFonts.map((font) => ({
				...font,
				selection_family: font.family
			}));
			const existingIDs = new Set(workspaceFonts.map((font) => font.media_id));
			const projectFonts = (editorSession.project?.fontAssets ?? [])
				.filter((font) => !existingIDs.has(font.id) && !existingIDs.has(font.sourceAssetId ?? ''))
				.map((font) => ({
					id: `project:${font.id}`,
					media_id: font.id,
					family: font.family,
					css_family: editorFontAssetFamily(font.family, font.id),
					selection_family: font.family,
					weight: font.weight,
					style: font.style
				}));
			return [...workspaceFonts, ...projectFonts];
		},
		prepareSelection: prepareVideoFontSelection
	});

	function fontFileExtension(mimeType: string): string {
		if (mimeType.includes('woff2')) return 'woff2';
		if (mimeType.includes('woff')) return 'woff';
		if (mimeType.includes('opentype')) return 'otf';
		return 'ttf';
	}

	async function prepareVideoFontSelection(
		selection: EditorFontSelection
	): Promise<EditorFontSelection | null> {
		if (!selection.assetID) return selection;
		const project = editorSession.project;
		if (!project) return null;
		const targetProjectID = project.id;
		const targetCloudStorage = cloudStorage;
		const targetWorkspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		const targetCloudRepository = targetWorkspaceID
			? new CloudVideoProjectRepository<Project>(targetWorkspaceID)
			: null;
		const projectIsCurrent = (): boolean =>
			editorSession.project?.id === targetProjectID && projectId === targetProjectID;
		const retainFontInTargetProject = async (asset: ProjectFontAsset): Promise<boolean> => {
			if (projectIsCurrent()) {
				editorSession.registerProjectFontAsset(asset);
				return true;
			}
			if (targetCloudStorage && targetCloudRepository) {
				const target = await targetCloudRepository.get(targetProjectID);
				await targetCloudRepository.save(target, {
					...target.document,
					fontAssets: [
						...(target.document.fontAssets ?? []).filter((font) => font.id !== asset.id),
						asset
					]
				});
				return false;
			}
			const target = await getProject(targetProjectID);
			if (target) {
				await updateProject(targetProjectID, {
					fontAssets: [...(target.fontAssets ?? []).filter((font) => font.id !== asset.id), asset]
				});
			}
			return false;
		};
		try {
			const savedFont = (project.fontAssets ?? []).find(
				(asset) => asset.id === selection.assetID || asset.sourceAssetId === selection.assetID
			);
			const savedMedia = savedFont ? mediaPool.get(savedFont.id) : undefined;
			if (savedFont && savedMedia) {
				await loadProjectFontAsset(savedFont, savedMedia);
				if (!projectIsCurrent()) return null;
				return {
					family: savedFont.family,
					assetID: savedFont.id,
					weight: savedFont.weight,
					style: savedFont.style
				};
			}
			const sourceMarker = `--brand-${selection.assetID}.`;
			const existingMedia = mediaPool.mediaList.find(
				(media) =>
					media.tags.includes('font') &&
					(media.attribution?.sourceId === selection.assetID ||
						media.fileName.includes(sourceMarker))
			);
			if (existingMedia) {
				await loadProjectFontAsset(
					{
						id: existingMedia.id,
						family: selection.family,
						weight: selection.weight ?? 400,
						style: selection.style ?? 'normal'
					},
					existingMedia
				);
				const targetIsCurrent = await retainFontInTargetProject({
					id: existingMedia.id,
					sourceAssetId: selection.assetID,
					family: selection.family,
					weight: selection.weight ?? 400,
					style: selection.style ?? 'normal'
				});
				if (!targetIsCurrent) return null;
				return { ...selection, assetID: existingMedia.id };
			}
			const response = await fetch(getAuthenticatedMediaURL(`/media/${selection.assetID}`), {
				credentials: 'include'
			});
			if (!response.ok) throw new Error(`Font download failed (${response.status})`);
			const blob = await response.blob();
			const mimeType = blob.type || response.headers.get('content-type') || 'font/ttf';
			const safeFamily = selection.family.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '');
			const file = new File(
				[blob],
				`${safeFamily || 'project-font'}-${selection.weight ?? 400}--brand-${selection.assetID}.${fontFileExtension(mimeType)}`,
				{ type: mimeType, lastModified: Date.now() }
			);
			if (!projectIsCurrent()) return null;
			const media = targetCloudStorage
				? targetCloudRepository
					? await importCloudProjectFontFile({
							projectId: targetProjectID,
							repository: targetCloudRepository,
							file
						})
					: null
				: await importCollectedFont(file, {
						projectId: targetProjectID,
						attribution: {
							provider: 'OpenPost brand kit',
							sourceId: selection.assetID,
							license: 'Workspace asset'
						}
					});
			if (!media) throw new Error('A workspace is required to store this font');
			await loadEditorFontAsset({
				assetID: media.id,
				family: selection.family,
				weight: selection.weight,
				style: selection.style,
				blob
			});
			const targetIsCurrent = await retainFontInTargetProject({
				id: media.id,
				sourceAssetId: selection.assetID,
				family: selection.family,
				weight: selection.weight ?? 400,
				style: selection.style ?? 'normal'
			});
			if (!targetIsCurrent) return null;
			return { ...selection, assetID: media.id };
		} catch {
			showToast(m.brand_font_missing_recovery(), 'error');
			return null;
		}
	}
	$effect(() => {
		const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
		const request = ++brandColorRequest;
		if (!workspaceId) {
			colorPickerBrandColors = [];
			editorBrandFonts = [];
			return;
		}
		void queryImageEditorBrandKit(workspaceId)
			.then(async (kit) => {
				const fontReport = await loadEditorBrandFontsWithReport(kit);
				if (request === brandColorRequest) {
					colorPickerBrandColors = kit.colors;
					const failedFontIDs = new Set(fontReport.failed.map((failure) => failure.mediaID));
					editorBrandFonts = kit.fonts.filter((font) => !failedFontIDs.has(font.media_id));
					if (fontReport.failed.length > 0) {
						showToast(m.brand_font_missing_recovery(), 'error');
					}
				}
			})
			.catch(() => {
				if (request === brandColorRequest) {
					colorPickerBrandColors = [];
					editorBrandFonts = [];
				}
			});
	});
	$effect(() => {
		const key = editorSession.missingFontAssetIds.toSorted().join(':');
		if (!key) {
			reportedMissingFontAssets = '';
			return;
		}
		if (key === reportedMissingFontAssets) return;
		reportedMissingFontAssets = key;
		showToast(m.brand_font_missing_recovery(), 'error');
	});
	let selectedItemId = $state<string | null>(null);
	let selectedItemIds = $state<string[]>([]);
	let selectedTransitionId = $state<string | null>(null);
	// Per-tab selection memory (FreeCut SequenceViewState parity): playhead, zoom,
	// and scroll already round-trip through the sequence store; selection lives here,
	// so stash it on tab switch and restore the incoming tab's working selection.
	const tabSelectionMemory = new Map<string, string[]>();
	let lastTabSelectionKey = tabSelectionKey(sequenceStore.activeSequenceId);

	function handleTabSwitchSelection(): void {
		const activeSelectionKey = tabSelectionKey(sequenceStore.activeSequenceId);
		const validIds = new Set(timelineStore.items.map((item) => item.id));
		if (activeSelectionKey === lastTabSelectionKey) {
			const validSelection = selectedItemIds.filter((id) => validIds.has(id));
			selectedItemIds = validSelection;
			selectedItemId =
				selectedItemId && validIds.has(selectedItemId)
					? selectedItemId
					: (validSelection[0] ?? null);
			selectedTransitionId = null;
			return;
		}
		stashTabSelection(tabSelectionMemory, lastTabSelectionKey, selectedItemIds);
		lastTabSelectionKey = activeSelectionKey;
		selectedTransitionId = null;
		const restored = restoreTabSelection(tabSelectionMemory, lastTabSelectionKey, validIds);
		selectedItemIds = restored;
		selectedItemId = restored[0] ?? null;
	}
	let lastActiveTimelineKey = sequenceStore.activeTimelineKey;
	$effect(() => {
		const activeTimelineKey = sequenceStore.activeTimelineKey;
		if (activeTimelineKey === lastActiveTimelineKey) return;
		lastActiveTimelineKey = activeTimelineKey;
		untrack(handleTabSwitchSelection);
	});
	let restoredPanelProject: string | null = null;
	$effect(() => {
		if (!displayedProject || editorSession.loading) return;
		if (restoredPanelProject !== displayedProject.id) {
			const restored = allLeftPanels.find((panel) => panel === editorSession.restoredLeftPanel);
			if (restored) {
				const restoredGroup = leftGroupForPanel(restored);
				leftPanel = restored;
				if (restoredGroup !== 'ai')
					leftGroupPanel = { ...leftGroupPanel, [restoredGroup]: restored };
			} else {
				leftPanel = 'media';
			}
			restoredPanelProject = displayedProject.id;
		}
		editorSession.rememberActiveSequence(sequenceStore.activeSequenceId, leftPanel);
	});
	let colorGradeScope = $state<'clip' | 'sequence'>('clip');
	let sourceMediaId = $state<string | null>(null);
	$effect(() => {
		void sourceMediaId;
		shuttleScrubResume.cancel();
	});
	let freezingItemId = $state<string | null>(null);
	let motionReturnStack = $state<Array<string | null>>([]);
	let motionWorkspaceReturnSequenceId = $state<string | null>(null);
	let motionWorkspaceReturnSelectionIds = $state<string[]>([]);
	let motionWorkspaceReturnCaptured = $state(false);
	let lastMotionCompositionId = $state<string | null>(null);
	let motionSelectionByCompositionId = $state<Record<string, string[]>>({});
	let settingsOpen = $state(false);
	let historyOpen = $state(false);
	let recordingOpen = $state(false);
	let unsupportedAudioRequest = $state<UnsupportedAudioImportRequest | null>(null);
	let unsupportedAudioResolve: ((decision: 'import' | 'cancel') => void) | null = null;
	$effect(() => {
		const scope = cloudStorage ? workspaceCtx.currentWorkspace?.id : 'local';
		if (scope)
			void videoLibrary
				.load(scope, workspaceCtx.currentWorkspace?.id, $auth.user?.id)
				.catch((error) => showToast(String(error), 'error'));
	});
	type LeftPanel =
		| 'library'
		| 'timers'
		| 'media'
		| 'stock'
		| 'text'
		| 'shapes'
		| 'backgrounds'
		| 'stickers'
		| 'effects'
		| 'transitions'
		| 'lottie'
		| 'transcript'
		| 'ai';
	type LeftRailGroup = 'media' | 'text' | 'transcript' | 'effects' | 'elements' | 'library';
	type LeftPanelOption = {
		value: LeftPanel;
		label: string;
	} & (
		| { iconKind: 'protected'; icon: ProtectedIconRole }
		| { iconKind: 'theme'; icon: ThemeIconRole }
	);
	type LeftRailOption = {
		value: LeftRailGroup;
		label: string;
	} & (
		| { iconKind: 'protected'; icon: ProtectedIconRole }
		| { iconKind: 'theme'; icon: ThemeIconRole }
	);
	let leftPanel = $state<LeftPanel>('media');
	const defaultLeftGroupPanels = {
		media: 'media',
		text: 'text',
		transcript: 'transcript',
		effects: 'effects',
		elements: 'shapes',
		library: 'library'
	} satisfies Record<LeftRailGroup, LeftPanel>;
	let leftGroupPanel = $state<Record<LeftRailGroup, LeftPanel>>({ ...defaultLeftGroupPanels });

	const allLeftPanels: LeftPanel[] = [
		'library',
		'timers',
		'media',
		'stock',
		'text',
		'shapes',
		'backgrounds',
		'stickers',
		'effects',
		'transitions',
		'lottie',
		'transcript',
		'ai'
	];

	function leftGroupForPanel(panel: LeftPanel): LeftRailGroup | 'ai' {
		switch (panel) {
			case 'stock':
				return 'media';
			case 'transitions':
				return 'effects';
			case 'shapes':
			case 'backgrounds':
			case 'stickers':
			case 'lottie':
			case 'timers':
				return 'elements';
			case 'ai':
				return 'ai';
			default:
				return panel;
		}
	}
	let stockPanelMounted = $state(false);
	let assistantPanelMounted = $state(false);
	$effect(() => {
		if (leftPanel === 'stock') stockPanelMounted = true;
		if (leftPanel === 'ai') assistantPanelMounted = true;
	});
	let mediaPanelView = $state<'project' | 'scenes'>('project');
	let mobileEditPane = $state<'assets' | 'program' | 'tools'>('program');
	let assetBrowserWidth = $state(editorSettings.assetBrowserWidth);
	let inspectorPanelWidth = $state(editorSettings.inspectorPanelWidth);
	let motionPanelWidth = $state(editorSettings.motionPanelWidth);
	let sourceMonitorWidth = $state(editorSettings.sourceMonitorWidth);
	let scopesPanelWidth = $state(editorSettings.scopesPanelWidth);
	let timelineHeight = $state(editorSettings.timelineHeight);
	let colorDockHeight = $state(editorSettings.colorDockHeight);
	let mixerDockLayout = $state<{ baseHeight: number; height: number } | null>(null);
	let editorViewportWidth = $state(1280);
	let editorViewportHeight = $state(800);
	let editorWorkAreaHeight = $state(0);
	const showColorScopes = $derived(
		editorSettings.value.colorScopesVisible ?? editorViewportWidth >= 1024
	);
	const minimumProgramWidth = 360;
	const minimumMotionPreviewWidth = 480;
	const minimumProgramHeight = 180;
	const editorHeaderHeight = 48;
	const minimumColorProgramHeight = 280;
	const minimumColorDockHeight = 160;
	const sourceMonitorHorizontal = $derived(sourceMediaId !== null && editorViewportWidth >= 1280);
	const minimumEditCenterWidth = $derived(
		minimumProgramWidth + (sourceMonitorHorizontal ? 300 : 0)
	);
	const desktopPanelWidths = $derived.by(() => {
		let asset = Math.max(300, Math.min(480, assetBrowserWidth));
		let inspector = Math.max(280, Math.min(520, inspectorPanelWidth));
		let overflow = asset + inspector - Math.max(580, editorViewportWidth - minimumEditCenterWidth);
		if (overflow > 0) {
			const assetReduction = Math.min(asset - 300, Math.ceil(overflow / 2));
			asset -= assetReduction;
			overflow -= assetReduction;
			const inspectorReduction = Math.min(inspector - 280, overflow);
			inspector -= inspectorReduction;
			overflow -= inspectorReduction;
			asset -= Math.min(asset - 300, overflow);
		}
		return { asset, inspector };
	});
	const effectiveAssetBrowserWidth = $derived(desktopPanelWidths.asset);
	const effectiveInspectorPanelWidth = $derived(desktopPanelWidths.inspector);
	const assetBrowserMaximum = $derived(
		Math.max(
			300,
			Math.min(480, editorViewportWidth - effectiveInspectorPanelWidth - minimumEditCenterWidth)
		)
	);
	const inspectorPanelMaximum = $derived(
		Math.max(
			280,
			Math.min(520, editorViewportWidth - effectiveAssetBrowserWidth - minimumEditCenterWidth)
		)
	);
	const motionPanelMaximum = $derived(
		Math.max(300, Math.min(520, editorViewportWidth - minimumMotionPreviewWidth))
	);
	const sourceMonitorMaximum = $derived(
		Math.max(
			300,
			Math.min(
				720,
				editorViewportWidth -
					effectiveAssetBrowserWidth -
					effectiveInspectorPanelWidth -
					minimumProgramWidth
			)
		)
	);
	const scopesPanelMaximum = $derived(
		Math.max(280, Math.min(600, editorViewportWidth - minimumMotionPreviewWidth))
	);
	const timelinePanelMaximum = $derived(
		Math.max(180, Math.min(620, editorViewportHeight - editorHeaderHeight - minimumProgramHeight))
	);
	const timelinePanelMinimum = $derived(
		mixerDockLayout ? Math.min(timelinePanelMaximum, 180 + mixerDockLayout.height) : 180
	);
	const mixerPanelMaximum = $derived(Math.max(160, Math.min(420, timelinePanelMaximum - 180)));
	const colorDockMaximum = $derived(
		Math.max(
			minimumColorDockHeight,
			Math.min(720, editorWorkAreaHeight - minimumColorProgramHeight)
		)
	);
	const colorDockMinimum = $derived(Math.min(360, colorDockMaximum));
	const colorDockDefault = $derived(Math.min(440, colorDockMaximum));
	const effectiveMotionPanelWidth = $derived(Math.min(motionPanelWidth, motionPanelMaximum));
	const effectiveSourceMonitorWidth = $derived(Math.min(sourceMonitorWidth, sourceMonitorMaximum));
	const effectiveScopesPanelWidth = $derived(Math.min(scopesPanelWidth, scopesPanelMaximum));
	const effectiveTimelineHeight = $derived(
		Math.max(timelinePanelMinimum, Math.min(timelineHeight, timelinePanelMaximum))
	);
	const effectiveColorDockHeight = $derived(
		Math.max(colorDockMinimum, Math.min(colorDockHeight, colorDockMaximum))
	);
	// FreeCut (MIT, Copyright (c) 2025 FreeCut) keeps sidebar visibility and
	// full-height docking independent. CSS placement keeps every panel mounted.
	const LAYOUT_RAIL_WIDTH = '2.75rem';
	let leftSidebarCollapsed = $state(editorSettings.leftSidebarCollapsed);
	let rightSidebarCollapsed = $state(editorSettings.rightSidebarCollapsed);
	let leftSidebarFullColumn = $state(editorSettings.leftSidebarFullColumn);
	let rightSidebarFullColumn = $state(editorSettings.rightSidebarFullColumn);
	let theaterMode = $state(editorSettings.theaterMode);
	const activeWorkspace = $derived.by(() => editorWorkspace.current);
	const layoutDockActive = $derived(activeWorkspace === 'edit');
	const layoutTheaterActive = $derived(theaterMode && layoutDockActive);
	const leftSidebarRail = $derived(
		layoutDockActive && (leftSidebarCollapsed || layoutTheaterActive)
	);
	const rightSidebarRail = $derived(
		layoutDockActive && (rightSidebarCollapsed || layoutTheaterActive)
	);
	const leftFullColumn = $derived(leftSidebarFullColumn && !layoutTheaterActive);
	const rightFullColumn = $derived(rightSidebarFullColumn && !layoutTheaterActive);
	const editGridColumns = $derived.by(() => {
		if (!layoutDockActive) return '';
		const left = leftSidebarRail ? LAYOUT_RAIL_WIDTH : 'var(--asset-browser-width)';
		const right = rightSidebarRail ? LAYOUT_RAIL_WIDTH : 'var(--inspector-panel-width)';
		return `${left} minmax(0,1fr) ${right}`;
	});

	function focusLayoutControl(selector: string): void {
		const previousFocus = document.activeElement;
		requestAnimationFrame(() => {
			const focusWasRemoved =
				!previousFocus?.isConnected && document.activeElement === document.body;
			if (document.activeElement !== previousFocus && !focusWasRemoved) return;
			document.querySelector<HTMLElement>(selector)?.focus();
		});
	}

	function toggleLeftSidebar(): void {
		const next = !leftSidebarCollapsed;
		leftSidebarCollapsed = next;
		editorSettings.set('leftSidebarCollapsed', next);
		emitEditorSound(next ? 'toggleOff' : 'toggleOn', editorSession.clock.isPlaying);
		focusLayoutControl(
			next
				? '[data-layout-toggle="expand-left"]'
				: `[data-left-panel-tab="${leftPanel}"][data-tab-orientation="vertical"]`
		);
	}

	function toggleRightSidebar(): void {
		const next = !rightSidebarCollapsed;
		rightSidebarCollapsed = next;
		editorSettings.set('rightSidebarCollapsed', next);
		emitEditorSound(next ? 'toggleOff' : 'toggleOn', editorSession.clock.isPlaying);
		focusLayoutControl(
			next ? '[data-layout-toggle="expand-right"]' : '[data-layout-toggle="collapse-right"]'
		);
	}

	function expandLeftSidebar(): void {
		if (layoutTheaterActive) setTheaterMode(false);
		if (leftSidebarCollapsed) toggleLeftSidebar();
	}

	function expandRightSidebar(): void {
		if (layoutTheaterActive) setTheaterMode(false);
		if (rightSidebarCollapsed) toggleRightSidebar();
	}

	function toggleLeftPanel(panel: LeftPanel): void {
		if (leftPanel === panel && !leftSidebarRail) {
			toggleLeftSidebar();
			return;
		}
		openLeftPanel(panel);
	}

	function toggleLeftGroup(group: LeftRailGroup): void {
		if (leftGroupForPanel(leftPanel) === group && !leftSidebarRail) {
			toggleLeftSidebar();
			return;
		}
		openLeftPanel(leftGroupPanel[group]);
	}

	function activateLeftOption(value: LeftRailGroup | 'ai'): void {
		if (value === 'ai') toggleLeftPanel('ai');
		else toggleLeftGroup(value);
	}

	function openLeftGroup(group: LeftRailGroup): void {
		openLeftPanel(leftGroupPanel[group]);
	}

	function openLeftPanel(panel: LeftPanel): void {
		const group = leftGroupForPanel(panel);
		if (group !== 'ai') leftGroupPanel = { ...leftGroupPanel, [group]: panel };
		leftPanel = panel;
		expandLeftSidebar();
	}

	function toggleExpandSidebar(side: 'left' | 'right'): void {
		if (layoutTheaterActive) setTheaterMode(false);
		if (side === 'left') {
			leftSidebarFullColumn = !leftSidebarFullColumn;
			editorSettings.set('leftSidebarFullColumn', leftSidebarFullColumn);
		} else {
			rightSidebarFullColumn = !rightSidebarFullColumn;
			editorSettings.set('rightSidebarFullColumn', rightSidebarFullColumn);
		}
		emitEditorSound(
			(side === 'left' ? leftSidebarFullColumn : rightSidebarFullColumn) ? 'toggleOn' : 'toggleOff',
			editorSession.clock.isPlaying
		);
	}

	function setTheaterMode(next: boolean): void {
		theaterMode = next;
		editorSettings.set('theaterMode', next);
		emitEditorSound(next ? 'toggleOn' : 'toggleOff', editorSession.clock.isPlaying);
		focusLayoutControl('[data-layout-toggle="theater"]');
	}

	let textVoiceRequest = $state<TextVoiceRequest | null>(null);
	const activeMotionComposition = $derived(
		sequenceStore.activeSequence?.editorKind === 'composite-2d'
			? sequenceStore.activeSequence
			: undefined
	);
	const motionCompositionCount = $derived(
		sequenceStore.compositions.filter((composition) => composition.editorKind === 'composite-2d')
			.length
	);
	const showSourceMonitor = $derived(activeWorkspace === 'edit' && sourceMediaId !== null);
	const primaryLeftPanelOptions = $derived<LeftRailOption[]>([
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
	const utilityLeftPanelOptions = $derived([
		{
			value: 'ai',
			label: m.video_editor_local_ai(),
			iconKind: 'theme',
			icon: 'sparkles'
		}
	] satisfies LeftPanelOption[]);
	const leftPanelOptions = $derived([...primaryLeftPanelOptions, ...utilityLeftPanelOptions]);
	const railPanelOptions = $derived(primaryLeftPanelOptions);
	const leftPanelHeading = $derived.by(() => {
		const group = leftGroupForPanel(leftPanel);
		if (group === 'ai') return m.video_editor_local_ai();
		return (
			primaryLeftPanelOptions.find((option) => option.value === group)?.label ??
			m.video_editor_assets()
		);
	});
	type LeftGroupTab = { panel: LeftPanel; label: string; view?: 'project' | 'scenes' };
	const leftGroupTabs = $derived.by((): LeftGroupTab[] => {
		switch (leftGroupForPanel(leftPanel)) {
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

	function leftGroupTabActive(tab: LeftGroupTab): boolean {
		if (tab.panel === 'media')
			return leftPanel === 'media' && mediaPanelView === (tab.view ?? 'project');
		return leftPanel === tab.panel;
	}

	function openLeftGroupTab(tab: LeftGroupTab): void {
		if (tab.panel === 'media') mediaPanelView = tab.view ?? 'project';
		openLeftPanel(tab.panel);
	}
	const selectedLeftPanelItemIds = $derived(
		selectedItemIds.length > 0 ? selectedItemIds : selectedItemId ? [selectedItemId] : []
	);

	function moveLeftPanelFocus(
		event: KeyboardEvent,
		value: LeftRailGroup | 'ai',
		orientation: 'horizontal' | 'vertical'
	): void {
		const options =
			orientation === 'vertical'
				? [...railPanelOptions, ...utilityLeftPanelOptions]
				: leftPanelOptions;
		const currentIndex = options.findIndex((option) => option.value === value);
		let nextIndex: number | null = null;
		if (event.key === 'Home') nextIndex = 0;
		if (event.key === 'End') nextIndex = options.length - 1;
		if (orientation === 'horizontal' && event.key === 'ArrowRight') {
			nextIndex = (currentIndex + 1) % options.length;
		}
		if (orientation === 'horizontal' && event.key === 'ArrowLeft') {
			nextIndex = (currentIndex - 1 + options.length) % options.length;
		}
		if (orientation === 'vertical' && event.key === 'ArrowDown') {
			nextIndex = (currentIndex + 1) % options.length;
		}
		if (orientation === 'vertical' && event.key === 'ArrowUp') {
			nextIndex = (currentIndex - 1 + options.length) % options.length;
		}
		if (nextIndex === null) return;
		const next = options[nextIndex];
		if (!next) return;
		event.preventDefault();
		if (next.value === 'ai') {
			if (leftPanel !== 'ai') openLeftPanel('ai');
		} else {
			const group = next.value;
			if (leftGroupForPanel(leftPanel) !== group) openLeftPanel(leftGroupPanel[group]);
		}
		if (orientation === 'vertical') expandLeftSidebar();
		requestAnimationFrame(() => {
			document
				.querySelector<HTMLButtonElement>(
					`[data-left-panel-tab="${next.value}"][data-tab-orientation="${orientation}"]`
				)
				?.focus();
		});
	}
	const editInspectorHeading = $derived.by(() => {
		if (selectedTransitionId) return m.video_editor_transition();
		if (selectedItemIds.length > 1) {
			return m.video_editor_items_selected({ count: selectedItemIds.length });
		}
		if (selectedItemId) {
			return timelineStore.itemById.get(selectedItemId)?.label.trim() || m.video_editor_clip();
		}
		return displayedProject?.name.trim() || m.video_editor_shortcuts_section_project();
	});
	const selectedTranscriptionJob = $derived(
		selectedItemId ? transcriptionService.jobForItem(selectedItemId) : undefined
	);
	const selectedTranscriptionQueuePosition = $derived(
		selectedTranscriptionJob
			? transcriptionService.queuePosition(selectedTranscriptionJob.id)
			: null
	);
	const transcriptionJobCount = $derived(transcriptionService.jobs.length);
	const transcriptionPendingItemIds = $derived(transcriptionService.jobs.map((job) => job.itemId));
	const selectedAiCaptionJob = $derived(
		selectedItemId ? aiCaptionService.jobForItem(selectedItemId) : undefined
	);
	const selectedAiCaptionQueuePosition = $derived(
		selectedAiCaptionJob ? aiCaptionService.queuePosition(selectedAiCaptionJob.id) : null
	);
	const aiCaptionJobCount = $derived(aiCaptionService.jobs.length);
	const aiCaptionPendingItemIds = $derived(aiCaptionService.jobs.map((job) => job.itemId));
	let aiCaptionError = $state<string | null>(null);
	let embeddedSubtitleMedia = $state<ReturnType<typeof mediaPool.get> | null>(null);
	let embeddedSubtitlePickerOpen = $state(false);

	function openTextVoice(itemId: string, text: string): void {
		textVoiceRequest = {
			id: crypto.randomUUID(),
			sourceTextItemId: itemId,
			text
		};
		leftPanel = 'ai';
		mobileEditPane = 'assets';
	}

	function openSourceMonitor(mediaId: string): void {
		sourceMediaId = mediaId;
		mobileEditPane = 'program';
		if (editorViewportWidth >= 1024) return;
		void tick().then(() => {
			if (sourceMediaId !== mediaId || mobileEditPane !== 'program') return;
			document.querySelector<HTMLButtonElement>('[data-source-monitor] button')?.focus();
		});
	}

	function persistPanelSize(
		key:
			| 'assetBrowserWidth'
			| 'inspectorPanelWidth'
			| 'motionPanelWidth'
			| 'sourceMonitorWidth'
			| 'scopesPanelWidth'
			| 'timelineHeight'
			| 'colorDockHeight',
		value: number
	): void {
		editorSettings.set(key, value);
	}

	function constrainEditorPanels(): void {
		editorViewportWidth = window.innerWidth;
		editorViewportHeight = window.innerHeight;
	}

	function resizeTimelinePanel(value: number): void {
		timelineHeight = value;
		if (mixerDockLayout) {
			mixerDockLayout = {
				...mixerDockLayout,
				baseHeight: Math.max(180, value - mixerDockLayout.height)
			};
		}
	}

	function persistTimelinePanel(value: number): void {
		persistPanelSize('timelineHeight', mixerDockLayout?.baseHeight ?? value);
	}

	function handleMixerLayoutChange(open: boolean, height: number): void {
		if (!open) {
			if (mixerDockLayout) {
				timelineHeight = Math.min(mixerDockLayout.baseHeight, timelinePanelMaximum);
			}
			mixerDockLayout = null;
			return;
		}
		const baseHeight = mixerDockLayout?.baseHeight ?? timelineHeight;
		mixerDockLayout = { baseHeight, height };
		timelineHeight = Math.min(baseHeight + height, timelinePanelMaximum);
	}

	onMount(() => {
		constrainEditorPanels();
		return routeToastsTo(EDITOR_TOASTER_ID);
	});

	$effect(() => {
		if (!projectId) return;
		previewPlaybackSettings.resetZoom();
		return () => {
			transcriptionService.reset();
			aiCaptionService.reset();
			mediaTasks.reset();
		};
	});

	let mobileToolsFollowSelection = false;
	$effect(() => {
		if (selectedItemId && selectedTransitionId) selectedTransitionId = null;
		const hasSelection = Boolean(selectedItemId || selectedTransitionId);
		if (hasSelection) {
			mobileToolsFollowSelection = true;
			mobileEditPane = 'tools';
			return;
		}
		if (!mobileToolsFollowSelection) return;
		mobileToolsFollowSelection = false;
		mobileEditPane = 'program';
	});

	$effect(() => {
		voiceoverRecorder.reconcileProject(
			projectId,
			cloudStorage ? importCloudEditorProjectAsset : undefined
		);
		const workspaceId = cloudStorage ? (workspaceCtx.currentWorkspace?.id ?? '') : '';
		if (!projectId || (cloudStorage ? !workspaceId : gate.state !== 'ready')) return;
		const requestedWorkspace = page.url.searchParams.get('workspace');
		untrack(() => {
			if (requestedWorkspace === 'edit') changeEditorWorkspace('edit');
			void editorSession.load(projectId, workspaceId);
		});
		return () => {
			editorSession.pausePlayback();
			editorSession.stopAutosaveTimers();
			void editorSession.flushAutosave().catch(() => undefined);
		};
	});

	// Editor toasts sit at the bottom right above the inspector, never over the timeline.
	const EDITOR_TOASTER_ID = 'video-editor';
	const TOAST_GAP_PX = 12;

	let sourceImportKey = '';
	let sourceImportError = $state('');
	let sourceImportBusy = $state(false);
	$effect(() => {
		const source = page.url.searchParams.get('source');
		const workspaceId = workspaceCtx.currentWorkspace?.id;
		if (!displayedProject || !cloudStorage || !workspaceId || !source?.startsWith('media:')) return;
		const targetId = displayedProject.id;
		const key = `${targetId}:${source}`;
		if (untrack(() => sourceImportKey === key)) return;
		sourceImportKey = key;
		untrack(() => void importComposerVideo(targetId, workspaceId, source.slice(6)));
	});

	async function importComposerVideo(
		targetId: string,
		workspaceId: string,
		mediaId: string
	): Promise<void> {
		sourceImportBusy = true;
		sourceImportError = '';
		const isCurrent = () => projectId === targetId && editorSession.project?.id === targetId;
		try {
			const sourceTag = `workspace-media:${mediaId}`;
			let media = mediaPool.mediaList.find((candidate) => candidate.tags?.includes(sourceTag));
			if (!media) {
				const file = await loadWorkspaceMediaFile(workspaceId, mediaId);
				if (!isCurrent()) return;
				media =
					(await importCloudProjectAssetFile({
						projectId: targetId,
						repository: new CloudVideoProjectRepository<Project>(workspaceId),
						file,
						isCurrent,
						tags: [sourceTag],
						onUnsupportedAudio: requestUnsupportedAudioDecision
					})) ?? undefined;
			}
			if (!media || !isCurrent()) return;
			const itemId =
				timelineStore.items.find((item) => item.mediaId === media.id)?.id ??
				insertMediaAtFrame(media, 0);
			selectedItemId = itemId;
			selectedItemIds = [itemId];
			editorSession.scheduleAutosave();
			await editorSession.flushAutosave();
			if (!isCurrent()) return;
			const url = new URL(page.url);
			url.searchParams.delete('source');
			await goto(`${url.pathname}${url.search}`, {
				replaceState: true,
				noScroll: true,
				keepFocus: true
			});
		} catch (error) {
			if (isCurrent() && !isAbortError(error)) {
				sourceImportError = toUserMessage(error, m.video_editor_source_import_failed());
				// The failure sits in the Media panel, where the clip would have appeared.
				mediaPanelView = 'project';
				openLeftPanel('media');
			}
		} finally {
			if (isCurrent()) sourceImportBusy = false;
		}
	}

	function retrySourceImport(): void {
		const source = page.url.searchParams.get('source');
		const workspaceId = workspaceCtx.currentWorkspace?.id;
		if (source?.startsWith('media:') && workspaceId)
			void importComposerVideo(projectId, workspaceId, source.slice(6));
	}

	async function handleImport(): Promise<void> {
		if (!projectId) return;
		try {
			const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
			const importedIds =
				cloudStorage && workspaceId
					? await importCloudProjectAssetsFromPicker({
							projectId,
							repository: new CloudVideoProjectRepository<Project>(workspaceId),
							onUnsupportedAudio: requestUnsupportedAudioDecision
						})
					: await importFromPicker({
							projectId,
							storageMode: 'copy',
							onUnsupportedAudio: requestUnsupportedAudioDecision
						});
			if (importedIds.length > 0) mediaPanelView = 'project';
		} catch (err) {
			if (!isAbortError(err))
				showToast(toUserMessage(err, m.video_editor_media_import_failed()), 'error');
		}
	}

	const importCloudEditorProjectAsset: ProjectAssetImporter = async (file, options) => {
		const workspaceId = workspaceCtx.currentWorkspace?.id;
		if (!workspaceId) {
			throw new Error('Open this Cloud project from a Workspace, then try adding the asset again.');
		}
		try {
			return await importCloudProjectAssetFile({
				projectId: options.projectId,
				repository: new CloudVideoProjectRepository<Project>(workspaceId),
				file,
				tags: options.tags,
				attribution: options.attribution,
				duration: options.duration,
				width: options.width,
				height: options.height,
				capture: options.capture,
				onUnsupportedAudio: options.onUnsupportedAudio
			});
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('Workspace root is not set')) {
				throw new UserFacingError(m.video_editor_cloud_asset_save_failed(), { cause: error });
			}
			throw error;
		}
	};

	async function deleteCloudProjectMedia(
		targetProjectId: string,
		stableMediaId: string
	): Promise<ProjectMediaDeleteResult> {
		const workspaceId = workspaceCtx.currentWorkspace?.id;
		if (!workspaceId) {
			throw new Error('Open this Cloud project from a Workspace, then try again.');
		}
		await new CloudVideoProjectRepository<Project>(workspaceId).deleteAssetForMedia(
			targetProjectId,
			stableMediaId
		);
		return { deletedWorkspaceBytes: true, remainingProjectIds: [] };
	}

	function requestUnsupportedAudioDecision(
		request: UnsupportedAudioImportRequest
	): Promise<'import' | 'cancel'> {
		resolveUnsupportedAudioDecision('cancel');
		unsupportedAudioRequest = request;
		return new Promise((resolve) => {
			unsupportedAudioResolve = resolve;
		});
	}

	function resolveUnsupportedAudioDecision(decision: 'import' | 'cancel'): void {
		const resolve = unsupportedAudioResolve;
		unsupportedAudioResolve = null;
		unsupportedAudioRequest = null;
		resolve?.(decision);
	}

	function handleGeneratedAudioInserted(itemId: string): void {
		selectedItemId = itemId;
		selectedItemIds = timelineStore.linkedSelectionEnabled
			? expandSelectionWithLinkedItems(timelineStore.items, [itemId])
			: [itemId];
		selectedTransitionId = null;
		editorSession.scheduleAutosave();
		showToast(m.video_editor_local_ai_added(), 'success');
	}

	function handleVoiceoverInserted(itemId: string): void {
		selectedItemId = itemId;
		selectedItemIds = [itemId];
		selectedTransitionId = null;
		editorSession.scheduleAutosave();
		showToast(m.video_editor_voiceover_added(), 'success');
	}

	function resetInspectorScroll(node: HTMLElement, _key: string) {
		return {
			update() {
				node.scrollTop = 0;
			}
		};
	}

	function handleRecordingInserted(itemId: string): void {
		selectedItemId = itemId;
		selectedItemIds = [itemId];
		selectedTransitionId = null;
		const inserted = timelineStore.itemById.get(itemId);
		if (inserted) {
			setCurrentFrame(inserted.from);
			void tick().then(() =>
				document
					.querySelector<HTMLElement>(`[data-track="${CSS.escape(inserted.trackId)}"]`)
					?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
			);
		}
		editorSession.scheduleAutosave();
		showToast(
			m.video_editor_recording_inserted?.() ?? 'Recording added to the timeline',
			'success'
		);
	}

	function handleVectorAssetInserted(itemId: string): void {
		selectedItemId = itemId;
		selectedItemIds = [itemId];
		selectedTransitionId = null;
		editorSession.scheduleAutosave();
	}

	function handleTranscriptTextInserted(itemId: string): void {
		handleVectorAssetInserted(itemId);
		editInspectorTab = 'properties';
		if (rightSidebarCollapsed) toggleRightSidebar();
		mobileEditPane = 'tools';
	}

	function handleSourceInserted(itemIds: string[]): void {
		selectedItemIds = itemIds;
		selectedItemId = itemIds[0] ?? null;
		selectedTransitionId = null;
	}

	function handleSplit(): void {
		const selection =
			selectedItemIds.length > 0 ? selectedItemIds : selectedItemId ? [selectedItemId] : [];
		const targets = timelineStore.linkedSelectionEnabled
			? expandSelectionWithLinkedItems(timelineStore.items, selection)
			: selection;
		const result =
			targets.length > 0
				? splitItemsAtFrame(timelineStore.currentFrame, targets)
				: splitAtFrame(timelineStore.currentFrame);
		emitEditorSound(result.right.length > 0 ? 'confirm' : 'error', editorSession.clock.isPlaying);
		if (result.right.length === 0) return;
		editorSession.scheduleAutosave();
	}

	async function handleFreezeFrame(itemId = selectedItemId): Promise<void> {
		if (!itemId || !projectId || freezingItemId) return;
		freezingItemId = itemId;
		try {
			const result = await insertFreezeFrame({
				projectId,
				itemId,
				playheadFrame: timelineStore.currentFrame,
				importAsset: cloudStorage ? importCloudEditorProjectAsset : undefined
			});
			if (!result.ok) {
				const message =
					result.reason === 'locked-track'
						? m.video_editor_freeze_frame_locked()
						: result.reason === 'transition-overlap'
							? m.video_editor_freeze_frame_transition()
							: result.reason === 'source-changed'
								? m.video_editor_freeze_frame_changed()
								: m.video_editor_freeze_frame_select();
				showToast(message, 'info');
				return;
			}
			selectedItemId = result.itemId;
			selectedItemIds = [result.itemId];
			selectedTransitionId = null;
			editorSession.scheduleAutosave();
			showToast(m.video_editor_freeze_frame_added(), 'success');
		} catch (error) {
			showToast(toUserMessage(error, m.video_editor_freeze_frame_failed()), 'error');
		} finally {
			freezingItemId = null;
		}
	}

	function handleDelete(ripple: boolean): void {
		if (!selectedItemId) return;
		const ids = selectedItemIds.length > 0 ? selectedItemIds : [selectedItemId];
		const removedIds = ripple
			? rippleDeleteItems(ids, timelineStore.linkedSelectionEnabled)
			: removeItems(ids, timelineStore.linkedSelectionEnabled);
		if (removedIds.length === 0) return;
		emitEditorSound('delete', editorSession.clock.isPlaying);
		selectedItemId = null;
		selectedItemIds = [];
		editorSession.scheduleAutosave();
	}

	function createEditorSequence(): void {
		const sequenceId = createSequence();
		if (switchEditorSequence(sequenceId)) editorSession.scheduleAutosave();
	}

	function duplicateActiveSequence(): void {
		const active = sequenceStore.activeSequence;
		if (!active) return;
		const duplicateId = duplicateSequence(active.id);
		if (duplicateId && switchEditorSequence(duplicateId)) editorSession.scheduleAutosave();
	}

	function resetTimelineSelection(): void {
		selectedItemId = null;
		selectedItemIds = [];
		selectedTransitionId = null;
	}

	function switchEditorSequence(sequenceId: string | null): boolean {
		shuttleScrubResume.cancel();
		editorSession.pausePlayback();
		if (!switchSequence(sequenceId)) return false;
		editorSession.syncTimelineClock();
		handleTabSwitchSelection();
		return true;
	}

	function preferredMotionComposition(preferredId?: string): string | null {
		const compositions = sequenceStore.compositions.filter(
			(composition) => composition.editorKind === 'composite-2d'
		);
		return (
			compositions.find((composition) => composition.id === preferredId)?.id ??
			compositions.find(
				(composition) =>
					composition.id === timelineStore.itemById.get(selectedItemId ?? '')?.compositionId
			)?.id ??
			compositions.find((composition) => composition.id === lastMotionCompositionId)?.id ??
			compositions[0]?.id ??
			null
		);
	}

	function rememberActiveMotionSelection(): void {
		const active = sequenceStore.activeSequence;
		if (active?.editorKind !== 'composite-2d') return;
		motionSelectionByCompositionId = {
			...motionSelectionByCompositionId,
			[active.id]: [...selectedItemIds]
		};
	}

	function switchMotionComposition(compositionId: string): boolean {
		rememberActiveMotionSelection();
		if (!switchEditorSequence(compositionId)) return false;
		lastMotionCompositionId = compositionId;
		const restoredIds = (motionSelectionByCompositionId[compositionId] ?? []).filter((id) =>
			timelineStore.itemById.has(id)
		);
		selectedItemIds = restoredIds;
		selectedItemId = restoredIds[0] ?? null;
		return true;
	}

	function enterMotionWorkspace(preferredId?: string): void {
		const current = sequenceStore.activeSequence;
		if (!motionWorkspaceReturnCaptured && current?.editorKind !== 'composite-2d') {
			motionWorkspaceReturnSequenceId = sequenceStore.activeSequenceId;
			motionWorkspaceReturnSelectionIds = [...selectedItemIds];
			motionWorkspaceReturnCaptured = true;
		}
		editorWorkspace.set('motion');
		const targetId = preferredMotionComposition(preferredId);
		if (targetId) {
			switchMotionComposition(targetId);
			showToast(
				m.video_editor_motion_opened({
					name: sequenceStore.compositionById.get(targetId)?.name ?? ''
				}),
				'info'
			);
		} else resetTimelineSelection();
	}

	function leaveMotionWorkspace(workspace: Exclude<EditorWorkspaceId, 'motion'>): void {
		rememberActiveMotionSelection();
		if (activeMotionComposition) lastMotionCompositionId = activeMotionComposition.id;
		if (motionWorkspaceReturnCaptured) {
			switchEditorSequence(motionWorkspaceReturnSequenceId);
			const restoredIds = motionWorkspaceReturnSelectionIds.filter((id) =>
				timelineStore.itemById.has(id)
			);
			selectedItemIds = restoredIds;
			selectedItemId = restoredIds[0] ?? null;
		}
		motionWorkspaceReturnCaptured = false;
		motionWorkspaceReturnSequenceId = null;
		motionWorkspaceReturnSelectionIds = [];
		motionReturnStack = [];
		editorWorkspace.set(workspace);
	}

	function changeEditorWorkspace(workspace: EditorWorkspaceId): void {
		if (workspace === activeWorkspace) return;
		colorPreviewStore.setComparisonMode('after');
		if (workspace === 'motion') enterMotionWorkspace();
		else if (activeWorkspace === 'motion') leaveMotionWorkspace(workspace);
		else {
			shuttleScrubResume.cancel();
			editorSession.pausePlayback();
			editorWorkspace.set(workspace);
		}
		emitEditorSound('select', false);
	}

	function handleOpenSequence(compositionId: string): void {
		shuttleScrubResume.cancel();
		const composition = sequenceStore.compositionById.get(compositionId);
		if (composition?.editorKind === 'composite-2d') {
			enterMotionWorkspace(compositionId);
			return;
		}
		sequenceStore.promoteToTab(compositionId);
		motionReturnStack = [];
		switchEditorSequence(compositionId);
	}

	function handleCreateMotionComposition(): void {
		const ids =
			selectedItemIds.length > 0 ? selectedItemIds : selectedItemId ? [selectedItemId] : [];
		const parentSequenceId = sequenceStore.activeSequenceId;
		const compositionId = createCompoundClip(
			ids,
			m.video_editor_motion_composition_title(),
			'composite-2d'
		);
		if (!compositionId) return;
		motionReturnStack = [...motionReturnStack, parentSequenceId];
		if (!switchEditorSequence(compositionId)) return;
		editorSession.scheduleAutosave();
		showToast(m.video_editor_compound_created(), 'success');
	}

	function handleEditMotionClip(): void {
		const selected =
			selectedItemIds.length > 0 ? selectedItemIds : selectedItemId ? [selectedItemId] : [];
		if (selected.length === 1) {
			const item = timelineStore.itemById.get(selected[0]!);
			const composition = item?.compositionId
				? sequenceStore.compositionById.get(item.compositionId)
				: undefined;
			if (composition?.editorKind === 'composite-2d') {
				enterMotionWorkspace(composition.id);
				return;
			}
		}
		const sourceLabel = selectedItemId
			? timelineStore.itemById.get(selectedItemId)?.label.trim()
			: '';
		const compositionId = createCompoundClip(
			selected,
			sourceLabel ? `${sourceLabel} Motion` : m.video_editor_motion_composition_title(),
			'composite-2d'
		);
		if (!compositionId) return;
		const wrapperIds = timelineStore.items
			.filter((item) => item.compositionId === compositionId)
			.map((item) => item.id);
		selectedItemIds = wrapperIds;
		selectedItemId = wrapperIds[0] ?? null;
		enterMotionWorkspace(compositionId);
		editorSession.scheduleAutosave();
		showToast(m.video_editor_motion_composition_created(), 'success');
	}

	function handleCreateEmptyMotionComposition(options: CreateCompositeCompositionOptions): void {
		const compositionId = createCompositeComposition({
			...options,
			backgroundColor: editorSession.project?.metadata.backgroundColor
		});
		lastMotionCompositionId = compositionId;
		switchMotionComposition(compositionId);
		editorSession.scheduleAutosave();
		showToast(m.video_editor_motion_composition_created(), 'success');
	}

	function handleReturnFromMotionComposition(): void {
		shuttleScrubResume.cancel();
		const parentSequenceId = motionReturnStack.at(-1);
		if (parentSequenceId === undefined && motionReturnStack.length === 0) return;
		if (!switchEditorSequence(parentSequenceId ?? null)) return;
		motionReturnStack = motionReturnStack.slice(0, -1);
	}

	function handleSelectItem(itemId: string | null): void {
		selectedItemId = itemId;
		selectedItemIds = itemId ? [itemId] : [];
		selectedTransitionId = null;
	}

	$effect(() => {
		colorPreviewStore.setScopeSampleItemId(
			activeWorkspace === 'color' && showColorScopes
				? colorGradeScope === 'sequence'
					? SEQUENCE_SCOPE_SAMPLE_ID
					: selectedSupportsEffects
						? selectedItemId
						: null
				: null
		);
	});

	$effect(() => {
		const workspace = activeWorkspace;
		const compositions = sequenceStore.compositions;
		const active = sequenceStore.activeSequence;
		if (workspace !== 'motion' || editorSession.loading) return;
		if (active?.editorKind === 'composite-2d') {
			if (!motionWorkspaceReturnCaptured) {
				motionWorkspaceReturnSequenceId = editorSession.editSequenceId;
				motionWorkspaceReturnCaptured = true;
			}
			lastMotionCompositionId = active.id;
			return;
		}
		if (!motionWorkspaceReturnCaptured) {
			motionWorkspaceReturnSequenceId = sequenceStore.activeSequenceId;
			motionWorkspaceReturnCaptured = true;
		}
		const targetId =
			compositions.find(
				(composition) =>
					composition.editorKind === 'composite-2d' && composition.id === lastMotionCompositionId
			)?.id ?? compositions.find((composition) => composition.editorKind === 'composite-2d')?.id;
		if (targetId) {
			switchMotionComposition(targetId);
		}
	});

	$effect(() => {
		const workspace = activeWorkspace;
		const frame = timelineStore.currentFrame;
		const items = timelineStore.items;
		const tracks = timelineStore.tracks;
		const selection =
			selectedItemIds.length > 0 ? selectedItemIds : selectedItemId ? [selectedItemId] : [];
		if (
			workspace !== 'color' ||
			colorGradeScope !== 'clip' ||
			colorSelectionSpansFrame(selection, timelineStore.itemById, frame)
		) {
			return;
		}
		const target = colorGradeTargetAtFrame(items, tracks, frame);
		if (target) handleSelectItem(target.id);
	});

	function createCompoundForItems(ids: string[]): void {
		const compositionId = createCompoundClip(ids, m.video_editor_compound_default());
		if (!compositionId) return;
		selectedItemIds = timelineStore.items
			.filter((item) => item.compositionId === compositionId)
			.map((item) => item.id);
		selectedItemId = selectedItemIds[0] ?? null;
		editorSession.scheduleAutosave();
		showToast(m.video_editor_compound_created(), 'success');
	}

	function handleCreateCompound(): void {
		createCompoundForItems(
			selectedItemIds.length > 0 ? selectedItemIds : selectedItemId ? [selectedItemId] : []
		);
	}

	function dissolveCompoundItem(itemId: string): void {
		const restoredIds = dissolveCompoundClip(itemId);
		if (restoredIds.length === 0) return;
		selectedItemIds = restoredIds;
		selectedItemId = restoredIds[0] ?? null;
		editorSession.scheduleAutosave();
	}

	function handleDissolveCompound(): void {
		if (selectedItemId) dissolveCompoundItem(selectedItemId);
	}

	function activeRenderProject() {
		if (!displayedProject) return null;
		const activeSequence = sequenceStore.activeSequence;
		return {
			...displayedProject,
			name: activeSequence?.name ?? displayedProject.name,
			metadata: activeSequence
				? {
						width: activeSequence.width,
						height: activeSequence.height,
						fps: activeSequence.fps,
						backgroundColor: activeSequence.backgroundColor ?? '#000000'
					}
				: displayedProject.metadata,
			timeline: {
				tracks: $state.snapshot(timelineStore.tracks),
				items: $state.snapshot(timelineStore.items),
				transitions: $state.snapshot(transitionsStore.list),
				markers: $state.snapshot(timelineStore.markers),
				inPoint: timelineStore.inPoint ?? undefined,
				outPoint: timelineStore.outPoint ?? undefined,
				compositions: $state.snapshot(sequenceStore.compositions),
				topLevelSequenceIds: [...sequenceStore.topLevelSequenceIds]
			}
		};
	}

	let exportDialog: ReturnType<typeof ExportDialog> | undefined = $state();
	let sending = $state(false);
	let sentExport = $state<{ composerHref: string } | null>(null);

	function composerMediaHref(workspaceId: string, mediaId: string): string {
		const query = new URLSearchParams({ workspace_id: workspaceId, media_id: mediaId });
		const returnPublicationId = page.url.searchParams.get('return')?.trim();
		const path = returnPublicationId
			? `/publications/${encodeURIComponent(returnPublicationId)}`
			: '/';
		return resolveAppPath(`${path}?${query}`);
	}
	function handleExport(): void {
		exportDialog?.openExportDialog();
	}

	const renderProject = $derived(activeRenderProject());
	const projectSummary = $derived.by(() => {
		const project = renderProject;
		if (!project) return '';
		return m.video_editor_project_summary({
			width: project.metadata.width,
			height: project.metadata.height,
			fps: project.metadata.fps,
			duration: formatMediaDuration(sequenceStore.activeDurationInFrames / project.metadata.fps),
			clips: timelineStore.items.length,
			media: mediaPool.mediaList.length,
			issues: mediaRecovery.issueCount
		});
	});

	async function retrySave(): Promise<void> {
		try {
			await editorSession.saveNow();
			if (editorSession.loadError && editorSession.project?.id !== projectId) {
				await editorSession.load(
					projectId,
					cloudStorage ? (workspaceCtx.currentWorkspace?.id ?? '') : ''
				);
			}
		} catch {
			showToast(m.video_editor_save_failed(), 'error');
		}
	}

	function saveProject(): void {
		if (!displayedProject) return;
		void editorSession.saveNow().catch(() => showToast(m.video_editor_save_failed(), 'error'));
	}

	function undoProject(): void {
		if (!commandHistory.canUndo) return;
		commandHistory.undo();
		editorSession.scheduleAutosave();
	}

	function redoProject(): void {
		if (!commandHistory.canRedo) return;
		commandHistory.redo();
		editorSession.scheduleAutosave();
	}

	async function handleSendToOpenPost(): Promise<void> {
		const workspaceId = workspaceCtx.currentWorkspace?.id;
		if (!workspaceId || !displayedProject) return;
		sending = true;
		sentExport = null;
		try {
			editorSession.pausePlayback();
			await editorSession.saveNow();
			const project = activeRenderProject();
			if (!project) return;
			const result = await renderVideoExport(project, {
				format: 'mp4',
				codec: 'avc',
				width: project.metadata.width,
				height: project.metadata.height,
				subtitleMode: 'burn'
			});
			const uploaded = await sendToOpenPost({
				workspaceId,
				blob: result.blob,
				fileName: result.fileName
			});
			sentExport = {
				composerHref: composerMediaHref(workspaceId, uploaded.mediaId)
			};
			showToast(m.video_editor_sent(), 'success');
		} catch (err) {
			if (!isAbortError(err)) showToast(toUserMessage(err, m.video_editor_send_failed()), 'error');
		} finally {
			sending = false;
		}
	}

	function handleAddText(): void {
		const id = addTextItem(m.video_editor_text_default_label());
		selectedItemId = id;
		selectedItemIds = [id];
		editorSession.scheduleAutosave();
	}

	function handleAddAdjustmentLayer(): void {
		const id = addAdjustmentLayer(m.video_editor_adjustment_layer());
		selectedItemId = id;
		selectedItemIds = [id];
		editorSession.scheduleAutosave();
	}

	function handleCreateSequenceColorGrade(): string | null {
		const existing = timelineStore.items.find(
			(item) => item.type === 'adjustment' && item.sequenceColorGrade
		);
		if (existing) return existing.id;
		const durationInFrames = Math.max(
			1,
			...timelineStore.items.map((item) => item.from + item.durationInFrames)
		);
		const id = addAdjustmentLayer(m.video_editor_color_workspace(), {
			frame: 0,
			durationInFrames,
			sequenceColorGrade: true
		});
		editorSession.scheduleAutosave();
		return id;
	}

	async function handleTranscribeItem(
		itemId: string,
		selection: TranscriptionSelection
	): Promise<void> {
		const item = timelineStore.itemById.get(itemId);
		const media = item?.mediaId ? mediaPool.get(item.mediaId) : undefined;
		if (!item || !media) return;
		if (media.audioCodecSupported === false) {
			showToast(m.video_editor_unsupported_audio_title(), 'error');
			return;
		}
		try {
			await transcriptionService.enqueue(itemId, selection);
			editorSession.scheduleAutosave();
			showToast(m.video_editor_transcribe_done(), 'success');
		} catch (err) {
			if (!isAbortError(err)) {
				showToast(toUserMessage(err, m.video_editor_transcribe_failed()), 'error');
			}
		}
	}

	async function handleTranscribe(selection: TranscriptionSelection): Promise<void> {
		if (selectedItemId) await handleTranscribeItem(selectedItemId, selection);
	}

	function handleDefaultCaptions(itemId: string): void {
		void handleTranscribeItem(itemId, {
			model: editorSettings.defaultTranscriptionModel,
			language: editorSettings.defaultTranscriptionLanguage || undefined,
			quantization: editorSettings.defaultTranscriptionQuantization
		});
	}

	function cancelTranscription(): void {
		if (selectedItemId) transcriptionService.cancelForItem(selectedItemId);
	}

	async function handleAiCaptions(itemId: string | null = selectedItemId): Promise<void> {
		if (!itemId) return;
		aiCaptionError = null;
		try {
			await aiCaptionService.enqueue(itemId);
			editorSession.scheduleAutosave();
			showToast(m.video_editor_ai_captions_done(), 'success');
		} catch (err) {
			if (isAbortError(err)) return;
			// The captions panel shows this next to its Generate action.
			aiCaptionError = toUserMessage(err, m.video_editor_ai_captions_failed());
		}
	}

	function cancelAiCaptions(): void {
		if (selectedItemId) aiCaptionService.cancelForItem(selectedItemId);
	}

	function openEmbeddedSubtitlePicker(media: NonNullable<ReturnType<typeof mediaPool.get>>): void {
		embeddedSubtitleMedia = media;
		embeddedSubtitlePickerOpen = true;
	}

	function openEmbeddedSubtitlesForItem(itemId: string): void {
		const item = timelineStore.itemById.get(itemId);
		const media = item?.mediaId ? mediaPool.get(item.mediaId) : undefined;
		if (
			!item ||
			!media ||
			item.isReversed === true ||
			isTrackEffectivelyLocked(item.trackId, timelineStore.tracks) ||
			!canExtractEmbeddedSubtitles(media)
		) {
			return;
		}
		openEmbeddedSubtitlePicker(media);
	}

	function handleEmbeddedSubtitleInsert(result: EmbeddedSubtitleInsertResult): void {
		if (result.itemIds.length === 0) {
			showToast(m.video_editor_subtitle_outside_clips(), 'error');
			return;
		}
		editorSession.scheduleAutosave();
		showToast(m.video_editor_subtitle_inserted({ count: result.cueCount }), 'success');
	}

	async function handleImportCaptions(): Promise<void> {
		const handles = await window.showOpenFilePicker?.({
			types: [
				{
					description: m.video_editor_export_subtitles(),
					accept: { 'text/plain': ['.srt', '.vtt'] }
				}
			],
			multiple: false
		});
		if (!handles?.[0]) return;
		try {
			const file = await handles[0].getFile();
			addSubtitleItemFromSrt(await file.text());
			editorSession.scheduleAutosave();
		} catch (err) {
			if (!isAbortError(err)) {
				showToast(toUserMessage(err, m.video_editor_subtitle_import_failed()), 'error');
			}
		}
	}

	function applySpeed(multiplier: number): void {
		if (!selectedItemId) return;
		const item = timelineStore.itemById.get(selectedItemId);
		if (!item || item.type === 'text' || item.type === 'subtitle') return;
		setItemSpeed(item.id, Math.round((item.speed ?? 1) * multiplier * 100) / 100);
		editorSession.scheduleAutosave();
	}

	function handleReverseItems(itemIds: string[], isReversed: boolean): void {
		const updatedIds = setItemsReversed(itemIds, isReversed);
		if (updatedIds.length === 0) return;
		editorSession.scheduleAutosave();
		if (!isReversed) return;
		const mediaIds = new Set<string>();
		for (const id of updatedIds) {
			const item = timelineStore.itemById.get(id);
			if (item?.type === 'video' && item.mediaId) mediaIds.add(item.mediaId);
		}
		for (const mediaId of mediaIds) {
			const media = mediaPool.get(mediaId);
			if (media) void conformReversePreview(media).catch(() => undefined);
		}
	}

	function handleCopyColorGrade(itemId: string): void {
		const result = copyColorGradeFromItem(itemId);
		if (result) {
			showToast(m.video_editor_color_grade_copied({ count: result.effectCount }), 'success');
		}
	}

	function handlePasteColorGrade(itemIds: string[]): void {
		const result = pasteColorGradeToItems(itemIds);
		if (!result) return;
		editorSession.scheduleAutosave();
		showToast(m.video_editor_color_grade_pasted({ count: result.effectCount }), 'success');
	}

	const selectedSupportsEffects = $derived(
		selectedItemId !== null && timelineStore.itemById.get(selectedItemId)?.type !== 'audio'
	);
	const selectedSupportsMotion = $derived(
		selectedItemId !== null &&
			['video', 'image', 'lottie', 'text', 'subtitle', 'shape', 'composition'].includes(
				timelineStore.itemById.get(selectedItemId)?.type ?? ''
			)
	);
	const selectedMedia = $derived(
		selectedItemId
			? mediaPool.get(timelineStore.itemById.get(selectedItemId)?.mediaId ?? '')
			: undefined
	);
	const selectedIsMedia = $derived(
		selectedItemId !== null &&
			['video', 'audio'].includes(timelineStore.itemById.get(selectedItemId)?.type ?? '')
	);

	const selectedIsVideo = $derived(
		selectedItemId !== null && timelineStore.itemById.get(selectedItemId)?.type === 'video'
	);
	const selectedTrackLocked = $derived.by(() => {
		if (!selectedItemId) return false;
		const item = timelineStore.itemById.get(selectedItemId);
		return item ? isTrackEffectivelyLocked(item.trackId, timelineStore.tracks) : false;
	});
	const selectedIsText = $derived(
		selectedItemId !== null && timelineStore.itemById.get(selectedItemId)?.type === 'text'
	);
	const selectedIsCompound = $derived(
		selectedItemId !== null && Boolean(timelineStore.itemById.get(selectedItemId)?.compositionId)
	);
	const selectedTransition = $derived(
		selectedTransitionId
			? transitionsStore.list.find((transition) => transition.id === selectedTransitionId)
			: undefined
	);
	let editInspectorTab = $state<EditInspectorTab>('properties');
	const editInspectorTabs = $derived(
		resolveEditInspectorTabs({
			hasSelection: selectedItemId !== null,
			supportsMotion: selectedSupportsMotion,
			supportsEffects: selectedSupportsEffects,
			isMedia: selectedIsMedia
		})
	);

	$effect(() => {
		if (editInspectorTabs.includes(editInspectorTab)) return;
		editInspectorTab = editInspectorTabs[0] ?? 'properties';
	});

	function handleAddCrossfade(): void {
		if (!selectedItemId) return;
		const item = timelineStore.itemById.get(selectedItemId);
		if (!item) return;
		const neighbors = (timelineStore.itemsByTrackId.get(item.trackId) ?? [])
			.filter((other) => other.from >= item.from + item.durationInFrames - 1)
			.sort((a, b) => a.from - b.from);
		const next = neighbors[0];
		if (!next) {
			showToast(m.video_editor_no_neighbor(), 'info');
			return;
		}
		try {
			selectedTransitionId = addTransition(item.id, next.id, 'crossfade');
			selectedItemId = null;
			selectedItemIds = [];
			editorSession.scheduleAutosave();
		} catch (err) {
			showToast(toUserMessage(err, m.video_editor_transition_add_failed()), 'error');
		}
	}

	function handleApplyTransition(presentation: string, direction?: TransitionDirection): void {
		if (selectedTransition) {
			const transitionItems = [
				timelineStore.itemById.get(selectedTransition.fromItemId),
				timelineStore.itemById.get(selectedTransition.toItemId)
			];
			if (
				transitionItems.some(
					(item) => item && isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
				)
			) {
				showToast(m.video_editor_agent_error_locked_tracks(), 'error');
				return;
			}
			if (updateTransitionPresentation(selectedTransition.id, presentation, direction)) {
				editorSession.scheduleAutosave();
				videoLibrary.recordChoice(`${videoLibrary.scope}:transition:${presentation}`, presentation);
			} else {
				showToast(m.video_editor_transition_add_failed(), 'error');
			}
			return;
		}
		if (selectedItemIds.length > 1 || !selectedItemId) {
			showToast(m.video_editor_transition_select_one_clip(), 'info');
			return;
		}
		const target = resolveTransitionTargetFromSelection({
			selectedItemId,
			items: timelineStore.items,
			tracks: effectiveMediaTracks(timelineStore.tracks),
			transitions: transitionsStore.list,
			fps: timelineStore.fps,
			presentation
		});
		if (!target) {
			showToast(m.video_editor_no_neighbor(), 'info');
			return;
		}
		try {
			let id = target.existingTransitionId;
			if (id) {
				if (!updateTransitionPresentation(id, presentation, direction)) {
					showToast(m.video_editor_transition_add_failed(), 'error');
					return;
				}
			} else {
				id = addTransition(
					target.fromItemId,
					target.toItemId,
					'crossfade',
					target.suggestedDurationInFrames,
					{ presentation, direction }
				);
			}
			if (!id) return;
			videoLibrary.recordChoice(`${videoLibrary.scope}:transition:${presentation}`, presentation);
			selectedTransitionId = id;
			selectedItemId = null;
			selectedItemIds = [];
			editorSession.scheduleAutosave();
		} catch (error) {
			showToast(toUserMessage(error, m.video_editor_transition_add_failed()), 'error');
		}
	}

	function handleRemoveTransition(): void {
		if (!selectedTransition) return;
		removeTransition(selectedTransition.id);
		selectedTransitionId = null;
		editorSession.scheduleAutosave();
		showToast(m.video_editor_transition_removed(), 'info');
	}

	let speechCleanupOpen = $state(false);
	let speechCleanupMode = $state<'recording' | 'fillers' | 'silence'>('recording');
	let speechCleanupTargetIds = $state<string[] | null>(null);
	const speechCleanupItemIds = $derived.by(() => {
		if (speechCleanupTargetIds && speechCleanupTargetIds.length > 0) {
			const valid = speechCleanupTargetIds.filter((id) => {
				const item = timelineStore.itemById.get(id);
				return item?.type === 'video' || item?.type === 'audio';
			});
			if (valid.length > 0) return valid;
		}
		const selected =
			selectedItemIds.length > 0 ? selectedItemIds : selectedItemId ? [selectedItemId] : [];
		const selectedMedia = selected.filter((id) => {
			const item = timelineStore.itemById.get(id);
			return item?.type === 'video' || item?.type === 'audio';
		});
		return selectedMedia.length > 0
			? selectedMedia
			: timelineStore.items
					.filter((item) => item.type === 'video' || item.type === 'audio')
					.map((item) => item.id);
	});

	function openSpeechCleanup(mode: 'recording' | 'fillers' | 'silence'): void {
		editorSession.pausePlayback();
		speechCleanupTargetIds = null;
		speechCleanupMode = mode;
		speechCleanupOpen = true;
	}

	function openAgentSpeechCleanup(mode: 'fillers' | 'silence', itemIds: string[]): void {
		editorSession.pausePlayback();
		speechCleanupMode = mode;
		speechCleanupTargetIds = [...itemIds];
		speechCleanupOpen = true;
	}

	$effect(() => {
		if (!speechCleanupOpen) speechCleanupTargetIds = null;
	});

	function handleSpeechCleanupApplied(removedCount: number, appliedMode = speechCleanupMode): void {
		editorSession.scheduleAutosave();
		showToast(
			appliedMode === 'recording'
				? m.recording_cleanup_applied()
				: removedCount === 1
					? m.video_editor_cleanup_done_one()
					: m.video_editor_cleanup_done_many({ count: removedCount }),
			'success'
		);
	}

	let scanningScenes = $state(false);
	let sceneScanController: AbortController | null = null;
	async function handleAutoSplitScenes(itemId: string | null = selectedItemId): Promise<void> {
		if (!itemId) return;
		const item = timelineStore.itemById.get(itemId);
		const media = item?.mediaId ? mediaPool.get(item.mediaId) : undefined;
		if (!item || !media || isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)) return;
		sceneScanController?.abort();
		const controller = new AbortController();
		sceneScanController = controller;
		scanningScenes = true;
		try {
			editorSession.pausePlayback();
			const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : media.fps;
			const cutFrames = await scanSceneCuts(media, {
				sourceFps,
				signal: controller.signal
			});
			if (controller.signal.aborted) return;
			const frames = cutFramesForItem({
				cutSourceFrames: cutFrames,
				sourceFps,
				sourceStart: item.sourceStart,
				speed: item.speed,
				from: item.from,
				timelineFps: timelineStore.fps
			}).filter((frame) => frame > item.from && frame < item.from + item.durationInFrames);
			if (frames.length === 0) {
				showToast(m.video_editor_scene_none(), 'info');
				return;
			}
			splitAtScenes(item.id, frames);
			editorSession.scheduleAutosave();
			showToast(m.video_editor_scene_done({ count: frames.length }), 'success');
		} catch (err) {
			if (controller.signal.aborted || isAbortError(err)) return;
			showToast(toUserMessage(err, m.video_editor_scene_detect_failed()), 'error');
		} finally {
			if (sceneScanController === controller) {
				sceneScanController = null;
				scanningScenes = false;
			}
		}
	}

	$effect(() => () => sceneScanController?.abort());

	function togglePlay(): void {
		if (editorSession.clock.isPlaying) {
			editorSession.pausePlayback();
		} else {
			editorSession.startPlayback({
				start: 0,
				end: Math.max(sequenceStore.activeDurationInFrames, 1),
				loop: false
			});
		}
	}

	function copyTimelineSelection(cut: boolean): boolean {
		if (handleTranscriptClipboardCopy(cut)) return true;
		const selectedIds =
			selectedItemIds.length > 0 ? selectedItemIds : selectedItemId ? [selectedItemId] : [];
		const itemIds = timelineStore.linkedSelectionEnabled
			? expandSelectionWithLinkedItems(timelineStore.items, selectedIds)
			: selectedIds;
		const items = timelineStore.items.filter((item) => itemIds.includes(item.id));
		if (items.length === 0) return false;
		let copiedItems = items.map((item) => snapshotTimelineState(item));
		if (cut) {
			const removed = removeItems(itemIds, false);
			if (removed.length === 0) return false;
			const removedIds = new Set(removed);
			copiedItems = items.filter((item) => removedIds.has(item.id));
			selectedItemId = null;
			selectedItemIds = [];
			editorSession.scheduleAutosave();
		}
		itemClipboardStore.copy(copiedItems, cut ? 'cut' : 'copy');
		showToast(
			cut
				? m.video_editor_clipboard_cut_items({ count: copiedItems.length })
				: m.video_editor_clipboard_copied_items({ count: copiedItems.length }),
			'success'
		);
		return true;
	}

	function pasteTimelineClipboard(
		frame = timelineStore.currentFrame,
		preferredTrackId?: string | null
	): boolean {
		setCurrentFrame(frame);
		const activeTrackId =
			preferredTrackId ??
			(selectedItemId ? (timelineStore.itemById.get(selectedItemId)?.trackId ?? null) : null);
		const pastedIds = pasteTimelineItemClipboard(activeTrackId);
		if (pastedIds.length === 0) return false;
		selectedItemIds = pastedIds;
		selectedItemId = pastedIds.at(-1) ?? null;
		selectedTransitionId = null;
		editorSession.scheduleAutosave();
		showToast(m.video_editor_clipboard_pasted_items({ count: pastedIds.length }), 'success');
		return true;
	}

	function onKeydown(event: KeyboardEvent): void {
		if (!displayedProject) return;
		if (event.repeat || event.defaultPrevented) return;
		// Escape leaves theater mode first and restores the persisted sidebar
		// layout. Text entry keeps its own Escape behavior, and open dialogs win.
		if (
			event.key === 'Escape' &&
			layoutTheaterActive &&
			!settingsOpen &&
			!historyOpen &&
			!recordingOpen
		) {
			const target = event.target;
			const inTextEntry =
				target instanceof HTMLElement &&
				Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
			if (!inTextEntry) {
				event.preventDefault();
				event.stopPropagation();
				setTheaterMode(false);
				return;
			}
		}
		const bindings = keyboardShortcuts.bindings;
		const matches = createShortcutMatcher(event, bindings);
		if (!matches) return;
		const sourceLocalPlayback = matches(
			'PLAY_PAUSE',
			'PREVIOUS_FRAME',
			'NEXT_FRAME',
			'GO_TO_START',
			'GO_TO_END',
			'SHUTTLE_FORWARD',
			'SHUTTLE_REVERSE',
			'SHUTTLE_PAUSE'
		);
		if (sourceLocalPlayback && sourceHoverStore.isActive) return;
		if (matches('SHUTTLE_PAUSE', 'SHUTTLE_FORWARD', 'SHUTTLE_REVERSE')) {
			if (matches('SHUTTLE_PAUSE')) {
				if (!editorSession.clock.isPlaying) return;
				event.preventDefault();
				event.stopPropagation();
				shuttleScrubResume.cancel();
				editorSession.pausePlayback();
				return;
			}
			if (matches('SHUTTLE_FORWARD')) {
				event.preventDefault();
				editorSession.shuttlePlayback(1, {
					start: 0,
					end: Math.max(sequenceStore.activeDurationInFrames, 1)
				});
				return;
			}
			if (matches('SHUTTLE_REVERSE')) {
				event.preventDefault();
				editorSession.shuttlePlayback(-1, {
					start: 0,
					end: Math.max(sequenceStore.activeDurationInFrames, 1)
				});
				return;
			}
		}
		if (matches('SAVE')) {
			event.preventDefault();
			saveProject();
		} else if (matches('EXPORT')) {
			event.preventDefault();
			handleExport();
		} else if (matches('OPEN_SETTINGS')) {
			event.preventDefault();
			settingsOpen = true;
		} else if (matches('WORKSPACE_EDIT', 'WORKSPACE_COLOR', 'WORKSPACE_MOTION')) {
			event.preventDefault();
			changeEditorWorkspace(
				matches('WORKSPACE_EDIT') ? 'edit' : matches('WORKSPACE_COLOR') ? 'color' : 'motion'
			);
		} else if (matches('COPY', 'CUT')) {
			if (copyTimelineSelection(matches('CUT'))) {
				event.preventDefault();
				event.stopImmediatePropagation();
			}
		} else if (matches('PASTE')) {
			if (pasteTimelineClipboard()) {
				event.preventDefault();
				event.stopImmediatePropagation();
			}
		} else if (matches('UNDO')) {
			event.preventDefault();
			undoProject();
		} else if (matches('REDO')) {
			event.preventDefault();
			redoProject();
		} else if (matches('PREVIOUS_FRAME', 'NEXT_FRAME', 'GO_TO_START', 'GO_TO_END')) {
			event.preventDefault();
			const frame = matches('GO_TO_START')
				? 0
				: matches('GO_TO_END')
					? timelineStore.maxItemEndFrame
					: timelineStore.currentFrame + (matches('PREVIOUS_FRAME') ? -1 : 1);
			setCurrentFrame(frame);
		} else if (matches('TOGGLE_LINKED_SELECTION')) {
			event.preventDefault();
			const enabled = !timelineStore.linkedSelectionEnabled;
			timelineStore._setLinkedSelectionEnabled(enabled);
			emitEditorSound(enabled ? 'toggleOn' : 'toggleOff', editorSession.clock.isPlaying);
		} else if (matches('TOGGLE_SNAP')) {
			event.preventDefault();
			const enabled = !timelineStore.snapEnabled;
			timelineStore._setSnapEnabled(enabled);
			emitEditorSound(enabled ? 'toggleOn' : 'toggleOff', editorSession.clock.isPlaying);
		} else if (matches('TOGGLE_CANVAS_SNAP')) {
			event.preventDefault();
			const enabled = !editorSettings.canvasSnapEnabled;
			editorSettings.set('canvasSnapEnabled', enabled);
			emitEditorSound(enabled ? 'toggleOn' : 'toggleOff', editorSession.clock.isPlaying);
		} else if (matches('TOGGLE_PERFORMANCE_OVERLAY')) {
			event.preventDefault();
			const enabled = !previewDiagnostics.performanceOverlay;
			previewDiagnostics.setPerformanceOverlay(enabled);
			emitEditorSound(enabled ? 'toggleOn' : 'toggleOff', editorSession.clock.isPlaying);
		} else if (matches('TOGGLE_LEFT_SIDEBAR')) {
			event.preventDefault();
			toggleLeftSidebar();
		} else if (matches('TOGGLE_RIGHT_SIDEBAR')) {
			event.preventDefault();
			toggleRightSidebar();
		} else if (matches('EXPAND_LEFT_SIDEBAR')) {
			event.preventDefault();
			toggleExpandSidebar('left');
		} else if (matches('EXPAND_RIGHT_SIDEBAR')) {
			event.preventDefault();
			toggleExpandSidebar('right');
		} else if (matches('TOGGLE_THEATER_MODE')) {
			event.preventDefault();
			setTheaterMode(!theaterMode);
		} else if (
			matches('DELETE_SELECTED', 'DELETE_SELECTED_ALT', 'RIPPLE_DELETE', 'RIPPLE_DELETE_ALT')
		) {
			const deleteMode = editorDeleteModeForEvent(event, bindings);
			if (deleteMode === 'ripple' && selectedItemId) {
				event.preventDefault();
				handleDelete(true);
			} else if (deleteMode === 'lift' && selectedTransitionId) {
				event.preventDefault();
				removeTransition(selectedTransitionId);
				selectedTransitionId = null;
				editorSession.scheduleAutosave();
			} else if (deleteMode === 'lift' && timelineStore.selectedMarkerId) {
				event.preventDefault();
				removeMarker(timelineStore.selectedMarkerId);
				editorSession.scheduleAutosave();
			} else if (deleteMode === 'lift' && selectedItemId) {
				event.preventDefault();
				handleDelete(false);
			}
		} else if (matches('SPLIT_AT_PLAYHEAD', 'SPLIT_AT_PLAYHEAD_ALT')) {
			event.preventDefault();
			handleSplit();
		} else if (matches('FREEZE_FRAME')) {
			event.preventDefault();
			void handleFreezeFrame();
		} else if (matches('REMOVE_MARKER')) {
			event.preventDefault();
			if (timelineStore.selectedMarkerId) {
				removeMarker(timelineStore.selectedMarkerId);
				editorSession.scheduleAutosave();
			}
		} else if (matches('ADD_MARKER')) {
			event.preventDefault();
			toggleMarkerAtPlayhead();
			editorSession.scheduleAutosave();
		} else if (matches('PREVIOUS_MARKER', 'NEXT_MARKER')) {
			const marker = matches('PREVIOUS_MARKER')
				? markerBefore(timelineStore.markers, timelineStore.currentFrame)
				: markerAfter(timelineStore.markers, timelineStore.currentFrame);
			if (marker) {
				event.preventDefault();
				timelineStore._setSelectedMarkerId(marker.id);
				setCurrentFrame(marker.frame);
			}
		} else if (!sourceHoverStore.isActive && matches('MARK_IN', 'MARK_OUT', 'CLEAR_IN_OUT')) {
			// Program-timeline in/out range. The source monitor owns these bindings while
			// hovered (it stops propagation after claiming them), so only act here otherwise.
			event.preventDefault();
			if (matches('MARK_IN')) setInPoint(timelineStore.currentFrame);
			else if (matches('MARK_OUT')) setOutPoint(timelineStore.currentFrame);
			else {
				setInPoint(null);
				setOutPoint(null);
			}
			editorSession.scheduleAutosave();
		}
	}

	function onGlobalShortcutCapture(event: KeyboardEvent): void {
		if (!displayedProject) return;
		if (
			!sourceHoverStore.isActive &&
			handleGlobalPlayPauseShortcut(event, keyboardShortcuts.bindings.PLAY_PAUSE, togglePlay)
		) {
			return;
		}
		handleOpenSceneBrowserShortcut(event, keyboardShortcuts.bindings.OPEN_SCENE_BROWSER, () => {
			leftPanel = 'media';
			mediaPanelView = 'scenes';
			requestAnimationFrame(() =>
				document.querySelector<HTMLInputElement>('[data-scene-browser-search]')?.focus()
			);
		});
	}
</script>

{#snippet transcriptionControls()}
	<TranscriptionControls
		hasTranscript={timelineStore.items.some(
			(item) =>
				item.type === 'subtitle' &&
				item.captionSource?.clipId === selectedItemId &&
				!!item.cues?.length
		)}
		error={selectedMedia?.hasAudio === false
			? m.video_editor_transcribe_no_audio()
			: selectedItemId
				? transcriptionService.errorForItem(selectedItemId)
				: undefined}
		canTranscribe={selectedIsMedia && selectedMedia?.hasAudio !== false}
		busy={selectedTranscriptionJob !== undefined}
		status={selectedTranscriptionJob?.status}
		queuePosition={selectedTranscriptionQueuePosition}
		queueTotal={transcriptionJobCount}
		progress={selectedTranscriptionJob?.progress ?? null}
		backend={selectedTranscriptionJob?.backend ?? null}
		fallback={selectedTranscriptionJob?.fallback ?? null}
		onstart={(selection) => void handleTranscribe(selection)}
		oncancel={cancelTranscription}
	/>
{/snippet}

<svelte:head>
	<title>{editorSession.project?.name ?? appBranding.title(m.video_editor_title())}</title>
</svelte:head>

{#snippet leftPanelIcon(option: LeftPanelOption | LeftRailOption, className?: string)}
	{#if option.iconKind === 'protected'}
		<ProtectedIcon icon={option.icon} class={className} />
	{:else}
		<ThemeIcon role={option.icon} class={className} />
	{/if}
{/snippet}

{#snippet sourceMonitorPanel(mediaId: string)}
	{#key mediaId}
		<SourceMonitor
			{mediaId}
			preferredTrackId={selectedItemId
				? timelineStore.itemById.get(selectedItemId)?.trackId
				: undefined}
			onclose={() => (sourceMediaId = null)}
			onedit={() => editorSession.scheduleAutosave()}
			oninserted={handleSourceInserted}
		/>
	{/key}
{/snippet}

<svelte:window
	onkeydowncapture={onGlobalShortcutCapture}
	onkeydown={onKeydown}
	onresize={constrainEditorPanels}
/>

<div
	dir="ltr"
	class="video-editor-theme flex h-dvh flex-col bg-[var(--video-editor-canvas)] text-[var(--video-editor-text)]"
	data-agent-status={agentConnectionStatus}
>
	<EditorHeader>
		{#snippet identity()}
			<a
				href="/video-editor"
				aria-label={m.video_editor_title()}
				class="flex size-8 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-9"
			>
				<ThemeIcon role="chevron-left" class="size-5" />
			</a>
			{#if displayedProject}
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
								{displayedProject.name}
							</Button>
						{/snippet}
					</Popover.Trigger>
					<Popover.Content side="bottom" align="start" class="video-editor-theme w-64">
						<EditorTitleInput
							value={displayedProject.name}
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
					value={activeWorkspace}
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
					onvaluechange={(workspace) => changeEditorWorkspace(workspace as EditorWorkspaceId)}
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
				disabled={speechCleanupItemIds.length === 0}
				onclick={() => openSpeechCleanup('recording')}
			>
				<ThemeIcon role="sparkles" class="size-3.5" />
				<span class="hidden 2xl:inline">{m.recording_cleanup_action()}</span>
			</Button>
			{#if agentConnectionStatus !== 'disconnected'}
				<span class="sr-only" role="status"
					>{agentConnectionStatus === 'working'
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
					onclick={() => (editorSession.saveConflict ? (historyOpen = true) : void retrySave())}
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
					saved={Boolean(displayedProject && !timelineStore.isDirty && !editorSession.projectDirty)}
					savingLabel={m.video_editor_saving()}
					savedLabel={cloudStorage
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
				onclick={undoProject}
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
				onclick={redoProject}
			>
				<ThemeIcon role="redo" />
			</Button>
			{#if displayedProject}
				<div class="hidden 2xl:block"><PreviewDiagnosticsPanel /></div>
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
							disabled={!displayedProject}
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
						value={displayedProject?.name ?? ''}
						ariaLabel={m.video_editor_project_name()}
						class="mb-1 w-full"
						disabled={!displayedProject}
						onchange={(value) => editorSession.renameProject(value)}
						onkeydown={(event) => {
							if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
						}}
					/>
					<DropdownMenu.Item onclick={saveProject}>{m.common_save()}</DropdownMenu.Item>
					<DropdownMenu.Item disabled={!commandHistory.canUndo} onSelect={undoProject}>
						{m.video_editor_undo()}
					</DropdownMenu.Item>
					<DropdownMenu.Item disabled={!commandHistory.canRedo} onSelect={redoProject}>
						{m.video_editor_redo()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Item onclick={() => ui.openFeedback()}>
						{m.feedback_open()}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						disabled={speechCleanupItemIds.length === 0}
						onclick={() => openSpeechCleanup('recording')}
					>
						{m.recording_cleanup_action()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Item onclick={handleAddText}>
						{m.video_editor_add_text()}
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={handleAddAdjustmentLayer}>
						{m.video_editor_add_adjustment_layer()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Label>{m.video_editor_sequences()}</DropdownMenu.Label>
					<DropdownMenu.Item onclick={createEditorSequence}>
						{m.video_editor_new_sequence()}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						disabled={!sequenceStore.activeSequence}
						onclick={duplicateActiveSequence}
					>
						{m.video_editor_sequence_duplicate()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Label>{m.image_editor_view()}</DropdownMenu.Label>
					<DropdownMenu.Item
						data-layout-toggle="expand-column-left"
						onclick={() => toggleExpandSidebar('left')}
					>
						{leftSidebarFullColumn
							? m.video_editor_restore_panel_layout()
							: m.video_editor_expand_assets_column()}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						data-layout-toggle="expand-column-right"
						onclick={() => toggleExpandSidebar('right')}
					>
						{rightSidebarFullColumn
							? m.video_editor_restore_panel_layout()
							: m.video_editor_expand_tools_column()}
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={() => changeEditorWorkspace('edit')}>
						{m.video_editor_workspace_edit()}
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={() => changeEditorWorkspace('color')}>
						{m.video_editor_workspace_color()}
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={() => changeEditorWorkspace('motion')}>
						{m.video_editor_workspace_motion()}
					</DropdownMenu.Item>

					{#if cloudStorage}
						<DropdownMenu.Item onclick={() => (historyOpen = true)}>
							{m.video_editor_history()}
						</DropdownMenu.Item>
					{/if}
					<DropdownMenu.Item disabled={!displayedProject} onclick={handleExport}>
						{m.common_export()}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						disabled={sending || timelineStore.items.length === 0 || !workspaceCtx.currentWorkspace}
						onclick={() => void handleSendToOpenPost()}
					>
						{m.video_editor_send_to_openpost()}
					</DropdownMenu.Item>
					{#if sentExport}
						<DropdownMenu.Separator />
						<DropdownMenu.Item onclick={() => sentExport && void goto(sentExport.composerHref)}>
							{m.video_editor_open_composer()}
						</DropdownMenu.Item>
					{/if}
					<DropdownMenu.Separator />
					<DropdownMenu.Label>{m.image_editor_help()}</DropdownMenu.Label>
					<DropdownMenu.Item onclick={() => (settingsOpen = true)}>
						{m.video_editor_settings_title()}
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Root>
			<ExportDialog
				bind:this={exportDialog}
				project={displayedProject}
				disabled={!displayedProject}
				triggerLabel={m.common_export()}
				responsiveTrigger
				compactQueueTrigger
				triggerVariant="default"
				triggerClass="size-8 px-0 sm:h-8 sm:w-auto sm:min-w-0 sm:px-2.5 [@media(pointer:coarse)]:size-9"
				ondone={(result) =>
					showToast(m.video_editor_export_done({ name: result.fileName }), 'success')}
				onerror={(error) =>
					showToast(toUserMessage(error, m.video_editor_export_failed()), 'error')}
			/>
		{/snippet}
	</EditorHeader>
	<Toaster
		id={EDITOR_TOASTER_ID}
		position="bottom-right"
		offset={{ bottom: effectiveTimelineHeight + TOAST_GAP_PX, right: TOAST_GAP_PX }}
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
				role="tabpanel"
				aria-label={m.video_editor_workspaces()}
				data-workspace={activeWorkspace}
				class="flex min-h-0 flex-1 flex-col"
			>
				<div
					class="flex min-h-0 w-full min-w-0 flex-1 flex-col {activeWorkspace === 'edit'
						? 'lg:grid lg:grid-rows-[minmax(0,1fr)_var(--timeline-height)]'
						: ''}"
					bind:clientHeight={editorWorkAreaHeight}
					style:--asset-browser-width={`${effectiveAssetBrowserWidth}px`}
					style:--inspector-panel-width={`${effectiveInspectorPanelWidth}px`}
					style:--timeline-height={`${effectiveTimelineHeight}px`}
					style:grid-template-columns={editGridColumns}
				>
					<div
						class="flex min-h-0 flex-1 {activeWorkspace === 'motion' || activeWorkspace === 'edit'
							? activeWorkspace === 'edit'
								? 'flex-col lg:contents'
								: 'flex-col lg:flex-row'
							: 'flex-row'}"
					>
						{#if activeWorkspace === 'edit'}
							<aside
								id="video-editor-assets-panel"
								class="relative h-auto min-h-0 w-full min-w-0 flex-1 flex-col border-b border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] lg:col-start-1 lg:row-start-1 {leftFullColumn
									? 'lg:row-span-2'
									: 'lg:row-span-1'} lg:flex lg:h-auto lg:min-h-0 {leftSidebarRail
									? 'lg:w-11 lg:overflow-hidden'
									: 'lg:w-auto'} lg:border-e lg:border-b-0 {mobileEditPane === 'assets'
									? 'flex'
									: 'hidden'}"
								class:editor-panel-sheet={mobileEditPane === 'assets'}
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
											<div
												class="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto py-2"
											>
												{#each railPanelOptions as option (option.value)}
													<Tooltip.Root>
														<Tooltip.Trigger>
															{#snippet child({ props })}
																<Button
																	{...props}
																	variant={leftGroupForPanel(leftPanel) === option.value
																		? 'secondary'
																		: 'ghost'}
																	size="icon-sm"
																	class="shrink-0 text-[var(--video-editor-muted)] data-[active=true]:text-[var(--video-editor-focus)]"
																	data-active={leftGroupForPanel(leftPanel) === option.value}
																	data-left-panel-tab={option.value}
																	data-tab-orientation="vertical"
																	role="tab"
																	tabindex={leftGroupForPanel(leftPanel) === option.value ? 0 : -1}
																	aria-controls="video-editor-left-tool-panel"
																	aria-label={option.label}
																	aria-selected={leftGroupForPanel(leftPanel) === option.value}
																	onclick={() => toggleLeftGroup(option.value)}
																	onkeydown={(event) =>
																		moveLeftPanelFocus(event, option.value, 'vertical')}
																>
																	{@render leftPanelIcon(option)}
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
												{#each utilityLeftPanelOptions as option (option.value)}
													<Tooltip.Root>
														<Tooltip.Trigger>
															{#snippet child({ props })}
																<Button
																	{...props}
																	variant={leftPanel === option.value ? 'secondary' : 'ghost'}
																	size="icon-sm"
																	class="relative text-[var(--video-editor-muted)] data-[active=true]:text-[var(--video-editor-focus)]"
																	data-active={leftPanel === option.value}
																	data-left-panel-tab={option.value}
																	data-tab-orientation="vertical"
																	role="tab"
																	tabindex={leftPanel === option.value ? 0 : -1}
																	aria-controls="video-editor-left-tool-panel"
																	aria-label={option.label}
																	aria-selected={leftPanel === option.value}
																	onclick={() => toggleLeftPanel(option.value)}
																	onkeydown={(event) =>
																		moveLeftPanelFocus(event, option.value, 'vertical')}
																>
																	{@render leftPanelIcon(option)}
																	{#if option.value === 'ai' && agentConnectionStatus !== 'disconnected'}
																		<span
																			class="absolute end-1 top-1 size-1.5 rounded-full bg-[var(--video-editor-focus)] {agentConnectionStatus ===
																			'working'
																				? 'motion-safe:animate-pulse'
																				: ''}"
																			aria-hidden="true"
																			data-agent-dot
																		></span>
																	{/if}
																</Button>
															{/snippet}
														</Tooltip.Trigger>
														<Tooltip.Content side="right">{option.label}</Tooltip.Content>
													</Tooltip.Root>
												{/each}
											</div>
										</div>
										{#if leftSidebarRail}
											<div
												class="flex shrink-0 flex-col items-center gap-1 border-t border-[var(--video-editor-border)] py-2"
											>
												<Button
													size="icon-sm"
													variant="ghost"
													class="shrink-0 text-[var(--video-editor-muted)]"
													aria-label={m.video_editor_expand_assets_panel()}
													title={`${m.video_editor_expand_assets_panel()} (${formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_LEFT_SIDEBAR)})`}
													aria-expanded={!leftSidebarCollapsed}
													aria-controls="video-editor-assets-panel"
													data-layout-toggle="expand-left"
													onclick={expandLeftSidebar}
												>
													<ThemeIcon role="chevron-right" />
												</Button>
											</div>
										{/if}
									</nav>
									<div class="flex min-w-0 flex-1 flex-col {leftSidebarRail ? 'lg:hidden' : ''}">
										<div
											class="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--video-editor-border)] px-2"
										>
											<h2
												class="min-w-0 truncate text-sm font-medium text-[var(--video-editor-text)]"
											>
												{leftPanelHeading}
											</h2>
											<div class="hidden shrink-0 items-center gap-1 lg:flex">
												<Button
													size="icon-xs"
													variant="ghost"
													aria-label={m.video_editor_collapse_assets_panel()}
													title={`${m.video_editor_collapse_assets_panel()} (${formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_LEFT_SIDEBAR)})`}
													aria-expanded={!leftSidebarCollapsed}
													aria-controls="video-editor-assets-panel"
													data-layout-toggle="collapse-left"
													onclick={toggleLeftSidebar}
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
											{#each leftPanelOptions as option (option.value)}
												<button
													type="button"
													class:active={leftGroupForPanel(leftPanel) === option.value}
													class="relative flex min-h-8 shrink-0 items-center gap-1.5 rounded px-2 text-xs text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:bg-navigation-active [&.active]:text-navigation-active-foreground [@media(pointer:coarse)]:min-h-11"
													data-left-panel-tab={option.value}
													data-tab-orientation="horizontal"
													role="tab"
													tabindex={leftGroupForPanel(leftPanel) === option.value ? 0 : -1}
													aria-controls="video-editor-left-tool-panel"
													aria-selected={leftGroupForPanel(leftPanel) === option.value}
													onclick={() => activateLeftOption(option.value)}
													onkeydown={(event) =>
														moveLeftPanelFocus(event, option.value, 'horizontal')}
												>
													{@render leftPanelIcon(option, 'size-3.5')}
													{option.label}
													{#if option.value === 'ai' && agentConnectionStatus !== 'disconnected'}
														<span
															class="absolute end-0.5 top-0.5 size-1.5 rounded-full bg-[var(--video-editor-focus)] {agentConnectionStatus ===
															'working'
																? 'motion-safe:animate-pulse'
																: ''}"
															aria-hidden="true"
															data-agent-dot
														></span>
													{/if}
												</button>
											{/each}
										</div>
										{#if leftGroupTabs.length > 1}
											<div
												class="flex shrink-0 items-stretch gap-1 overflow-x-auto border-b border-[var(--video-editor-border)] px-2"
												role="tablist"
												aria-label={leftPanelHeading}
											>
												{#each leftGroupTabs as tab (tab.label)}
													<button
														type="button"
														class="relative flex min-h-8 shrink-0 items-center gap-1.5 px-2 text-xs {leftGroupTabActive(
															tab
														)
															? 'text-[var(--video-editor-text)]'
															: 'text-[var(--video-editor-muted)]'} focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
														role="tab"
														data-left-group-tab={tab.view ?? tab.panel}
														aria-selected={leftGroupTabActive(tab)}
														onclick={() => openLeftGroupTab(tab)}
													>
														{tab.label}
														{#if leftGroupTabActive(tab)}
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
											aria-label={leftPanelHeading}
										>
											{#if stockPanelMounted}
												<div
													class="contents"
													hidden={leftPanel !== 'stock'}
													inert={leftPanel !== 'stock'}
												>
													<StockBrowserPanel
														{projectId}
														oninserted={handleVectorAssetInserted}
														importProjectAsset={cloudStorage
															? importCloudEditorProjectAsset
															: undefined}
													/>
												</div>
											{/if}
											{#if assistantPanelMounted}
												<div
													class="contents"
													hidden={leftPanel !== 'ai'}
													inert={leftPanel !== 'ai'}
												>
													<EditorAssistantPanel
														{projectId}
														sessionId={agentSessionID}
														oninserted={handleGeneratedAudioInserted}
														{textVoiceRequest}
														importProjectAsset={cloudStorage
															? importCloudEditorProjectAsset
															: undefined}
													/>
												</div>
											{/if}
											{#if leftPanel === 'media' && mediaPanelView === 'project'}
												{#if sourceImportBusy}
													<p
														role="status"
														class="mx-2 mt-2 shrink-0 text-xs text-[var(--video-editor-muted)]"
													>
														{m.video_editor_source_import_loading()}
													</p>
												{:else if sourceImportError}
													<InlineNotice
														tone="error"
														size="compact"
														class="mx-2 mt-2 shrink-0"
														message={sourceImportError}
														dismissLabel={m.common_dismiss()}
														onDismiss={() => (sourceImportError = '')}
													>
														{#snippet actions()}
															<Button size="sm" variant="outline" onclick={retrySourceImport}
																>{m.common_retry()}</Button
															>
														{/snippet}
													</InlineNotice>
												{/if}
												<MediaPoolList
													{projectId}
													deleteProjectMedia={cloudStorage ? deleteCloudProjectMedia : undefined}
													onUnsupportedAudio={requestUnsupportedAudioDecision}
													onsequenceopen={handleTabSwitchSelection}
													onsourceopen={openSourceMonitor}
													onextractsubtitles={openEmbeddedSubtitlePicker}
													onimport={handleImport}
													onrecord={() => (recordingOpen = true)}
													importProjectAsset={cloudStorage
														? importCloudEditorProjectAsset
														: undefined}
												/>
											{:else if leftPanel === 'media'}
												<SceneBrowserPanel />
											{:else if leftPanel === 'text'}
												<TextTemplateBrowser
													importAsset={cloudStorage ? importCloudEditorProjectAsset : undefined}
													selectedTextItemId={selectedIsText ? selectedItemId : null}
													onapplied={() => editorSession.scheduleAutosave()}
													oninserted={handleVectorAssetInserted}
												/>
											{:else if leftPanel === 'library'}
												<ReusableLibrary
													ontransition={handleApplyTransition}
													selectedIds={selectedLeftPanelItemIds}
													oninserted={(ids) => {
														selectedItemIds = ids;
														selectedItemId = ids[0] ?? null;
														editorSession.scheduleAutosave();
													}}
													onedit={() => editorSession.scheduleAutosave()}
													importAsset={cloudStorage ? importCloudEditorProjectAsset : undefined}
												/>
											{:else if leftPanel === 'timers'}
												<TimerBrowser
													oninserted={handleVectorAssetInserted}
													importAsset={cloudStorage ? importCloudEditorProjectAsset : undefined}
												/>
											{:else if leftPanel === 'shapes'}
												<ShapePanel oninserted={handleVectorAssetInserted} />
											{:else if leftPanel === 'backgrounds'}
												<BackgroundPanel oninserted={handleVectorAssetInserted} />
											{:else if leftPanel === 'stickers'}
												<StickerBrowserPanel
													{projectId}
													oninserted={handleVectorAssetInserted}
													importProjectAsset={cloudStorage
														? importCloudEditorProjectAsset
														: undefined}
												/>
											{:else if leftPanel === 'effects'}
												<EffectBrowserPanel
													selectedItemIds={selectedLeftPanelItemIds}
													oninserted={handleVectorAssetInserted}
													onedit={() => {
														editorSession.scheduleAutosave();
														editInspectorTab = 'effects';
														expandRightSidebar();
														mobileEditPane = 'tools';
													}}
												/>
											{:else if leftPanel === 'transitions'}
												<TransitionBrowserPanel onapply={handleApplyTransition} />
											{:else if leftPanel === 'lottie'}
												<LottieBrowserPanel
													{projectId}
													oninserted={handleVectorAssetInserted}
													importProjectAsset={cloudStorage
														? importCloudEditorProjectAsset
														: undefined}
												/>
											{:else if leftPanel === 'transcript'}
												{#if selectedItemId && selectedIsMedia}
													<div class="shrink-0 p-1">{@render transcriptionControls()}</div>
												{/if}
												<TranscriptPanel
													ontextinserted={handleTranscriptTextInserted}
													itemIds={selectedLeftPanelItemIds}
													showHeading={false}
													onedit={() => editorSession.scheduleAutosave()}
												/>
											{/if}
										</div>
										<MediaTaskProgress />
									</div>
								</div>
								{#if !leftSidebarRail}
									<PanelResizeHandle
										edge="right"
										value={effectiveAssetBrowserWidth}
										minimum={300}
										maximum={assetBrowserMaximum}
										defaultValue={336}
										label={m.video_editor_assets()}
										onresize={(value) => (assetBrowserWidth = value)}
										oncommit={(value) => persistPanelSize('assetBrowserWidth', value)}
									/>
								{/if}
							</aside>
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
								{#if showSourceMonitor && sourceMediaId}
									<div
										class="relative flex h-[min(44%,22rem)] min-h-0 w-full shrink-0 xl:h-auto xl:w-[var(--source-monitor-width)] xl:max-w-[calc(100%_-_300px)]"
										style:--source-monitor-width={`${effectiveSourceMonitorWidth}px`}
									>
										{@render sourceMonitorPanel(sourceMediaId)}
										<PanelResizeHandle
											edge="right"
											value={effectiveSourceMonitorWidth}
											minimum={300}
											maximum={sourceMonitorMaximum}
											defaultValue={480}
											label={m.video_editor_source_monitor()}
											visibleFrom="xl"
											onresize={(value) => (sourceMonitorWidth = value)}
											oncommit={(value) => persistPanelSize('sourceMonitorWidth', value)}
										/>
									</div>
								{/if}
								<section
									id="video-editor-program-panel"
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
									{#if activeWorkspace === 'motion' && !activeMotionComposition}
										<MotionWorkspaceEmpty
											width={editorSession.project?.metadata.width ?? 1920}
											height={editorSession.project?.metadata.height ?? 1080}
											fps={editorSession.project?.metadata.fps ?? 30}
											defaultName={`${m.video_editor_motion_composition_title()} ${motionCompositionCount + 1}`}
											oncreate={handleCreateEmptyMotionComposition}
										/>
									{:else}
										{#key sequenceStore.activeTimelineKey}
											<PreviewPlayer
												bind:selectedItemId
												bind:selectedItemIds
												showTransformControls={activeWorkspace !== 'color'}
												ondeselect={resetTimelineSelection}
												onedit={() => editorSession.scheduleAutosave()}
											/>
										{/key}
										<TransportBar
											workspaceId={cloudStorage ? workspaceCtx.currentWorkspace?.id : undefined}
											{projectId}
											importProjectAsset={cloudStorage ? importCloudEditorProjectAsset : undefined}
											onvoiceoverinserted={handleVoiceoverInserted}
											theaterActive={layoutTheaterActive}
											ontoggletheater={() => setTheaterMode(!theaterMode)}
										/>
									{/if}
								</section>
								{#if activeWorkspace === 'color' && showColorScopes}
									<aside
										class="relative flex min-h-[180px] min-w-0 flex-col border-t border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] lg:min-h-0 lg:w-[var(--scopes-panel-width)] lg:shrink-0 lg:border-s lg:border-t-0"
										style:--scopes-panel-width={`${effectiveScopesPanelWidth}px`}
										aria-label={m.video_editor_scopes()}
									>
										<PanelResizeHandle
											edge="left"
											value={effectiveScopesPanelWidth}
											minimum={280}
											maximum={scopesPanelMaximum}
											defaultValue={360}
											label={m.video_editor_scopes()}
											onresize={(value) => (scopesPanelWidth = value)}
											oncommit={(value) => persistPanelSize('scopesPanelWidth', value)}
										/>
										<div class="min-h-0 flex-1 overflow-hidden">
											<ColorScopes
												embedded
												itemId={colorGradeScope === 'sequence'
													? SEQUENCE_SCOPE_SAMPLE_ID
													: selectedSupportsEffects
														? selectedItemId
														: null}
											/>
										</div>
									</aside>
								{/if}
							</div>
						</div>

						<!-- Tools -->
						{#if activeWorkspace === 'edit'}
							<aside
								id="video-editor-tools-panel"
								class="relative h-[min(44%,22rem)] min-h-0 w-full min-w-0 flex-none flex-col border-t border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] lg:col-start-3 lg:row-start-1 {rightFullColumn
									? 'lg:row-span-2'
									: 'lg:row-span-1'} lg:flex lg:h-auto {rightSidebarRail
									? 'lg:w-11 lg:overflow-hidden'
									: 'lg:w-auto'} lg:border-s lg:border-t-0 {mobileEditPane === 'tools'
									? 'flex'
									: 'hidden'}"
								class:editor-panel-sheet={mobileEditPane === 'tools'}
								aria-label={m.video_editor_tools()}
							>
								{#if !rightSidebarRail}
									<PanelResizeHandle
										edge="left"
										value={effectiveInspectorPanelWidth}
										minimum={280}
										maximum={inspectorPanelMaximum}
										defaultValue={320}
										label={m.video_editor_tools()}
										onresize={(value) => (inspectorPanelWidth = value)}
										oncommit={(value) => persistPanelSize('inspectorPanelWidth', value)}
									/>
								{/if}
								{#if rightSidebarRail}
									<div
										class="hidden w-full shrink-0 flex-col items-center gap-2 py-2 lg:flex"
										aria-label={m.video_editor_tools()}
									>
										<Button
											size="icon-sm"
											variant="ghost"
											class="shrink-0 text-[var(--video-editor-muted)]"
											aria-label={m.video_editor_expand_tools_panel()}
											title={`${m.video_editor_expand_tools_panel()} (${formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_RIGHT_SIDEBAR)})`}
											aria-expanded={!rightSidebarCollapsed}
											aria-controls="video-editor-tools-panel"
											data-layout-toggle="expand-right"
											onclick={expandRightSidebar}
										>
											<ThemeIcon role="chevron-left" />
										</Button>
									</div>
								{/if}
								<div
									class="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--video-editor-border)] px-2 {rightSidebarRail
										? 'lg:hidden'
										: ''}"
								>
									<h2 class="min-w-0 truncate text-sm font-medium text-[var(--video-editor-text)]">
										{editInspectorHeading}
									</h2>
									<div class="hidden shrink-0 items-center gap-1 lg:flex">
										<Button
											size="icon-xs"
											variant="ghost"
											aria-label={m.video_editor_collapse_tools_panel()}
											title={`${m.video_editor_collapse_tools_panel()} (${formatShortcutBinding(keyboardShortcuts.bindings.TOGGLE_RIGHT_SIDEBAR)})`}
											aria-expanded={!rightSidebarCollapsed}
											aria-controls="video-editor-tools-panel"
											data-layout-toggle="collapse-right"
											onclick={toggleRightSidebar}
										>
											<ThemeIcon role="chevron-right" />
										</Button>
									</div>
									{#if selectedItemId || selectedTransition}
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
												{#if selectedTransition}
													<DropdownMenu.Item onclick={handleRemoveTransition}>
														{m.video_editor_break_transition()}
													</DropdownMenu.Item>
												{:else}
													<DropdownMenu.Item onclick={handleSplit}>
														{m.video_editor_split()}
													</DropdownMenu.Item>
													{#if selectedIsVideo}
														<DropdownMenu.Item
															disabled={scanningScenes || selectedTrackLocked}
															onclick={() => void handleAutoSplitScenes(selectedItemId)}
														>
															{m.video_editor_scene_split()}
														</DropdownMenu.Item>
													{/if}
													<DropdownMenu.Item onclick={handleAddCrossfade}>
														{m.video_editor_crossfade()}
													</DropdownMenu.Item>
													<DropdownMenu.Item
														onclick={selectedIsCompound
															? handleDissolveCompound
															: handleCreateCompound}
													>
														{selectedIsCompound
															? m.video_editor_dissolve_compound()
															: m.video_editor_create_compound()}
													</DropdownMenu.Item>
													<DropdownMenu.Separator />
													<DropdownMenu.Item
														variant="destructive"
														onclick={() => handleDelete(false)}
													>
														{m.video_editor_delete_leave_gap()}
													</DropdownMenu.Item>
													<DropdownMenu.Item
														variant="destructive"
														onclick={() => handleDelete(true)}
													>
														{m.video_editor_ripple_delete()}
													</DropdownMenu.Item>
												{/if}
											</DropdownMenu.Content>
										</DropdownMenu.Root>
									{/if}
								</div>
								<div class="contents {rightSidebarRail ? 'lg:hidden' : ''}">
									{#if editInspectorTabs.length > 0}
										<EditInspectorTabs tabs={editInspectorTabs} bind:value={editInspectorTab} />
									{/if}
								</div>

								{#if scanningScenes}
									<div
										role="status"
										class="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-xs text-muted-foreground {rightSidebarRail
											? 'lg:hidden'
											: ''}"
									>
										<ProtectedIcon
											icon="loading"
											class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
										/>
										<span class="min-w-0 flex-1">{m.video_editor_scene_split()}</span>
										<Button size="xs" variant="ghost" onclick={() => sceneScanController?.abort()}
											>{m.common_cancel()}</Button
										>
									</div>
								{/if}

								<div
									class="min-h-0 flex-1 overflow-y-auto p-2 {rightSidebarRail ? 'lg:hidden' : ''}"
									use:resetInspectorScroll={`${editInspectorTab}:${(selectedItemId ? timelineStore.itemById.get(selectedItemId)?.type : null) ?? 'none'}`}
								>
									{#if selectedTransition}
										<TransitionPropertiesPanel
											transitionId={selectedTransition.id}
											onedit={() => editorSession.scheduleAutosave()}
											onremove={() => (selectedTransitionId = null)}
										/>
									{:else if selectedItemId && editInspectorTab === 'properties'}
										<ClipPropertiesPanel
											itemId={selectedItemId}
											itemIds={selectedItemIds}
											onedit={() => editorSession.scheduleAutosave()}
											oncreatevoice={openTextVoice}
											onbrowsetextstyles={() => {
												leftPanel = 'text';
												expandLeftSidebar();
												mobileEditPane = 'assets';
											}}
										/>
									{:else if selectedItemId && editInspectorTab === 'motion' && selectedSupportsMotion}
										<MotionPresetsPanel
											itemId={selectedItemId}
											itemIds={selectedItemIds}
											frameWidth={sequenceStore.activeWidth}
											frameHeight={sequenceStore.activeHeight}
											fps={timelineStore.fps}
											animationPresets={editorSession.project?.animationPresets ?? []}
											onsavepreset={(preset) => editorSession.saveAnimationPreset(preset)}
											ondeletepreset={(presetId) => editorSession.deleteAnimationPreset(presetId)}
											variant="edit"
											onmotionclip={handleEditMotionClip}
											onedit={() => editorSession.scheduleAutosave()}
										/>
										{#if selectedIsText}
											<TextMotionPanel
												itemId={selectedItemId}
												itemIds={selectedItemIds}
												onedit={() => editorSession.scheduleAutosave()}
											/>
										{/if}
									{:else if selectedItemId && editInspectorTab === 'effects' && selectedSupportsEffects}
										<EffectsPanel
											itemId={selectedItemId}
											itemIds={selectedItemIds}
											onedit={() => editorSession.scheduleAutosave()}
										/>
									{:else if selectedItemId && editInspectorTab === 'transcript' && selectedIsMedia}
										{@render transcriptionControls()}
										<div class="mt-1">
											<AiCaptionControls
												canGenerate={selectedIsMedia}
												busy={selectedAiCaptionJob !== undefined}
												status={selectedAiCaptionJob?.status}
												queuePosition={selectedAiCaptionQueuePosition}
												queueTotal={aiCaptionJobCount}
												progress={selectedAiCaptionJob?.progress ?? null}
												error={aiCaptionError}
												onstart={() => void handleAiCaptions()}
												oncancel={cancelAiCaptions}
											/>
										</div>
										<div class="mt-1">
											<TranscriptPanel
												ontextinserted={handleTranscriptTextInserted}
												itemIds={selectedItemIds.length > 0
													? selectedItemIds
													: selectedItemId
														? [selectedItemId]
														: []}
												onedit={() => editorSession.scheduleAutosave()}
											/>
										</div>
										<Button
											size="sm"
											variant="outline"
											class="mt-2 w-full [@media(pointer:coarse)]:min-h-11"
											disabled={speechCleanupItemIds.length === 0}
											onclick={() => openSpeechCleanup('recording')}
										>
											<ThemeIcon role="sparkles" class="size-3.5" />
											{m.recording_cleanup_action()}
										</Button>
									{:else if sequenceStore.activeSequenceId === null}
										<ProjectCanvasPanel onedit={() => editorSession.scheduleAutosave()} />
									{:else}
										<p class="px-1 py-3 text-sm text-[var(--video-editor-muted)]">
											{m.video_editor_select_clip()}
										</p>
									{/if}
								</div>
							</aside>
						{:else if activeWorkspace === 'motion' && activeMotionComposition}
							<div
								class="relative flex max-h-[32dvh] min-h-0 w-full shrink-0 lg:max-h-none lg:w-[var(--motion-panel-width)] [@media(max-height:600px)]:max-h-[22dvh]"
								style:--motion-panel-width={`${effectiveMotionPanelWidth}px`}
							>
								<PanelResizeHandle
									edge="left"
									value={effectiveMotionPanelWidth}
									minimum={300}
									maximum={motionPanelMaximum}
									defaultValue={340}
									label={m.video_editor_workspace_motion()}
									onresize={(value) => (motionPanelWidth = value)}
									oncommit={(value) => persistPanelSize('motionPanelWidth', value)}
								/>
								<MotionWorkspacePanel
									itemId={activeMotionComposition ? selectedItemId : null}
									itemIds={activeMotionComposition ? selectedItemIds : []}
									frameWidth={sequenceStore.activeWidth}
									frameHeight={sequenceStore.activeHeight}
									fps={timelineStore.fps}
									animationPresets={editorSession.project?.animationPresets ?? []}
									onsavepreset={(preset) => editorSession.saveAnimationPreset(preset)}
									ondeletepreset={(presetId) => editorSession.deleteAnimationPreset(presetId)}
									oncreatecomposition={handleCreateMotionComposition}
									onreturncomposition={handleReturnFromMotionComposition}
									canreturncomposition={motionReturnStack.length > 0}
									onselectitem={handleSelectItem}
									onedit={() => editorSession.scheduleAutosave()}
								/>
							</div>
						{/if}
					</div>

					{#if activeWorkspace === 'color'}
						<div
							class="relative h-[var(--color-dock-height)] min-h-0 shrink-0"
							style:--color-dock-height={`${effectiveColorDockHeight}px`}
						>
							<PanelResizeHandle
								edge="top"
								value={effectiveColorDockHeight}
								minimum={colorDockMinimum}
								maximum={colorDockMaximum}
								defaultValue={colorDockDefault}
								label={m.video_editor_color_dock()}
								onresize={(value) => (colorDockHeight = value)}
								oncommit={(value) => persistPanelSize('colorDockHeight', value)}
							/>
							<ColorGradingDock
								itemId={selectedSupportsEffects ? selectedItemId : null}
								itemIds={selectedItemIds}
								onselectitem={handleSelectItem}
								oncreateadjustment={handleAddAdjustmentLayer}
								oncreatesequencegrade={handleCreateSequenceColorGrade}
								onscopechange={(scope) => (colorGradeScope = scope)}
								colorScope={colorGradeScope}
								scopesVisible={showColorScopes}
								ontogglescopes={() => editorSettings.set('colorScopesVisible', !showColorScopes)}
								sequenceName={sequenceStore.activeSequence?.name ?? m.video_editor_main_sequence()}
								onedit={() => editorSession.scheduleAutosave()}
							/>
						</div>
					{/if}
					{#if activeWorkspace !== 'color' && !(activeWorkspace === 'motion' && !activeMotionComposition)}
						<footer
							class="relative flex shrink-0 flex-col overflow-hidden border-t border-[var(--video-editor-border)] bg-[var(--video-editor-canvas)] {activeWorkspace ===
							'edit'
								? `h-[36dvh] lg:row-start-2 lg:h-auto ${leftFullColumn ? 'lg:col-start-2' : 'lg:col-start-1'} ${rightFullColumn ? 'lg:col-end-3' : 'lg:col-end-4'}`
								: 'h-[28dvh] lg:h-[var(--timeline-height)] [@media(max-height:600px)]:h-[22dvh]'}"
						>
							<PanelResizeHandle
								edge="top"
								value={effectiveTimelineHeight}
								minimum={timelinePanelMinimum}
								maximum={timelinePanelMaximum}
								defaultValue={260}
								label={m.video_editor_timeline()}
								class="!top-0 [@media(pointer:coarse)]:!top-0"
								onresize={resizeTimelinePanel}
								oncommit={persistTimelinePanel}
							/>
							{#if activeWorkspace === 'edit'}
								<SequenceTabs
									onswitch={handleTabSwitchSelection}
									onedit={() => editorSession.scheduleAutosave()}
								/>
							{/if}
							<div class="flex min-h-0 flex-1 flex-col">
								{#if activeWorkspace === 'motion' && !activeMotionComposition}
									<div
										class="h-full bg-[var(--video-editor-canvas)]"
										data-motion-timeline-empty
										aria-hidden="true"
									></div>
								{:else}
									{#key sequenceStore.activeTimelineKey}
										{#if sequenceStore.activeSequence?.editorKind === 'composite-2d'}
											<CompositionTimeline
												{selectedItemId}
												onedit={() => editorSession.scheduleAutosave()}
												onselectitem={handleSelectItem}
												oncompositionchange={switchMotionComposition}
											/>
										{:else}
											<TimelinePanel
												bind:selectedItemId
												bind:selectedItemIds
												bind:selectedTransitionId
												freezeFramePending={freezingItemId !== null}
												sceneScanPending={scanningScenes}
												{transcriptionPendingItemIds}
												{aiCaptionPendingItemIds}
												canvasWidth={renderProject?.metadata.width ?? 1920}
												canvasHeight={renderProject?.metadata.height ?? 1080}
												{projectId}
												importProjectAsset={cloudStorage
													? importCloudEditorProjectAsset
													: undefined}
												onedit={() => editorSession.scheduleAutosave()}
												onfreezeframe={(itemId) => void handleFreezeFrame(itemId)}
												onreverseitems={handleReverseItems}
												onsplitscenes={(itemId) => void handleAutoSplitScenes(itemId)}
												ontranscribecaptions={handleDefaultCaptions}
												onaicaptions={(itemId) => void handleAiCaptions(itemId)}
												onextractsubtitles={openEmbeddedSubtitlesForItem}
												onopenspeechcleanup={openAgentSpeechCleanup}
												oncreatevoice={openTextVoice}
												oncreatecompound={createCompoundForItems}
												ondissolvecompound={dissolveCompoundItem}
												oncopygrade={handleCopyColorGrade}
												onpastegrade={handlePasteColorGrade}
												oncopyselection={() => copyTimelineSelection(false)}
												oncutselection={() => copyTimelineSelection(true)}
												onpasteat={(frame, trackId) => pasteTimelineClipboard(frame, trackId)}
												onsplitselection={handleSplit}
												onaddcrossfade={handleAddCrossfade}
												ondeleteselection={() => handleDelete(false)}
												onrippledeleteselection={() => handleDelete(true)}
												onmixerlayoutchange={handleMixerLayoutChange}
												mixerMaximum={mixerPanelMaximum}
												onopencomposition={handleOpenSequence}
												ontransitionbreak={() =>
													showToast(m.video_editor_transition_removed(), 'info')}
											/>
										{/if}
									{/key}
								{/if}
							</div>
						</footer>
					{/if}
					{#if activeWorkspace === 'edit'}
						<nav
							class="relative z-30 flex shrink-0 items-stretch gap-0.5 border-t border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] px-1 pt-1 lg:hidden"
							aria-label={m.video_editor_mobile_panels()}
						>
							<button
								type="button"
								class:active={mobileEditPane === 'assets' &&
									leftGroupForPanel(leftPanel) === 'media'}
								class="flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded px-1 text-[10px] text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:bg-navigation-active [&.active]:text-navigation-active-foreground"
								aria-controls="video-editor-assets-panel"
								aria-pressed={mobileEditPane === 'assets' &&
									leftGroupForPanel(leftPanel) === 'media'}
								onclick={() => {
									mobileEditPane = 'assets';
									openLeftGroup('media');
								}}
							>
								<ProtectedIcon icon="editor-media" class="size-4" />
								{m.video_editor_tool_media()}
							</button>
							<button
								type="button"
								class:active={mobileEditPane === 'assets' &&
									leftGroupForPanel(leftPanel) === 'text'}
								class="flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded px-1 text-[10px] text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:bg-navigation-active [&.active]:text-navigation-active-foreground"
								aria-controls="video-editor-assets-panel"
								aria-pressed={mobileEditPane === 'assets' &&
									leftGroupForPanel(leftPanel) === 'text'}
								onclick={() => {
									mobileEditPane = 'assets';
									openLeftGroup('text');
								}}
							>
								<ProtectedIcon icon="editor-text" class="size-4" />
								{m.video_editor_tool_text()}
							</button>
							<button
								type="button"
								class:active={mobileEditPane === 'assets' &&
									leftGroupForPanel(leftPanel) === 'effects'}
								class="flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded px-1 text-[10px] text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:bg-navigation-active [&.active]:text-navigation-active-foreground"
								aria-controls="video-editor-assets-panel"
								aria-pressed={mobileEditPane === 'assets' &&
									leftGroupForPanel(leftPanel) === 'effects'}
								onclick={() => {
									mobileEditPane = 'assets';
									openLeftGroup('effects');
								}}
							>
								<ProtectedIcon icon="editor-effects" class="size-4" />
								{m.video_editor_effects()}
							</button>
							<button
								type="button"
								class:active={mobileEditPane === 'tools'}
								class="flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded px-1 text-[10px] text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:bg-navigation-active [&.active]:text-navigation-active-foreground"
								aria-controls="video-editor-tools-panel"
								aria-pressed={mobileEditPane === 'tools'}
								onclick={() => (mobileEditPane = 'tools')}
							>
								<ThemeIcon role="settings" class="size-4" />
								{m.video_editor_inspector()}
							</button>
							<button
								type="button"
								class:active={mobileEditPane === 'program'}
								class="flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded px-1 text-[10px] text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:bg-navigation-active [&.active]:text-navigation-active-foreground"
								aria-pressed={mobileEditPane === 'program'}
								onclick={() => (mobileEditPane = 'program')}
							>
								<ProtectedIcon icon="editor-transitions" class="size-4" />
								{m.video_editor_timeline()}
							</button>
						</nav>
					{/if}
				</div>
			</div>
		{/key}
	{/if}
</div>

<SpeechCleanupDialog
	bind:open={speechCleanupOpen}
	itemIds={speechCleanupItemIds}
	initialMode={speechCleanupMode}
	onapplied={handleSpeechCleanupApplied}
/>

<EditorSettingsDialog bind:open={settingsOpen} />

{#if cloudStorage && workspaceCtx.currentWorkspace}
	<CloudProjectHistory
		bind:open={historyOpen}
		{projectId}
		workspaceId={workspaceCtx.currentWorkspace.id}
		onreload={() => editorSession.load(projectId, workspaceCtx.currentWorkspace?.id ?? '')}
	/>
{/if}

<MediaRecoveryDialog onedit={() => editorSession.scheduleAutosave()} />

<EmbeddedSubtitlePicker
	media={embeddedSubtitleMedia ?? null}
	bind:open={embeddedSubtitlePickerOpen}
	canvasWidth={sequenceStore.activeWidth}
	canvasHeight={sequenceStore.activeHeight}
	oninsert={handleEmbeddedSubtitleInsert}
/>

<RecordingDialog
	open={recordingOpen}
	{projectId}
	importRuntime={cloudStorage && workspaceCtx.currentWorkspace
		? createCloudRecordingImportRuntime(
				new CloudVideoProjectRepository<Project>(workspaceCtx.currentWorkspace.id)
			)
		: undefined}
	onopenchange={(v) => (recordingOpen = v)}
	oninserted={handleRecordingInserted}
/>

<UnsupportedAudioImportDialog
	open={unsupportedAudioRequest !== null}
	fileName={unsupportedAudioRequest?.fileName ?? ''}
	codec={unsupportedAudioRequest?.codec ?? ''}
	ondecision={resolveUnsupportedAudioDecision}
/>

<FeedbackDialog />

<style>
	/* Phone sheets: panels float above the always-visible preview and timeline,
	   stacking above the bottom tab bar, until the layout reaches lg. */
	@media (max-width: 1023px) {
		.editor-panel-sheet {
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
