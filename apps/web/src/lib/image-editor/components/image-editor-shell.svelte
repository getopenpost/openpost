<script lang="ts">
	import { editableTarget, ignoreEditorKey } from '../keyboard.ts';
	import { onFirstOpen } from '../on-first-open.svelte';
	import { isFeedbackShortcut } from '#lib/shortcuts.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { feedbackLabel, openFeedback } from '#lib/feedback-label.ts';
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import { imageEditorErrorMessage } from '#lib/image-editor/animation-error-message.ts';
	import { onMount, tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { replaceEqualDeep } from '@tanstack/svelte-query';
	import { afterNavigate, goto } from '$app/navigation';
	import { registerCommandProvider } from '#lib/components/command-palette/palette-store.svelte.ts';
	import { createImageEditorCommandProvider } from '#lib/components/command-palette/image-editor-commands.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Menubar from '@openpost/ui/components/menubar';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import {
		prepareRasterOperation,
		rasterPlanIsCurrent,
		type ImageEditorRasterOperation
	} from '../raster-operations';
	import EditorMenubar from '#lib/components/editor-menubar.svelte';
	import EditorTitleMenu from '#lib/components/editor-title-menu.svelte';
	import EditorHeader from '#lib/components/editor-header.svelte';
	import EditorTitleInput from '#lib/components/editor-title-input.svelte';
	import EditorWorkspaceTabs from '#lib/components/editor-workspace-tabs.svelte';
	import { KeptChats } from '#lib/editor-agent/chat/kept.ts';
	import ImageAITrigger from './image-ai-trigger.svelte';
	let imageAIStudioOpen = $state(false);
	let assistantOpen = $state(false);
	/** Either one covers the lower half on phones, so the design moves up. */
	const sideSheetOpen = $derived(imageAIStudioOpen || assistantOpen);
	let imageAIStudio = $state<{
		openFor: (operation: 'generate' | 'edit' | 'fill') => void;
		openStudio: () => void;
	}>();
	import { apiErrorStatus, imageEditorImportErrorMessage } from './image-editor-errors';
	import { isAbortError } from '#lib/errors.ts';

	import { auth } from '#lib/stores/auth.ts';
	import { Input } from '@openpost/ui/components/input';
	import ImageEditorCanvas from './image-editor-canvas.svelte';
	import AssetPanel from './asset-panel.svelte';
	import LayerTree from './layer-tree.svelte';
	import PropertiesPanel from './properties-panel.svelte';
	import PageStrip from './page-strip.svelte';
	import ToolFamilyButton from './tool-family-button.svelte';
	import { provideImageEditor, ImageEditorController } from '../editor.svelte';
	import {
		connectEditorAgent,
		type EditorAgentConnection
	} from '#lib/editor-agent/browser-relay.ts';
	import type { ImageActionServices } from '../actions/types';
	import { cutOutImageSubject, ImageEditorCutoutTooLargeError } from '../cutout';
	import { bakeImageEditorLayers } from '../raster-bake';
	import { createImageEditorDesign, saveImageEditorDesign } from '../api';
	import { queryImageEditorDesign, refreshImageEditorDesign } from '#lib/query/image-editor.ts';
	import {
		clearLocalImageEditorRecovery,
		loadLocalImageEditorRecovery,
		storeLocalImageEditorRecovery
	} from '../recovery';
	import {
		saveGuestImageEditorDesign,
		storeGuestImageEditorMedia,
		storeGuestImageEditorProjectMedia
	} from '../local-persistence';
	import {
		isLocalImageEditorMediaID,
		releaseLocalImageEditorMediaForDesign,
		retainLocalImageEditorMediaForDesign
	} from '../local-media-url';
	import {
		createGuestImageEditorDesignFromDocument,
		getGuestImageEditorMediaForMigration,
		replaceGuestImageEditorMediaIDs
	} from '../local-persistence';
	import { trackPublicImageEditorEvent } from '../public-telemetry';
	import {
		cloneImageEditorDocument,
		cloneImageEditorLayer,
		validateImageEditorDocument
	} from '../document';
	import { renderImageEditorPreview } from '../static-renderer';
	import { canAttachImageEditorPreview } from '../preview-generation';
	import { saveImageEditorConflictCopy } from '../conflict-recovery';
	import {
		parseImageEditorClipboardLayers,
		parseImageEditorLayoutPreferences,
		parseImageEditorRecentColors,
		parseImageEditorTabMessage,
		parseImageEditorToolPreferences,
		parseImageEditorViewPreferences
	} from '../shell-storage';
	import { ImageEditorBackgroundRemoval } from '../background-removal';
	import type {
		ImageEditorBrandKit,
		ImageEditorDocumentResponse,
		ImageEditorLayer,
		ImageEditorTool
	} from '../types';
	import type { SelectionPoint } from '../selection';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { uploadMediaFile } from '#lib/media-upload-client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { editorHandoffReturnURL, loadEditorHandoff } from '#lib/editor-handoff.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/contracts';
	import type { ProtectedIconRole } from '@openpost/ui/themes/icons/protected-icon';
	import { provideImageEditorCommands } from '../command-context';
	import { provideColorPickerPalette } from '@openpost/ui/components/color-picker-context.js';
	import IconTooltip from './icon-tooltip.svelte';
	import { showToast } from '#lib/toast.ts';
	import {
		IMAGE_EDITOR_ALIGN_ACTIONS,
		imageEditorAlignActionEnabled,
		runImageEditorAlignAction
	} from '../layer-align';
	import { m } from '#lib/paraglide/messages.js';
	import { startImageEditorMetric } from '../telemetry';
	import {
		imageEditorCommand,
		imageEditorCommandForKeyboardEvent,
		isImageEditorTextCommand,
		imageEditorCommandsForCategory,
		imageEditorCommandsForCompactMenu,
		imageEditorCommandsForMobileGroup,
		imageEditorCommandsForRail,
		imageEditorCommandsForRailSlot,
		imageEditorShortcutLabel,
		IMAGE_EDITOR_COMPACT_MENU_CATEGORIES,
		IMAGE_EDITOR_COMMANDS,
		type ImageEditorCompactMenuCategory,
		type ImageEditorCommandDescriptor,
		type ImageEditorCommandID,
		type ImageEditorCommandMobileGroup
	} from '../commands';
	import {
		createImageEditorProjectArchive,
		parseImageEditorProjectArchive,
		safeImageEditorProjectFilename
	} from '../portable-project';
	import {
		assertImageEditorBatchMemory,
		availableImageEditorImportSlots,
		ImageEditorImportError,
		prepareImageEditorImport
	} from '../image-import';

	let {
		initial,
		returnToken = '',
		backgroundModelBaseURL = '/image-editor-models',
		initialAction = '',
		readOnlyReason = '',
		initialBrandKit = null,
		guestMode = false,
		onSaveToOpenPost
	}: {
		initial: ImageEditorDocumentResponse;
		returnToken?: string;
		backgroundModelBaseURL?: string;
		initialAction?: string;
		readOnlyReason?: string;
		initialBrandKit?: ImageEditorBrandKit | null;
		guestMode?: boolean;
		onSaveToOpenPost?: () => void | Promise<void>;
	} = $props();

	const handoffPurpose = $derived(returnToken && loadEditorHandoff(returnToken, 'image')?.purpose);
	const coverHandoff = $derived(handoffPurpose === 'destination_cover');
	const replaceImage = $derived(handoffPurpose === 'replace_media');
	const attachLabel = $derived(
		coverHandoff
			? m.compose_cover_use_design()
			: replaceImage
				? m.compose_image_replace()
				: m.common_attach()
	);

	const editor = provideImageEditor(
		new ImageEditorController({
			textAppearance: () => (coverHandoff ? 'over-image' : 'standard')
		})
	);

	const backgroundRemoval = new ImageEditorBackgroundRemoval();
	const actionServices: ImageActionServices = {
		saveNow: async () => editor.saveState === 'saved' || (await saveNow(undefined, 'close')),
		openDesign: (id) => void goto(resolveAppPath(`/image-editor/${id}`)),
		backgroundRemoval,
		get backgroundModelBaseURL() {
			return backgroundModelBaseURL;
		},
		actorID: () => $auth.user?.id ?? '',
		get guestMode() {
			return guestMode;
		}
	};
	let agentConnectionStatus = $state<'connected' | 'disconnected' | 'working'>('disconnected');
	let agentSessionID = $state<string | null>(null);

	/** Runs an agent's request in this tab, whether it came through the relay or the Assistant. */
	const handleAgentRequest: EditorAgentConnection['handle'] = async (request) => {
		// The commands and their schemas load with the first request; most people never send one.
		const { handleImageAgentRequest } = await import('#lib/editor-agent/image-executor.ts');
		return handleImageAgentRequest(editor, request, actionServices);
	};

	async function loadChatEditor() {
		const { createImageChatEditor } =
			await import('#lib/editor-agent/chat/image-chat-editor.svelte.ts');
		return createImageChatEditor({
			editor,
			handle: handleAgentRequest,
			upload: async (file) => {
				const media = await uploadMediaFile({
					workspaceId: editor.workspaceID,
					file,
					source: 'upload',
					retentionClass: 'library'
				});
				return { id: media.id, name: media.original_filename };
			},
			savePage: async (page) => {
				const { imagePageFile } = await import('#lib/image-editor/ai-images.ts');
				const media = await uploadMediaFile({
					workspaceId: editor.workspaceID,
					file: await imagePageFile(editor.document!, page),
					source: 'image_editor_edit',
					retentionClass: 'temporary'
				});
				return media.id;
			}
		});
	}
	$effect(() => {
		const workspaceID = editor.workspaceID;
		const projectID = editor.id;
		if (guestMode || !editor.canEdit || !workspaceID || !projectID) return;
		// Registering reads the title; tracking it would reconnect on every edit and drop the request that made it.
		return untrack(() =>
			connectEditorAgent({
				workspaceID,
				projectID,
				kind: 'image',
				handle: handleAgentRequest,
				state: async () => ({ projectName: editor.document?.title ?? '' }),
				onStatus: (status) => (agentConnectionStatus = status),
				onSession: (session) => (agentSessionID = session)
			})
		);
	});
	$effect(() => {
		editor.setBrandKit(initialBrandKit);
	});
	const editorTabID = crypto.randomUUID();
	const DESKTOP_TOOL_RAIL_WIDTH = 56;
	const MINIMUM_CANVAS_WIDTH = 320;
	const LEGACY_DEFAULT_LAYERS_HEIGHT = 280;
	const EDIT_LAYERS_USER_SIZED_KEY = 'openpost-image-editor-edit-layers-user-sized-v2';
	const COLOR_LAYERS_HEIGHT_KEY = 'openpost-image-editor-color-layers-height-v1';
	type SaveRequest = {
		coverPreviewMediaID?: string;
		recoveryReason: 'idle' | 'export' | 'close';
	};
	type SaveAttemptResult = 'saved' | 'retry' | 'blocked';
	type EditorMutationView = {
		readonly session: QueryMutationSession;
		readonly workspaceID: string;
		readonly designID: string;
	};
	type PixelSelectionActions = {
		copy(): ImageEditorLayer[];
		begin(mode: 'promote' | 'cut'): boolean;
		delete(): boolean;
		loadLayerAlpha(): boolean;
	};
	type ExternalImportRequest = {
		id: string;
		file: File;
		offset: number;
		target?: ImportTarget;
	};
	/** Where a picture goes when it is not a new layer at a point. */
	type ImportTarget = { replace?: string; background?: boolean; tagID?: string };
	type ExternalImportItem = ExternalImportRequest & {
		status: 'waiting' | 'preparing' | 'uploading' | 'complete' | 'failed' | 'cancelled';
		error?: string;
	};
	const INITIAL_SAVE_RETRY_DELAY = 2_000;
	const MAXIMUM_SAVE_RETRY_DELAY = 30_000;
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let pendingSave: SaveRequest | null = null;
	let saveDrain: Promise<boolean> | null = null;
	let saveRetryDelay = INITIAL_SAVE_RETRY_DELAY;
	let editorViewActive = true;
	let previewTimer: ReturnType<typeof setTimeout> | undefined;
	let previewPending = false;
	let previewBusy = false;
	let previewTask: Promise<void> | null = null;
	let previewGeneration = 0;
	let lastPreviewAt = 0;
	let coverPreviewMediaID = '';
	let exportDialogOpen = $state(false);
	let exportDialog = $state<{ openExport: (mode?: 'attach') => void }>();
	let helpDialogOpen = $state(false);
	type CompactMenuSection = ImageEditorCompactMenuCategory | 'file' | 'view' | 'help';
	const compactMenuSections: readonly CompactMenuSection[] = [
		'file',
		...IMAGE_EDITOR_COMPACT_MENU_CATEGORIES,
		'view',
		'help'
	];
	let compactMenuSection = $state<CompactMenuSection | null>(null);
	let compactMenuBack = $state<HTMLDivElement | null>(null);
	let compactMenuItems = $state<Record<CompactMenuSection, HTMLDivElement | null>>({
		file: null,
		edit: null,
		layer: null,
		select: null,
		tools: null,
		view: null,
		help: null
	});
	let compactMenuContent = $state<HTMLDivElement | null>(null);

	async function openCompactMenuSection(section: CompactMenuSection): Promise<void> {
		compactMenuSection = section;
		await tick();
		compactMenuContent?.scrollTo(0, 0);
		compactMenuBack?.focus();
	}

	async function backToCompactMenu(): Promise<void> {
		const section = compactMenuSection;
		compactMenuSection = null;
		await tick();
		compactMenuContent?.scrollTo(0, 0);
		if (section) compactMenuItems[section]?.focus();
	}
	let conflictDialogOpen = $state(false);
	let conflictBusy = $state(false);
	let conflictOperationSequence = 0;
	let conflictError = $state('');
	let conflictPreservedCopy = $state.raw<ImageEditorDocumentResponse | null>(null);
	let recoveryError = $state('');
	let recoveredDocument: ImageEditorDocumentResponse['document'] | null = null;
	let concurrentTabWarning = $state('');
	let missingMedia = $state.raw<Array<{ mediaID: string; layerID?: string }>>([]);
	let initialMissingMediaLoaded = false;
	let historyDialogOpen = $state(false);
	let versionsDialogs = $state<{
		openHistory: () => Promise<void>;
		openTemplateDialog: () => Promise<void>;
	}>();
	let checkpointDialogOpen = $state(false);
	let templateDialogOpen = $state(false);
	let resizeDialogOpen = $state(false);
	let magicResizeDialogOpen = $state(false);
	let externalDropBusy = $state(false);
	let externalDropProgress = $state('');
	let externalDropError = $state('');
	let externalDropAbort: AbortController | null = null;
	let externalImportItems = $state.raw<ExternalImportItem[]>([]);
	let externalDropRetry = $state.raw<{
		requests: ExternalImportRequest[];
		point: SelectionPoint | undefined;
		pageID: string;
	} | null>(null);
	let projectBusy = $state(false);
	let projectError = $state('');
	let projectProgress = $state('');
	let projectAbort = $state.raw<AbortController | null>(null);
	type ParsedImageEditorProject = Awaited<ReturnType<typeof parseImageEditorProjectArchive>>;
	type ProjectImportRecovery = {
		file: File;
		parsed?: ParsedImageEditorProject;
		replacements: Map<string, string>;
		guestDesignID?: string;
		cloudDesignID?: string;
	};
	let projectImportRecovery = $state.raw<ProjectImportRecovery | null>(null);

	function captureEditorMutationView(): EditorMutationView {
		return {
			session: captureQueryMutationSession(),
			workspaceID: editor.workspaceID,
			designID: editor.id
		};
	}

	function editorMutationViewIsCurrent(view: EditorMutationView): boolean {
		return (
			editorViewActive &&
			view.workspaceID === editor.workspaceID &&
			view.designID === editor.id &&
			(guestMode || queryMutationSessionIsCurrent(view.session))
		);
	}
	let projectFileInput = $state<HTMLInputElement | null>(null);
	let toolPreferencesReady = $state(false);
	let guideDialogOpen = $state(false);
	let overlayWasOpen = false;
	let overlayReturnFocus: HTMLElement | null = null;

	$effect(() => {
		const overlayOpen = Boolean(
			mobileSheet ||
			pendingVersion ||
			pendingExport ||
			backgroundOptimizeDialogOpen ||
			historyDialogOpen ||
			checkpointDialogOpen ||
			templateDialogOpen ||
			resizeDialogOpen ||
			magicResizeDialogOpen ||
			guideDialogOpen ||
			exportDialogOpen ||
			helpDialogOpen ||
			conflictDialogOpen
		);
		if (overlayOpen && !overlayWasOpen) {
			overlayReturnFocus =
				document.activeElement instanceof HTMLElement ? document.activeElement : null;
		}
		if (!overlayOpen && overlayWasOpen) {
			const target = overlayReturnFocus;
			queueMicrotask(() => {
				if (target?.isConnected) target.focus({ preventScroll: true });
			});
			overlayReturnFocus = null;
		}
		overlayWasOpen = overlayOpen;
	});
	let backgroundBusy = $state(false);
	let backgroundProgress = $state('');
	let backgroundError = $state('');
	let rasterBusy = $state(false);
	let rasterError = $state('');
	let rasterAbort: AbortController | null = null;
	let backgroundOptimizeDialogOpen = $state(false);
	let backgroundKeepOriginal = false;
	let mobileSheet = $state<'assets' | 'layers' | 'properties' | null>(null);
	let pendingVersion = $state<'history' | 'template' | null>(null);
	let pendingExport = $state<'attach' | 'default' | null>(null);
	function editWithAI() {
		mobileSheet = null;
		imageAIStudio?.openFor('edit');
	}

	const chatPart = onFirstOpen(
		() => import('#lib/editor-agent/chat/editor-chat.svelte'),
		() => assistantOpen,
		() => (assistantOpen = false)
	);
	$effect(() => {
		if (guestMode || !editor.canEdit || !editor.id || !editor.workspaceID) return;
		// Studio can hand off a prompt before the assistant has mounted.
		if (new KeptChats(editor.workspaceID).read('image', editor.id).first) assistantOpen = true;
	});
	const sheetsPart = onFirstOpen(
		() => import('./image-editor-sheets.svelte'),
		() => mobileSheet !== null,
		() => {
			if (mobileSheet === 'assets') closeAddPanel();
			mobileSheet = null;
		}
	);
	const optimizePart = onFirstOpen(
		() => import('./image-editor-optimize-dialog.svelte'),
		() => backgroundOptimizeDialogOpen,
		() => (backgroundOptimizeDialogOpen = false)
	);
	const versionsPart = onFirstOpen(
		() => import('./image-editor-versions-dialogs.svelte'),
		() => pendingVersion !== null || checkpointDialogOpen,
		() => {
			pendingVersion = null;
			checkpointDialogOpen = false;
		}
	);
	const resizePart = onFirstOpen(
		() => import('./image-editor-resize-dialog.svelte'),
		() => resizeDialogOpen,
		() => (resizeDialogOpen = false)
	);
	const magicResizePart = onFirstOpen(
		() => import('./image-editor-magic-resize-dialog.svelte'),
		() => !guestMode && magicResizeDialogOpen,
		() => (magicResizeDialogOpen = false)
	);
	const guidePart = onFirstOpen(
		() => import('./image-editor-guide-dialog.svelte'),
		() => guideDialogOpen,
		() => (guideDialogOpen = false)
	);
	const exportPart = onFirstOpen(
		() => import('./image-editor-export-dialog.svelte'),
		() => pendingExport !== null,
		() => (pendingExport = null)
	);
	const helpPart = onFirstOpen(
		() => import('./image-editor-help-dialog.svelte'),
		() => helpDialogOpen,
		() => (helpDialogOpen = false)
	);
	const feedbackPart = onFirstOpen(
		() => import('#lib/components/feedback-dialog.svelte'),
		() => !guestMode && ui.isFeedbackOpen,
		() => ui.closeFeedback()
	);
	const conflictPart = onFirstOpen(
		() => import('./image-editor-conflict-dialog.svelte'),
		() => conflictDialogOpen,
		() => (conflictDialogOpen = false)
	);

	// The first click must run the same initialization as every later open.
	$effect(() => {
		if (!pendingVersion || !versionsDialogs) return;
		const action = pendingVersion;
		const dialogs = versionsDialogs;
		pendingVersion = null;
		untrack(
			() => void (action === 'history' ? dialogs.openHistory() : dialogs.openTemplateDialog())
		);
	});
	$effect(() => {
		if (!pendingExport || !exportDialog) return;
		const mode = pendingExport;
		const dialog = exportDialog;
		pendingExport = null;
		untrack(() => dialog.openExport(mode === 'attach' ? 'attach' : undefined));
	});

	let assetOverlayOpen = $state(false);
	let assetOverlayTrigger = $state<HTMLButtonElement | null>(null);

	function openAddPanel(): void {
		if (desktopViewport.current) assetOverlayOpen = true;
		else mobileSheet = 'assets';
	}

	function closeAddPanel(): void {
		assetOverlayOpen = false;
		if (mobileSheet === 'assets') mobileSheet = null;
		editor.backgroundImagePickerActive = false;
		editor.stopReplacing();
	}

	function closeAssetOverlay(): void {
		closeAddPanel();
		assetOverlayTrigger?.focus();
	}

	/** Double-clicking a picture, its toolbar and the menus all choose a new picture here. */
	function chooseReplacement(): void {
		if (!selectedImage) return;
		editor.startReplacing(selectedImage.id);
		openAddPanel();
	}

	function addChosenFiles(files: File[], tagID?: string): void {
		const target: ImportTarget = {
			tagID,
			replace: editor.replacing?.id,
			background: editor.backgroundImagePickerActive
		};
		closeAddPanel();
		const chosen = target.replace || target.background ? files.slice(0, 1) : files;
		void placeExternalFiles(chosen, undefined, editor.activePageID, target);
	}
	let activeEditorWorkspace = $state<'edit' | 'color'>('edit');
	const desktopViewport = new MediaQuery('(min-width: 1024px)');
	let titleRenaming = $state(false);
	const shortViewport = new MediaQuery('(max-width: 1023px) and (max-height: 520px)');
	const compactPages = $derived(activeEditorWorkspace === 'color' && shortViewport.current);
	const pagesExpanded = $derived(editor.pagesExpanded && !compactPages);
	let focusedCanvas = $state(false);
	$effect(() => {
		if (
			activeEditorWorkspace === 'color' &&
			!focusedCanvas &&
			(!desktopViewport.current || editor.rightPanelVisible)
		)
			return;
		editor.colorComparisonBefore = false;
		editor.colorComparisonPage = false;
		editor.colorComparisonLayerIDs = [];
	});
	let copiedLayers = $state.raw<ImageEditorLayer[]>([]);
	let pixelSelectionActions = $state.raw<PixelSelectionActions | null>(null);
	let statusAnnouncement = $state('');
	let suppressSavedAnnouncementUntil = 0;
	type RailFamilySlot = 'select' | 'draw' | 'view';
	const railTools = $state<Record<RailFamilySlot, ImageEditorTool>>({
		select: 'select',
		draw: 'pencil',
		view: 'hand'
	});
	let shapeSlotKind = $state<'rectangle' | 'rounded_rectangle' | 'ellipse' | 'line'>('rectangle');
	const mobileTools = $state<Record<ImageEditorCommandMobileGroup, ImageEditorTool>>({
		select: 'select',
		draw: 'pencil',
		retouch: 'eraser'
	});
	let inspectorPanelWidth = $state(320);
	let layersPanelHeight = $state(160);
	let layersPanelUserSized = $state(false);
	// Four layer rows under the header, so Color mode still shows a usable stack.
	const COLOR_LAYERS_DEFAULT_HEIGHT = 168;
	let colorLayersPanelHeight = $state(COLOR_LAYERS_DEFAULT_HEIGHT);
	let colorLayersPanelUserSized = $state(false);
	let pagesPanelHeight = $state(132);
	let inspectorElement = $state<HTMLElement>();
	let desktopViewportWidth = $state(1280);
	let inspectorPanelHeight = $state(680);
	let naturalLayersPanelHeight = $derived(
		Math.min(
			layersPanelMaximum(),
			Math.max(120, Math.min(280, 48 + (editor.activePage?.layers.length ?? 0) * 32))
		)
	);
	let effectiveLayersPanelHeight = $derived(
		activeEditorWorkspace === 'color'
			? colorLayersPanelUserSized
				? colorLayersPanelHeight
				: Math.min(layersPanelMaximum(), COLOR_LAYERS_DEFAULT_HEIGHT)
			: layersPanelUserSized
				? layersPanelHeight
				: naturalLayersPanelHeight
	);
	let shortcutModifier = $state('Ctrl');
	let meaningfulEditTracked = false;
	let panelResize:
		| {
				panel: 'inspector' | 'layers' | 'pages';
				pointerId: number;
				startX: number;
				startY: number;
				startSize: number;
		  }
		| undefined;

	$effect(() => {
		if (!toolPreferencesReady) return;
		const preferences = {
			selectionMode: editor.selectionMode,
			magicSelectTolerance: editor.magicSelectTolerance,
			magicSelectContiguous: editor.magicSelectContiguous,
			sampleAllLayers: editor.sampleAllLayers,
			eyedropperTarget: editor.eyedropperTarget,
			pencilSize: editor.pencilSize,
			pencilRoughness: editor.pencilRoughness,
			pencilSmoothing: editor.pencilSmoothing,
			pencilPressure: editor.pencilPressure,
			eraserSize: editor.eraserSize,
			magicEraserTolerance: editor.magicEraserTolerance,
			magicEraserContiguous: editor.magicEraserContiguous,
			bucketTolerance: editor.bucketTolerance,
			bucketContiguous: editor.bucketContiguous,
			paintOpacity: editor.paintOpacity,
			gradientType: editor.gradientType,
			gradientReverse: editor.gradientReverse
		};
		try {
			localStorage.setItem('openpost-image-editor-tools-v1', JSON.stringify(preferences));
		} catch {
			// Tool preferences are optional when browser storage is unavailable.
		}
	});

	function initializeShell() {
		if (!initialMissingMediaLoaded) {
			initialMissingMediaLoaded = true;
			missingMedia = (initial.missing_local_media_ids ?? []).map((mediaID) => ({ mediaID }));
		}
		if (!editor.document) {
			editor.load(initial);
			editor.pagesExpanded = initial.document.pages.length > 1;
			coverPreviewMediaID = initial.cover_preview_media_id ?? '';
		}
	}

	async function saveToOpenPost(): Promise<void> {
		if (guestMode && !(await saveNow(undefined, 'close'))) return;
		await onSaveToOpenPost?.();
	}

	onMount(() => {
		if (guestMode) retainLocalImageEditorMediaForDesign(editor.id);
		const designChannel =
			!guestMode && typeof BroadcastChannel !== 'undefined'
				? new BroadcastChannel(`openpost-image-editor:${editor.id}`)
				: null;
		if (designChannel) {
			designChannel.onmessage = (event: MessageEvent) => {
				const message = parseImageEditorTabMessage(event.data);
				if (message.tabID === editorTabID) return;
				if (message.type === 'editing') {
					concurrentTabWarning = m.image_editor_concurrent_tab_warning();
				}
				if (
					message.type === 'saved' &&
					(message.revision ?? 0) > editor.revision &&
					editor.saveState !== 'saved'
				) {
					conflictError = '';
					editor.saveState = 'conflict';
					editor.saveMessage = m.image_editor_save_conflict();
					conflictDialogOpen = true;
				}
			};
		}
		shortcutModifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
		try {
			const tools = parseImageEditorToolPreferences(
				localStorage.getItem('openpost-image-editor-tools-v1') || '{}'
			);
			if (tools.selectionMode && tools.selectionMode !== 'toggle')
				editor.selectionMode = tools.selectionMode;
			if (tools.magicSelectTolerance !== undefined)
				editor.magicSelectTolerance = Math.max(0, Math.min(255, tools.magicSelectTolerance));
			if (tools.magicSelectContiguous !== undefined)
				editor.magicSelectContiguous = tools.magicSelectContiguous;
			if (tools.sampleAllLayers !== undefined) editor.sampleAllLayers = tools.sampleAllLayers;
			if (tools.eyedropperTarget) editor.eyedropperTarget = tools.eyedropperTarget;
			if (tools.pencilSize !== undefined)
				editor.pencilSize = Math.max(1, Math.min(512, tools.pencilSize));
			if (tools.pencilRoughness !== undefined)
				editor.pencilRoughness = Math.max(0, Math.min(1, tools.pencilRoughness));
			if (tools.pencilSmoothing !== undefined)
				editor.pencilSmoothing = Math.max(0, Math.min(0.95, tools.pencilSmoothing));
			if (tools.pencilPressure !== undefined) editor.pencilPressure = tools.pencilPressure;
			if (tools.eraserSize !== undefined)
				editor.eraserSize = Math.max(1, Math.min(512, tools.eraserSize));
			if (tools.magicEraserTolerance !== undefined)
				editor.magicEraserTolerance = Math.max(0, Math.min(255, tools.magicEraserTolerance));
			if (tools.magicEraserContiguous !== undefined)
				editor.magicEraserContiguous = tools.magicEraserContiguous;
			if (tools.bucketTolerance !== undefined)
				editor.bucketTolerance = Math.max(0, Math.min(255, tools.bucketTolerance));
			if (tools.bucketContiguous !== undefined) editor.bucketContiguous = tools.bucketContiguous;
			if (tools.paintOpacity !== undefined)
				editor.paintOpacity = Math.max(0, Math.min(1, tools.paintOpacity));
			if (tools.gradientType) editor.gradientType = tools.gradientType;
			if (tools.gradientReverse !== undefined) editor.gradientReverse = tools.gradientReverse;
		} catch {
			// Ignore corrupt or unavailable local storage.
		} finally {
			toolPreferencesReady = true;
		}
		try {
			editor.setRecentColors(
				parseImageEditorRecentColors(
					localStorage.getItem('openpost-image-editor-recent-colors-v1') || '[]'
				)
			);
		} catch {
			editor.setRecentColors([]);
		}
		try {
			const stored = parseImageEditorLayoutPreferences(
				localStorage.getItem('openpost-image-editor-layout-v1') || '{}'
			);
			inspectorPanelWidth = clampPanelSize(stored.inspector, 280, 480, inspectorPanelWidth);

			const editLayersWereUserSized =
				localStorage.getItem(EDIT_LAYERS_USER_SIZED_KEY) === '1' ||
				(stored.layers !== undefined && stored.layers !== LEGACY_DEFAULT_LAYERS_HEIGHT);

			if (stored.layers !== undefined && editLayersWereUserSized) {
				layersPanelHeight = clampPanelSize(stored.layers, 120, 520, layersPanelHeight);
				layersPanelUserSized = true;
			}
			const storedColorLayers = Number(localStorage.getItem(COLOR_LAYERS_HEIGHT_KEY));
			if (Number.isFinite(storedColorLayers) && storedColorLayers > 0) {
				colorLayersPanelHeight = clampPanelSize(
					storedColorLayers,
					120,
					520,
					COLOR_LAYERS_DEFAULT_HEIGHT
				);
				colorLayersPanelUserSized = true;
			}
			pagesPanelHeight = clampPanelSize(stored.pages, 120, 320, pagesPanelHeight);
			constrainDesktopPanelWidths();
		} catch {
			// Invalid local layout preferences fall back to the balanced defaults.
		}
		try {
			const view = parseImageEditorViewPreferences(
				localStorage.getItem('openpost-image-editor-view-v1') || '{}'
			);
			if (view.snapping !== undefined) editor.snappingEnabled = view.snapping;
			if (view.rulers !== undefined) editor.showRulers = view.rulers;
			if (view.guides !== undefined) editor.showGuides = view.guides;
			if (view.grid !== undefined) editor.showGrid = view.grid;
			if (view.snapToGrid !== undefined) editor.snapToGrid = view.snapToGrid;
			if (view.gridSize !== undefined) editor.gridSize = view.gridSize;
		} catch {
			// Invalid view preferences fall back to snapping enabled.
		}
		if (window.innerWidth < 1024 && window.innerHeight <= 520) {
			editor.pagesExpanded = false;
		}
		handleWindowResize();
		const unsubscribe = editor.onChange(() => {
			conflictPreservedCopy = null;
			designChannel?.postMessage({
				type: 'editing',
				tabID: editorTabID,
				revision: editor.revision
			});
			clearTimeout(saveTimer);
			previewGeneration += 1;
			previewPending = !guestMode;
			if (guestMode && !meaningfulEditTracked) {
				meaningfulEditTracked = true;
				trackPublicImageEditorEvent('image_editor_meaningful_edit', { source: 'editor' });
			}
			// Floating pixels are an intentionally transient edit. Persist only after
			// commit so recovery/export can never retain the source hole without its pixels.
			if (editor.floatingPixelSelection) return;
			if (editor.document && !guestMode) {
				const recoveryDocument = editor.document;
				void storeLocalImageEditorRecovery({
					design_id: editor.id,
					workspace_id: editor.workspaceID,
					revision: editor.revision,
					document: recoveryDocument
				})
					.then(() => {
						if (!editorViewActive || editor.document !== recoveryDocument) return;
						recoveredDocument = recoveryDocument;
						recoveryError = '';
						if (editor.saveState === 'idle') {
							editor.saveState = 'local';
							editor.saveMessage = m.image_editor_saved_locally();
						}
					})
					.catch((cause) => {
						if (!editorViewActive || editor.document !== recoveryDocument) return;
						recoveryError =
							cause instanceof DOMException && cause.name === 'QuotaExceededError'
								? m.image_editor_recovery_quota_exhausted()
								: m.image_editor_recovery_store_failed();
					});
			}
			saveTimer = setTimeout(() => void saveNow(), 750);
		});
		void (async () => {
			await restoreLocalIfNewer();
			if (!editorViewActive) return;
			const url = new URL(window.location.href);
			const source = url.searchParams.get('source_media');
			if (!source && initialAction !== 'remove-background') return;
			if (source) backPath = '/media';
			// A library image may already have a saved design. Never pick another layer.
			const image = editor.activePage?.layers.find((layer) =>
				source ? layer.image?.media_id === source : Boolean(layer.image)
			);
			url.searchParams.delete('action');
			url.searchParams.delete('source_media');
			window.history.replaceState(window.history.state, '', url);
			if (!image || !editor.canEdit || editor.isLayerLocked(image.id)) {
				if (initialAction === 'crop') showToast(m.image_editor_crop_requires_image(), 'error');
				return;
			}
			editor.selectLayer(image.id);
			if (initialAction === 'crop') {
				editor.mediaCropTarget = image.id;
				setTool('crop');
			} else if (initialAction === 'remove-background') await removeBackground();
		})();
		const beforeUnload = (event: BeforeUnloadEvent) => {
			if (editor.canEdit && editor.saveState !== 'saved') {
				event.preventDefault();
			}
		};
		const flushOnHide = () => {
			if (!editor.canEdit || editor.floatingPixelSelection || !saveTimer || saveDrain) return;
			if (editor.saveState === 'local' || editor.saveState === 'idle')
				void saveNow(undefined, 'close');
		};
		const visibilityChanged = () => {
			if (document.hidden) flushOnHide();
		};
		document.addEventListener('visibilitychange', visibilityChanged);
		window.addEventListener('pagehide', flushOnHide);
		window.addEventListener('beforeunload', beforeUnload);
		return () => {
			editorViewActive = false;
			if (guestMode) releaseLocalImageEditorMediaForDesign(editor.id);
			rasterAbort?.abort();
			unsubscribe();
			clearTimeout(saveTimer);
			clearTimeout(previewTimer);
			backgroundRemoval.dispose();
			designChannel?.close();
			document.removeEventListener('visibilitychange', visibilityChanged);
			window.removeEventListener('pagehide', flushOnHide);
			window.removeEventListener('beforeunload', beforeUnload);
		};
	});

	function openProperties(): void {
		if (activeEditorWorkspace !== 'color') {
			mobileSheet = 'properties';
			return;
		}
		editor.rightPanelVisible = true;
		focusedCanvas = false;
		requestAnimationFrame(() => {
			document
				.querySelector<HTMLElement>(
					'[data-image-color-workspace] [role="tab"][aria-selected="true"]'
				)
				?.focus();
		});
	}

	function saveStateIconLabel(): string {
		if (editor.saveState === 'saving') return m.common_saving();
		if (editor.saveState === 'saved')
			return guestMode ? m.image_editor_public_saved_device() : m.video_editor_saved_cloud();
		if (editor.saveState === 'idle') return m.image_editor_autosave();
		return editor.saveMessage;
	}

	function toggleInspectorPanel(): void {
		editor.rightPanelVisible = !editor.rightPanelVisible;
		if (!editor.rightPanelVisible) return;
		constrainDesktopPanelWidths();
		requestAnimationFrame(() => {
			constrainLayersPanelHeightFromDom();
			storePanelLayout();
		});
	}

	function clampPanelSize(
		value: number | undefined,
		minimum: number,
		maximum: number,
		fallback: number
	): number {
		return Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value!)) : fallback;
	}

	function panelMaximum(): number {
		const available = desktopViewportWidth - DESKTOP_TOOL_RAIL_WIDTH - MINIMUM_CANVAS_WIDTH;
		return Math.max(280, Math.min(480, available));
	}

	function layersPanelMaximum(): number {
		return Math.max(120, inspectorPanelHeight - 166);
	}

	function activeLayersPanelHeight(): number {
		return activeEditorWorkspace === 'color' ? colorLayersPanelHeight : layersPanelHeight;
	}

	function activeLayersPanelIsUserSized(): boolean {
		return activeEditorWorkspace === 'color' ? colorLayersPanelUserSized : layersPanelUserSized;
	}

	function setActiveLayersPanelHeight(height: number, userSized = true): void {
		if (activeEditorWorkspace === 'color') {
			colorLayersPanelHeight = height;
			colorLayersPanelUserSized = userSized;
			return;
		}
		layersPanelHeight = height;
		layersPanelUserSized = userSized;
	}

	function constrainLayersPanelHeightFromDom(): void {
		if (window.innerWidth < 1024 || !editor.rightPanelVisible || !inspectorElement) return;
		const measuredHeight = inspectorElement.clientHeight;
		if (measuredHeight <= 0) return;
		inspectorPanelHeight = measuredHeight;
		if (layersPanelUserSized) {
			layersPanelHeight = clampPanelSize(
				layersPanelHeight,
				120,
				layersPanelMaximum(),
				layersPanelHeight
			);
		}
		if (colorLayersPanelUserSized) {
			colorLayersPanelHeight = clampPanelSize(
				colorLayersPanelHeight,
				120,
				layersPanelMaximum(),
				colorLayersPanelHeight
			);
		}
	}

	function constrainDesktopPanelWidths(): void {
		if (window.innerWidth < 1024) return;
		const maximumCombinedWidth =
			desktopViewportWidth - DESKTOP_TOOL_RAIL_WIDTH - MINIMUM_CANVAS_WIDTH;
		const overflow = inspectorPanelWidth - maximumCombinedWidth;
		if (overflow <= 0) return;
		inspectorPanelWidth -= Math.min(inspectorPanelWidth - 280, overflow);
	}

	function handleWindowResize(): void {
		desktopViewportWidth = window.innerWidth;
		constrainDesktopPanelWidths();
		constrainLayersPanelHeightFromDom();
		requestAnimationFrame(() => {
			constrainLayersPanelHeightFromDom();
		});
	}

	function startPanelResize(event: PointerEvent, panel: 'inspector' | 'layers' | 'pages'): void {
		if (event.button !== 0 || panelResize) return;
		const handle = event.currentTarget;
		if (!(handle instanceof HTMLElement)) return;
		handle.focus();
		event.preventDefault();
		if (panel === 'layers' && !activeLayersPanelIsUserSized()) {
			setActiveLayersPanelHeight(effectiveLayersPanelHeight);
		}
		panelResize = {
			panel,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			startSize:
				panel === 'inspector'
					? inspectorPanelWidth
					: panel === 'pages'
						? pagesPanelHeight
						: activeLayersPanelHeight()
		};
	}

	function resizePanels(event: PointerEvent): void {
		if (!panelResize || event.pointerId !== panelResize.pointerId) return;
		if (event.pointerType === 'mouse' && event.buttons === 0) return stopPanelResize();
		if (panelResize.panel === 'inspector') {
			// The inspector sits at the inline end, so dragging toward the start widens it.
			const towardStart = (event.clientX - panelResize.startX) * (rtlChrome() ? -1 : 1);
			inspectorPanelWidth = clampPanelSize(
				panelResize.startSize - towardStart,
				280,
				panelMaximum(),
				inspectorPanelWidth
			);
		} else if (panelResize.panel === 'pages') {
			pagesPanelHeight = clampPanelSize(
				panelResize.startSize + (panelResize.startY - event.clientY),
				88,
				480,
				pagesPanelHeight
			);
		} else {
			setActiveLayersPanelHeight(
				clampPanelSize(
					panelResize.startSize + event.clientY - panelResize.startY,
					120,
					layersPanelMaximum(),
					activeLayersPanelHeight()
				)
			);
		}
	}

	function stopPanelResize(event?: PointerEvent): void {
		if (!panelResize || (event && event.pointerId !== panelResize.pointerId)) return;
		panelResize = undefined;
		storePanelLayout();
	}

	function storePanelLayout(): void {
		try {
			localStorage.setItem(
				'openpost-image-editor-layout-v1',
				JSON.stringify({
					inspector: Math.round(inspectorPanelWidth),
					layers: layersPanelUserSized ? Math.round(layersPanelHeight) : undefined,
					pages: Math.round(pagesPanelHeight)
				})
			);
			if (layersPanelUserSized) localStorage.setItem(EDIT_LAYERS_USER_SIZED_KEY, '1');
			else localStorage.removeItem(EDIT_LAYERS_USER_SIZED_KEY);
			if (colorLayersPanelUserSized) {
				localStorage.setItem(COLOR_LAYERS_HEIGHT_KEY, String(Math.round(colorLayersPanelHeight)));
			} else {
				localStorage.removeItem(COLOR_LAYERS_HEIGHT_KEY);
			}
		} catch {
			// Layout persistence is optional when browser storage is unavailable.
		}
	}

	function setSnapping(enabled: boolean): void {
		editor.snappingEnabled = enabled;
		statusAnnouncement = enabled ? m.image_editor_snapping_on() : m.image_editor_snapping_off();
		storeViewPreferences();
	}

	function storeViewPreferences(): void {
		try {
			localStorage.setItem(
				'openpost-image-editor-view-v1',
				JSON.stringify({
					snapping: editor.snappingEnabled,
					rulers: editor.showRulers,
					guides: editor.showGuides,
					grid: editor.showGrid,
					snapToGrid: editor.snapToGrid,
					gridSize: editor.gridSize
				})
			);
		} catch {
			// View preferences are optional when browser storage is unavailable.
		}
	}

	function setViewOption(
		option: 'rulers' | 'guides' | 'grid' | 'snapToGrid',
		enabled: boolean
	): void {
		if (option === 'rulers') editor.showRulers = enabled;
		else if (option === 'guides') editor.showGuides = enabled;
		else if (option === 'grid') editor.showGrid = enabled;
		else editor.snapToGrid = enabled;
		storeViewPreferences();
	}

	function rtlChrome(): boolean {
		return document.documentElement.dir === 'rtl';
	}

	function resizePanelWithKeyboard(
		event: KeyboardEvent,
		panel: 'inspector' | 'layers' | 'pages'
	): void {
		const verticalSeparator = panel === 'inspector';

		if (
			(verticalSeparator && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
			(!verticalSeparator && event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
		)
			return;

		const direction =
			event.key === 'ArrowRight' || event.key === 'ArrowDown'
				? 1
				: event.key === 'ArrowLeft' || event.key === 'ArrowUp'
					? -1
					: 0;
		if (!direction) return;
		event.preventDefault();
		const step = event.shiftKey ? 32 : 8;
		if (panel === 'inspector') {
			inspectorPanelWidth = clampPanelSize(
				inspectorPanelWidth - direction * (rtlChrome() ? -1 : 1) * step,
				280,
				panelMaximum(),
				inspectorPanelWidth
			);
		} else if (panel === 'pages') {
			pagesPanelHeight = clampPanelSize(
				pagesPanelHeight - direction * step,
				88,
				480,
				pagesPanelHeight
			);
		} else {
			if (!activeLayersPanelIsUserSized()) {
				setActiveLayersPanelHeight(effectiveLayersPanelHeight);
			}
			setActiveLayersPanelHeight(
				clampPanelSize(
					activeLayersPanelHeight() + direction * step,
					120,
					layersPanelMaximum(),
					activeLayersPanelHeight()
				)
			);
		}
		storePanelLayout();
	}

	async function restoreLocalIfNewer(): Promise<void> {
		if (guestMode) return;
		let local;
		try {
			local = await loadLocalImageEditorRecovery(editor.id);
		} catch {
			recoveryError = m.image_editor_recovery_corrupt();
			return;
		}
		if (!local || local.revision < editor.revision) return;
		if (local.updated_at <= initial.updated_at) return;
		if (validateImageEditorDocument(local.document).length > 0) {
			recoveryError = m.image_editor_recovery_corrupt();
			await clearLocalImageEditorRecovery(editor.id).catch(() => undefined);
			return;
		}
		editor.document = local.document;
		recoveredDocument = local.document;
		editor.saveState = 'local';
		editor.saveMessage = m.image_editor_recovered_local();
		statusAnnouncement = m.image_editor_recovered_announcement();
	}

	function saveNow(
		nextCoverPreviewMediaID: string | undefined = undefined,
		recoveryReason: 'idle' | 'export' | 'close' = 'idle'
	): Promise<boolean> {
		if (editor.floatingPixelSelection) editor.commitFloatingPixelSelection();
		clearTimeout(saveTimer);
		pendingSave = mergeSaveRequest(pendingSave, {
			coverPreviewMediaID: nextCoverPreviewMediaID,
			recoveryReason
		});
		if (!saveDrain) {
			const drain = drainSaves();
			const tracked = drain.finally(() => {
				if (saveDrain === tracked) saveDrain = null;
			});
			saveDrain = tracked;
		}
		return saveDrain;
	}

	function mergeSaveRequest(current: SaveRequest | null, next: SaveRequest): SaveRequest {
		if (!current) return next;
		const reasonPriority = { idle: 0, export: 1, close: 2 } as const;
		return {
			coverPreviewMediaID: next.coverPreviewMediaID ?? current.coverPreviewMediaID,
			recoveryReason:
				reasonPriority[next.recoveryReason] >= reasonPriority[current.recoveryReason]
					? next.recoveryReason
					: current.recoveryReason
		};
	}

	async function drainSaves(): Promise<boolean> {
		while (pendingSave) {
			const request = pendingSave;
			pendingSave = null;
			const result = await performSave(request);
			if (result === 'saved') continue;
			if (result === 'retry') {
				pendingSave = pendingSave ? mergeSaveRequest(request, pendingSave) : request;
				scheduleSaveRetry();
			} else {
				pendingSave = null;
			}
			return false;
		}
		return true;
	}

	function scheduleSaveRetry(): void {
		clearTimeout(saveTimer);
		const delay = saveRetryDelay;
		saveRetryDelay = Math.min(saveRetryDelay * 2, MAXIMUM_SAVE_RETRY_DELAY);
		saveTimer = setTimeout(() => void saveNow(), delay);
	}

	function openConflictRecovery(): void {
		conflictError = '';
		editor.saveState = 'conflict';
		editor.saveMessage = m.image_editor_save_conflict();
		conflictDialogOpen = true;
		statusAnnouncement = m.image_editor_conflict_title();
	}

	async function performSave(request: SaveRequest): Promise<SaveAttemptResult> {
		if (!editor.document || !editor.canEdit) return 'saved';
		const view = captureEditorMutationView();
		const submittedDocument = editor.document;
		const errors = validateImageEditorDocument(submittedDocument);
		if (errors.length > 0) {
			editor.saveState = 'error';
			editor.saveMessage = errors[0];
			statusAnnouncement = errors[0];
			return 'blocked';
		}
		editor.saveState = 'saving';
		editor.saveMessage = m.common_saving();
		const finishMetric = startImageEditorMetric('autosave');
		try {
			const response = guestMode
				? await saveGuestImageEditorDesign(editor.id, submittedDocument)
				: await saveImageEditorDesign(
						editor.workspaceID,
						editor.id,
						editor.revision,
						submittedDocument,
						request.coverPreviewMediaID ?? coverPreviewMediaID,
						request.recoveryReason
					);
			if (!editorMutationViewIsCurrent(view)) {
				finishMetric();
				return 'blocked';
			}
			editor.revision = response.revision;
			if (!guestMode && typeof BroadcastChannel !== 'undefined') {
				const channel = new BroadcastChannel(`openpost-image-editor:${editor.id}`);
				channel.postMessage({ type: 'saved', tabID: editorTabID, revision: response.revision });
				channel.close();
			}
			coverPreviewMediaID = response.cover_preview_media_id ?? '';
			if (editor.document === submittedDocument) {
				// The server omits default fields and reorders JSON keys. Normalize its
				// reply and retain unchanged layers so autosave cannot end canvas typing.
				editor.document = replaceEqualDeep(
					submittedDocument,
					cloneImageEditorDocument(response.document)
				);
				editor.saveState = 'saved';
				editor.saveMessage = guestMode
					? m.image_editor_public_saved_device()
					: m.image_editor_saved();
				if (!guestMode) await clearLocalImageEditorRecovery(editor.id);
				if (Date.now() >= suppressSavedAnnouncementUntil) {
					statusAnnouncement = guestMode
						? m.image_editor_public_saved_device()
						: m.image_editor_saved_announcement();
				}
				if (!guestMode && request.recoveryReason === 'idle' && previewPending) schedulePreview();
			}
			saveRetryDelay = INITIAL_SAVE_RETRY_DELAY;
			finishMetric();
			return 'saved';
		} catch (cause) {
			finishMetric('error');
			if (!editorMutationViewIsCurrent(view)) return 'blocked';
			const status = apiErrorStatus(cause);
			const retryable = !navigator.onLine || !status || status === 429 || status >= 500;
			if (status === 409) {
				openConflictRecovery();
			} else if (!navigator.onLine) {
				editor.saveState = 'offline';
				editor.saveMessage =
					recoveredDocument === submittedDocument
						? m.image_editor_saved_locally()
						: m.common_unsaved_changes();
				statusAnnouncement = editor.saveMessage;
			} else {
				editor.saveState = 'error';
				editor.saveMessage = imageEditorErrorMessage(cause) ?? m.common_save_failed();
				statusAnnouncement = editor.saveMessage;
			}
			return retryable ? 'retry' : 'blocked';
		}
	}

	function schedulePreview(): void {
		if (guestMode || !editor.canEdit || previewBusy || !previewPending) return;
		clearTimeout(previewTimer);
		const wait = Math.max(1000, 30_000 - (Date.now() - lastPreviewAt));
		previewTimer = setTimeout(() => void runPreview(), wait);
	}

	function runPreview(recoveryReason: 'idle' | 'close' = 'idle'): Promise<void> {
		if (previewTask) return previewTask;
		const task = generatePreview(recoveryReason);
		const tracked = task.finally(() => {
			if (previewTask === tracked) previewTask = null;
		});
		previewTask = tracked;
		return tracked;
	}

	async function generatePreview(recoveryReason: 'idle' | 'close' = 'idle'): Promise<void> {
		if (guestMode || !editor.document || !editor.canEdit || previewBusy || !previewPending) return;
		const page = editor.document.pages.find((item) => item.id === editor.activePageID);
		if (!page) return;
		previewBusy = true;
		const finishMetric = startImageEditorMetric('preview_generation');
		let metricOutcome: 'success' | 'error' = 'success';
		const documentSnapshot = structuredClone(editor.document);
		const pageSnapshot = structuredClone(page);
		const requestedGeneration = previewGeneration;
		try {
			const blob = await renderImageEditorPreview(documentSnapshot, pageSnapshot);
			const uploaded = await uploadMediaFile({
				workspaceId: editor.workspaceID,
				file: new File([blob], `${editor.id}-${page.id}-preview.webp`, {
					type: 'image/webp'
				}),
				source: 'image_editor_edit',
				assetKind: 'design_preview',
				designDocumentId: editor.id,
				designPageId: page.id
			});
			if (
				!canAttachImageEditorPreview(
					requestedGeneration,
					previewGeneration,
					Boolean(editor.document?.pages.some((item) => item.id === page.id))
				)
			) {
				return;
			}
			const nextDocument = {
				...editor.document,
				pages: editor.document.pages.map((item) =>
					item.id === page.id ? { ...item, preview_media_id: uploaded.id } : item
				)
			};
			editor.document = nextDocument;
			previewPending = false;
			lastPreviewAt = Date.now();
			const firstPagePreview =
				nextDocument.pages[0]?.id === page.id ? uploaded.id : coverPreviewMediaID;
			await saveNow(firstPagePreview, recoveryReason);
		} catch {
			metricOutcome = 'error';
			// Preview generation is best-effort and must never interrupt editing or autosave.
		} finally {
			finishMetric(metricOutcome);
			previewBusy = false;
			if (previewPending && recoveryReason === 'idle') schedulePreview();
		}
	}

	async function reloadServerVersion(): Promise<void> {
		if (!editor.document || conflictBusy) return;
		const view = captureEditorMutationView();
		const operationSequence = ++conflictOperationSequence;
		conflictBusy = true;
		conflictError = '';
		try {
			conflictPreservedCopy ??= await saveImageEditorConflictCopy(
				editor.workspaceID,
				editor.id,
				editor.document
			);
			const response = await refreshImageEditorDesign(editor.workspaceID, editor.id);
			if (!editorMutationViewIsCurrent(view)) return;
			editor.replaceFromServer(response);
			coverPreviewMediaID = response.cover_preview_media_id ?? '';
			await clearLocalImageEditorRecovery(editor.id);
			conflictDialogOpen = false;
			conflictPreservedCopy = null;
			statusAnnouncement = m.image_editor_conflict_reloaded_with_copy();
		} catch (cause) {
			if (!editorMutationViewIsCurrent(view)) return;
			conflictError = imageEditorErrorMessage(cause) ?? m.image_editor_conflict_preserve_failed();
			statusAnnouncement = conflictError;
		} finally {
			if (operationSequence === conflictOperationSequence) conflictBusy = false;
		}
	}

	async function saveConflictAsCopy(): Promise<void> {
		if (!editor.document || conflictBusy) return;
		const view = captureEditorMutationView();
		const operationSequence = ++conflictOperationSequence;
		conflictBusy = true;
		conflictError = '';
		try {
			const saved =
				conflictPreservedCopy ??
				(await saveImageEditorConflictCopy(editor.workspaceID, editor.id, editor.document));

			if (!editorMutationViewIsCurrent(view)) return;
			editor.load(saved);
			conflictDialogOpen = false;
			conflictPreservedCopy = null;
			await clearLocalImageEditorRecovery(editor.id);
			await goto(resolveAppPath(`/image-editor/${saved.id}`));
		} catch (cause) {
			if (!editorMutationViewIsCurrent(view)) return;
			conflictError = imageEditorErrorMessage(cause) ?? m.image_editor_conflict_preserve_failed();
			statusAnnouncement = conflictError;
		} finally {
			if (operationSequence === conflictOperationSequence) conflictBusy = false;
		}
	}

	async function projectMediaSource(id: string): Promise<{
		name: string;
		mimeType: string;
		blob: Blob;
	}> {
		// Built-in templates can retain server-hosted source media in a guest document, so only
		// device-local media IDs read from local storage, and their failures are real failures.
		if (guestMode && isLocalImageEditorMediaID(id)) {
			const local = await getGuestImageEditorMediaForMigration(id);
			return { name: local.name, mimeType: local.mimeType, blob: local.blob };
		}
		const response = await fetch(getAuthenticatedMediaURL(`/media/${id}`), {
			credentials: 'include'
		});
		if (!response.ok) throw new Error(m.image_editor_project_media_failed());
		const blob = await response.blob();
		const extension =
			blob.type === 'image/png'
				? 'png'
				: blob.type === 'image/webp'
					? 'webp'
					: blob.type === 'image/jpeg'
						? 'jpg'
						: blob.type.includes('font') || blob.type.includes('woff')
							? 'woff2'
							: 'bin';
		return { name: `${id}.${extension}`, mimeType: blob.type, blob };
	}

	async function exportProject(): Promise<void> {
		if (!editor.document || projectBusy) return;
		const view = captureEditorMutationView();
		if (editor.floatingPixelSelection) editor.commitFloatingPixelSelection();
		projectBusy = true;
		projectError = '';
		try {
			const blob = await createImageEditorProjectArchive(editor.document, projectMediaSource);
			if (!editorMutationViewIsCurrent(view)) return;
			downloadBlob(blob, safeImageEditorProjectFilename(editor.document.title));
			statusAnnouncement = m.image_editor_project_exported();
		} catch (cause) {
			projectError = imageEditorErrorMessage(cause) ?? m.video_editor_project_export_failed();
			statusAnnouncement = projectError;
		} finally {
			projectBusy = false;
		}
	}

	async function importProject(event: Event): Promise<void> {
		const input = event.currentTarget;
		if (!(input instanceof HTMLInputElement)) return;
		const file = input.files?.[0];
		input.value = '';
		if (!file || projectBusy) return;
		await importProjectFile({ file, replacements: new Map() });
	}

	async function importProjectFile(recovery: ProjectImportRecovery): Promise<void> {
		if (projectBusy) return;
		const view = captureEditorMutationView();
		projectBusy = true;
		projectError = '';
		const controller = new AbortController();
		projectAbort = controller;
		projectImportRecovery = recovery;
		try {
			projectProgress = m.image_editor_project_reading();
			const parsed = recovery.parsed ?? (await parseImageEditorProjectArchive(recovery.file));
			recovery.parsed = parsed;
			controller.signal.throwIfAborted();
			const total = parsed.media.length;
			if (guestMode) {
				if (!recovery.guestDesignID) {
					const created = await createGuestImageEditorDesignFromDocument(parsed.document);
					recovery.guestDesignID = created.id;
				}
				for (let index = 0; index < parsed.media.length; index++) {
					const entry = parsed.media[index];
					if (recovery.replacements.has(entry.id)) continue;
					controller.signal.throwIfAborted();
					projectProgress = m.image_editor_project_import_progress({
						done: index + 1,
						total
					});
					const uploaded = await storeGuestImageEditorProjectMedia(
						recovery.guestDesignID,
						parsed.document,
						entry
					);
					recovery.replacements.set(entry.id, uploaded.id);
				}
				controller.signal.throwIfAborted();
				const imported = replaceGuestImageEditorMediaIDs(parsed.document, recovery.replacements);
				await saveGuestImageEditorDesign(recovery.guestDesignID, imported);
				projectImportRecovery = null;
				await goto(resolveAppPath(`/image-editor/${recovery.guestDesignID}`));
				return;
			}
			for (let index = 0; index < parsed.media.length; index++) {
				const entry = parsed.media[index];
				if (recovery.replacements.has(entry.id)) continue;
				controller.signal.throwIfAborted();
				projectProgress = m.image_editor_project_import_progress({
					done: index + 1,
					total
				});
				const uploaded = await uploadMediaFile({
					workspaceId: editor.workspaceID,
					file: entry.file,
					source: 'upload',
					retentionClass: 'library',
					signal: controller.signal
				});
				recovery.replacements.set(entry.id, uploaded.id);
			}
			controller.signal.throwIfAborted();
			const imported = replaceGuestImageEditorMediaIDs(parsed.document, recovery.replacements);
			let created = recovery.cloudDesignID
				? await queryImageEditorDesign(editor.workspaceID, recovery.cloudDesignID)
				: await createImageEditorDesign(editor.workspaceID, {
						title: imported.title,
						preset_key: 'custom',
						width_px: imported.width_px,
						height_px: imported.height_px
					});
			if (!editorMutationViewIsCurrent(view)) return;
			recovery.cloudDesignID = created.id;
			await saveImageEditorDesign(editor.workspaceID, created.id, created.revision, imported);
			if (!editorMutationViewIsCurrent(view)) return;
			projectImportRecovery = null;
			await goto(resolveAppPath(`/image-editor/${created.id}`));
		} catch (cause) {
			if (!editorMutationViewIsCurrent(view)) return;
			projectError =
				cause instanceof DOMException && cause.name === 'AbortError'
					? m.image_editor_project_import_cancelled_recoverable({
							count: recovery.replacements.size
						})
					: m.image_editor_project_import_partial_recoverable({
							count: recovery.replacements.size,
							error: imageEditorErrorMessage(cause) ?? m.video_editor_project_import_failed()
						});
			statusAnnouncement = projectError;
		} finally {
			if (projectAbort === controller) {
				projectBusy = false;
				projectProgress = '';
				projectAbort = null;
			}
		}
	}

	function cancelProjectImport(): void {
		projectAbort?.abort();
	}

	function reportMissingMedia(mediaID: string, layerID?: string): void {
		if (missingMedia.some((item) => item.mediaID === mediaID && item.layerID === layerID)) return;
		missingMedia = [...missingMedia, { mediaID, layerID }];
		statusAnnouncement = m.image_editor_missing_media_found({ count: missingMedia.length });
	}

	function locateMissingMedia(): void {
		const missing = missingMedia[0];
		if (!missing || !editor.document) return;
		for (const page of editor.document.pages) {
			const layer = page.layers.find(
				(candidate) =>
					candidate.id === missing.layerID || candidate.image?.media_id === missing.mediaID
			);
			if (layer) {
				editor.activePageID = page.id;
				editor.selectLayer(layer.id);
				editor.leftPanel = 'media';
				return;
			}
			if (page.background?.image?.media_id === missing.mediaID) {
				editor.activePageID = page.id;
				editor.selectLayer('');
				editor.leftPanel = 'media';
				return;
			}
		}
	}

	function removeMissingMedia(): void {
		const ids = new Set(missingMedia.map((item) => item.mediaID));
		editor.mutate(m.image_editor_remove_missing_media(), (document) => {
			for (const page of document.pages) {
				page.layers = page.layers.filter((layer) => !layer.image || !ids.has(layer.image.media_id));
				if (page.background?.image && ids.has(page.background.image.media_id)) {
					page.background = {
						type: 'solid',
						color: page.background_color || '#ffffff',
						opacity: 1
					};
				}
			}
		});
		missingMedia = [];
	}

	// Back returns to Media when the design was opened there, and to Your designs otherwise.
	let backPath = '/image-editor';

	afterNavigate(({ from, shallow, type }) => {
		if (shallow && type === 'goto') return;
		if (from?.route.id === '/media') backPath = `/media${from.url.search}`;
	});

	async function goBack(): Promise<void> {
		if (editor.canEdit) {
			const saved = editor.saveState === 'saved' ? true : await saveNow(undefined, 'close');
			if (!saved) return;
			if (previewTask) await previewTask;
			if (!guestMode && previewPending) await runPreview('close');
		}
		if (returnToken) {
			const returnURL = editorHandoffReturnURL(returnToken, 'image', 'cancelled');
			if (returnURL) {
				await goto(resolveAppPath(returnURL));
				return;
			}
		}
		await goto(resolveAppPath(guestMode ? '/image-editor' : backPath));
	}

	function setTool(tool: ImageEditorTool): void {
		if (editor.floatingPixelSelection) editor.commitFloatingPixelSelection();
		if (
			tool === 'crop' &&
			!editor.selectedLayers.some(
				(layer) => layer.type === 'image' && !editor.isLayerLocked(layer.id)
			)
		)
			return;
		assetOverlayOpen = false;
		editor.activeTool = tool;
		editor.backgroundImagePickerActive = false;
		const command = IMAGE_EDITOR_COMMANDS.find((candidate) => candidate.tool === tool);
		const slot = command?.railSlot;
		if (slot === 'select' || slot === 'draw' || slot === 'view') railTools[slot] = tool;
		if (command?.mobileGroup && tool !== 'zoom') mobileTools[command.mobileGroup] = tool;
	}

	function insertShape(kind: typeof shapeSlotKind): void {
		assetOverlayOpen = false;
		editor.backgroundImagePickerActive = false;
		shapeSlotKind = kind;
		editor.addShape(kind);
		editor.activeTool = 'select';
	}

	function openBackgroundMediaPicker(): void {
		editor.backgroundImagePickerActive = true;
		editor.leftPanel = 'media';
		openAddPanel();
	}

	async function placeExternalFiles(
		files: File[],
		/** Left out, a picture finds its own place, and a photo fills an empty page. */
		point: SelectionPoint | undefined,
		pageID = editor.activePageID,
		target?: ImportTarget
	): Promise<void> {
		if (!editor.canEdit || files.length === 0 || externalDropBusy) return;
		const requests = files.map((file, index) => ({
			id: crypto.randomUUID(),
			file,
			offset: index,
			target
		}));
		await placeExternalFileRequests(requests, point, pageID);
	}

	async function placeExternalFileRequests(
		requests: ExternalImportRequest[],
		point: SelectionPoint | undefined,
		pageID: string
	): Promise<void> {
		if (!editor.canEdit || requests.length === 0 || externalDropBusy) return;
		const view = captureEditorMutationView();
		externalDropBusy = true;
		externalDropError = '';
		externalDropRetry = null;
		externalDropAbort = new AbortController();
		externalImportItems = requests.map((request) => ({ ...request, status: 'waiting' }));
		const signal = externalDropAbort.signal;
		const targetPage = editor.document?.pages.find((page) => page.id === pageID);
		const addsLayer = ({ target }: ExternalImportRequest) =>
			!target?.replace && !target?.background;
		const availableSlots = availableImageEditorImportSlots(targetPage?.layers.length ?? 0);
		const prepared: Array<
			ExternalImportRequest & {
				preparedFile: File;
				width: number;
				height: number;
				animation?: import('../types').ImageEditorAnimation;
			}
		> = [];
		let decodedBytes = 0;
		let inserted = 0;
		try {
			for (const [index, request] of requests.entries()) {
				if (signal.aborted) break;
				externalDropProgress = m.image_editor_importing_files({
					current: index + 1,
					total: requests.length
				});
				updateExternalImportItem(request.id, { status: 'preparing', error: undefined });
				try {
					if (addsLayer(request) && prepared.length >= availableSlots)
						throw new ImageEditorImportError('layer_limit');
					const result = await prepareImageEditorImport(request.file, { guestMode, signal });
					decodedBytes = assertImageEditorBatchMemory(decodedBytes, result.decodedBytes);
					prepared.push({
						...request,
						preparedFile: result.file,
						width: result.width,
						height: result.height,
						animation: result.animation
					});
				} catch (cause) {
					updateExternalImportItem(request.id, {
						status: 'failed',
						error: imageEditorImportErrorMessage(cause)
					});
				}
			}

			for (const [index, request] of prepared.entries()) {
				if (signal.aborted) break;
				externalDropProgress = m.image_editor_uploading_file({
					name: request.file.name,
					current: index + 1,
					total: prepared.length
				});
				updateExternalImportItem(request.id, { status: 'uploading', error: undefined });
				try {
					const currentTarget = editor.document?.pages.find((page) => page.id === pageID);
					if (
						!currentTarget ||
						(addsLayer(request) &&
							availableImageEditorImportSlots(currentTarget.layers.length) === 0)
					) {
						throw new ImageEditorImportError('layer_limit');
					}
					const media = guestMode
						? await storeGuestImageEditorMedia(view.designID, request.preparedFile, { signal })
						: await uploadMediaFile({
								workspaceId: view.workspaceID,
								file: request.preparedFile,
								source: 'upload',
								retentionClass: 'library',
								tagId: request.target?.tagID,
								signal
							});
					signal.throwIfAborted();
					if (!editorMutationViewIsCurrent(view)) break;
					const picture = {
						id: media.id,
						name: media.original_filename,
						width: request.width,
						height: request.height,
						animation: request.animation
					};
					const offset = request.offset * 24;
					const centre = point ?? {
						x: editor.activePageDimensions.width / 2,
						y: editor.activePageDimensions.height / 2
					};
					if (request.target?.background) editor.setPageBackgroundImage(media.id, pageID);
					else if (request.target?.replace) editor.replaceImage(request.target.replace, picture);
					else
						editor.addImage(
							picture,
							point || offset > 0 ? { x: centre.x + offset, y: centre.y + offset } : undefined,
							pageID
						);
					inserted++;
					updateExternalImportItem(request.id, { status: 'complete', error: undefined });
				} catch (cause) {
					if (isAbortError(cause)) break;
					updateExternalImportItem(request.id, {
						status: 'failed',
						error: imageEditorImportErrorMessage(cause)
					});
				}
			}

			if (signal.aborted) {
				externalImportItems = externalImportItems.map((item) =>
					item.status === 'waiting' || item.status === 'preparing' || item.status === 'uploading'
						? { ...item, status: 'cancelled' }
						: item
				);
				statusAnnouncement = m.image_editor_import_cancelled({ count: inserted });
			} else {
				statusAnnouncement = m.image_editor_imported_files({ count: inserted });
			}
		} finally {
			if (inserted > 0) editor.refreshMediaLibrary();
			const failed = externalImportItems.filter((item) => item.status === 'failed');
			if (failed.length > 0) {
				// Retain only the files the user can retry. Successful and cancelled files can be
				// large, so release those references as soon as the batch finishes.
				externalImportItems = failed;
				externalDropRetry = {
					requests: failed.map(({ id, file, offset, target }) => ({ id, file, offset, target })),
					point,
					pageID
				};
				externalDropError = m.image_editor_import_failed_files({
					failed: failed.length,
					total: requests.length
				});
				statusAnnouncement = externalDropError;
			} else {
				externalImportItems = [];
			}
			externalDropBusy = false;
			externalDropProgress = '';
			externalDropAbort = null;
		}
	}

	function updateExternalImportItem(
		id: string,
		updates: Partial<Pick<ExternalImportItem, 'status' | 'error'>>
	): void {
		externalImportItems = externalImportItems.map((item) =>
			item.id === id ? { ...item, ...updates } : item
		);
	}

	function handleShortcut(event: KeyboardEvent): void {
		if (ignoreEditorKey(event) || overlayWasOpen) return;
		if (!guestMode && !feedbackPart.component && isFeedbackShortcut(event)) {
			event.preventDefault();
			openFeedback();
			return;
		}
		if (editableTarget(event.target)) {
			// Bold, italic and underline belong to the text being typed; other fields keep their keys.
			if (!(event.target instanceof HTMLTextAreaElement)) return;
			const textCommand = imageEditorCommandForKeyboardEvent(event);
			if (!textCommand || !isImageEditorTextCommand(textCommand) || !commandEnabled(textCommand))
				return;
			event.preventDefault();
			executeEditorCommand(textCommand);
			return;
		}
		const key = event.key.toLowerCase();
		if (nudgeSelection(event, key)) return;
		handleLayerShortcut(event, key);
	}

	function nudgeSelection(event: KeyboardEvent, key: string): boolean {
		if (!editor.pixelSelection && !editor.selectedLayerIDs.length) return false;
		if (!['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) return false;
		event.preventDefault();
		const distance = event.shiftKey ? 10 : 1;
		const deltaX = key === 'arrowleft' ? -distance : key === 'arrowright' ? distance : 0;
		const deltaY = key === 'arrowup' ? -distance : key === 'arrowdown' ? distance : 0;
		if (!editor.pixelSelection) editor.nudgeSelected(deltaX, deltaY);
		else if (editor.floatingPixelSelection) {
			editor.translateFloatingPixelSelection(deltaX, deltaY);
			editor.finishFloatingPixelSelectionMove();
		} else editor.movePixelSelection(editor.pixelSelection.data, deltaX, deltaY);
		return true;
	}

	function handleLayerShortcut(event: KeyboardEvent, key: string): void {
		if (
			key === 'enter' &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.altKey &&
			editor.selectedLayers.length === 1 &&
			editor.selectedLayers[0].type === 'text' &&
			!(event.target instanceof HTMLButtonElement) &&
			!(event.target instanceof HTMLElement && event.target.closest('[role="treeitem"]'))
		) {
			event.preventDefault();
			editor.requestTextEditing(editor.selectedLayers[0].id);
			return;
		}
		const command = imageEditorCommandForKeyboardEvent(event);
		if (command) {
			event.preventDefault();
			executeEditorCommand(command);
		}
	}

	function executeEditorCommand(command: ImageEditorCommandID): void {
		if (!commandEnabled(command)) {
			statusAnnouncement = commandDisabledReason(command);
			return;
		}
		const descriptor = imageEditorCommand(command);
		if (descriptor.category !== 'tools') commandHandlers[descriptor.id]();
		else if (descriptor.tool === 'shape') insertShape(shapeSlotKind);
		else setTool(descriptor.tool);
	}

	const commandHandlers = {
		save: () => void saveNow(),
		save_to_openpost: () => void saveToOpenPost(),
		version_history: () => (pendingVersion = 'history'),
		create_checkpoint: () => (checkpointDialogOpen = true),
		save_template: () => (pendingVersion = 'template'),
		resize_design: () => (resizeDialogOpen = true),
		resize_into_copies: () => (magicResizeDialogOpen = true),
		export_project: () => void exportProject(),
		import_project: () => projectFileInput?.click(),
		export_design: () => (pendingExport = 'default'),
		undo: undoEditor,
		redo: redoEditor,
		duplicate: () =>
			editor.floatingPixelSelection
				? editor.duplicateFloatingPixelSelection()
				: editor.duplicateSelected(),
		group: () => editor.groupSelected(),
		ungroup: () => editor.ungroupSelected(),
		rasterize: () => void bakeLayers('rasterize'),
		merge_down: () => void bakeLayers('merge_down'),
		merge_selected: () => void bakeLayers('merge_selected'),
		flatten_page: () => void bakeLayers('flatten_page'),
		style_pages: () => editor.stylePagesLike(editor.activePageID),
		remove_background: () => void removeBackground(),
		cut_out_subject: () => void removeBackground(false, true),
		replace_image: chooseReplacement,
		fill_page: () => editor.fillPageWithSelectedImages(),
		bring_to_front: () => editor.reorderSelected('front'),
		bring_forward: () => editor.reorderSelected('forward'),
		send_backward: () => editor.reorderSelected('backward'),
		send_to_back: () => editor.reorderSelected('back'),
		toggle_visibility: () => editor.toggleSelectedLayers('visible'),
		toggle_lock: () => editor.toggleSelectedLayers('locked'),
		select_all: () => editor.selectAll(),
		deselect: () => (editor.pixelSelection ? editor.clearPixelSelection() : editor.selectLayer('')),
		selection_invert: () => editor.refinePixelSelection('invert'),
		selection_expand: () => editor.refinePixelSelection('expand'),
		selection_contract: () => editor.refinePixelSelection('contract'),
		selection_from_layer_alpha: () => pixelSelectionActions?.loadLayerAlpha(),
		copy: () => void copySelection(),
		cut: () => void cutSelection(),
		paste: () => void pasteSelection(),
		delete: () => {
			if (editor.floatingPixelSelection) editor.deleteFloatingPixelSelection();
			else if (editor.pixelSelection) pixelSelectionActions?.delete();
			else editor.deleteSelected();
		},
		text_bold: () => editor.toggleTextStyle('bold'),
		text_italic: () => editor.toggleTextStyle('italic'),
		text_underline: () => editor.toggleTextStyle('underline'),
		zoom_in: () => editor.stepZoom(1),
		zoom_out: () => editor.stepZoom(-1),
		fit_canvas: () => editor.fitZoom(),
		zoom_100: () => (editor.zoom = 1),
		focus_canvas: () => (focusedCanvas = !focusedCanvas),
		toggle_inspector: toggleInspectorPanel,
		toggle_snapping: () => setSnapping(!editor.snappingEnabled),
		toggle_rulers: () => setViewOption('rulers', !editor.showRulers),
		toggle_guides: () => setViewOption('guides', !editor.showGuides),
		toggle_grid: () => setViewOption('grid', !editor.showGrid),
		toggle_snap_grid: () => setViewOption('snapToGrid', !editor.snapToGrid),
		clear_guides: () => editor.clearGuides(),
		add_guide: () => (guideDialogOpen = true),
		open_help: () => (helpDialogOpen = true)
	} satisfies Record<Exclude<ImageEditorCommandID, `tool_${string}`>, () => void>;

	provideColorPickerPalette({
		get brandColors() {
			return editor.brandKit?.colors ?? [];
		},
		get documentColors() {
			return editor.documentColors;
		},
		get recentColors() {
			return editor.recentColors;
		}
	});

	provideImageEditorCommands({
		execute: executeEditorCommand,
		enabled: commandEnabled,
		label: commandMenuLabel,
		shortcut: commandShortcut,
		disabledReason: (id) => (commandEnabled(id) ? '' : commandDisabledReason(id))
	});

	const compactCommands = imageEditorCommandsForCompactMenu();

	function commandEnabled(id: ImageEditorCommandID): boolean {
		if (isRasterCommand(id))
			return Boolean(
				editor.canEdit &&
				!rasterBusy &&
				!editor.floatingPixelSelection &&
				!editor.colorPreviewActive &&
				!editor.effectPreviewActive &&
				editor.document &&
				prepareRasterOperation(
					editor.document,
					editor.activePageID,
					editor.selectedLayerIDs,
					id,
					editor.id
				)
			);
		if (id === 'delete' || id === 'cut') {
			const targets = editor.pixelSelection?.targetLayerIDs ?? editor.selectedLayerIDs;
			if (targets.length && targets.every((layerID) => editor.isLayerLocked(layerID))) return false;
		}
		const availability = imageEditorCommand(id).availability;
		if (availability === 'always') return true;
		if (availability === 'editable') return editor.canEdit;
		if (availability === 'undo') return editor.canUndo;
		if (availability === 'redo') return editor.canRedo;
		if (availability === 'selection') {
			return Boolean(editor.pixelSelection || editor.selectedLayerIDs.length > 0);
		}
		if (availability === 'pixel_selection') {
			return Boolean(editor.pixelSelection && !editor.floatingPixelSelection);
		}
		if (availability === 'layer_selection') {
			return (
				editor.selectedLayers.length === 1 && !editor.isLayerLocked(editor.selectedLayers[0].id)
			);
		}

		if (availability === 'layer_selection_any')
			return editor.canEdit && editor.selectedLayers.length > 0;
		if (availability === 'layer_selection_unlocked')
			return (
				editor.canEdit && editor.selectedLayers.some((layer) => !editor.isLayerLocked(layer.id))
			);
		if (availability === 'multi_selection')
			return (
				editor.selectedLayers.length >= 2 &&
				editor.selectedLayers.every((layer) => !editor.isLayerLocked(layer.id))
			);

		if (availability === 'group_selection') {
			return (
				editor.selectedLayers.some((layer) => layer.type === 'group') &&
				editor.selectedLayers
					.filter((layer) => layer.type === 'group')
					.every((layer) => !editor.isLayerLocked(layer.id))
			);
		}
		if (availability === 'clipboard') return copiedLayers.length > 0 || editor.canEdit;
		if (availability === 'crop_target') {
			return (
				editor.canEdit &&
				editor.selectedLayers.some(
					(layer) => layer.type === 'image' && !editor.isLayerLocked(layer.id)
				)
			);
		}
		if (availability === 'image_selection') return Boolean(selectedImage);
		if (availability === 'text_selection')
			return (
				editor.canEdit &&
				editor.selectedLayers.some((layer) => layer.text && !editor.isLayerLocked(layer.id))
			);
		if (availability === 'several_pages')
			return editor.canEdit && (editor.document?.pages.length ?? 0) > 1;
		if (availability === 'project_idle') return !projectBusy;
		if (availability === 'guides') {
			return Boolean(
				editor.activePage?.guides?.horizontal.length || editor.activePage?.guides?.vertical.length
			);
		}
		return false;
	}

	function commandDisabledReason(id: ImageEditorCommandID): string {
		if (isRasterCommand(id))
			return commandEnabled(id)
				? m.image_editor_raster_help()
				: rasterBusy
					? m.image_editor_raster_busy()
					: m.image_editor_raster_requirements();
		const availability = imageEditorCommand(id).availability;
		if (availability === 'undo') return m.common_nothing_to_undo();
		if (availability === 'redo') return m.common_nothing_to_redo();
		if (availability === 'selection') return m.image_editor_command_requires_selection();
		if (availability === 'pixel_selection')
			return m.image_editor_command_requires_pixel_selection();
		if (availability === 'layer_selection')
			return m.image_editor_command_requires_layer_selection();
		if (availability === 'layer_selection_any') return m.image_editor_command_requires_layer();
		if (availability === 'layer_selection_unlocked')
			return m.image_editor_command_requires_unlocked_layer();
		if (availability === 'multi_selection')
			return m.image_editor_command_requires_multiple_layers();
		if (availability === 'group_selection') return m.image_editor_command_requires_group();
		if (availability === 'clipboard') return m.image_editor_clipboard_empty();
		if (availability === 'crop_target') return m.image_editor_crop_requires_image();
		if (availability === 'image_selection') return m.image_editor_command_requires_image_layer();
		if (availability === 'text_selection') return m.image_editor_command_requires_text_layer();
		if (availability === 'several_pages' && editor.canEdit)
			return m.image_editor_command_requires_pages();
		if (availability === 'project_idle') return m.image_editor_project_busy_explanation();
		if (availability === 'guides') return m.image_editor_no_guides_to_clear();
		if (!editor.canEdit) return readOnlyReason || m.image_editor_read_only();
		return '';
	}

	$effect(() =>
		registerCommandProvider(
			'image-editor',
			createImageEditorCommandProvider({
				visible: commandVisible,
				label: commandLabel,
				enabled: commandEnabled,
				reason: commandDisabledReason,
				run: executeEditorCommand
			}),
			{ order: -10 }
		)
	);

	function undoEditor(): void {
		const label = editor.undoLabel;
		editor.undo();
		if (label) statusAnnouncement = m.image_editor_undid({ name: label });
	}

	function redoEditor(): void {
		const label = editor.redoLabel;
		editor.redo();
		if (label) statusAnnouncement = m.image_editor_redid({ name: label });
	}

	function commandShortcut(id: ImageEditorCommandID): string {
		return imageEditorShortcutLabel(imageEditorCommand(id));
	}

	const commandLabels = {
		save: m.common_save,
		save_to_openpost: m.common_save_to_openpost,
		version_history: m.common_version_history,
		create_checkpoint: m.common_create_checkpoint,
		save_template: m.image_editor_save_template,
		resize_design: m.image_editor_resize_design,
		resize_into_copies: m.image_editor_magic_resize_command,
		export_project: m.image_editor_export_project,
		import_project: m.image_editor_import_project,
		export_design: m.common_export,
		undo: m.common_undo,
		redo: m.common_redo,
		duplicate: m.common_duplicate,
		group: m.image_editor_group,
		ungroup: m.image_editor_ungroup,
		rasterize: m.image_editor_rasterize,
		merge_down: m.image_editor_merge_down,
		merge_selected: m.image_editor_merge_selected,
		flatten_page: m.image_editor_flatten_page,
		style_pages: m.image_editor_style_pages,
		remove_background: m.common_remove_background,
		cut_out_subject: m.image_editor_cut_out_subject,
		replace_image: m.compose_image_replace,
		fill_page: m.image_editor_fill_page,
		bring_to_front: m.image_editor_bring_front,
		bring_forward: m.image_editor_bring_forward,
		send_backward: m.image_editor_send_backward,
		send_to_back: m.image_editor_send_back,
		toggle_visibility: m.common_hide,
		toggle_lock: m.image_editor_lock,
		select_all: m.common_select_all,
		deselect: m.image_editor_deselect_pixels,
		selection_invert: m.image_editor_selection_invert,
		selection_expand: m.image_editor_selection_expand,
		selection_contract: m.image_editor_selection_contract,
		selection_from_layer_alpha: m.image_editor_selection_from_layer_alpha,
		copy: m.common_copy,
		cut: m.common_cut,
		paste: m.common_paste,
		delete: m.common_delete,
		text_bold: m.common_bold,
		text_italic: m.common_italic,
		text_underline: m.video_editor_text_underline,
		zoom_in: m.common_zoom_in,
		zoom_out: m.common_zoom_out,
		fit_canvas: m.image_editor_fit_canvas,
		zoom_100: m.common_zoom_to_100,
		focus_canvas: m.image_editor_focused_canvas,
		toggle_inspector: m.image_editor_toggle_inspector,
		toggle_snapping: m.image_editor_snapping,
		toggle_rulers: m.image_editor_rulers,
		toggle_guides: m.image_editor_guides,
		toggle_grid: m.video_editor_background_preset_pattern_grid,
		toggle_snap_grid: m.image_editor_snap_grid,
		clear_guides: m.image_editor_clear_guides,
		add_guide: m.image_editor_add_guide_ellipsis,
		open_help: m.image_editor_help_open,
		tool_select: m.image_editor_select_objects,
		tool_marquee: m.image_editor_rectangle_select,
		tool_ellipse_marquee: m.image_editor_ellipse_select,
		tool_lasso: m.image_editor_lasso_select,
		tool_polygonal_lasso: m.image_editor_polygonal_lasso_select,
		tool_magic_wand: m.image_editor_magic_select,
		tool_crop: m.image_editor_crop,
		tool_eyedropper: m.image_editor_eyedropper,
		tool_text: m.video_editor_tool_text,
		tool_shape: m.image_editor_shape_kind,
		tool_pencil: m.image_editor_pencil,
		tool_eraser: m.image_editor_erase,
		tool_magic_eraser: m.image_editor_magic_erase,
		tool_bucket: m.image_editor_paint_bucket,
		tool_gradient: m.common_gradient,
		tool_hand: m.image_editor_hand,
		tool_zoom: m.common_zoom
	} satisfies Record<ImageEditorCommandID, () => string>;

	function commandLabel(id: ImageEditorCommandID): string {
		return commandLabels[id]();
	}

	function commandVisible(command: ImageEditorCommandDescriptor): boolean {
		return (
			!command.audience ||
			command.audience === 'all' ||
			(command.audience === 'guest' ? guestMode : !guestMode)
		);
	}

	function commandChecked(id: ImageEditorCommandID): boolean {
		if (id === 'toggle_inspector') return editor.rightPanelVisible;
		if (id === 'toggle_snapping') return editor.snappingEnabled;
		if (id === 'toggle_rulers') return editor.showRulers;
		if (id === 'toggle_guides') return editor.showGuides;
		if (id === 'toggle_grid') return editor.showGrid;
		if (id === 'toggle_snap_grid') return editor.snapToGrid;
		if (id === 'focus_canvas') return focusedCanvas;
		return false;
	}

	function setCommandChecked(id: ImageEditorCommandID, checked: boolean): void {
		if (commandChecked(id) !== checked) executeEditorCommand(id);
	}

	function commandMenuLabel(id: ImageEditorCommandID): string {
		if (id === 'toggle_visibility' && editor.selectedLayers.length > 0) {
			return editor.selectedLayers.every((layer) => layer.visible)
				? m.common_hide()
				: m.image_editor_show();
		}
		if (id === 'toggle_lock' && editor.selectedLayers.length > 0) {
			return editor.selectedLayers.every((layer) => layer.locked)
				? m.image_editor_unlock()
				: m.image_editor_lock();
		}
		if (id === 'undo' && editor.undoLabel) {
			return m.image_editor_undo_named({ name: editor.undoLabel });
		}
		if (id === 'redo' && editor.redoLabel) {
			return m.image_editor_redo_named({ name: editor.redoLabel });
		}
		return commandLabel(id);
	}

	function commandCategoryLabel(category: CompactMenuSection): string {
		if (category === 'file') return m.image_editor_file();
		if (category === 'view') return m.image_editor_view();
		if (category === 'help') return m.common_help();
		if (category === 'edit') return m.image_editor_edit();
		if (category === 'layer') return m.image_editor_layer();
		if (category === 'select') return m.image_editor_select();
		return m.common_tools();
	}

	async function copySelection(): Promise<void> {
		copiedLayers = editor.pixelSelection
			? (pixelSelectionActions?.copy() ?? [])
			: structuredClone(editor.selectedLayers);
		if (copiedLayers.length === 0) return;
		const payload = JSON.stringify({ version: 1, layers: copiedLayers });
		try {
			await navigator.clipboard.write([
				new ClipboardItem({
					'application/x-openpost-image-editor-layers+json': new Blob([payload], {
						type: 'application/x-openpost-image-editor-layers+json'
					}),
					'text/plain': new Blob([payload], { type: 'text/plain' })
				})
			]);
		} catch {
			// The in-session clipboard remains available when custom clipboard MIME is blocked.
		}
	}

	async function cutSelection(): Promise<void> {
		if (!editor.pixelSelection) {
			await copySelection();
			editor.deleteSelected();
			return;
		}
		await copySelection();
		pixelSelectionActions?.begin('cut');
	}

	async function pasteSelection(): Promise<void> {
		let source = copiedLayers;
		let externalImage: Blob | null = null;
		let externalText = '';
		try {
			const items = await navigator.clipboard.read();
			const item = items.find((entry) =>
				entry.types.includes('application/x-openpost-image-editor-layers+json')
			);
			if (item) {
				const blob = await item.getType('application/x-openpost-image-editor-layers+json');
				const document = editor.document;
				const page = editor.activePage;
				if (document && page) {
					source = parseImageEditorClipboardLayers(await blob.text(), document, page);
				}
			} else {
				const imageItem = items.find((entry) =>
					entry.types.some((type) => type.startsWith('image/'))
				);
				const imageType = imageItem?.types.find((type) => type.startsWith('image/'));
				if (imageItem && imageType) externalImage = await imageItem.getType(imageType);
			}
		} catch {
			// Use the sanitized in-session clipboard.
		}
		if (source.length === 0 && externalImage) {
			const extension =
				externalImage.type === 'image/png'
					? 'png'
					: externalImage.type === 'image/webp'
						? 'webp'
						: 'jpg';
			const file = new File([externalImage], `pasted-image.${extension}`, {
				type: externalImage.type
			});
			const document = editor.document;
			if (!document) return;
			await placeExternalFiles(
				[file],
				{ x: editor.activePageDimensions.width / 2, y: editor.activePageDimensions.height / 2 },
				editor.activePageID
			);
			return;
		}
		if (source.length === 0) {
			try {
				externalText = (await navigator.clipboard.readText()).trim();
			} catch {
				externalText = '';
			}
			if (externalText) {
				editor.addText(externalText);
				return;
			}
		}
		if (source.length === 0) return;
		const copies = source.map((layer) =>
			cloneImageEditorLayer(layer, m.image_editor_layer_copy_name({ name: layer.name }))
		);
		editor.mutate('Paste layers', (document) => {
			document.pages
				.find((page) => page.id === editor.activePageID)
				?.layers.push(...structuredClone(copies));
		});
		editor.selectedLayerIDs = copies.map((layer) => layer.id);
	}

	function isRasterCommand(id: ImageEditorCommandID): id is ImageEditorRasterOperation {
		return (
			id === 'rasterize' || id === 'merge_down' || id === 'merge_selected' || id === 'flatten_page'
		);
	}

	async function bakeLayers(kind: ImageEditorRasterOperation): Promise<void> {
		if (!editor.document || !commandEnabled(kind)) return;
		const plan = prepareRasterOperation(
			editor.document,
			editor.activePageID,
			editor.selectedLayerIDs,
			kind,
			editor.id
		);
		if (!plan) return;
		const designID = editor.id;
		const abort = new AbortController();
		rasterAbort = abort;
		rasterBusy = true;
		rasterError = '';
		try {
			const { mediaID, bounds } = await bakeImageEditorLayers(
				plan,
				{
					workspaceID: editor.workspaceID,
					designID,
					guestMode,
					isCurrent: () =>
						editorViewActive && editor.id === designID && rasterPlanIsCurrent(plan, editor.document)
				},
				abort.signal
			);
			if (
				!editorViewActive ||
				editor.id !== designID ||
				!editor.commitRasterOperation(plan, mediaID, commandLabel(kind), bounds)
			)
				throw new Error(m.image_editor_raster_stale());
			editor.refreshMediaLibrary();
			statusAnnouncement = m.image_editor_raster_done();
		} catch (cause) {
			if (!abort.signal.aborted)
				rasterError = imageEditorErrorMessage(cause) ?? m.image_editor_page_render_failed();
		} finally {
			rasterBusy = false;
			rasterAbort = null;
		}
	}

	const selectedImage = $derived(
		editor.selectedLayers.find((layer) => layer.image && !editor.isLayerLocked(layer.id))
	);

	type CutoutTarget = EditorMutationView & Parameters<ImageEditorController['commitCutout']>[0];

	function offerBackgroundOptimization(target: CutoutTarget, keepOriginal: boolean): void {
		if (
			!editorMutationViewIsCurrent(target) ||
			editor.activePageID !== target.pageID ||
			selectedImage?.id !== target.layerID ||
			selectedImage.image?.media_id !== target.sourceMediaID
		)
			return;
		backgroundKeepOriginal = keepOriginal;
		backgroundOptimizeDialogOpen = true;
	}

	function applyBackgroundRemoval(
		target: CutoutTarget,
		mediaID: string,
		keepOriginal: boolean
	): void {
		if (!editorMutationViewIsCurrent(target) || !editor.commitCutout(target, mediaID, keepOriginal))
			throw new Error(m.image_editor_raster_stale());
		editor.refreshMediaLibrary();
		statusAnnouncement = m.image_editor_background_done();
		showToast(m.image_editor_background_done(), 'success', {
			actionLabel: m.common_undo(),
			onAction: undoEditor
		});
	}

	/** With keepOriginal, the cutout becomes a new layer above the untouched photo. */
	async function removeBackground(optimizeLarge = false, keepOriginal = false): Promise<void> {
		const layer = selectedImage;
		if (!layer?.image || backgroundBusy) return;
		if (layer.image.animation) {
			backgroundError = m.image_editor_animation_still_only();
			statusAnnouncement = backgroundError;
			return;
		}
		const target = {
			...captureEditorMutationView(),
			pageID: editor.activePageID,
			layerID: layer.id,
			sourceMediaID: layer.image.media_id
		};
		backgroundBusy = true;
		const finishMetric = startImageEditorMetric('background_removal');
		backgroundError = '';
		backgroundProgress = m.image_editor_background_loading();
		try {
			const mediaID = await cutOutImageSubject({
				mediaID: target.sourceMediaID,
				name: layer.name,
				workspaceID: target.workspaceID,
				designID: target.designID,
				designPageID: target.pageID,
				sourceWidth: layer.image.intrinsic_pending ? 0 : layer.image.source_width,
				sourceHeight: layer.image.intrinsic_pending ? 0 : layer.image.source_height,
				guestMode,
				removal: backgroundRemoval,
				modelBaseURL: backgroundModelBaseURL,
				shrinkLarge: optimizeLarge,
				onStage: (stage) =>
					(backgroundProgress =
						stage === 'optimizing'
							? m.image_editor_background_optimizing()
							: m.image_editor_background_saving()),
				onProgress: (progress) =>
					// Only the model download reports real progress; the inference itself does not.
					(backgroundProgress = progress.stage.startsWith('fetch:')
						? `${m.image_editor_background_preparing()} ${Math.round(progress.progress * 100)}%`
						: m.image_editor_background_removing())
			});
			applyBackgroundRemoval(target, mediaID, keepOriginal);
			finishMetric();
		} catch (cause) {
			if (cause instanceof ImageEditorCutoutTooLargeError) {
				offerBackgroundOptimization(target, keepOriginal);
				return;
			}
			finishMetric('error');
			if (!editorMutationViewIsCurrent(target)) return;
			backgroundError = imageEditorErrorMessage(cause) ?? m.image_editor_background_failed();
			statusAnnouncement = backgroundError;
		} finally {
			backgroundBusy = false;
			backgroundProgress = '';
		}
	}

	type ToolGlyph =
		| { kind: 'theme'; role: ThemeIconRole }
		| { kind: 'protected'; role: ProtectedIconRole };

	const commandIcons = new Map<ImageEditorCommandID, ToolGlyph>([
		['tool_select', { kind: 'protected', role: 'editor-select' }],
		['tool_marquee', { kind: 'protected', role: 'editor-marquee' }],
		['tool_ellipse_marquee', { kind: 'protected', role: 'editor-marquee-ellipse' }],
		['tool_lasso', { kind: 'protected', role: 'editor-lasso' }],
		['tool_polygonal_lasso', { kind: 'protected', role: 'editor-lasso' }],
		['tool_magic_wand', { kind: 'protected', role: 'editor-effects' }],
		['tool_crop', { kind: 'protected', role: 'editor-crop' }],
		['tool_eyedropper', { kind: 'protected', role: 'editor-eyedropper' }],
		['tool_text', { kind: 'protected', role: 'editor-text' }],
		['tool_shape', { kind: 'protected', role: 'editor-shapes' }],
		['tool_pencil', { kind: 'theme', role: 'edit' }],
		['tool_bucket', { kind: 'protected', role: 'editor-fill' }],
		['tool_gradient', { kind: 'protected', role: 'editor-blend' }],
		['tool_eraser', { kind: 'protected', role: 'editor-erase' }],
		['remove_background', { kind: 'protected', role: 'editor-effects' }],
		['cut_out_subject', { kind: 'protected', role: 'editor-effects' }],
		['tool_magic_eraser', { kind: 'protected', role: 'editor-effects' }],
		['tool_hand', { kind: 'protected', role: 'editor-pan' }],
		['tool_zoom', { kind: 'theme', role: 'layout' }]
	]);
	const fallbackToolGlyph: ToolGlyph = { kind: 'protected', role: 'editor-select' };
	const railSlots = imageEditorCommandsForRail().map((command) => ({
		slot: command.railSlot!,
		command
	}));
</script>

<svelte:head>
	<title>{editor.document?.title ?? initial.document.title}</title>
</svelte:head>

{#snippet toolGlyph(glyph: ToolGlyph)}
	{#if glyph.kind === 'theme'}
		<ThemeIcon role={glyph.role} />
	{:else}
		<ProtectedIcon icon={glyph.role} />
	{/if}
{/snippet}

{#snippet toolMenu(commands: ImageEditorCommandDescriptor[], showReason: boolean)}
	{#each commands as command (command.id)}
		{@const CommandIcon = commandIcons.get(command.id) ?? fallbackToolGlyph}
		<DropdownMenu.Item
			onSelect={() => executeEditorCommand(command.id)}
			disabled={!commandEnabled(command.id)}
			reason={showReason ? commandDisabledReason(command.id) || undefined : undefined}
		>
			{@render toolGlyph(CommandIcon)}{commandLabel(command.id)}
			<span class="ms-auto text-xs text-muted-foreground">{commandShortcut(command.id)}</span>
		</DropdownMenu.Item>
	{/each}
{/snippet}

{#snippet mobileToolFamily(group: ImageEditorCommandMobileGroup, label: string, glyph: ToolGlyph)}
	{@const commands = imageEditorCommandsForMobileGroup(group)}
	<ToolFamilyButton
		{label}
		active={editor.activeTool !== 'zoom' &&
			editor.activeTool !== 'shape' &&
			commands.some((command) => command.tool === editor.activeTool)}
		disabled={group === 'retouch' && !editor.canEdit}
		layout="bottom"
		onclick={() => setTool(mobileTools[group])}
	>
		{#snippet icon()}
			{@render toolGlyph(glyph)}
			<span class="max-w-full truncate">{label}</span>
		{/snippet}
		{#snippet menu()}
			{@render toolMenu(commands, true)}
		{/snippet}
	</ToolFamilyButton>
{/snippet}

{#snippet shapeTool(id: ImageEditorCommandID, layout: 'rail' | 'bottom')}
	<ToolFamilyButton
		label={commandLabel(id)}
		active={editor.activeTool === 'shape'}
		disabled={!commandEnabled(id)}
		reason={commandDisabledReason(id)}
		shortcut={layout === 'rail' ? commandShortcut(id) : ''}
		{layout}
		onclick={() => executeEditorCommand(id)}
	>
		{#snippet icon()}
			{#if shapeSlotKind === 'line'}
				<ProtectedIcon icon="editor-path" />
			{:else if shapeSlotKind === 'rounded_rectangle'}
				<ProtectedIcon icon="editor-shape-rounded-rectangle" />
			{:else if shapeSlotKind === 'ellipse'}
				<ProtectedIcon icon="editor-shape-ellipse" />
			{:else}
				<ProtectedIcon icon="editor-shape-rectangle" />
			{/if}
			{#if layout === 'bottom'}
				<span class="max-w-full truncate">{commandLabel(id)}</span>
			{/if}
		{/snippet}
		{#snippet menu()}
			<DropdownMenu.Item onclick={() => insertShape('rectangle')}>
				<ProtectedIcon icon="editor-shape-rectangle" />
				{m.common_rectangle()}
				<span class="ms-auto text-xs text-muted-foreground">U</span>
			</DropdownMenu.Item>
			<DropdownMenu.Item onclick={() => insertShape('rounded_rectangle')}>
				<ProtectedIcon icon="editor-shape-rounded-rectangle" />
				{m.image_editor_rounded_rectangle()}
			</DropdownMenu.Item>
			<DropdownMenu.Item onclick={() => insertShape('ellipse')}>
				<ProtectedIcon icon="editor-shape-ellipse" />
				{m.common_ellipse()}
			</DropdownMenu.Item>
			<DropdownMenu.Item onclick={() => insertShape('line')}>
				<ProtectedIcon icon="editor-path" />
				{m.image_editor_line()}
			</DropdownMenu.Item>
		{/snippet}
	</ToolFamilyButton>
{/snippet}

{#snippet railSlotFamily(slot: RailFamilySlot, layout: 'rail' | 'bottom')}
	{@const commands = imageEditorCommandsForRailSlot(slot)}
	{@const current = commands.find((command) => command.tool === railTools[slot]) ?? commands[0]!}
	{@const CurrentIcon = commandIcons.get(current.id) ?? fallbackToolGlyph}
	<ToolFamilyButton
		label={commandLabel(current.id)}
		active={commands.some((command) => command.tool === editor.activeTool)}
		disabled={!commandEnabled(current.id)}
		reason={commandDisabledReason(current.id)}
		shortcut={layout === 'rail' ? commandShortcut(current.id) : ''}
		{layout}
		onclick={() => executeEditorCommand(current.id)}
	>
		{#snippet icon()}
			{@render toolGlyph(CurrentIcon)}
			{#if layout === 'bottom'}
				<span class="max-w-full truncate">{commandLabel(current.id)}</span>
			{/if}
		{/snippet}
		{#snippet menu()}
			{@render toolMenu(commands, false)}
		{/snippet}
	</ToolFamilyButton>
{/snippet}

<svelte:window
	onkeydown={handleShortcut}
	onresize={handleWindowResize}
	onblur={() => stopPanelResize()}
	onpointermove={resizePanels}
	onpointerup={stopPanelResize}
	onpointercancel={stopPanelResize}
/>
<svelte:document
	onvisibilitychange={() => {
		if (document.hidden) stopPanelResize();
	}}
/>

<div
	class="image-editor-theme fixed inset-0 flex min-h-0 flex-col overflow-hidden bg-background text-foreground {sideSheetOpen
		? 'pb-[50dvh] lg:pb-0'
		: ''}"
	data-density="editor"
	data-testid="image-editor-shell"
	data-agent-status={agentConnectionStatus}
	{@attach initializeShell}
>
	<div class="sr-only" aria-live="polite">{statusAnnouncement}</div>
	<Input
		bind:ref={projectFileInput}
		type="file"
		accept=".openpost-image,application/x-openpost-image-project+zip,application/zip"
		class="sr-only"
		tabindex={-1}
		onchange={importProject}
	/>
	<EditorHeader>
		{#snippet identity()}
			<Button
				variant="ghost"
				size="icon-sm"
				class="shrink-0 [@media(pointer:coarse)]:size-11"
				onclick={goBack}
				aria-label={returnToken ? m.editor_back_to_post() : m.common_back()}
			>
				<ThemeIcon role="chevron-left" class="size-5" />
			</Button>
			<EditorMenubar class="hidden md:flex" ariaLabel={m.image_editor_menus()}>
				<EditorTitleMenu
					name={editor.document?.title || m.image_editor_untitled_design()}
					menuLabel={m.image_editor_design_menu()}
					nameLabel={m.image_editor_design_title()}
					canRename={editor.canEdit}
					bind:renaming={titleRenaming}
					onrename={(value) =>
						editor.mutate(
							'Rename design',
							(document) => (document.title = value),
							'document-title'
						)}
					class="max-w-40 xl:max-w-56"
					contentClass="data-[state=closed]:hidden"
				>
					<Menubar.Item disabled={!editor.canEdit} onSelect={() => (titleRenaming = true)}>
						{m.common_rename()}
					</Menubar.Item>

					<Menubar.Separator />
					{#each imageEditorCommandsForCategory('file').filter(commandVisible) as command (command.id)}
						{#if command.separatorBefore}<Menubar.Separator />{/if}
						<Menubar.Item
							onSelect={() => executeEditorCommand(command.id)}
							disabled={!commandEnabled(command.id)}
							reason={commandDisabledReason(command.id) || undefined}
						>
							{#if command.id === 'save'}<ThemeIcon role="save" />{/if}
							{#if command.id === 'export_design'}<ThemeIcon role="download" />{/if}
							{commandMenuLabel(command.id)}
							{#if commandShortcut(command.id)}
								<Menubar.Shortcut>{commandShortcut(command.id)}</Menubar.Shortcut>
							{/if}
						</Menubar.Item>
					{/each}
				</EditorTitleMenu>
				{#if desktopViewport.current}
					{#each IMAGE_EDITOR_COMPACT_MENU_CATEGORIES as category (category)}
						<Menubar.Menu value={category}>
							<Menubar.Trigger>{commandCategoryLabel(category)}</Menubar.Trigger>
							<Menubar.Content
								class={category === 'edit'
									? 'min-w-44'
									: category === 'tools'
										? 'min-w-52'
										: 'min-w-48'}
							>
								{#each imageEditorCommandsForCategory(category) as command (command.id)}
									{#if command.separatorBefore}<Menubar.Separator />{/if}
									{#if command.id === 'fill_page'}
										<Menubar.Sub>
											<Menubar.SubTrigger
												disabled={!editor.canEdit || !editor.selectedLayers.length}
											>
												{m.image_editor_align()}
											</Menubar.SubTrigger>
											<Menubar.SubContent class="min-w-44">
												{#each IMAGE_EDITOR_ALIGN_ACTIONS as action (action.id)}
													{#if action.separatorBefore}<Menubar.Separator />{/if}
													<Menubar.Item
														disabled={!imageEditorAlignActionEnabled(editor, action)}
														onSelect={() => runImageEditorAlignAction(editor, action)}
													>
														<ProtectedIcon icon={action.icon} />{action.label()}
													</Menubar.Item>
												{/each}
											</Menubar.SubContent>
										</Menubar.Sub>
									{/if}
									<Menubar.Item
										onSelect={() => executeEditorCommand(command.id)}
										disabled={!commandEnabled(command.id)}
										reason={commandDisabledReason(command.id) || undefined}
									>
										{commandMenuLabel(command.id)}
										<Menubar.Shortcut>{commandShortcut(command.id)}</Menubar.Shortcut>
									</Menubar.Item>
								{/each}
							</Menubar.Content>
						</Menubar.Menu>
					{/each}
					<Menubar.Menu value="view">
						<Menubar.Trigger>{m.image_editor_view()}</Menubar.Trigger>
						<Menubar.Content class="min-w-48">
							{#each imageEditorCommandsForCategory('view').filter((command) => (command.menuOrder ?? 0) <= 60) as command (command.id)}
								{#if command.separatorBefore}<Menubar.Separator />{/if}
								<Menubar.CheckboxItem
									checked={commandChecked(command.id)}
									onCheckedChange={(checked) => setCommandChecked(command.id, checked)}
								>
									{commandLabel(command.id)}
									{#if command.id === 'toggle_snapping'}
										<Menubar.Shortcut>{shortcutModifier} drag</Menubar.Shortcut>
									{/if}
								</Menubar.CheckboxItem>
							{/each}
							<Menubar.Sub>
								<Menubar.SubTrigger>{m.image_editor_grid_spacing()}</Menubar.SubTrigger>
								<Menubar.SubContent>
									{#each [10, 25, 50, 100, 200] as size (size)}
										<Menubar.Item
											onclick={() => {
												editor.gridSize = size;
												storeViewPreferences();
											}}
										>
											{size} px{editor.gridSize === size ? ' ✓' : ''}
										</Menubar.Item>
									{/each}
								</Menubar.SubContent>
							</Menubar.Sub>
							{#each imageEditorCommandsForCategory('view').filter((command) => (command.menuOrder ?? 0) > 60) as command (command.id)}
								{#if command.separatorBefore}<Menubar.Separator />{/if}
								{#if command.id === 'focus_canvas'}
									<Menubar.CheckboxItem
										checked={commandChecked(command.id)}
										onCheckedChange={(checked) => setCommandChecked(command.id, checked)}
									>
										{commandLabel(command.id)}
										<Menubar.Shortcut>{commandShortcut(command.id)}</Menubar.Shortcut>
									</Menubar.CheckboxItem>
								{:else}
									<Menubar.Item
										onSelect={() => executeEditorCommand(command.id)}
										disabled={!commandEnabled(command.id)}
										reason={commandDisabledReason(command.id) || undefined}
									>
										{commandLabel(command.id)}
										{#if commandShortcut(command.id)}
											<Menubar.Shortcut>{commandShortcut(command.id)}</Menubar.Shortcut>
										{/if}
									</Menubar.Item>
								{/if}
							{/each}
						</Menubar.Content>
					</Menubar.Menu>
					<Menubar.Menu value="help">
						<Menubar.Trigger>{m.common_help()}</Menubar.Trigger>
						<Menubar.Content class="min-w-48">
							{#each imageEditorCommandsForCategory('help') as command (command.id)}
								<Menubar.Item onSelect={() => executeEditorCommand(command.id)}>
									<ThemeIcon role="help" />
									{commandLabel(command.id)}
								</Menubar.Item>
							{/each}
							{#if !guestMode}
								<Menubar.Item onSelect={() => openFeedback()}>
									<ThemeIcon role="feedback" />
									{feedbackLabel()}
								</Menubar.Item>
							{/if}
						</Menubar.Content>
					</Menubar.Menu>
				{/if}
			</EditorMenubar>
		{/snippet}
		{#snippet workspaces()}
			<EditorWorkspaceTabs
				value={activeEditorWorkspace}
				options={[
					{
						id: 'edit',
						label: m.image_editor_edit(),
						emblem: { kind: 'theme', role: 'edit' }
					},
					{
						id: 'color',
						label: m.image_editor_color(),
						emblem: { kind: 'theme', role: 'appearance' }
					}
				]}
				ariaLabel={m.common_editor_workspaces()}
				idPrefix="image-editor-workspace-tab"
				panelId="image-editor-workspace-panel"
				onvaluechange={(workspace) => {
					activeEditorWorkspace = workspace === 'color' ? 'color' : 'edit';
					if (activeEditorWorkspace === 'color') {
						setTool('select');
						editor.rightPanelVisible = true;
						if (window.innerWidth < 1024) mobileSheet = null;
						requestAnimationFrame(() => {
							constrainLayersPanelHeightFromDom();
							storePanelLayout();
						});
					}
				}}
			/>
		{/snippet}
		{#snippet actions()}
			{#if $auth.user && editor.canEdit}
				<ImageAITrigger
					bind:this={imageAIStudio}
					bind:open={imageAIStudioOpen}
					{guestMode}
					onSaveToOpenPost={saveToOpenPost}
				/>
			{/if}
			{#if !guestMode && editor.canEdit}
				{#if chatPart.component}
					<chatPart.component
						workspaceID={editor.workspaceID}
						projectID={editor.id}
						kind="image"
						sessionID={agentSessionID}
						agentWorking={agentConnectionStatus === 'working'}
						bind:open={assistantOpen}
						loadEditor={loadChatEditor}
					/>
				{:else}
					<Tip
						label={m.video_editor_agent_assistant()}
						hint={agentConnectionStatus === 'working'
							? m.editor_agent_status_working()
							: m.video_editor_assistant_hint()}
					>
						{#snippet trigger(props)}
							<Button
								{...props}
								variant="ghost"
								size="icon-sm"
								class="relative shrink-0 [@media(pointer:coarse)]:size-11"
								aria-label={m.video_editor_agent_assistant()}
								aria-busy={assistantOpen}
								onclick={() => (assistantOpen = true)}
							>
								<ThemeIcon role="assistant" />
								{#if agentConnectionStatus === 'working'}
									<span
										class="absolute end-1.5 bottom-1.5 size-1.5 rounded-full bg-success-foreground motion-safe:animate-pulse"
										aria-hidden="true"
									></span>
								{/if}
							</Button>
						{/snippet}
					</Tip>
				{/if}
			{/if}
			<IconTooltip label={editor.saveMessage || saveStateIconLabel()}>
				{#snippet trigger(props)}
					<Button
						{...props}
						variant="ghost"
						size="icon-sm"
						class="relative shrink-0 rounded-full text-muted-foreground [@media(pointer:coarse)]:size-11"
						aria-label={editor.saveMessage || saveStateIconLabel()}
						data-testid="image-editor-save-indicator"
						data-state={editor.saveState}
						role="status"
					>
						<!-- The same glyphs as the Video Editor's status chip. -->
						{#if editor.saveState === 'saving'}
							<ProtectedIcon
								icon="loading"
								class="size-3.5 animate-spin motion-reduce:animate-none"
							/>
						{:else if editor.saveState === 'saved' || editor.saveState === 'local'}
							<ProtectedIcon icon="success" class="size-3.5" />
						{:else if editor.saveState === 'error' || editor.saveState === 'conflict'}
							<ProtectedIcon icon="error" class="size-3.5 text-destructive" />
						{:else}
							<span class="size-1.5 rounded-full bg-muted-foreground" aria-hidden="true"></span>
						{/if}
					</Button>
				{/snippet}
			</IconTooltip>

			<div class="flex items-center gap-1 sm:gap-2">
				{#if !editor.canUndo}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<span class="inline-flex" tabindex="0">
						<Button
							variant="ghost"
							size="icon-sm"
							class="[@media(pointer:coarse)]:size-11"
							disabled
							aria-label={m.common_undo()}
						>
							<ThemeIcon role="undo" />
						</Button>
					</span>
				{:else}
					<Button
						variant="ghost"
						size="icon-sm"
						class="[@media(pointer:coarse)]:size-11"
						onclick={undoEditor}
						aria-label={editor.undoLabel
							? m.image_editor_undo_named({ name: editor.undoLabel })
							: m.common_undo()}
					>
						<ThemeIcon role="undo" />
					</Button>
				{/if}
				{#if !editor.canRedo}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<span class="hidden sm:inline-flex" tabindex="0">
						<Button
							variant="ghost"
							size="icon-sm"
							class="[@media(pointer:coarse)]:size-11"
							disabled
							aria-label={m.common_redo()}
						>
							<ThemeIcon role="redo" />
						</Button>
					</span>
				{:else}
					<Button
						variant="ghost"
						size="icon-sm"
						class="hidden sm:inline-flex [@media(pointer:coarse)]:size-11"
						onclick={redoEditor}
						aria-label={editor.redoLabel
							? m.image_editor_redo_named({ name: editor.redoLabel })
							: m.common_redo()}
					>
						<ThemeIcon role="redo" />
					</Button>
				{/if}
				<DropdownMenu.Root onOpenChange={() => (compactMenuSection = null)}>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								variant="ghost"
								size="icon-sm"
								class="lg:hidden [@media(pointer:coarse)]:size-11"
								aria-label={m.common_more_actions()}
							>
								<ThemeIcon role="more-horizontal" />
							</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content
						align="end"
						bind:ref={compactMenuContent}
						class="max-h-[calc(100dvh-1rem)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto"
					>
						{#if compactMenuSection}
							<DropdownMenu.Item
								bind:ref={compactMenuBack}
								closeOnSelect={false}
								onSelect={backToCompactMenu}
								class="[@media(pointer:coarse)]:min-h-11"
							>
								<ThemeIcon role="chevron-left" />{m.common_back()}
							</DropdownMenu.Item>
							<DropdownMenu.Label>{commandCategoryLabel(compactMenuSection)}</DropdownMenu.Label>
							{#each (compactMenuSection === 'file' || compactMenuSection === 'view' || compactMenuSection === 'help' ? imageEditorCommandsForCategory(compactMenuSection) : compactCommands.filter((command) => command.category === compactMenuSection))
								.filter(commandVisible)
								.filter((command) => command.id !== 'version_history') as command (command.id)}
								{#if command.separatorBefore}<DropdownMenu.Separator />{/if}
								{#if command.menuKind === 'checkbox' || command.id === 'focus_canvas'}
									<DropdownMenu.CheckboxItem
										class="[@media(pointer:coarse)]:min-h-11"
										checked={commandChecked(command.id)}
										onCheckedChange={(checked) => setCommandChecked(command.id, checked)}
									>
										{commandLabel(command.id)}
									</DropdownMenu.CheckboxItem>
								{:else}
									<DropdownMenu.Item
										class="[@media(pointer:coarse)]:min-h-11"
										onSelect={() => executeEditorCommand(command.id)}
										disabled={!commandEnabled(command.id)}
										reason={commandDisabledReason(command.id) || undefined}
									>
										{commandMenuLabel(command.id)}
										{#if commandShortcut(command.id)}
											<span class="ms-auto text-xs text-muted-foreground">
												{commandShortcut(command.id)}
											</span>
										{/if}
									</DropdownMenu.Item>
								{/if}
							{/each}
						{:else}
							<div class="w-64 p-1 md:hidden">
								<EditorTitleInput
									value={editor.document?.title ?? ''}
									class="h-11 w-full"
									ariaLabel={m.image_editor_design_title()}
									disabled={!editor.canEdit}
									onkeydown={(event) => {
										if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
									}}
									onchange={(value) =>
										editor.mutate(
											'Rename design',
											(document) => (document.title = value),
											'document-title'
										)}
								/>
							</div>
							<DropdownMenu.Separator class="md:hidden" />
							{#if commandVisible(imageEditorCommand('version_history'))}
								<DropdownMenu.Item
									class="[@media(pointer:coarse)]:min-h-11"
									onSelect={() => executeEditorCommand('version_history')}
								>
									{commandLabel('version_history')}
								</DropdownMenu.Item>
							{/if}
							{#if $auth.user && editor.canEdit}
								<DropdownMenu.Item
									class="sm:hidden [@media(pointer:coarse)]:min-h-11"
									onSelect={() => imageAIStudio?.openStudio()}
								>
									{m.image_ai_title()}
								</DropdownMenu.Item>
							{/if}
							{#each compactMenuSections as category (category)}
								<DropdownMenu.Item
									class="[@media(pointer:coarse)]:min-h-11"
									bind:ref={compactMenuItems[category]}
									closeOnSelect={false}
									onSelect={() => openCompactMenuSection(category)}
								>
									{commandCategoryLabel(category)}<ThemeIcon role="chevron-right" class="ms-auto" />
								</DropdownMenu.Item>
							{/each}
							<DropdownMenu.Item
								class="lg:hidden [@media(pointer:coarse)]:min-h-11"
								onSelect={() => (mobileSheet = 'layers')}
							>
								{m.image_editor_layers()}
							</DropdownMenu.Item>

							<DropdownMenu.Item
								class="lg:hidden [@media(pointer:coarse)]:min-h-11"
								onSelect={openProperties}
							>
								{m.common_properties()}
							</DropdownMenu.Item>
							{#if !guestMode}
								<DropdownMenu.Item
									class="[@media(pointer:coarse)]:min-h-11"
									onSelect={() => openFeedback()}
								>
									<ThemeIcon role="feedback" />
									{feedbackLabel()}
								</DropdownMenu.Item>
							{/if}
							<DropdownMenu.Separator />
						{/if}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
				{#if guestMode}
					<Button
						variant="outline"
						size="sm"
						class="hidden 2xl:inline-flex"
						onclick={saveToOpenPost}
					>
						{m.common_save_to_openpost()}
					</Button>
				{/if}
				<Button
					variant="default"
					size="sm"
					class="max-sm:w-8 max-sm:px-0"
					aria-label={returnToken ? attachLabel : m.common_export()}
					onclick={() => (pendingExport = returnToken ? 'attach' : 'default')}
				>
					<ThemeIcon role="download" class="size-3.5" />
					<span class="hidden sm:inline">
						{#if returnToken}{attachLabel}{:else}{m.common_export()}{/if}
					</span>
				</Button>
			</div>
		{/snippet}
	</EditorHeader>
	{#if ['local', 'offline', 'conflict', 'error'].includes(editor.saveState)}
		<div
			class="flex shrink-0 items-center gap-2 border-b bg-muted px-3 py-2 text-xs sm:hidden"
			role="status"
		>
			<span class="size-1.5 shrink-0 rounded-full bg-warning-foreground"></span>
			<span>{editor.saveMessage}</span>
		</div>
	{/if}

	{#if !editor.canEdit}
		<div class="border-b bg-muted px-3 py-2 text-center text-xs">
			{readOnlyReason || m.image_editor_read_only()}
		</div>
	{/if}
	{#if recoveryError || concurrentTabWarning}
		<div
			class="flex flex-wrap items-center justify-center gap-2 border-b bg-warning px-3 py-2 text-xs text-warning-foreground"
			role="alert"
		>
			<span>{recoveryError || concurrentTabWarning}</span>
			{#if concurrentTabWarning}
				<Button variant="ghost" size="xs" onclick={() => (concurrentTabWarning = '')}>
					{m.common_dismiss()}
				</Button>
			{/if}
		</div>
	{/if}
	{#if missingMedia.length > 0}
		<div
			class="flex flex-wrap items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs"
			role="alert"
		>
			<span>{m.image_editor_missing_media_found({ count: missingMedia.length })}</span>
			<Button variant="outline" size="xs" onclick={locateMissingMedia}>
				{m.image_editor_locate_missing_media()}
			</Button>
			<Button variant="ghost" size="xs" onclick={removeMissingMedia}>
				{m.image_editor_remove_missing_media()}
			</Button>
		</div>
	{/if}
	{#if projectBusy}
		<div
			class="flex min-h-11 items-center justify-center gap-2 border-b bg-primary/10 px-3 py-1.5 text-center text-xs"
			aria-live="polite"
		>
			{projectProgress || m.image_editor_project_working()}
			{#if projectAbort}
				<Button variant="ghost" size="xs" onclick={cancelProjectImport}>
					{m.common_cancel()}
				</Button>
			{/if}
		</div>
	{/if}
	{#if projectError}
		<div
			class="flex items-center justify-center gap-2 border-b bg-destructive/10 px-3 py-2 text-xs text-destructive"
			role="alert"
		>
			<span>{projectError}</span>
			{#if projectImportRecovery}
				<Button
					variant="outline"
					size="xs"
					onclick={() => void importProjectFile(projectImportRecovery!)}
				>
					{m.common_retry()}
				</Button>
			{/if}

			<Button variant="ghost" size="xs" onclick={() => (projectError = '')}>
				{m.common_dismiss()}
			</Button>
		</div>
	{/if}
	{#if rasterBusy}
		<InlineNotice message={m.image_editor_raster_busy()} class="rounded-none border-x-0 border-t-0">
			{#snippet actions()}
				<Button variant="ghost" size="xs" onclick={() => rasterAbort?.abort()}>
					{m.common_cancel()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if rasterError}
		<InlineNotice
			tone="error"
			message={rasterError}
			onDismiss={() => (rasterError = '')}
			dismissLabel={m.common_dismiss()}
			class="rounded-none border-x-0 border-t-0"
		/>
	{/if}
	{#if backgroundError}
		<div
			class="flex items-center justify-center gap-2 border-b bg-destructive/10 px-3 py-2 text-xs text-destructive"
			role="alert"
		>
			<span>{backgroundError}</span>

			<Button variant="ghost" size="xs" onclick={() => (backgroundError = '')}>
				{m.common_dismiss()}
			</Button>
		</div>
	{/if}
	{#if externalDropBusy}
		<div
			class="flex min-h-11 items-center justify-center gap-2 border-b bg-primary/10 px-3 py-1.5 text-xs"
			aria-live="polite"
			data-testid="image-editor-import-progress"
		>
			<span class="min-w-0 truncate">{externalDropProgress}</span>
			<Button variant="ghost" size="xs" onclick={() => externalDropAbort?.abort()}>
				{m.common_cancel()}
			</Button>
		</div>
	{/if}
	{#if externalDropError}
		<div
			class="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-b bg-destructive/10 px-3 py-2 text-xs text-destructive"
			role="alert"
			data-testid="image-editor-import-errors"
		>
			<span>{externalDropError}</span>
			<details class="max-w-full">
				<summary class="cursor-pointer font-medium">
					{m.image_editor_import_failure_details()}
				</summary>

				<ul class="mt-1 max-h-24 max-w-[min(32rem,85vw)] space-y-0.5 overflow-auto text-start">
					{#each externalImportItems.filter((item) => item.status === 'failed') as item (item.id)}
						<li class="break-words">
							<span class="font-medium">{item.file.name}</span>: {item.error}
						</li>
					{/each}
				</ul>
			</details>
			{#if externalDropRetry}
				<Button
					variant="ghost"
					size="xs"
					onclick={() => {
						const retry = externalDropRetry;
						if (retry) void placeExternalFileRequests(retry.requests, retry.point, retry.pageID);
					}}
				>
					{m.image_editor_retry_failed_files()}
				</Button>
			{/if}
			<Button
				variant="ghost"
				size="xs"
				onclick={() => {
					externalDropError = '';
					externalDropRetry = null;
					externalImportItems = [];
				}}
			>
				{m.common_dismiss()}
			</Button>
		</div>
	{/if}

	<div
		id="image-editor-workspace-panel"
		role="tabpanel"
		aria-labelledby={`image-editor-workspace-tab-${activeEditorWorkspace}`}
		class="image-editor-workspace grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)]"
		data-focused={focusedCanvas}
		data-inspector={editor.rightPanelVisible}
		data-workspace={activeEditorWorkspace}
		style:--image-editor-inspector-width={`${inspectorPanelWidth}px`}
		style:--image-editor-mobile-pages-height={pagesExpanded ? '8.75rem' : '2.75rem'}
	>
		<nav
			class="no-scrollbar hidden min-h-0 flex-col items-center gap-1 overflow-y-auto border-e bg-card py-2 lg:flex"
			aria-label={m.image_editor_tools()}
		>
			<Button
				bind:ref={assetOverlayTrigger}
				variant={assetOverlayOpen ? 'secondary' : 'ghost'}
				size="icon-sm"
				onclick={() => {
					if (assetOverlayOpen) closeAssetOverlay();
					else openAddPanel();
				}}
				aria-label={m.common_add()}
				aria-pressed={assetOverlayOpen}
			>
				<ThemeIcon role="add" class="size-4" />
			</Button>
			{#each railSlots as railSlot (railSlot.slot)}
				{#if railSlot.slot === 'select' || railSlot.slot === 'draw' || railSlot.slot === 'view'}
					{@render railSlotFamily(railSlot.slot, 'rail')}
				{:else if railSlot.slot === 'shape'}
					{@render shapeTool(railSlot.command.id, 'rail')}
				{:else}
					{@const ToolIcon = commandIcons.get(railSlot.command.id) ?? fallbackToolGlyph}
					<Tip
						label={commandLabel(railSlot.command.id)}
						shortcut={commandShortcut(railSlot.command.id)}
						hint={commandEnabled(railSlot.command.id)
							? ''
							: commandDisabledReason(railSlot.command.id)}
						side="right"
					>
						{#snippet trigger(props)}
							<!-- aria-disabled keeps the reason reachable on hover and focus. -->
							<Button
								{...props}
								variant={editor.activeTool === railSlot.command.tool ? 'secondary' : 'ghost'}
								size="icon-sm"
								class="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
								onclick={() => executeEditorCommand(railSlot.command.id)}
								aria-label={commandLabel(railSlot.command.id)}
								aria-pressed={editor.activeTool === railSlot.command.tool}
								aria-disabled={!commandEnabled(railSlot.command.id)}
							>
								{@render toolGlyph(ToolIcon)}
							</Button>
						{/snippet}
					</Tip>
				{/if}
			{/each}
		</nav>
		<main
			class="relative min-h-0 min-w-0"
			style:--image-editor-pages-height={`${pagesPanelHeight}px`}
		>
			{#if backgroundBusy}
				<!-- Floats over the canvas so the page does not jump while the model runs. -->
				<div
					class="absolute top-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full bg-background/95 py-1 ps-3 pe-1 text-xs shadow-md ring-1 ring-foreground/10"
					role="status"
					aria-live="polite"
				>
					<ThemeIcon role="refresh" class="size-3.5 motion-safe:animate-spin" />
					<span>{backgroundProgress || m.image_editor_background_removing()}</span>
					<Button variant="ghost" size="xs" onclick={() => backgroundRemoval.cancel()}>
						{m.common_cancel()}
					</Button>
				</div>
			{/if}
			{#if assetOverlayOpen && !focusedCanvas && activeEditorWorkspace === 'edit'}
				<div class="absolute start-2 top-2 z-40 hidden lg:block">
					<AssetPanel
						{guestMode}
						mode="overlay"
						onclose={closeAssetOverlay}
						onfiles={addChosenFiles}
						ondone={closeAddPanel}
					/>
				</div>
			{/if}
			<div
				class="absolute inset-0 {focusedCanvas
					? 'bottom-0'
					: pagesExpanded
						? 'bottom-[8.75rem] lg:bottom-[var(--image-editor-pages-height)]'
						: 'bottom-11 lg:bottom-9'}"
			>
				<ImageEditorCanvas
					onExternalFiles={(files, point, pageID, replace) =>
						placeExternalFiles(files, point, pageID, { replace })}
					selectionTools={activeEditorWorkspace === 'edit'}
					onMissingMedia={reportMissingMedia}
					registerPixelSelectionActions={(actions) => (pixelSelectionActions = actions)}
				/>
			</div>
			<div
				class="absolute end-3 {focusedCanvas
					? 'bottom-3'
					: pagesExpanded
						? 'bottom-[9.5rem] lg:bottom-[calc(var(--image-editor-pages-height)_+_0.75rem)]'
						: 'bottom-14 lg:bottom-12'} z-10 flex items-center gap-0.5 rounded-lg border border-border/80 bg-background/95 p-1 shadow-sm"
			>
				<Button
					variant="ghost"
					size="icon-xs"
					class="size-8 md:size-8 lg:size-7 [@media(pointer:coarse)]:size-11"
					onclick={() => editor.stepZoom(-1)}
					aria-label={m.common_zoom_out()}
				>
					<ThemeIcon role="remove" />
				</Button>
				<Button
					variant="ghost"
					size="icon-xs"
					class="size-8 min-w-12 px-2 text-xs font-medium tabular-nums md:size-8 lg:size-7 [@media(pointer:coarse)]:size-11 [@media(pointer:coarse)]:min-w-11"
					onclick={() => editor.fitZoom()}
					aria-label={`${m.common_zoom()} ${Math.round(editor.zoom * 100)}%`}
				>
					{Math.round(editor.zoom * 100)}%
				</Button>
				<Button
					variant="ghost"
					size="icon-xs"
					class="size-8 md:size-8 lg:size-7 [@media(pointer:coarse)]:size-11"
					onclick={() => editor.stepZoom(1)}
					aria-label={m.common_zoom_in()}
				>
					<ThemeIcon role="add" />
				</Button>
			</div>
			{#if !focusedCanvas}
				<div
					class="absolute inset-x-0 bottom-0 flex flex-col {pagesExpanded
						? 'h-[8.75rem] lg:h-[var(--image-editor-pages-height)]'
						: 'h-9 [@media(pointer:coarse)]:h-11'}"
				>
					{#if pagesExpanded}
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<!-- svelte-ignore a11y_no_noninteractive_element_interactions -- focusable ARIA Window Splitter -->
						<div
							aria-label={`${m.image_editor_resize()} ${m.image_editor_pages()}`}
							role="separator"
							tabindex="0"
							aria-orientation="horizontal"
							aria-valuemin="88"
							aria-valuemax="480"
							aria-valuenow={Math.round(pagesPanelHeight)}
							class="image-editor-resize-handle hidden h-2 shrink-0 cursor-row-resize touch-none border-0 bg-transparent p-0 lg:block [@media(pointer:coarse)]:h-11"
							onpointerdown={(event) => startPanelResize(event, 'pages')}
							onkeydown={(event) => resizePanelWithKeyboard(event, 'pages')}
							ondblclick={() => {
								pagesPanelHeight = clampPanelSize(132, 88, 480, 132);
								storePanelLayout();
							}}
						></div>
					{/if}
					<div class="min-h-0 flex-1">
						<PageStrip onExternalFiles={placeExternalFiles} compact={compactPages} />
					</div>
				</div>
			{/if}
		</main>
		{#if desktopViewport.current && editor.rightPanelVisible && !focusedCanvas}
			<aside
				bind:this={inspectorElement}
				class="image-editor-inspector relative hidden min-h-0 min-w-0 border-s bg-card lg:grid"
				style:--image-editor-layers-height={`${effectiveLayersPanelHeight}px`}
			>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions -- focusable ARIA Window Splitter -->
				<div
					aria-label={m.image_editor_resize_inspector_panel()}
					role="separator"
					tabindex="0"
					aria-orientation="vertical"
					aria-valuemin="280"
					aria-valuemax={panelMaximum()}
					aria-valuenow={Math.round(inspectorPanelWidth)}
					class="image-editor-resize-handle absolute inset-y-0 start-0 z-20 w-2 cursor-col-resize touch-none border-0 bg-transparent p-0 [@media(pointer:coarse)]:-start-5 [@media(pointer:coarse)]:top-1/2 [@media(pointer:coarse)]:bottom-auto [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:-translate-y-1/2"
					onpointerdown={(event) => startPanelResize(event, 'inspector')}
					onkeydown={(event) => resizePanelWithKeyboard(event, 'inspector')}
					ondblclick={() => {
						inspectorPanelWidth = clampPanelSize(320, 280, panelMaximum(), 320);
						storePanelLayout();
					}}
				></div>
				<div class="min-h-0 min-w-0 overflow-hidden"><LayerTree /></div>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions -- focusable ARIA Window Splitter -->
				<div
					aria-label={m.image_editor_resize_layers_properties()}
					role="separator"
					tabindex="0"
					aria-orientation="horizontal"
					aria-valuemin="120"
					aria-valuemax={layersPanelMaximum()}
					aria-valuenow={Math.round(effectiveLayersPanelHeight)}
					class="image-editor-resize-handle relative z-10 cursor-row-resize touch-none border-x-0 border-y bg-background p-0"
					onpointerdown={(event) => startPanelResize(event, 'layers')}
					onkeydown={(event) => resizePanelWithKeyboard(event, 'layers')}
					ondblclick={() => {
						setActiveLayersPanelHeight(activeEditorWorkspace === 'color' ? 120 : 160, false);
						storePanelLayout();
					}}
				></div>
				<div class="min-h-0 min-w-0 overflow-hidden">
					<PropertiesPanel
						onAIEdit={$auth.user && editor.canEdit ? editWithAI : undefined}
						onOpenMedia={openBackgroundMediaPicker}
						colorWorkspace={activeEditorWorkspace === 'color'}
					/>
				</div>
			</aside>
		{/if}
		{#if !desktopViewport.current && activeEditorWorkspace === 'color' && !focusedCanvas && !sideSheetOpen}
			<aside
				class="image-editor-mobile-color min-h-0 min-w-0 overflow-hidden border-t bg-card lg:hidden"
			>
				<PropertiesPanel
					onAIEdit={$auth.user && editor.canEdit ? editWithAI : undefined}
					onOpenMedia={openBackgroundMediaPicker}
					onOpenLayers={() => (mobileSheet = 'layers')}
					colorWorkspace
				/>
			</aside>
		{/if}
	</div>

	<nav
		data-slot="editor-bottom-nav"
		class="flex h-[calc(4rem+env(safe-area-inset-bottom))] shrink-0 items-center gap-0.5 border-t bg-background px-1.5 pt-1 pb-[env(safe-area-inset-bottom)] sm:hidden"
		hidden={activeEditorWorkspace !== 'edit' || sideSheetOpen}
		aria-label={m.image_editor_tools()}
	>
		<Button
			variant="ghost"
			class="h-12 min-w-0 flex-1 flex-col gap-0.5 px-0.5 text-xs"
			onclick={() => (mobileSheet = 'assets')}
		>
			<ThemeIcon role="layout" />
			<span class="max-w-full truncate">{m.common_add()}</span>
		</Button>
		{@render mobileToolFamily('select', m.image_editor_select(), {
			kind: 'protected',
			role: 'editor-select'
		})}
		{@render mobileToolFamily('draw', m.common_draw(), { kind: 'theme', role: 'edit' })}
		{@render mobileToolFamily('retouch', m.image_editor_retouch(), {
			kind: 'protected',
			role: 'editor-erase'
		})}
		<Button
			variant={mobileSheet === 'layers' ? 'secondary' : 'ghost'}
			class="h-12 min-w-0 flex-1 flex-col gap-0.5 px-0.5 text-xs"
			onclick={() => (mobileSheet = 'layers')}
		>
			<ProtectedIcon icon="editor-layers" />
			<span class="max-w-full truncate">{m.image_editor_layers()}</span>
		</Button>
		<Button
			variant={mobileSheet === 'properties' ? 'secondary' : 'ghost'}
			class="h-12 min-w-0 flex-[1.4] flex-col gap-0.5 px-0.5 text-xs"
			onclick={() => (mobileSheet = 'properties')}
		>
			<ThemeIcon role="controls" />
			<span class="max-w-full truncate">{m.common_properties()}</span>
		</Button>
	</nav>

	<nav
		data-slot="editor-bottom-nav"
		class="hidden h-[calc(4rem+env(safe-area-inset-bottom))] shrink-0 snap-x snap-mandatory overflow-x-auto overscroll-x-contain border-t bg-background px-1 pt-1 pb-[env(safe-area-inset-bottom)] sm:flex lg:hidden"
		hidden={activeEditorWorkspace !== 'edit'}
		aria-label={m.image_editor_tools()}
	>
		<Button
			variant="ghost"
			class="h-12 w-16 shrink-0 snap-start flex-col gap-0 px-0 text-xs md:h-12"
			onclick={() => (mobileSheet = 'assets')}
		>
			<ThemeIcon role="layout" />
			{m.common_add()}
		</Button>

		{#each railSlots as railSlot (railSlot.slot)}
			{#if railSlot.slot === 'select' || railSlot.slot === 'draw' || railSlot.slot === 'view'}
				{@render railSlotFamily(railSlot.slot, 'bottom')}
			{:else if railSlot.slot === 'shape'}
				{@render shapeTool(railSlot.command.id, 'bottom')}
			{:else}
				{@const ToolIcon = commandIcons.get(railSlot.command.id) ?? fallbackToolGlyph}
				<Tip
					label={commandLabel(railSlot.command.id)}
					hint={commandDisabledReason(railSlot.command.id)}
					disabled={commandEnabled(railSlot.command.id)}
					side="top"
				>
					{#snippet trigger(props)}
						<Button
							{...props}
							variant={editor.activeTool === railSlot.command.tool ? 'secondary' : 'ghost'}
							class="h-12 w-16 shrink-0 snap-start flex-col gap-0 px-0 text-xs aria-disabled:opacity-50 md:h-12"
							onclick={() => executeEditorCommand(railSlot.command.id)}
							aria-disabled={!commandEnabled(railSlot.command.id)}
						>
							{@render toolGlyph(ToolIcon)}
							{commandLabel(railSlot.command.id)}
						</Button>
					{/snippet}
				</Tip>
			{/if}
		{/each}
		<Button
			variant="ghost"
			class="h-12 w-16 shrink-0 snap-start flex-col gap-0 px-0 text-xs md:h-12"
			onclick={() => (mobileSheet = 'layers')}
		>
			<ProtectedIcon icon="editor-layers" />
			{m.image_editor_layers()}
		</Button>
		<Button
			variant="ghost"
			class="h-12 w-16 shrink-0 snap-start flex-col gap-0 px-0 text-xs md:h-12"
			onclick={() => (mobileSheet = 'properties')}
		>
			<ThemeIcon role="controls" />
			{m.common_properties()}
		</Button>
	</nav>
</div>

{#if sheetsPart.component}
	<sheetsPart.component
		bind:mobileSheet
		{guestMode}
		onAIEdit={$auth.user && editor.canEdit ? editWithAI : undefined}
		onOpenMedia={openBackgroundMediaPicker}
		colorWorkspace={activeEditorWorkspace === 'color'}
		{closeAddPanel}
		{addChosenFiles}
	/>
{/if}
{#if optimizePart.component}
	<optimizePart.component
		bind:open={backgroundOptimizeDialogOpen}
		oncontinue={() => void removeBackground(true, backgroundKeepOriginal)}
	/>
{/if}
{#if versionsPart.component}
	<versionsPart.component
		bind:this={versionsDialogs}
		{guestMode}
		bind:historyOpen={historyDialogOpen}
		bind:checkpointOpen={checkpointDialogOpen}
		bind:templateOpen={templateDialogOpen}
		coverPreviewMediaID={() => coverPreviewMediaID}
		saveNow={() => saveNow()}
		captureMutationView={captureEditorMutationView}
		mutationViewIsCurrent={editorMutationViewIsCurrent}
		onconflict={openConflictRecovery}
		onrestored={(response) => (coverPreviewMediaID = response.cover_preview_media_id ?? '')}
		onannounce={(message) => (statusAnnouncement = message)}
	/>
{/if}
{#if resizePart.component}
	<resizePart.component bind:open={resizeDialogOpen} />
{/if}
{#if !guestMode && magicResizePart.component}
	<magicResizePart.component bind:open={magicResizeDialogOpen} saveNow={() => saveNow()} />
{/if}
{#if guidePart.component}
	<guidePart.component bind:open={guideDialogOpen} />
{/if}
{#if exportPart.component}
	<exportPart.component
		bind:this={exportDialog}
		bind:open={exportDialogOpen}
		{guestMode}
		{returnToken}
		{coverHandoff}
		{replaceImage}
		{attachLabel}
		isViewActive={() => editorViewActive}
		{saveNow}
		captureMutationView={captureEditorMutationView}
		mutationViewIsCurrent={editorMutationViewIsCurrent}
		onexported={(message) => {
			suppressSavedAnnouncementUntil = Date.now() + 5_000;
			statusAnnouncement = message;
		}}
		onannounce={(message) => (statusAnnouncement = message)}
		onsaveguest={saveToOpenPost}
	/>
{/if}
{#if helpPart.component}
	<helpPart.component
		bind:open={helpDialogOpen}
		{commandCategoryLabel}
		{commandLabel}
		{commandShortcut}
	/>
{/if}
{#if !guestMode && feedbackPart.component}
	<feedbackPart.component />
{/if}
{#if conflictPart.component}
	<conflictPart.component
		bind:open={conflictDialogOpen}
		{conflictError}
		{conflictBusy}
		{reloadServerVersion}
		{saveConflictAsCopy}
	/>
{/if}

<style>
	.image-editor-theme {
		--image-editor-accent: var(--primary);
		--image-editor-panel: var(--background);
		--image-editor-panel-border: var(--border);
	}

	.image-editor-resize-handle::after {
		position: absolute;
		content: '';
		background: var(--border);
		transition: background-color 120ms ease-out;
	}

	.image-editor-resize-handle.absolute::after {
		inset-block: 0;
		inset-inline-start: 50%;
		width: 1px;
	}

	.image-editor-inspector > .image-editor-resize-handle.relative::after {
		inset-inline: 0;
		inset-block-start: 50%;
		height: 1px;
	}

	@media (prefers-reduced-motion: reduce) {
		.image-editor-resize-handle::after {
			transition: none;
		}
	}

	@media (hover: hover) and (pointer: fine) {
		.image-editor-resize-handle:hover::after {
			background: var(--primary);
		}
	}

	.image-editor-resize-handle:focus-visible::after {
		background: var(--primary);
	}

	.image-editor-resize-handle:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}

	@media (max-width: 63.999rem) {
		.image-editor-workspace[data-workspace='color'] {
			grid-template-rows:
				minmax(0, min(60%, calc(42% + var(--image-editor-mobile-pages-height))))
				minmax(0, 1fr);
		}
	}

	@media (pointer: coarse) {
		.image-editor-theme :global(button) {
			min-width: 2.75rem;
			min-height: 2.75rem;
		}
	}

	@media (min-width: 40rem) and (max-width: 63.999rem) and (max-height: 32rem) {
		.image-editor-workspace[data-workspace='color'] {
			grid-template-columns: minmax(0, 1fr) minmax(280px, 45%);
			grid-template-rows: minmax(0, 1fr);
		}

		.image-editor-mobile-color {
			border-top: 0;
			border-left-width: 1px;
		}
	}

	@media (min-width: 64rem) {
		.image-editor-workspace {
			grid-template-columns:
				44px
				minmax(0, 1fr)
				var(--image-editor-inspector-width);
		}

		.image-editor-workspace[data-inspector='false'] {
			grid-template-columns: 44px minmax(0, 1fr);
		}

		.image-editor-workspace[data-workspace='color'] {
			grid-template-columns: 44px minmax(0, 1fr) var(--image-editor-inspector-width);
		}

		.image-editor-workspace[data-focused='true'] {
			grid-template-columns: 44px minmax(0, 1fr);
		}

		.image-editor-inspector {
			grid-template-rows: minmax(120px, var(--image-editor-layers-height)) 6px minmax(160px, 1fr);
		}
	}

	@media (min-width: 64rem) and (pointer: coarse) {
		.image-editor-inspector > .image-editor-resize-handle.relative {
			height: 44px;
			width: 44px;
			align-self: center;
			justify-self: center;
		}
	}
</style>
