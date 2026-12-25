<!-- Imported sources, placement, and source health. -->
<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { UserFacingError, isAbortError, toUserMessage } from '#lib/errors.ts';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { onDestroy, tick, untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { ThumbnailUrlCache } from '#lib/video-editor/media/thumbnail-url-cache.ts';
	import {
		clearActiveMediaDrag,
		mediaDragData,
		writeMediaDragData
	} from '#lib/video-editor/media/media-drag.ts';
	import {
		insertMediaAtPlayhead,
		insertMediaAtSequenceEnd,
		insertMediaInOrder
	} from '#lib/video-editor/timeline/actions/insert-media.ts';
	import { mediaPlacement } from '#lib/video-editor/media/media-placement.svelte.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import {
		deleteSequences,
		duplicateSequence,
		renameSequence,
		sequenceDeletionImpact,
		sequenceDeletionImpactFor
	} from '#lib/video-editor/sequences/sequence-actions.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import {
		compoundThumbnailService,
		compoundThumbnailSignature
	} from '#lib/video-editor/sequences/compound-thumbnail.ts';
	import { showToast } from '#lib/toast.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { Input } from '@openpost/ui/components/input';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Popover from '@openpost/ui/components/popover';
	import * as Select from '@openpost/ui/components/select';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { canExtractEmbeddedSubtitles } from '#lib/video-editor/media/embedded-subtitle-service.ts';
	import type { MediaMetadata, ProjectAssetImporter } from '@openpost/editor-shared/media';
	import {
		countUnsupportedCodecMedia,
		filterAndSortMedia,
		formatMediaBytes,
		formatMediaDuration,
		formatMediaListSummary,
		groupMediaByKind,
		hasMediaHealthIssues,
		mayHaveSound,
		mediaLibraryGridTemplate,
		type MediaLibraryFilter,
		type MediaLibraryKind,
		type MediaLibrarySort
	} from '#lib/video-editor/media/library-view.ts';
	import { importMediaFromUrl } from '#lib/video-editor/media/import-url.ts';
	import MediaInfoPopover from './media-info-popover.svelte';
	import MediaCardMenu, { type MediaMenuEntry } from './media-card-menu.svelte';
	import BentoLayoutDialog from './bento-layout-dialog.svelte';
	import PhotoSlideshowDialog from './photo-slideshow-dialog.svelte';
	import { isVisualMedia } from '#lib/video-editor/timeline/actions/bento-layout.ts';
	import { hasCanvasAspectMismatch } from '#lib/video-editor/timeline/bento-layout.ts';
	import ProgressBar from './progress-bar.svelte';
	import MediaWaveformThumbnail from './media-waveform-thumbnail.svelte';
	import RenameDialog from './gallery/rename-dialog.svelte';
	import { renameMedia } from '#lib/video-editor/media/rename-media.ts';
	import { loadMediaThumbnail } from '#lib/video-editor/media/media-thumbnail-source.ts';
	import MediaUrlImportDialog from './media-url-import-dialog.svelte';
	import { mediaRecovery } from '#lib/video-editor/media/media-recovery.svelte.ts';
	import type { MediaSourceIssue } from '#lib/video-editor/media/media-recovery.ts';
	import {
		relinkMediaSource,
		requestMediaSourceAccess
	} from '#lib/video-editor/media/media-source-recovery.ts';
	import type { SubComposition } from '#lib/video-editor/project/types.ts';
	import { mediaTaskId, mediaTasks } from '#lib/video-editor/media/media-tasks.svelte.ts';
	import { clearAgentAnalysisCache } from '#lib/editor-agent/analysis-jobs.ts';
	import {
		cachedProxy,
		clearProxyCache,
		getAutomaticProxy
	} from '#lib/video-editor/media/proxy-client.ts';
	import {
		MediaImportCancelledError,
		type UnsupportedAudioImportRequest
	} from '#lib/video-editor/media/import.svelte.ts';
	import { sceneBrowser } from '#lib/video-editor/media/scene-search/scene-browser.svelte.ts';
	import { isSceneAnalyzableMedia } from '#lib/video-editor/media/scene-search/scene-analysis-client.ts';
	import {
		planMediaDeletion,
		type MediaDeletionPlan
	} from '#lib/video-editor/media/media-deletion.ts';
	import { removePlannedMediaReferences } from '#lib/video-editor/media/media-deletion-action.ts';
	import {
		deleteMediaFromProject,
		type ProjectMediaDeleteHandler
	} from '#lib/video-editor/media/project-media-delete.ts';
	import {
		captureSnapshot,
		restoreSnapshot
	} from '#lib/video-editor/timeline/commands/snapshot.svelte.ts';
	import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import {
		canTranscribeMedia,
		defaultTranscriptionSelection,
		transcriptionService
	} from '#lib/video-editor/transcript/transcription-service.svelte.ts';
	import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import {
		createAssetLibrarySelectionController,
		type AssetLibrarySelection
	} from '#lib/video-editor/media/asset-library-selection.ts';

	let {
		projectId,
		onsequenceopen = () => undefined,
		onsourceopen = () => undefined,
		onextractsubtitles = () => undefined,
		onfindclips,
		onimport,
		onimportfolder,
		onrecord = undefined,
		onstock = undefined,
		onUnsupportedAudio,
		importProjectAsset,
		deleteProjectMedia = deleteMediaFromProject,
		generateMediaProxy = getAutomaticProxy,
		requestSourceAccess = requestMediaSourceAccess,
		pickSourceHandle = async () => (await window.showOpenFilePicker?.({ multiple: false }))?.[0],
		relinkSourceMedia = relinkMediaSource,
		renameCloudMedia
	}: {
		projectId: string;
		onsequenceopen?: () => void;
		onsourceopen?: (mediaId: string) => void;
		onextractsubtitles?: (media: MediaMetadata) => void;
		/** Opens "Find clips…" for a video or audio item. */
		onfindclips?: (media: MediaMetadata) => void;
		onimport?: () => void;
		onimportfolder?: () => void;
		onrecord?: () => void;
		onstock?: () => void;
		onUnsupportedAudio?: (request: UnsupportedAudioImportRequest) => Promise<'import' | 'cancel'>;
		importProjectAsset?: ProjectAssetImporter;
		deleteProjectMedia?: ProjectMediaDeleteHandler;
		generateMediaProxy?: typeof getAutomaticProxy;
		requestSourceAccess?: typeof requestMediaSourceAccess;
		pickSourceHandle?: () => Promise<FileSystemFileHandle | undefined>;
		relinkSourceMedia?: typeof relinkMediaSource;
		renameCloudMedia?: (mediaId: string, fileName: string) => Promise<void>;
	} = $props();
	// Long libraries skip layout and paint for offscreen rows; marquee hit tests
	// still see each row's reserved box.
	const LONG_MEDIA_LIST = 200;
	let recoveryBusyIds = $state<Set<string>>(new Set());
	const sourceIssuesByMediaId = $derived(
		new Map(mediaRecovery.sourceIssues.map((issue) => [issue.mediaId, issue]))
	);

	let objectUrls = $state<Record<string, string>>({});
	let urlImportOpen = $state(false);
	let query = $state('');
	let filter = $state<MediaLibraryFilter>('all');
	let sort = $state<MediaLibrarySort>('added');
	let selectedMediaIds = $state<Set<string>>(new Set());
	let selectionAnchorId = $state<string | null>(null);
	let selectedSequenceIds = $state<Set<string>>(new Set());
	let sequenceSelectionAnchorId = $state<string | null>(null);
	let sequenceThumbnailUrls = $state<Record<string, string>>({});
	let sequenceThumbnailGeneration = 0;
	let deleteTargets = $state<SubComposition[]>([]);
	let editingSequenceId = $state<string | null>(null);
	let sequenceNameDraft = $state('');
	let sequenceRenameInput = $state<HTMLInputElement | null>(null);
	let sequenceRenameCancelled = false;
	let deleteReferenceCount = $state(0);
	let deleteDialogOpen = $state(false);
	let mediaDeleteTargets = $state<MediaMetadata[]>([]);
	let mediaDeletePlan = $state<MediaDeletionPlan | null>(null);
	let mediaDeleteDialogOpen = $state(false);
	let splitScreenOpen = $state(false);
	let splitScreenMediaIds = $state<string[]>([]);
	let slideshowOpen = $state(false);
	let slideshowMediaIds = $state<string[]>([]);
	let assetMarqueeSelection = $state<AssetLibrarySelection | null>(null);
	const assetViewMode = $derived(editorSettings.mediaLibraryViewMode);
	const assetGridSize = $derived(editorSettings.mediaLibraryItemSize);
	const assetGridTemplate = $derived(mediaLibraryGridTemplate(assetGridSize));
	const thumbnails = new ThumbnailUrlCache(loadMediaThumbnail, (id, url) => {
		if (url) objectUrls[id] = url;
		else delete objectUrls[id];
	});
	const visibleMedia = $derived(
		filterAndSortMedia(
			mediaPool.mediaList.filter((media) => !media.tags.includes('font')),
			query,
			filter,
			sort
		)
	);
	const mediaGroups = $derived(groupMediaByKind(visibleMedia));
	const selectedMedia = $derived(
		mediaPool.mediaList.filter((media) => selectedMediaIds.has(media.id))
	);
	/** Selected recordings that can become angles of one moment. */
	const multicamMedia = $derived(
		selectedMedia.filter(
			(media) =>
				!sourceIssue(media.id) &&
				(media.tags.includes('audio') || media.mimeType.startsWith('video/'))
		)
	);
	const canMakeMulticam = $derived(
		multicamMedia.length > 1 && multicamMedia.some((media) => !media.tags.includes('audio'))
	);
	const makeMulticam = () =>
		void editorCommands.invoke('multicam.create', { mediaIds: multicamMedia.map(({ id }) => id) });
	const selectedReadyMedia = $derived(
		selectedMedia.filter(
			(media) => mediaPool.entry(media.id)?.status === 'ready' && !sourceIssue(media.id)
		)
	);
	const selectedVisualMedia = $derived(selectedMedia.filter(isVisualMedia));
	const selectedPhotoMedia = $derived(
		selectedMedia.filter(
			(media) => media.tags.includes('image') || media.mimeType.startsWith('image/')
		)
	);
	const canSplitScreenSelection = $derived(
		selectedVisualMedia.length >= 2 ||
			(selectedVisualMedia.length === 1 &&
				hasCanvasAspectMismatch(
					selectedVisualMedia[0]!.width,
					selectedVisualMedia[0]!.height,
					sequenceStore.activeWidth,
					sequenceStore.activeHeight
				))
	);
	const selectedProxyMedia = $derived(
		selectedMedia.filter(
			(media) =>
				canGenerateProxy(media) &&
				!sourceIssue(media.id) &&
				!mediaProxy(media.id) &&
				!proxyTask(media.id) &&
				!otherMediaProcessing(media.id)
		)
	);
	const selectedSequences = $derived(
		sequenceStore.compositions.filter((sequence) => selectedSequenceIds.has(sequence.id))
	);
	const syncableMediaIds = $derived(selectedMedia.filter(mayHaveSound).map((media) => media.id));
	const selectedAssetCount = $derived(selectedMedia.length + selectedSequences.length);
	const healthCounts = $derived({
		missing: mediaRecovery.sourceIssues.filter((issue) => issue.kind === 'missing').length,
		proxyPending: mediaTasks.list.filter(
			(task) => task.kind === 'proxy' && task.status !== 'cancelling'
		).length,
		unsupportedCodec: countUnsupportedCodecMedia(mediaPool.mediaList)
	});
	const healthIssueTotal = $derived(healthCounts.missing + healthCounts.unsupportedCodec);
	const showHealthChip = $derived(hasMediaHealthIssues(healthCounts));

	$effect(() => {
		const availableIds = new Set(visibleMedia.map((media) => media.id));
		if ([...selectedMediaIds].every((id) => availableIds.has(id))) return;
		selectedMediaIds = new Set([...selectedMediaIds].filter((id) => availableIds.has(id)));
		if (selectionAnchorId && !availableIds.has(selectionAnchorId)) selectionAnchorId = null;
	});

	$effect(() => {
		const availableIds = new Set(sequenceStore.compositions.map((sequence) => sequence.id));
		if ([...selectedSequenceIds].every((id) => availableIds.has(id))) return;
		selectedSequenceIds = new Set([...selectedSequenceIds].filter((id) => availableIds.has(id)));
		if (sequenceSelectionAnchorId && !availableIds.has(sequenceSelectionAnchorId)) {
			sequenceSelectionAnchorId = null;
		}
	});

	function clearMediaSelection(): void {
		selectedMediaIds = new Set();
		selectionAnchorId = null;
	}

	function clearSequenceSelection(): void {
		selectedSequenceIds = new Set();
		sequenceSelectionAnchorId = null;
	}

	function clearAssetSelection(): void {
		clearMediaSelection();
		clearSequenceSelection();
	}

	function assetMarqueePreviewSelected(kind: 'media' | 'sequence', id: string): boolean {
		return Boolean(
			kind === 'media'
				? assetMarqueeSelection?.mediaIds.has(id)
				: assetMarqueeSelection?.sequenceIds.has(id)
		);
	}

	const assetSelectionController = createAssetLibrarySelectionController({
		getSelection: () => ({
			mediaIds: new Set(selectedMediaIds),
			sequenceIds: new Set(selectedSequenceIds)
		}),
		getVisibleSelection: () => ({
			mediaIds: new Set(visibleMedia.map((media) => media.id)),
			sequenceIds: new Set(sequenceStore.compositions.map((sequence) => sequence.id))
		}),
		setSelection: (selection) => {
			selectedMediaIds = selection.mediaIds;
			selectedSequenceIds = selection.sequenceIds;
			selectionAnchorId = null;
			sequenceSelectionAnchorId = null;
		},
		clearSelection: clearAssetSelection,
		requestDelete: confirmSelectedAssetDelete,
		interactionBlocked: () =>
			Boolean(
				urlImportOpen ||
				mediaDeleteDialogOpen ||
				deleteDialogOpen ||
				editingSequenceId ||
				splitScreenOpen ||
				slideshowOpen
			),
		onMarqueeSelectionChange: (selection) => {
			assetMarqueeSelection = selection;
		}
	});

	function assetSelectionSurfaceAction(node: HTMLElement): { destroy(): void } {
		return assetSelectionController.connect(node);
	}

	function selectMedia(event: MouseEvent, media: MediaMetadata): void {
		const next = new Set(selectedMediaIds);
		if (event.shiftKey && selectionAnchorId) {
			const from = visibleMedia.findIndex((candidate) => candidate.id === selectionAnchorId);
			const to = visibleMedia.findIndex((candidate) => candidate.id === media.id);
			if (from >= 0 && to >= 0) {
				const start = Math.min(from, to);
				const end = Math.max(from, to);
				if (!event.metaKey && !event.ctrlKey) next.clear();
				for (const candidate of visibleMedia.slice(start, end + 1)) next.add(candidate.id);
			}
			if (!event.metaKey && !event.ctrlKey) clearSequenceSelection();
		} else if (event.metaKey || event.ctrlKey) {
			if (next.has(media.id)) next.delete(media.id);
			else next.add(media.id);
		} else {
			next.clear();
			next.add(media.id);
			clearSequenceSelection();
			// A click selects; a double click or Enter opens the source monitor.
			if (event.detail !== 1) onsourceopen(media.id);
		}
		selectedMediaIds = next;
		selectionAnchorId = media.id;
		assetSelectionController.focus();
	}

	function prepareMediaContextSelection(mediaId: string): void {
		if (selectedMediaIds.has(mediaId)) return;
		selectedMediaIds = new Set([mediaId]);
		selectionAnchorId = mediaId;
		clearSequenceSelection();
	}

	function selectSequence(event: MouseEvent, sequence: SubComposition): void {
		const next = new Set(selectedSequenceIds);
		if (event.shiftKey && sequenceSelectionAnchorId) {
			const from = sequenceStore.compositions.findIndex(
				(candidate) => candidate.id === sequenceSelectionAnchorId
			);
			const to = sequenceStore.compositions.findIndex((candidate) => candidate.id === sequence.id);
			if (from >= 0 && to >= 0) {
				const start = Math.min(from, to);
				const end = Math.max(from, to);
				if (!event.metaKey && !event.ctrlKey) next.clear();
				for (const candidate of sequenceStore.compositions.slice(start, end + 1)) {
					next.add(candidate.id);
				}
			}
			if (!event.metaKey && !event.ctrlKey) clearMediaSelection();
		} else if (event.metaKey || event.ctrlKey) {
			if (next.has(sequence.id)) next.delete(sequence.id);
			else next.add(sequence.id);
		} else {
			next.clear();
			next.add(sequence.id);
			clearMediaSelection();
			void openSequence(sequence.id);
		}
		selectedSequenceIds = next;
		sequenceSelectionAnchorId = sequence.id;
		assetSelectionController.focus();
	}

	function prepareSequenceContextSelection(sequenceId: string): void {
		if (selectedSequenceIds.has(sequenceId)) return;
		selectedSequenceIds = new Set([sequenceId]);
		sequenceSelectionAnchorId = sequenceId;
		clearMediaSelection();
	}
	$effect(() => {
		const revision = mediaPool.thumbnailRevision;
		const ids = mediaPool.order.filter((id) => mediaPool.entry(id)?.status === 'ready');
		untrack(() => thumbnails.sync(ids, revision));
	});

	let hydratedTranscriptIds = new Set<string>();
	$effect(() => {
		const mediaIds = [...mediaPool.order];
		untrack(() => {
			const present = new Set(mediaIds);
			for (const id of hydratedTranscriptIds) {
				if (!present.has(id)) hydratedTranscriptIds.delete(id);
			}
			for (const mediaId of mediaIds) {
				if (hydratedTranscriptIds.has(mediaId)) continue;
				const media = mediaPool.get(mediaId);
				// Skip images, fonts and audio-less clips so importing 100 photos does zero transcript I/O.
				if (
					!media ||
					(!media.mimeType.startsWith('audio/') && !media.mimeType.startsWith('video/')) ||
					media.hasAudio === false
				) {
					continue;
				}
				hydratedTranscriptIds.add(mediaId);
				void transcriptionService.hydrateSourceTranscript(mediaId).catch(() => undefined);
			}
		});
	});

	interface SequenceThumbnailRequest {
		id: string;
		signature: string;
	}

	async function syncSequenceThumbnails(
		requests: readonly SequenceThumbnailRequest[]
	): Promise<void> {
		const generation = ++sequenceThumbnailGeneration;
		const entries = await Promise.all(
			requests.map(
				async ({ id, signature }) =>
					[id, await compoundThumbnailService.getThumbnailUrl(id, signature)] as const
			)
		);
		if (generation !== sequenceThumbnailGeneration) return;
		sequenceThumbnailUrls = Object.fromEntries(
			entries.filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
		);
	}

	$effect(() => {
		const compositions = sequenceStore.compositions;
		const compositionsById = new Map(
			compositions.map((composition) => [composition.id, composition])
		);
		const requests = compositions.map((composition) => ({
			id: composition.id,
			signature: compoundThumbnailSignature(composition.id, compositionsById)
		}));
		untrack(() => void syncSequenceThumbnails(requests));
	});

	onDestroy(() => {
		sequenceThumbnailGeneration += 1;
		compoundThumbnailService.clearAll();
		thumbnails.dispose();
		clearActiveMediaDrag();
	});

	function startMediaDrag(event: DragEvent, media: MediaMetadata): void {
		if (!event.dataTransfer) return;
		writeMediaDragData(event.dataTransfer, mediaDragData('media', media.id, media.fileName));
	}

	function startCompositionDrag(event: DragEvent, composition: SubComposition): void {
		if (!event.dataTransfer) return;
		writeMediaDragData(
			event.dataTransfer,
			mediaDragData('composition', composition.id, composition.name)
		);
	}

	const placeAt = {
		playhead: insertMediaAtPlayhead,
		end: insertMediaAtSequenceEnd,
		next: insertMediaInOrder
	};

	function addMedia(media: MediaMetadata, destination: keyof typeof placeAt): void {
		mediaPlacement.cancel();
		editorSession.pausePlayback();
		editorSelection.selectItem(placeAt[destination](media));
		editorSession.syncTimelineClock();
		editorSession.scheduleAutosave();
	}

	/**
	 * "+" places on the targeted track at once: at the playhead, or after the
	 * last clip when one already starts there. From the
	 * keyboard (a click with no pointer) it starts placement mode instead, so
	 * the arrows choose the spot before Enter.
	 */
	function placeMedia(event: MouseEvent, media: MediaMetadata): void {
		if (event.detail === 0) mediaPlacement.begin(mediaDragData('media', media.id, media.fileName));
		else addMedia(media, 'next');
	}

	function addSelectedMedia(): void {
		if (selectedReadyMedia.length === 0) return;
		mediaPlacement.cancel();
		editorSession.pausePlayback();
		const placedIds = selectedReadyMedia.map((media) => insertMediaInOrder(media));
		handleBatchPlaced(placedIds);
		clearAssetSelection();
	}

	let infoMediaId = $state<string | null>(null);
	let infoOpen = $state(false);
	let infoAnchor = $state<HTMLElement | null>(null);
	let renameTargetId = $state<string | null>(null);
	let renameOpen = $state(false);
	const infoMedia = $derived(infoMediaId ? mediaPool.get(infoMediaId) : undefined);
	const renameTarget = $derived(renameTargetId ? mediaPool.get(renameTargetId) : undefined);

	function mediaCardElement(mediaId: string): HTMLElement | null {
		return document.querySelector<HTMLElement>(`[data-asset-media-id="${CSS.escape(mediaId)}"]`);
	}

	function openMediaInfo(mediaId: string): void {
		infoAnchor = mediaCardElement(mediaId);
		infoMediaId = mediaId;
		infoOpen = true;
	}

	function beginMediaRename(mediaId: string): void {
		renameTargetId = mediaId;
		renameOpen = true;
	}

	async function commitMediaRename(name: string): Promise<void> {
		if (!renameTargetId) return;
		await renameMedia(renameTargetId, name, renameCloudMedia);
		editorSession.scheduleAutosave();
	}

	function openSplitScreen(targetMedia: readonly MediaMetadata[]): void {
		const ids = targetMedia.filter(isVisualMedia).map((entry) => entry.id);
		if (ids.length === 0) return;
		splitScreenMediaIds = ids;
		splitScreenOpen = true;
	}

	function openPhotoSlideshow(targetMedia: readonly MediaMetadata[]): void {
		const ids = targetMedia
			.filter((entry) => entry.tags.includes('image') || entry.mimeType.startsWith('image/'))
			.map((entry) => entry.id);
		if (ids.length === 0) return;
		slideshowMediaIds = ids;
		slideshowOpen = true;
	}

	function handleBatchPlaced(placedIds: string[]): void {
		if (placedIds.length > 0) editorSelection.selectItems(placedIds);
		editorSession.syncTimelineClock();
		editorSession.scheduleAutosave();
	}

	/** Adds the selected recordings at the playhead, lined up by what they heard. */
	function syncSelectedMedia(): void {
		void editorCommands.invoke('media.addSynced', { mediaIds: syncableMediaIds });
	}

	/** The one action list behind a media card's "..." button and its right-click menu. */
	function mediaMenu(media: MediaMetadata, issue: MediaSourceIssue | undefined): MediaMenuEntry[] {
		const id = media.id;
		const inSelection = selectedMediaIds.has(id);
		const visualTargets =
			inSelection && selectedVisualMedia.length > 1 ? selectedVisualMedia : [media];
		const photoTargets =
			inSelection && selectedPhotoMedia.length > 1
				? selectedPhotoMedia
				: media.tags.includes('image') || media.mimeType.startsWith('image/')
					? [media]
					: [];
		const showSplitEntry =
			visualTargets.length >= 2 ||
			(visualTargets.length === 1 &&
				isVisualMedia(visualTargets[0]!) &&
				hasCanvasAspectMismatch(
					visualTargets[0]!.width,
					visualTargets[0]!.height,
					sequenceStore.activeWidth,
					sequenceStore.activeHeight
				));
		const entries: MediaMenuEntry[] = [
			{
				kind: 'item',
				id: 'playhead',
				label: m.video_editor_stock_add_playhead(),
				icon: { kind: 'theme', role: 'add' },
				disabled: Boolean(issue),
				run: () => addMedia(media, 'playhead')
			},
			{
				kind: 'item',
				id: 'end',
				label: m.video_editor_add_sequence_end(),
				icon: { kind: 'theme', role: 'add' },
				disabled: Boolean(issue),
				run: () => addMedia(media, 'end')
			},
			...(showSplitEntry
				? [
						{
							kind: 'item' as const,
							id: 'split-screen',
							label: `${m.video_editor_layout_add_split_screen()}…`,
							icon: { kind: 'theme' as const, role: 'layout' as const },
							disabled: Boolean(issue),
							run: () => openSplitScreen(visualTargets)
						}
					]
				: []),
			...(photoTargets.length > 0
				? [
						{
							kind: 'item' as const,
							id: 'photo-slideshow',
							label: `${m.video_editor_slideshow_add()}…`,
							icon: { kind: 'theme' as const, role: 'image-add' as const },
							disabled: Boolean(issue),
							run: () => openPhotoSlideshow(photoTargets)
						}
					]
				: []),
			{
				kind: 'item',
				id: 'source',
				label: m.video_editor_media_open_source(),
				icon: { kind: 'protected', role: 'media-video' },
				disabled: Boolean(issue),
				run: () => onsourceopen(id)
			},
			...(selectedMediaIds.has(id) && canMakeMulticam
				? [
						{
							kind: 'item' as const,
							id: 'multicam',
							label: m.video_editor_multicam_make(),
							icon: { kind: 'protected' as const, role: 'media-video' as const },
							run: makeMulticam
						}
					]
				: []),
			{ kind: 'separator', id: 'sep-file' },
			{
				kind: 'item',
				id: 'info',
				label: m.video_editor_media_info(),
				icon: { kind: 'protected', role: 'info' },
				run: () => openMediaInfo(id)
			},
			{
				kind: 'item',
				id: 'rename',
				label: m.common_rename(),
				icon: { kind: 'theme', role: 'edit' },
				run: () => beginMediaRename(id)
			}
		];
		if (selectedMediaIds.has(id) && syncableMediaIds.length > 1)
			entries.push({
				kind: 'item',
				id: 'sync-sound',
				label: m.video_editor_sync_by_sound(),
				icon: { kind: 'protected', role: 'editor-skim' },
				run: syncSelectedMedia
			});
		if (issue?.kind === 'permission')
			entries.push({
				kind: 'item',
				id: 'grant',
				label: m.video_editor_media_recovery_grant(),
				icon: { kind: 'theme', role: 'link' },
				disabled: recoveryBusyIds.has(id),
				run: () => void grantSourceAccess(media)
			});
		if (onfindclips && canTranscribeMedia(media))
			entries.push({
				kind: 'item',
				id: 'find-clips',
				label: m.video_editor_find_clips_action(),
				icon: { kind: 'theme', role: 'sparkles' },
				disabled: Boolean(issue),
				run: () => onfindclips(media)
			});
		if (media.storageType !== 'cloud')
			entries.push({
				kind: 'item',
				id: 'relink',
				label: m.video_editor_media_relink(),
				icon: { kind: 'theme', role: 'search' },
				disabled: recoveryBusyIds.has(id),
				run: () => void locateSourceFile(media)
			});

		const enhance: MediaMenuEntry[] = [];
		if (canTranscribeMedia(media)) {
			const task = transcriptionService.sourceTranscriptionTask(id);
			enhance.push({
				kind: 'item',
				id: 'transcribe',
				label: sourceTranscriptActionLabel(id),
				icon:
					task?.status === 'cancelling'
						? { kind: 'protected', role: 'loading', spin: true }
						: task
							? { kind: 'theme', role: 'close' }
							: { kind: 'protected', role: 'editor-captions' },
				disabled:
					Boolean(issue) ||
					task?.status === 'cancelling' ||
					transcriptionService.sourceTranscriptStatus(id) === 'loading' ||
					(!task && otherMediaProcessingForTranscript(id)),
				run: () => void runSourceTranscriptAction(media)
			});
			if (transcriptionService.sourceTranscriptStatus(id) === 'ready' && !task)
				enhance.push({
					kind: 'item',
					id: 'remove-transcript',
					label: m.video_editor_source_transcript_delete(),
					icon: { kind: 'theme', role: 'delete' },
					destructive: true,
					run: () => void removeSourceTranscript(media)
				});
		}
		if (canExtractEmbeddedSubtitles(media))
			enhance.push({
				kind: 'item',
				id: 'subtitles',
				label: m.video_editor_extract_embedded_subtitles(),
				icon: { kind: 'protected', role: 'editor-captions' },
				disabled: Boolean(issue),
				run: () => openSubtitlePicker(media)
			});
		if (isSceneAnalyzableMedia(media))
			enhance.push({
				kind: 'item',
				id: 'scenes',
				label: sceneAnalysisLabel(media),
				icon: sceneBrowser.progress(id)
					? { kind: 'theme', role: 'close' }
					: { kind: 'theme', role: 'sparkles' },
				disabled: Boolean(issue) || (mediaProcessing(id) && !sceneBrowser.progress(id)),
				run: () => void analyzeMedia(media)
			});
		if (canGenerateProxy(media))
			enhance.push({
				kind: 'item',
				id: 'proxy',
				label: proxyActionLabel(media),
				icon: { kind: 'protected', role: 'media-video' },
				disabled:
					Boolean(issue) ||
					proxyTask(id)?.status === 'cancelling' ||
					(!proxyTask(id) && otherMediaProcessing(id)),
				run: () => runProxyAction(media)
			});
		if (enhance.length > 0)
			entries.push(
				{ kind: 'separator', id: 'sep-enhance' },
				{
					kind: 'submenu',
					id: 'enhance',
					label: m.video_editor_enhance(),
					icon: { kind: 'theme', role: 'sparkles' },
					items: enhance
				}
			);
		entries.push(
			{ kind: 'separator', id: 'sep-delete' },
			{
				kind: 'item',
				id: 'delete',
				label: m.common_delete(),
				icon: { kind: 'theme', role: 'delete' },
				destructive: true,
				disabled: mediaProcessing(id),
				run: () =>
					selectedMediaIds.has(id) && selectedAssetCount > 1
						? confirmSelectedAssetDelete()
						: confirmMediaDelete(media)
			}
		);
		return entries;
	}

	function groupLabel(kind: MediaLibraryKind): string {
		switch (kind) {
			case 'video':
				return m.common_video();
			case 'audio':
				return m.common_audio();
			case 'image':
				return m.common_images();
			case 'lottie':
				return m.video_editor_animations();
			default:
				return m.video_editor_media_filter_other();
		}
	}

	function changeFilter(value: string | undefined): void {
		if (
			value === 'all' ||
			value === 'video' ||
			value === 'audio' ||
			value === 'image' ||
			value === 'lottie'
		) {
			filter = value;
		}
	}

	function changeSort(value: string | undefined): void {
		if (
			value === 'added' ||
			value === 'recorded' ||
			value === 'name' ||
			value === 'duration' ||
			value === 'size'
		) {
			sort = value;
		}
	}

	async function importUrl(url: string): Promise<void> {
		let id: string;
		try {
			id = await importMediaFromUrl(url, {
				projectId,
				storageMode: 'copy',
				onUnsupportedAudio,
				importAsset: importProjectAsset
			});
		} catch (error) {
			if (error instanceof MediaImportCancelledError) return;
			throw error;
		}
		const imported = mediaPool.get(id);
		showToast(m.video_editor_project_imported({ name: imported?.fileName ?? id }), 'success');
	}

	function mediaProcessing(mediaId: string): boolean {
		return Boolean(
			recoveryBusyIds.has(mediaId) ||
			mediaTasks.get(mediaTaskId('upscale', mediaId)) ||
			mediaTasks.get(mediaTaskId('frame-interpolation', mediaId)) ||
			mediaTasks.get(mediaTaskId('scene-analysis', mediaId)) ||
			mediaTasks.get(mediaTaskId('proxy', mediaId)) ||
			transcriptionService.sourceTranscriptionTask(mediaId)
		);
	}

	function sourceIssue(mediaId: string): MediaSourceIssue | undefined {
		return sourceIssuesByMediaId.get(mediaId);
	}

	function sourceIssueLabel(issue: MediaSourceIssue): string {
		switch (issue.kind) {
			case 'permission':
				return m.video_editor_media_recovery_permission();
			case 'changed':
				return m.video_editor_media_recovery_changed();
			default:
				return m.video_editor_media_recovery_missing();
		}
	}

	function setRecoveryBusy(mediaId: string, busy: boolean): void {
		const next = new Set(recoveryBusyIds);
		if (busy) next.add(mediaId);
		else next.delete(mediaId);
		recoveryBusyIds = next;
	}

	async function grantSourceAccess(media: MediaMetadata): Promise<void> {
		if (recoveryBusyIds.has(media.id)) return;
		setRecoveryBusy(media.id, true);
		try {
			if (!(await requestSourceAccess(media))) {
				showToast(m.video_editor_media_recovery_access_denied(), 'error');
				return;
			}
			await mediaRecovery.refresh();
			showToast(m.video_editor_media_recovery_restored({ name: media.fileName }), 'success');
		} catch (error) {
			processFailure(media, error);
		} finally {
			setRecoveryBusy(media.id, false);
		}
	}

	async function locateSourceFile(media: MediaMetadata): Promise<void> {
		if (recoveryBusyIds.has(media.id)) return;
		setRecoveryBusy(media.id, true);
		try {
			const handle = await pickSourceHandle();
			if (!handle) return;
			const restored = await relinkSourceMedia(media, handle);
			await mediaRecovery.refresh();
			showToast(m.video_editor_media_recovery_restored({ name: restored.fileName }), 'success');
		} catch (error) {
			processFailure(media, error);
		} finally {
			setRecoveryBusy(media.id, false);
		}
	}

	function otherMediaProcessingForTranscript(mediaId: string): boolean {
		return Boolean(
			recoveryBusyIds.has(mediaId) ||
			mediaTasks.get(mediaTaskId('upscale', mediaId)) ||
			mediaTasks.get(mediaTaskId('frame-interpolation', mediaId)) ||
			mediaTasks.get(mediaTaskId('scene-analysis', mediaId)) ||
			mediaTasks.get(mediaTaskId('proxy', mediaId))
		);
	}

	function sourceTranscriptActionLabel(mediaId: string): string {
		const task = transcriptionService.sourceTranscriptionTask(mediaId);
		if (task?.status === 'cancelling') return m.compose_ai_cancelling();
		if (task) return m.video_editor_transcribe_cancel();
		const status = transcriptionService.sourceTranscriptStatus(mediaId);
		if (status === 'loading') return m.video_editor_source_transcript_loading();
		return status === 'ready'
			? m.video_editor_source_transcript_refresh()
			: m.video_editor_source_transcript_generate();
	}

	async function runSourceTranscriptAction(media: MediaMetadata): Promise<void> {
		const task = transcriptionService.sourceTranscriptionTask(media.id);
		if (task) {
			transcriptionService.cancelForMedia(media.id);
			return;
		}
		try {
			await transcriptionService.enqueueMedia(media.id, defaultTranscriptionSelection());
			showToast(m.video_editor_source_transcript_ready({ name: media.fileName }), 'success');
		} catch (error) {
			processFailure(media, error);
		}
	}

	async function removeSourceTranscript(media: MediaMetadata): Promise<void> {
		try {
			await transcriptionService.deleteMediaTranscript(media.id);
			showToast(m.video_editor_source_transcript_deleted({ name: media.fileName }), 'success');
		} catch (error) {
			processFailure(media, error);
		}
	}

	function canGenerateProxy(media: MediaMetadata): boolean {
		return media.mimeType.startsWith('video/') || media.tags.includes('video');
	}

	function mediaProxy(mediaId: string): Blob | null {
		return cachedProxy(mediaId);
	}

	function proxyTask(mediaId: string) {
		return mediaTasks.get(mediaTaskId('proxy', mediaId));
	}

	function otherMediaProcessing(mediaId: string): boolean {
		return Boolean(
			recoveryBusyIds.has(mediaId) ||
			mediaTasks.get(mediaTaskId('upscale', mediaId)) ||
			mediaTasks.get(mediaTaskId('frame-interpolation', mediaId)) ||
			mediaTasks.get(mediaTaskId('scene-analysis', mediaId)) ||
			transcriptionService.sourceTranscriptionTask(mediaId)
		);
	}

	async function generateProxy(media: MediaMetadata): Promise<void> {
		try {
			await generateMediaProxy(media);
			showToast(m.video_editor_proxy_done(), 'success');
		} catch (error) {
			processFailure(media, error);
		}
	}

	function removeProxy(media: MediaMetadata): void {
		const proxy = mediaProxy(media.id);
		if (!proxy || !clearProxyCache(media.id)) return;
		showToast(m.video_editor_proxy_removed({ size: formatMediaBytes(proxy.size) }), 'success');
	}

	function runProxyAction(media: MediaMetadata): void {
		const task = proxyTask(media.id);
		if (task) {
			mediaTasks.cancel(task.id);
			return;
		}
		if (mediaProxy(media.id)) {
			removeProxy(media);
			return;
		}
		void generateProxy(media);
	}

	function proxyActionLabel(media: MediaMetadata): string {
		const task = proxyTask(media.id);
		if (task?.status === 'cancelling') return m.compose_ai_cancelling();
		if (task) return m.video_editor_proxy_cancel();
		return mediaProxy(media.id) ? m.video_editor_proxy_remove() : m.video_editor_proxy_generate();
	}

	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- caught exceptions are untyped; toUserMessage narrows them.
	function processFailure(media: MediaMetadata, error: unknown): void {
		if (isAbortError(error)) return;
		showToast(
			toUserMessage(error, m.video_editor_media_process_failed({ name: media.fileName })),
			'error'
		);
	}

	function sceneAnalysisLabel(media: MediaMetadata): string {
		if (sceneBrowser.progress(media.id)) return m.video_editor_media_cancel_ai_analysis();
		return sceneBrowser.analysis(media.id)
			? m.video_editor_media_reanalyze_ai()
			: m.video_editor_media_analyze_ai();
	}

	async function analyzeMedia(media: MediaMetadata): Promise<void> {
		if (sceneBrowser.progress(media.id)) {
			sceneBrowser.cancel(media.id);
			return;
		}
		try {
			const analysis = await sceneBrowser.analyze(media, Boolean(sceneBrowser.analysis(media.id)));
			showToast(
				m.video_editor_media_analysis_done({
					name: media.fileName,
					count: analysis.scenes.length
				}),
				'success'
			);
		} catch (error) {
			processFailure(media, error);
		}
	}

	function confirmMediaDelete(media: MediaMetadata): void {
		deleteTargets = [];
		mediaDeleteTargets = [media];
		mediaDeletePlan = planMediaDeletion(sequenceStore.projectTimeline(), [media.id]);
		mediaDeleteDialogOpen = true;
	}

	function confirmSelectedMediaDelete(): void {
		if (selectedMedia.length === 0) return;
		deleteTargets = [];
		mediaDeleteTargets = [...selectedMedia];
		mediaDeletePlan = planMediaDeletion(
			sequenceStore.projectTimeline(),
			mediaDeleteTargets.map((media) => media.id)
		);
		mediaDeleteDialogOpen = true;
	}

	async function generateSelectedProxies(): Promise<void> {
		await Promise.all(selectedProxyMedia.map((media) => generateProxy(media)));
	}

	async function deleteConfirmedMedia(): Promise<{ ok: boolean; message?: string }> {
		const targets = [...mediaDeleteTargets];
		const sequenceTargets = [...deleteTargets];
		if (targets.length === 0) return { ok: false, message: m.video_editor_media_delete_failed() };
		const originalSequenceId = sequenceStore.activeSequenceId;
		const beforeProject = sequenceStore.projectTimeline();
		const beforeResolution = sequenceStore.rootResolution;
		const plan = planMediaDeletion(
			beforeProject,
			targets.map((media) => media.id)
		);
		const before = captureSnapshot();
		mediaDeletePlan = plan;
		let projectSaved = false;
		let sequencesDeleted = false;
		try {
			editorSession.pausePlayback();
			removePlannedMediaReferences(plan);
			if (sequenceTargets.length > 0) {
				const removedSequences = deleteSequences(sequenceTargets.map((sequence) => sequence.id));
				if (removedSequences.length !== sequenceTargets.length) {
					throw new UserFacingError(m.video_editor_sequence_delete_failed());
				}
				sequencesDeleted = true;
			}
			editorSession.syncTimelineClock();
			await editorSession.saveNow();
			projectSaved = true;
			const failed: MediaMetadata[] = [];
			for (const target of targets) {
				try {
					await deleteProjectMedia(projectId, target.id);
					clearProxyCache(target.id);
					void clearAgentAnalysisCache(target.id);
					sceneBrowser.forget(target.id);
					mediaPool.remove(target.id);
				} catch {
					failed.push(target);
				}
			}
			commandHistory.clearHistory();
			for (const sequence of sequenceTargets) compoundThumbnailService.clear(sequence.id);
			selectedSequenceIds = new Set(
				[...selectedSequenceIds].filter(
					(id) => !sequenceTargets.some((sequence) => sequence.id === id)
				)
			);
			deleteTargets = [];
			deleteReferenceCount = 0;
			if (failed.length > 0) {
				selectedMediaIds = new Set(failed.map((media) => media.id));
				selectionAnchorId = failed[0]?.id ?? null;
				mediaDeleteTargets = failed;
				mediaDeletePlan = planMediaDeletion(
					sequenceStore.projectTimeline(),
					failed.map((media) => media.id)
				);
				return {
					ok: false,
					message: (sequenceTargets.length > 0
						? m.video_editor_assets_delete_batch_partial
						: m.video_editor_media_delete_batch_partial)({
						deleted: targets.length - failed.length + sequenceTargets.length,
						failed: failed.length
					})
				};
			}
			showToast(
				sequenceTargets.length > 0
					? m.video_editor_assets_deleted_batch({
							count: targets.length + sequenceTargets.length
						})
					: targets.length === 1
						? m.video_editor_media_deleted({ name: targets[0]!.fileName })
						: m.video_editor_media_deleted_batch({ count: targets.length }),
				'success'
			);
			clearAssetSelection();
			mediaDeleteTargets = [];
			mediaDeletePlan = null;
			return { ok: true };
		} catch (error) {
			if (!projectSaved) {
				if (sequencesDeleted && commandHistory.getLastCommandType() === 'DELETE_SEQUENCES') {
					commandHistory.undo();
				}
				restoreSnapshot(before);
				if (sequencesDeleted) {
					sequenceStore.load(beforeProject, beforeResolution);
					if (originalSequenceId) sequenceStore.switchTo(originalSequenceId);
					commandHistory.setActiveContext(originalSequenceId);
				}
				editorSession.syncTimelineClock();
			}
			return {
				ok: false,
				message: toUserMessage(error, m.video_editor_media_delete_failed())
			};
		}
	}

	async function openSequence(id: string): Promise<void> {
		const result = await editorCommands.invoke('sequence.open', { compositionId: id });
		if (result.ok) onsequenceopen();
	}

	function placeSequence(sequence: SubComposition): void {
		mediaPlacement.begin(mediaDragData('composition', sequence.id, sequence.name));
	}

	function duplicateComposition(sequence: SubComposition): void {
		const duplicateId = duplicateSequence(
			sequence.id,
			m.image_editor_layer_copy_name({ name: sequence.name })
		);
		if (!duplicateId) {
			showToast(m.video_editor_sequence_duplicate_failed(), 'error');
			return;
		}
		editorSession.scheduleAutosave();
		const duplicate = sequenceStore.compositionById.get(duplicateId);
		showToast(
			m.video_editor_sequence_duplicated({ name: duplicate?.name ?? sequence.name }),
			'success'
		);
	}

	async function beginSequenceRename(sequence: SubComposition): Promise<void> {
		editingSequenceId = sequence.id;
		sequenceNameDraft = sequence.name;
		sequenceRenameCancelled = false;
		await tick();
		sequenceRenameInput?.focus();
		sequenceRenameInput?.select();
	}

	function cancelSequenceRename(): void {
		sequenceRenameCancelled = true;
		editingSequenceId = null;
	}

	function commitSequenceRename(sequence: SubComposition): void {
		if (sequenceRenameCancelled) {
			sequenceRenameCancelled = false;
			return;
		}
		if (
			sequenceNameDraft.trim() !== sequence.name &&
			renameSequence(sequence.id, sequenceNameDraft)
		) {
			editorSession.scheduleAutosave();
		}
		editingSequenceId = null;
	}

	function confirmSequenceDelete(sequence: SubComposition): void {
		mediaDeleteTargets = [];
		mediaDeletePlan = null;
		deleteTargets = [sequence];
		deleteReferenceCount = sequenceDeletionImpact(sequence.id).totalReferenceCount;
		deleteDialogOpen = true;
	}

	function confirmSelectedSequenceDelete(): void {
		if (selectedSequences.length === 0) return;
		mediaDeleteTargets = [];
		mediaDeletePlan = null;
		deleteTargets = [...selectedSequences];
		deleteReferenceCount = sequenceDeletionImpactFor(
			deleteTargets.map((sequence) => sequence.id)
		).totalReferenceCount;
		deleteDialogOpen = true;
	}

	function confirmSelectedAssetDelete(): void {
		if (selectedMedia.length > 0 && selectedSequences.length > 0) {
			mediaDeleteTargets = [...selectedMedia];
			mediaDeletePlan = planMediaDeletion(
				sequenceStore.projectTimeline(),
				mediaDeleteTargets.map((media) => media.id)
			);
			deleteTargets = [...selectedSequences];
			deleteReferenceCount = sequenceDeletionImpactFor(
				deleteTargets.map((sequence) => sequence.id)
			).totalReferenceCount;
			mediaDeleteDialogOpen = true;
			return;
		}
		if (selectedMedia.length > 0) {
			confirmSelectedMediaDelete();
			return;
		}
		confirmSelectedSequenceDelete();
	}

	async function deleteConfirmedSequences(): Promise<{ ok: boolean; message?: string }> {
		const targets = [...deleteTargets];
		if (targets.length === 0) {
			return { ok: false, message: m.video_editor_sequence_delete_failed() };
		}
		editorSession.pausePlayback();
		const removed = deleteSequences(targets.map((target) => target.id));
		if (removed.length !== targets.length) {
			return { ok: false, message: m.video_editor_sequence_delete_failed() };
		}
		editorSession.syncTimelineClock();
		try {
			await editorSession.saveNow();
		} catch (error) {
			commandHistory.undo();
			editorSession.syncTimelineClock();
			return {
				ok: false,
				message: toUserMessage(error, m.video_editor_sequence_delete_failed())
			};
		}
		for (const target of targets) compoundThumbnailService.clear(target.id);
		selectedSequenceIds = new Set([...selectedSequenceIds].filter((id) => !removed.includes(id)));
		if (sequenceSelectionAnchorId && removed.includes(sequenceSelectionAnchorId)) {
			sequenceSelectionAnchorId = null;
		}
		showToast(
			targets.length === 1
				? m.video_editor_sequence_deleted({ name: targets[0]!.name })
				: m.video_editor_sequence_deleted_batch({ count: targets.length }),
			'success'
		);
		deleteTargets = [];
		deleteReferenceCount = 0;
		return { ok: true };
	}

	function mediaDeleteDialogTitle(): string {
		if (deleteTargets.length > 0) {
			return m.video_editor_assets_delete_batch_title({
				count: mediaDeleteTargets.length + deleteTargets.length
			});
		}
		if (mediaDeleteTargets.length === 1) {
			return m.theme_library_delete_title({
				name: mediaDeleteTargets[0]?.fileName ?? ''
			});
		}
		return m.video_editor_media_delete_batch_title({ count: mediaDeleteTargets.length });
	}

	function mediaDeleteDialogDescription(): string {
		const mediaReferences = mediaDeletePlan?.totalReferenceCount ?? 0;
		if (deleteTargets.length > 0) {
			const referenceCount = mediaReferences + deleteReferenceCount;
			if (referenceCount === 0) return m.video_editor_assets_delete_unused();
			if (referenceCount === 1) return m.video_editor_assets_delete_reference();
			return m.video_editor_assets_delete_references({ count: referenceCount });
		}
		if (mediaReferences === 0) return m.video_editor_media_delete_unused();
		if (mediaReferences === 1) return m.video_editor_media_delete_reference();
		return m.video_editor_media_delete_references({ count: mediaReferences });
	}

	function openSubtitlePicker(media: MediaMetadata): void {
		onextractsubtitles(media);
	}
</script>

<div
	class="relative min-h-0 flex-1 overflow-y-auto px-2 pb-2 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--video-editor-focus)]"
	role="region"
	aria-label={m.video_editor_assets()}
	tabindex="-1"
	data-testid="asset-selection-surface"
	use:assetSelectionSurfaceAction
>
	<div
		class="pointer-events-none absolute z-20 rounded-sm border border-selection bg-selection/12 shadow-sm"
		data-asset-marquee
		aria-hidden="true"
		hidden
	></div>
	<div
		class="sticky top-0 z-10 -mx-2 space-y-1 border-b border-border bg-card px-2 pb-2"
		data-marquee-ignore
	>
		<div class="flex items-center gap-1.5">
			<label class="relative min-w-0 flex-1">
				<span class="sr-only">{m.image_editor_search_media()}</span>
				<ThemeIcon
					role="search"
					class="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
				/>
				<Input
					type="search"
					bind:value={query}
					placeholder={m.image_editor_search_media()}
					class="h-8 w-full rounded-md border border-field-border bg-field ps-7 pe-2 text-xs text-field-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
				/>
			</label>
			{#if onimport}
				<div class="flex shrink-0">
					<Button
						type="button"
						variant="outline"
						size="icon-xs"
						class="rounded-e-none border-e-0"
						aria-label={m.video_editor_import_media()}
						onclick={onimport}
					>
						<ThemeIcon role="upload" class="size-3.5" />
					</Button>
					<DropdownMenu.Root>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									type="button"
									variant="outline"
									size="icon-xs"
									class="rounded-s-none px-1"
									aria-label={m.video_editor_media_add_menu()}
								>
									<ThemeIcon role="chevron-down" class="size-3.5" />
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
						<DropdownMenu.Content class="video-editor-theme w-48" align="end">
							<DropdownMenu.Item onclick={onimport}>
								<ThemeIcon role="upload" class="size-4" />
								{m.video_editor_media_add_files()}
							</DropdownMenu.Item>
							{#if onimportfolder}
								<DropdownMenu.Item onclick={onimportfolder}>
									<ThemeIcon role="folder" class="size-4" />
									{m.video_editor_saved_exports_folder()}
								</DropdownMenu.Item>
							{/if}
							<DropdownMenu.Item onclick={() => (urlImportOpen = true)}>
								<ThemeIcon role="link" class="size-4" />
								{m.video_editor_media_import_url()}
							</DropdownMenu.Item>
							{#if onrecord}
								<DropdownMenu.Item onclick={onrecord}>
									<ProtectedIcon icon="editor-record" class="size-4" />
									{m.video_editor_record()}
								</DropdownMenu.Item>
							{/if}
							{#if onstock}
								<DropdownMenu.Item onclick={onstock}>
									<ThemeIcon role="image-add" class="size-4" />
									{m.video_editor_stock_assets()}
								</DropdownMenu.Item>
							{/if}
						</DropdownMenu.Content>
					</DropdownMenu.Root>
				</div>
			{:else}
				<Button
					type="button"
					variant="outline"
					size="icon-xs"
					aria-label={m.video_editor_media_import_url()}
					onclick={() => (urlImportOpen = true)}
				>
					<ThemeIcon role="link" class="size-3.5" />
				</Button>
			{/if}
			<Popover.Root>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							type="button"
							variant="outline"
							size="icon-xs"
							aria-label={m.video_editor_media_view()}
							data-media-view-options
						>
							<ThemeIcon role="settings" class="size-3.5" />
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content align="end" class="video-editor-theme w-56 space-y-2">
					<div class="space-y-1">
						<span class="block px-1 text-xs text-muted-foreground">
							{m.video_editor_media_filter()}
						</span>
						<Select.Root type="single" value={filter} onValueChange={changeFilter}>
							<Select.Trigger
								aria-label={m.video_editor_media_filter()}
								class="h-[25px]! w-full! rounded-md! border-field-border! bg-field! px-1.5! py-0! text-xs! text-field-foreground! shadow-none! hover:translate-y-0! hover:bg-field-hover! aria-expanded:translate-y-0!"
							>
								{filter === 'all'
									? m.common_all_media()
									: filter === 'video'
										? m.common_video()
										: filter === 'audio'
											? m.common_audio()
											: filter === 'image'
												? m.common_images()
												: m.video_editor_animations()}
							</Select.Trigger>
							<Select.Content
								class="video-editor-theme rounded-md! border-border! bg-popover! text-popover-foreground! shadow-lg!"
							>
								<Select.Item value="all">{m.common_all_media()}</Select.Item>
								<Select.Item value="video">{m.common_video()}</Select.Item>
								<Select.Item value="audio">{m.common_audio()}</Select.Item>
								<Select.Item value="image">{m.common_images()}</Select.Item>
								<Select.Item value="lottie">{m.video_editor_animations()}</Select.Item>
							</Select.Content>
						</Select.Root>
					</div>
					<div class="space-y-1">
						<span class="block px-1 text-xs text-muted-foreground">
							{m.video_editor_media_sort()}
						</span>
						<Select.Root type="single" value={sort} onValueChange={changeSort}>
							<Select.Trigger
								aria-label={m.video_editor_media_sort()}
								class="h-[25px]! w-full! rounded-md! border-field-border! bg-field! px-1.5! py-0! text-xs! text-field-foreground! shadow-none! hover:translate-y-0! hover:bg-field-hover! aria-expanded:translate-y-0!"
							>
								{sort === 'added'
									? m.video_editor_media_sort_added()
									: sort === 'recorded'
										? m.video_editor_media_sort_recorded()
										: sort === 'name'
											? m.media_sort_name()
											: sort === 'duration'
												? m.common_duration()
												: m.video_editor_media_sort_size()}
							</Select.Trigger>
							<Select.Content
								class="video-editor-theme rounded-md! border-border! bg-popover! text-popover-foreground! shadow-lg!"
							>
								<Select.Item value="added">{m.video_editor_media_sort_added()}</Select.Item>
								<Select.Item value="recorded">{m.video_editor_media_sort_recorded()}</Select.Item>
								<Select.Item value="name">{m.media_sort_name()}</Select.Item>
								<Select.Item value="duration">{m.common_duration()}</Select.Item>
								<Select.Item value="size">{m.video_editor_media_sort_size()}</Select.Item>
							</Select.Content>
						</Select.Root>
					</div>
					<div class="flex items-center justify-between gap-2" data-editor-shortcuts-disabled>
						<span class="px-1 text-xs text-muted-foreground">{m.video_editor_media_view()}</span>
						<div
							class="segments flex shrink-0 rounded-md border border-border bg-muted [--thumb-fill:var(--selection)] [--thumb-shadow:none]"
							{@attach segments}
							role="group"
							aria-label={m.video_editor_media_view()}
						>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! {assetViewMode === 'grid'
									? 'text-selection-foreground hover:bg-transparent'
									: ''}"
								aria-label={m.media_grid_view()}
								aria-pressed={assetViewMode === 'grid'}
								onclick={() => editorSettings.set('mediaLibraryViewMode', 'grid')}
							>
								<ThemeIcon role="layout" class="size-3.5" />
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! {assetViewMode === 'list'
									? 'text-selection-foreground hover:bg-transparent'
									: ''}"
								aria-label={m.media_compact_view()}
								aria-pressed={assetViewMode === 'list'}
								onclick={() => editorSettings.set('mediaLibraryViewMode', 'list')}
							>
								<ThemeIcon role="layout" class="size-3.5" />
							</Button>
						</div>
					</div>
				</Popover.Content>
			</Popover.Root>
		</div>
		{#if mediaRecovery.scanning}
			<div
				class="flex items-center gap-1.5 rounded-md border border-border bg-muted px-1.5 py-1 text-xs text-muted-foreground"
				role="status"
				aria-live="polite"
			>
				<ProtectedIcon
					icon="loading"
					class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
				/>
				<span class="min-w-0 flex-1 truncate">{m.video_editor_media_health_scanning()}</span>
			</div>
		{:else if showHealthChip}
			<Tip label={m.video_editor_media_recovery_warning({ count: healthIssueTotal })}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="flex w-full items-center gap-1.5 rounded-md border border-warning/25 bg-warning/10 px-1.5 py-1 text-start text-xs text-warning-foreground hover:bg-warning/15 focus-visible:outline-2 focus-visible:outline-ring"
						aria-label={m.video_editor_media_recovery_warning({ count: healthIssueTotal })}
						onclick={() => mediaRecovery.show()}
					>
						<ProtectedIcon icon="warning" class="size-3.5 shrink-0" />
						<span class="min-w-0 flex-1 truncate tabular-nums">
							{m.video_editor_media_health_chip({
								missing: healthCounts.missing,
								proxies: healthCounts.proxyPending,
								codecs: healthCounts.unsupportedCodec
							})}
						</span>
						<ThemeIcon role="chevron-right" class="size-3.5 shrink-0" />
					</button>
				{/snippet}
			</Tip>
		{/if}
		{#if selectedAssetCount > 0}
			<div
				class="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted px-1.5 py-1"
				role="status"
				aria-label={m.common_selected({ count: selectedAssetCount })}
			>
				<span class="min-w-16 flex-1 truncate text-xs font-medium tabular-nums">
					{m.common_selected({ count: selectedAssetCount })}
				</span>
				{#if selectedReadyMedia.length > 0}
					<Tip label={m.video_editor_media_place()}>
						{#snippet trigger(props)}
							<Button
								{...props}
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! shrink-0"
								aria-label={m.video_editor_media_place()}
								data-media-place-selected
								onclick={addSelectedMedia}
							>
								<ThemeIcon role="add" class="size-3.5" />
							</Button>
						{/snippet}
					</Tip>
				{/if}
				{#if canSplitScreenSelection}
					<Tip label={m.video_editor_layout_add_split_screen()}>
						{#snippet trigger(props)}
							<Button
								{...props}
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! shrink-0"
								aria-label={m.video_editor_layout_add_split_screen()}
								data-media-split-screen
								onclick={() => openSplitScreen(selectedVisualMedia)}
							>
								<ThemeIcon role="layout" class="size-3.5" />
							</Button>
						{/snippet}
					</Tip>
				{/if}
				{#if selectedPhotoMedia.length > 0}
					<Tip label={m.video_editor_slideshow_add()}>
						{#snippet trigger(props)}
							<Button
								{...props}
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! shrink-0"
								aria-label={m.video_editor_slideshow_add()}
								data-media-photo-slideshow
								onclick={() => openPhotoSlideshow(selectedPhotoMedia)}
							>
								<ThemeIcon role="image-add" class="size-3.5" />
							</Button>
						{/snippet}
					</Tip>
				{/if}
				{#if syncableMediaIds.length > 1}
					<Tip label={m.video_editor_sync_by_sound()}>
						{#snippet trigger(props)}
							<Button
								{...props}
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! shrink-0"
								aria-label={m.video_editor_sync_by_sound()}
								onclick={syncSelectedMedia}
							>
								<ProtectedIcon icon="editor-skim" class="size-3.5" />
							</Button>
						{/snippet}
					</Tip>
				{/if}
				{#if canMakeMulticam}
					<Tip label={m.video_editor_multicam_make()}>
						{#snippet trigger(props)}
							<Button
								{...props}
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! shrink-0"
								aria-label={m.video_editor_multicam_make()}
								onclick={makeMulticam}
							>
								<ProtectedIcon icon="media-video" class="size-3.5" />
							</Button>
						{/snippet}
					</Tip>
				{/if}
				{#if selectedProxyMedia.length > 0}
					<Tip
						hint={m.video_editor_media_proxy_hint()}
						label={m.video_editor_media_generate_selected_proxies({
							count: selectedProxyMedia.length
						})}
					>
						{#snippet trigger(props)}
							<Button
								{...props}
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! shrink-0"
								aria-label={m.video_editor_media_generate_selected_proxies({
									count: selectedProxyMedia.length
								})}
								onclick={() => void generateSelectedProxies()}
							>
								<ProtectedIcon icon="editor-speed" class="size-3.5" />
							</Button>
						{/snippet}
					</Tip>
				{/if}
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					class="size-7! shrink-0 text-destructive hover:text-destructive"
					aria-label={m.video_editor_assets_delete_selected({ count: selectedAssetCount })}
					onclick={confirmSelectedAssetDelete}
				>
					<ThemeIcon role="delete" class="size-3.5" />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					class="size-7! shrink-0"
					aria-label={m.video_editor_media_clear_selection()}
					onclick={clearAssetSelection}
				>
					<ThemeIcon role="close" class="size-3.5" />
				</Button>
			</div>
		{/if}
	</div>
	{#if mediaRecovery.issueCount > 0}
		<div
			class="my-2 flex items-center gap-2 rounded-md border border-warning/25 bg-warning/10 px-2 py-1.5 text-warning-foreground"
			role="status"
		>
			<ProtectedIcon icon="warning" class="size-3.5 shrink-0 text-warning-foreground" />
			<p class="min-w-0 flex-1 text-xs">
				{m.video_editor_media_recovery_warning({ count: mediaRecovery.issueCount })}
			</p>
			<Button
				size="sm"
				variant="ghost"
				class="h-[25px]! shrink-0 px-2! text-xs!"
				onclick={() => mediaRecovery.show()}
			>
				{m.video_editor_speech_review()}
			</Button>
		</div>
	{/if}

	{#if sequenceStore.compositions.length > 0}
		<section class="mb-2" aria-labelledby="video-editor-sequences-heading">
			<h3
				id="video-editor-sequences-heading"
				class="px-1 py-1.5 text-xs font-medium text-muted-foreground"
			>
				{m.video_editor_sequences()}
			</h3>
			<ul
				class={assetViewMode === 'grid'
					? 'grid max-h-40 gap-1.5 overflow-y-auto'
					: 'flex max-h-40 flex-col gap-1 overflow-y-auto'}
				style:grid-template-columns={assetViewMode === 'grid' ? assetGridTemplate : undefined}
				data-asset-group="sequences"
				data-view={assetViewMode}
			>
				{#each sequenceStore.compositions as sequence (sequence.id)}
					<ContextMenu.Root>
						<ContextMenu.Trigger>
							{#snippet child({ props })}
								<li
									{...props}
									data-asset-row
									data-asset-sequence-id={sequence.id}
									data-view={assetViewMode}
									data-marquee-selected={assetMarqueePreviewSelected('sequence', sequence.id)}
									oncontextmenu={(event) => {
										prepareSequenceContextSelection(sequence.id);
										if (props.oncontextmenu instanceof Function) props.oncontextmenu(event);
									}}
									draggable={editingSequenceId !== sequence.id}
									ondragstart={(event) => startCompositionDrag(event, sequence)}
									ondragend={clearActiveMediaDrag}
									class="group cursor-grab gap-2 rounded-md bg-card p-1.5 hover:bg-card-hover active:cursor-grabbing {assetViewMode ===
									'grid'
										? 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] content-start'
										: 'flex items-center'} {selectedSequenceIds.has(sequence.id) ||
									assetMarqueePreviewSelected('sequence', sequence.id)
										? 'bg-selection text-selection-foreground ring-1 ring-selection'
										: ''}"
								>
									<span
										class="flex shrink-0 items-center justify-center overflow-hidden rounded bg-[var(--canvas-pasteboard)] {assetViewMode ===
										'grid'
											? 'col-span-2 aspect-video w-full'
											: 'size-10'}"
									>
										{#if sequenceThumbnailUrls[sequence.id]}
											<img
												src={sequenceThumbnailUrls[sequence.id]}
												alt=""
												class="size-full object-cover"
											/>
										{:else}
											<ProtectedIcon icon="editor-layers" class="size-4" />
										{/if}
									</span>
									{#if editingSequenceId === sequence.id}
										<Input
											bind:ref={sequenceRenameInput}
											class="h-8 min-w-0 flex-1 bg-field px-2 text-xs text-field-foreground"
											aria-label={m.common_rename()}
											bind:value={sequenceNameDraft}
											onblur={() => commitSequenceRename(sequence)}
											onkeydown={(event) => {
												if (event.key === 'Enter') {
													event.preventDefault();
													commitSequenceRename(sequence);
												}
												if (event.key === 'Escape') {
													event.preventDefault();
													cancelSequenceRename();
												}
											}}
										/>
									{:else}
										<button
											type="button"
											class="min-w-0 flex-1 text-start focus-visible:outline-2 focus-visible:outline-ring"
											aria-label={`${m.video_editor_sequence_open()}: ${sequence.name}`}
											aria-pressed={selectedSequenceIds.has(sequence.id)}
											onclick={(event) => selectSequence(event, sequence)}
										>
											<TruncatedText
												text={sequence.name}
												as="span"
												class="text-xs font-medium"
												side="top"
											/>
											<span class="block text-xs text-muted-foreground tabular-nums">
												{formatMediaDuration(sequence.durationInFrames / (sequence.fps || 30))} ·
												{sequence.width} × {sequence.height}
											</span>
										</button>
									{/if}
									<DropdownMenu.Root>
										<DropdownMenu.Trigger>
											{#snippet child({ props })}
												<Button
													{...props}
													variant="ghost"
													size="icon-xs"
													class="size-8! text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-accent hover:text-accent-foreground focus:opacity-100 sm:size-7! [@media(pointer:coarse)]:size-11! [@media(pointer:coarse)]:opacity-100"
													aria-label={`${m.video_editor_sequence_options()}: ${sequence.name}`}
												>
													<ThemeIcon role="more-horizontal" class="size-3.5" />
												</Button>
											{/snippet}
										</DropdownMenu.Trigger>
										<DropdownMenu.Content class="video-editor-theme" align="end">
											<DropdownMenu.Item onclick={() => placeSequence(sequence)}>
												<ThemeIcon role="add" class="size-4" />
												{m.video_editor_media_place()}
											</DropdownMenu.Item>
											<DropdownMenu.Separator />
											<DropdownMenu.Item onclick={() => void beginSequenceRename(sequence)}>
												<ThemeIcon role="edit" class="size-4" />
												{m.common_rename()}
											</DropdownMenu.Item>
											<DropdownMenu.Item onclick={() => duplicateComposition(sequence)}>
												<ThemeIcon role="copy" class="size-4" />
												{m.common_duplicate()}
											</DropdownMenu.Item>
											<DropdownMenu.Separator />
											<DropdownMenu.Item
												class="text-destructive focus:text-destructive"
												onclick={() =>
													selectedSequenceIds.has(sequence.id) && selectedAssetCount > 1
														? confirmSelectedAssetDelete()
														: confirmSequenceDelete(sequence)}
											>
												<ThemeIcon role="delete" class="size-4" />
												{m.common_delete()}
											</DropdownMenu.Item>
										</DropdownMenu.Content>
									</DropdownMenu.Root>
								</li>
							{/snippet}
						</ContextMenu.Trigger>
						<ContextMenu.Content class="video-editor-theme w-48">
							<ContextMenu.Item onclick={() => void openSequence(sequence.id)}>
								<ProtectedIcon icon="editor-layers" class="size-4" />
								{m.video_editor_sequence_open()}
							</ContextMenu.Item>
							<ContextMenu.Item onclick={() => placeSequence(sequence)}>
								<ThemeIcon role="add" class="size-4" />
								{m.video_editor_media_place()}
							</ContextMenu.Item>
							<ContextMenu.Separator />
							<ContextMenu.Item onclick={() => void beginSequenceRename(sequence)}>
								<ThemeIcon role="edit" class="size-4" />
								{m.common_rename()}
							</ContextMenu.Item>
							<ContextMenu.Item onclick={() => duplicateComposition(sequence)}>
								<ThemeIcon role="copy" class="size-4" />
								{m.common_duplicate()}
							</ContextMenu.Item>
							<ContextMenu.Separator />
							<ContextMenu.Item
								variant="destructive"
								onclick={() =>
									selectedSequenceIds.has(sequence.id) && selectedAssetCount > 1
										? confirmSelectedAssetDelete()
										: confirmSequenceDelete(sequence)}
							>
								<ThemeIcon role="delete" class="size-4" />
								{m.common_delete()}
							</ContextMenu.Item>
						</ContextMenu.Content>
					</ContextMenu.Root>
				{/each}
			</ul>
		</section>
	{/if}
	{#each mediaGroups as group, groupIndex (group.kind)}
		<section
			aria-labelledby={`video-editor-media-${group.kind}`}
			class={groupIndex > 0 ? 'mt-3 border-t border-[var(--video-editor-border)] pt-1' : ''}
		>
			{#if mediaGroups.length > 1}
				<h3
					id={`video-editor-media-${group.kind}`}
					class="px-1 pt-2 pb-1.5 text-xs font-semibold tracking-[-0.01em] text-[var(--video-editor-text)]"
				>
					{groupLabel(group.kind)}
				</h3>
			{:else}
				<h3 id={`video-editor-media-${group.kind}`} class="sr-only">{groupLabel(group.kind)}</h3>
			{/if}
			<ul
				class={assetViewMode === 'grid' ? 'grid gap-2' : 'flex flex-col gap-0.5'}
				style:grid-template-columns={assetViewMode === 'grid' ? assetGridTemplate : undefined}
				role="list"
				data-asset-group="media"
				data-view={assetViewMode}
			>
				{#each group.media as media (media.id)}
					{@const id = media.id}
					{@const entry = mediaPool.entry(id)}
					{@const issue = sourceIssue(id)}
					{@const ready = entry?.status === 'ready'}
					{@const failed = entry?.status === 'failed'}
					<ContextMenu.Root>
						<ContextMenu.Trigger disabled={!ready && !failed}>
							{#snippet child({ props })}
								<li
									{...props}
									data-asset-row
									data-asset-media-id={id}
									data-view={assetViewMode}
									data-marquee-selected={assetMarqueePreviewSelected('media', id)}
									oncontextmenu={(event) => {
										prepareMediaContextSelection(id);
										if (props.oncontextmenu instanceof Function) props.oncontextmenu(event);
									}}
									draggable={ready && !issue}
									ondragstart={(event) => ready && !issue && startMediaDrag(event, media)}
									ondragend={clearActiveMediaDrag}
									style:content-visibility={group.media.length > LONG_MEDIA_LIST
										? 'auto'
										: undefined}
									style:contain-intrinsic-block-size={group.media.length > LONG_MEDIA_LIST
										? `auto ${assetViewMode === 'grid' ? 104 : 44}px`
										: undefined}
									class="media-card group relative min-w-0 rounded-md p-1 {assetViewMode === 'list'
										? 'flex items-center gap-2'
										: ''} {selectedMediaIds.has(id) || assetMarqueePreviewSelected('media', id)
										? 'bg-selection text-selection-foreground ring-1 ring-selection'
										: 'hover:bg-card-hover'} {ready && !issue
										? 'cursor-grab active:cursor-grabbing'
										: ''} {issue || failed ? 'bg-warning/8 ring-1 ring-warning/25' : ''}"
								>
									<button
										type="button"
										class="min-w-0 rounded text-start focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default {assetViewMode ===
										'grid'
											? 'flex w-full flex-col gap-1'
											: 'flex flex-1 items-center gap-2'}"
										disabled={!ready || Boolean(issue)}
										aria-label={`${m.video_editor_source_monitor()}: ${media.fileName}`}
										aria-pressed={selectedMediaIds.has(id)}
										onclick={(event) => selectMedia(event, media)}
									>
										<span
											class="relative flex shrink-0 items-center justify-center overflow-hidden rounded bg-[var(--canvas-pasteboard)] text-[var(--video-editor-muted)] {assetViewMode ===
											'grid'
												? 'aspect-video w-full'
												: 'h-9 w-14'}"
										>
											{#if entry?.status === 'importing'}
												<ProtectedIcon
													icon="loading"
													class="size-4 animate-spin motion-reduce:animate-none"
												/>
												<ProgressBar
													value={mediaTasks.get(mediaTaskId('import', id))?.progress ?? 0}
													label={media.fileName}
													class="absolute inset-x-0 bottom-0 h-1"
												/>
											{:else if failed}
												<ProtectedIcon icon="warning" class="size-4 text-warning-foreground" />
											{:else if media.tags.includes('audio')}
												<MediaWaveformThumbnail {media} />
											{:else if objectUrls[id]}
												<img src={objectUrls[id]} alt="" class="size-full object-cover" />
											{:else if media.tags.includes('lottie')}
												<ThemeIcon role="sparkles" class="size-4" />
											{:else}
												<ProtectedIcon icon="media-video" class="size-4" />
											{/if}
											{#if assetViewMode === 'grid' && ready && media.duration > 0}
												<span
													class="absolute end-1 bottom-1 rounded bg-[var(--video-editor-overlay)] px-1.5 py-0.5 font-mono text-[11px] leading-none font-medium text-[var(--video-editor-overlay-text)] tabular-nums"
												>
													{formatMediaDuration(media.duration)}
												</span>
											{/if}
										</span>
										<span class="block min-w-0 flex-1">
											<TruncatedText
												text={media.fileName}
												as="span"
												class="text-xs font-medium"
												side="top"
											/>
											{#if failed}
												<span class="line-clamp-2 text-xs text-warning-foreground" role="alert">
													{entry?.error ?? m.video_editor_media_import_failed()}
												</span>
											{:else if issue}
												<span class="flex items-center gap-1 text-xs text-warning-foreground">
													{#if recoveryBusyIds.has(id)}
														<ProtectedIcon
															icon="loading"
															class="size-3 animate-spin motion-reduce:animate-none"
														/>
													{:else}
														<ProtectedIcon icon="warning" class="size-3" />
													{/if}
													<span class="truncate">{sourceIssueLabel(issue)}</span>
												</span>
											{:else if ready && (assetViewMode === 'list' || media.duration <= 0)}
												<span class="block truncate text-[11px] text-muted-foreground tabular-nums">
													{formatMediaListSummary(media)}
												</span>
											{/if}
										</span>
									</button>
									{#if ready || failed}
										<div
											class="flex shrink-0 items-center gap-0.5 {assetViewMode === 'grid'
												? 'absolute start-2 top-2'
												: ''}"
										>
											<DropdownMenu.Root>
												<DropdownMenu.Trigger>
													{#snippet child({ props })}
														<button
															{...props}
															type="button"
															class="media-card-action"
															aria-label={m.video_editor_media_more_actions({
																name: media.fileName
															})}
														>
															<ThemeIcon role="more-horizontal" class="size-3.5" />
														</button>
													{/snippet}
												</DropdownMenu.Trigger>
												<DropdownMenu.Content class="video-editor-theme w-56" align="start">
													{#if failed}
														<DropdownMenu.Item onclick={() => mediaPool.remove(id)}>
															<ThemeIcon role="close" class="size-4" />
															{m.common_dismiss()}
														</DropdownMenu.Item>
													{:else}
														<MediaCardMenu kind="dropdown" entries={mediaMenu(media, issue)} />
													{/if}
												</DropdownMenu.Content>
											</DropdownMenu.Root>
										</div>
									{/if}
									{#if ready}
										<Tip label={m.video_editor_media_place()}>
											{#snippet trigger(props)}
												<button
													{...props}
													type="button"
													class="media-card-action {assetViewMode === 'grid'
														? 'absolute end-2 top-2'
														: ''}"
													disabled={Boolean(issue)}
													aria-label={`${m.video_editor_media_place()}: ${media.fileName}`}
													onclick={(event) => placeMedia(event, media)}
												>
													<ThemeIcon role="add" class="size-3.5" />
												</button>
											{/snippet}
										</Tip>
									{/if}
								</li>
							{/snippet}
						</ContextMenu.Trigger>
						{#if ready}
							<ContextMenu.Content class="video-editor-theme w-56">
								<MediaCardMenu kind="context" entries={mediaMenu(media, issue)} />
							</ContextMenu.Content>
						{:else if failed}
							<ContextMenu.Content class="video-editor-theme w-48">
								<ContextMenu.Item onclick={() => mediaPool.remove(id)}>
									<ThemeIcon role="close" class="size-4" />
									{m.common_dismiss()}
								</ContextMenu.Item>
							</ContextMenu.Content>
						{/if}
					</ContextMenu.Root>
				{/each}
			</ul>
		</section>
	{/each}
	{#if mediaPool.order.length === 0}
		<div
			class="flex flex-col items-center gap-2.5 px-2 py-6 text-center text-xs text-muted-foreground"
		>
			<ThemeIcon role="image-add" class="size-5" />
			<p>{m.video_editor_media_empty()}</p>
			{#if onimport || onimportfolder}
				<div class="flex flex-wrap items-center justify-center gap-1.5">
					{#if onimport}
						<Button type="button" variant="outline" size="sm" onclick={onimport}>
							<ThemeIcon role="upload" class="size-3.5" />
							{m.video_editor_media_add_files()}
						</Button>
					{/if}
					{#if onimportfolder}
						<Button type="button" variant="outline" size="sm" onclick={onimportfolder}>
							<ThemeIcon role="folder" class="size-3.5" />
							{m.video_editor_saved_exports_folder()}
						</Button>
					{/if}
				</div>
			{/if}
		</div>
	{:else if visibleMedia.length === 0}
		<p class="px-2 py-6 text-center text-xs text-muted-foreground">
			{m.video_editor_media_no_results()}
		</p>
	{/if}
</div>

<MediaUrlImportDialog bind:open={urlImportOpen} onimport={importUrl} />

{#if infoMedia}
	<MediaInfoPopover media={infoMedia} bind:open={infoOpen} anchor={infoAnchor} />
{/if}
{#if renameTarget}
	<RenameDialog bind:open={renameOpen} name={renameTarget.fileName} onrename={commitMediaRename} />
{/if}

<BentoLayoutDialog
	bind:open={splitScreenOpen}
	mediaIds={splitScreenMediaIds}
	canvasWidth={sequenceStore.activeWidth}
	canvasHeight={sequenceStore.activeHeight}
	onapplied={handleBatchPlaced}
/>

<PhotoSlideshowDialog
	bind:open={slideshowOpen}
	mediaIds={slideshowMediaIds}
	onapplied={handleBatchPlaced}
/>

<DestructiveConfirmDialog
	bind:open={mediaDeleteDialogOpen}
	title={mediaDeleteDialogTitle()}
	description={mediaDeleteTargets.length > 0 ? mediaDeleteDialogDescription() : ''}
	confirmLabel={m.common_delete()}
	onConfirm={deleteConfirmedMedia}
/>

<DestructiveConfirmDialog
	bind:open={deleteDialogOpen}
	title={deleteTargets.length === 1
		? m.theme_library_delete_title({ name: deleteTargets[0]?.name ?? '' })
		: m.video_editor_sequence_delete_batch_title({ count: deleteTargets.length })}
	description={deleteTargets.length > 0
		? deleteReferenceCount > 0
			? deleteReferenceCount === 1
				? m.video_editor_sequence_delete_reference()
				: m.video_editor_sequence_delete_references({ count: deleteReferenceCount })
			: m.video_editor_sequence_delete_unused()
		: ''}
	confirmLabel={m.common_delete()}
	onConfirm={deleteConfirmedSequences}
/>

<style>
	.media-card-action {
		display: grid;
		width: 24px;
		height: 24px;
		place-items: center;
		border: 1px solid var(--video-editor-border);
		border-radius: 4px;
		background: var(--video-editor-panel);
		color: var(--video-editor-muted);
		opacity: 0;
	}
	.media-card-action:hover {
		color: var(--video-editor-text);
	}
	.media-card-action:focus-visible {
		opacity: 1;
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	.media-card-action:disabled {
		opacity: 0;
	}
	.media-card:hover .media-card-action:not(:disabled),
	.media-card:focus-within .media-card-action:not(:disabled),
	.media-card-action[data-state='open'] {
		opacity: 1;
	}
	@media (pointer: coarse) {
		/* Drawn at 28px so two of them leave the picture visible; the target stays 44px. */
		.media-card-action {
			position: relative;
			width: 28px;
			min-width: 0;
			height: 28px;
			min-height: 0;
			opacity: 1;
		}
		.media-card-action.absolute {
			position: absolute;
		}
		.media-card-action::after {
			position: absolute;
			inset: -8px;
			content: '';
		}
	}
</style>
