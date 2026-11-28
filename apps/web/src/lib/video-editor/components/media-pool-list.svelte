<!-- Imported sources, placement, and source health. -->
<script lang="ts">
	import { UserFacingError, isAbortError, toUserMessage } from '$lib/video-editor/errors';
	import { onDestroy, tick, untrack } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import { ThumbnailUrlCache } from '$lib/video-editor/media/thumbnail-url-cache';
	import {
		clearActiveMediaDrag,
		mediaDragData,
		writeMediaDragData
	} from '$lib/video-editor/media/media-drag';
	import {
		insertMediaAtPlayhead,
		insertMediaAtSequenceEnd
	} from '$lib/video-editor/timeline/actions/insert-media';
	import { mediaPlacement } from '$lib/video-editor/media/media-placement.svelte';
	import { getMediaObjectUrl } from '$lib/video-editor/media/media-source';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { sequenceStore } from '$lib/video-editor/sequences/sequence-store.svelte';
	import {
		deleteSequences,
		duplicateSequence,
		renameSequence,
		sequenceDeletionImpact,
		sequenceDeletionImpactFor,
		switchSequence
	} from '$lib/video-editor/sequences/sequence-actions';
	import {
		compoundThumbnailService,
		compoundThumbnailSignature
	} from '$lib/video-editor/sequences/compound-thumbnail';
	import { showToast } from '$lib/toast';
	import { ProtectedIcon, ThemeIcon } from '$lib/themes/icons';
	import { Button } from '$lib/components/ui/button';
	import * as ContextMenu from '$lib/components/ui/context-menu';
	import { Input } from '$lib/components/ui/input';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import * as Popover from '$lib/components/ui/popover';
	import * as Select from '$lib/components/ui/select';
	import DestructiveConfirmDialog from '$lib/components/destructive-confirm-dialog.svelte';
	import { canExtractEmbeddedSubtitles } from '$lib/video-editor/media/embedded-subtitle-service';
	import type { MediaMetadata, ProjectAssetImporter } from '@openpost/editor-shared/media';
	import { readBlob } from '@openpost/editor-shared/workspace';
	import { requireWorkspaceRoot } from '@openpost/editor-shared/workspace';
	import { mediaThumbnailPath } from '@openpost/editor-shared/workspace';
	import {
		countUnsupportedCodecMedia,
		filterAndSortMedia,
		formatMediaBytes,
		formatMediaListSummary,
		groupMediaByKind,
		hasMediaHealthIssues,
		mediaLibraryGridTemplate,
		type MediaLibraryFilter,
		type MediaLibraryKind,
		type MediaLibrarySort
	} from '$lib/video-editor/media/library-view';
	import { importMediaFromUrl } from '$lib/video-editor/media/import-url';
	import MediaInfoPopover from './media-info-popover.svelte';
	import MediaUrlImportDialog from './media-url-import-dialog.svelte';
	import { mediaRecovery } from '$lib/video-editor/media/media-recovery.svelte';
	import type { MediaSourceIssue } from '$lib/video-editor/media/media-recovery';
	import {
		relinkMediaSource,
		requestMediaSourceAccess
	} from '$lib/video-editor/media/media-source-recovery';
	import type { SubComposition } from '$lib/video-editor/project/types';
	import { upscaleService } from '$lib/video-editor/media/processing/upscale/upscale-service.svelte';
	import type { UpscaleVariant } from '$lib/video-editor/media/processing/upscale/upscale-variant';
	import { frameInterpolationService } from '$lib/video-editor/media/processing/interpolation/frame-interpolation-service.svelte';
	import {
		SUPPORTED_INTERPOLATION_FACTORS,
		type InterpolationFactor
	} from '$lib/video-editor/media/processing/interpolation/interpolation-factor';
	import { mediaTaskId, mediaTasks } from '$lib/video-editor/media/media-tasks.svelte';
	import {
		cachedProxy,
		clearProxyCache,
		getAutomaticProxy
	} from '$lib/video-editor/media/proxy-client';
	import {
		MediaImportCancelledError,
		type UnsupportedAudioImportRequest
	} from '$lib/video-editor/media/import.svelte';
	import { sceneBrowser } from '$lib/video-editor/media/scene-search/scene-browser.svelte';
	import { isSceneAnalyzableMedia } from '$lib/video-editor/media/scene-search/scene-analysis-client';
	import {
		planMediaDeletion,
		type MediaDeletionPlan
	} from '$lib/video-editor/media/media-deletion';
	import { removePlannedMediaReferences } from '$lib/video-editor/media/media-deletion-action';
	import {
		deleteMediaFromProject,
		type ProjectMediaDeleteHandler
	} from '$lib/video-editor/media/project-media-delete';
	import {
		captureSnapshot,
		restoreSnapshot
	} from '$lib/video-editor/timeline/commands/snapshot.svelte';
	import { commandHistory } from '$lib/video-editor/timeline/commands/command-store.svelte';
	import {
		sourceTranscriptionTaskId,
		transcriptionService
	} from '$lib/video-editor/transcript/transcription-service.svelte';
	import { editorSettings } from '$lib/video-editor/settings/editor-settings.svelte';
	import {
		createAssetLibrarySelectionController,
		type AssetLibrarySelection
	} from '$lib/video-editor/media/asset-library-selection';

	let {
		projectId,
		onsequenceopen = () => undefined,
		onsourceopen = () => undefined,
		onextractsubtitles = () => undefined,
		onimport,
		onrecord = undefined,
		onstock = undefined,
		onUnsupportedAudio,
		importProjectAsset,
		deleteProjectMedia = deleteMediaFromProject,
		generateMediaProxy = getAutomaticProxy,
		requestSourceAccess = requestMediaSourceAccess,
		pickSourceHandle = async () => (await window.showOpenFilePicker?.({ multiple: false }))?.[0],
		relinkSourceMedia = relinkMediaSource
	}: {
		projectId: string;
		onsequenceopen?: () => void;
		onsourceopen?: (mediaId: string) => void;
		onextractsubtitles?: (media: MediaMetadata) => void;
		onimport?: () => void;
		onrecord?: () => void;
		onstock?: () => void;
		onUnsupportedAudio?: (request: UnsupportedAudioImportRequest) => Promise<'import' | 'cancel'>;
		importProjectAsset?: ProjectAssetImporter;
		deleteProjectMedia?: ProjectMediaDeleteHandler;
		generateMediaProxy?: typeof getAutomaticProxy;
		requestSourceAccess?: typeof requestMediaSourceAccess;
		pickSourceHandle?: () => Promise<FileSystemFileHandle | undefined>;
		relinkSourceMedia?: typeof relinkMediaSource;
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
	let assetMarqueeSelection = $state<AssetLibrarySelection | null>(null);
	const assetViewMode = $derived(editorSettings.mediaLibraryViewMode);
	const assetGridSize = $derived(editorSettings.mediaLibraryItemSize);
	const assetGridTemplate = $derived(mediaLibraryGridTemplate(assetGridSize));
	const thumbnails = new ThumbnailUrlCache(loadThumbnail, (id, url) => {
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
			Boolean(urlImportOpen || mediaDeleteDialogOpen || deleteDialogOpen || editingSequenceId),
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
			onsourceopen(media.id);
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
			openSequence(sequence.id);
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
	async function loadThumbnail(id: string): Promise<Blob | string | null> {
		const media = mediaPool.get(id);
		if (!media) return null;
		if (media.storageType === 'cloud') {
			if (media.remoteThumbnailUrl) return media.remoteThumbnailUrl;
			return media.tags.includes('image') ? getMediaObjectUrl(media) : null;
		}
		const thumbnail = await readBlob(requireWorkspaceRoot(), mediaThumbnailPath(id));
		if (thumbnail) return thumbnail;
		return media.tags.includes('image') ? getMediaObjectUrl(media) : null;
	}

	$effect(() => {
		const revision = mediaPool.thumbnailRevision;
		const ids = mediaPool.order.filter((id) => mediaPool.entry(id)?.status === 'ready');
		untrack(() => thumbnails.sync(ids, revision));
	});

	$effect(() => {
		const mediaIds = [...mediaPool.order];
		untrack(() => {
			for (const mediaId of mediaIds) {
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

	function addMedia(media: MediaMetadata, destination: 'playhead' | 'end'): void {
		mediaPlacement.cancel();
		editorSession.pausePlayback();
		if (destination === 'end') insertMediaAtSequenceEnd(media);
		else insertMediaAtPlayhead(media);
		editorSession.syncTimelineClock();
		editorSession.scheduleAutosave();
	}

	function placeMedia(media: MediaMetadata): void {
		mediaPlacement.begin(mediaDragData('media', media.id, media.fileName));
	}

	function groupLabel(kind: MediaLibraryKind): string {
		switch (kind) {
			case 'video':
				return m.video_editor_media_filter_video();
			case 'audio':
				return m.video_editor_media_filter_audio();
			case 'image':
				return m.video_editor_media_filter_image();
			case 'lottie':
				return m.video_editor_media_filter_lottie();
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
		if (value === 'added' || value === 'name' || value === 'duration' || value === 'size') {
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
		showToast(m.video_editor_media_import_url_done({ name: imported?.fileName ?? id }), 'success');
	}

	function mediaProcessing(mediaId: string): boolean {
		return Boolean(
			recoveryBusyIds.has(mediaId) ||
			mediaTasks.get(mediaTaskId('upscale', mediaId)) ||
			mediaTasks.get(mediaTaskId('frame-interpolation', mediaId)) ||
			mediaTasks.get(mediaTaskId('scene-analysis', mediaId)) ||
			mediaTasks.get(mediaTaskId('proxy', mediaId)) ||
			sourceTranscriptTask(mediaId)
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

	function sourceTranscriptTask(mediaId: string) {
		return mediaTasks.get(sourceTranscriptionTaskId(mediaId));
	}

	function canTranscribeSource(media: MediaMetadata): boolean {
		return (
			(media.mimeType.startsWith('audio/') || media.mimeType.startsWith('video/')) &&
			media.audioCodecSupported !== false
		);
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
		const task = sourceTranscriptTask(mediaId);
		if (task?.status === 'cancelling') return m.video_editor_task_cancelling();
		if (task) return m.video_editor_transcribe_cancel();
		const status = transcriptionService.sourceTranscriptStatus(mediaId);
		if (status === 'loading') return m.video_editor_source_transcript_loading();
		return status === 'ready'
			? m.video_editor_source_transcript_refresh()
			: m.video_editor_source_transcript_generate();
	}

	async function runSourceTranscriptAction(media: MediaMetadata): Promise<void> {
		const task = sourceTranscriptTask(media.id);
		if (task) {
			transcriptionService.cancelForMedia(media.id);
			return;
		}
		try {
			await transcriptionService.enqueueMedia(media.id, {
				model: editorSettings.defaultTranscriptionModel,
				language: editorSettings.defaultTranscriptionLanguage || undefined,
				quantization: editorSettings.defaultTranscriptionQuantization
			});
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
			sourceTranscriptTask(mediaId)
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
		if (task?.status === 'cancelling') return m.video_editor_task_cancelling();
		if (task) return m.video_editor_proxy_cancel();
		return mediaProxy(media.id) ? m.video_editor_proxy_remove() : m.video_editor_proxy_generate();
	}

	function upscaleActionLabel(media: MediaMetadata): string {
		if (mediaProcessing(media.id)) {
			return m.video_editor_media_tool_busy({ tool: m.video_editor_media_upscale() });
		}
		if (!upscaleService.canUpscaleMedia(media)) {
			return m.video_editor_media_upscale_too_large();
		}
		return m.video_editor_media_upscale();
	}

	function interpolationActionLabel(media: MediaMetadata): string {
		if (mediaProcessing(media.id)) {
			return m.video_editor_media_tool_busy({ tool: m.video_editor_media_interpolate() });
		}
		if (!frameInterpolationService.canInterpolateMedia(media)) {
			return m.video_editor_media_interpolate_unknown_fps();
		}
		return m.video_editor_media_interpolate();
	}

	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- caught exceptions are untyped; toUserMessage narrows them.
	function processFailure(media: MediaMetadata, error: unknown): void {
		if (isAbortError(error)) return;
		showToast(
			toUserMessage(error, m.video_editor_media_process_failed({ name: media.fileName })),
			'error'
		);
	}

	async function upscaleMedia(media: MediaMetadata, variant: UpscaleVariant): Promise<void> {
		try {
			const generated = await upscaleService.generate(
				media,
				projectId,
				variant,
				importProjectAsset
			);
			showToast(m.video_editor_media_upscale_done({ name: generated.fileName }), 'success');
		} catch (error) {
			processFailure(media, error);
		}
	}

	async function interpolateMedia(
		media: MediaMetadata,
		factor: InterpolationFactor
	): Promise<void> {
		try {
			const generated = await frameInterpolationService.generate(
				media,
				projectId,
				factor,
				importProjectAsset
			);
			showToast(m.video_editor_media_interpolate_done({ name: generated.fileName }), 'success');
		} catch (error) {
			processFailure(media, error);
		}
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

	function openSequence(id: string): void {
		sequenceStore.promoteToTab(id);
		editorSession.pausePlayback();
		if (!switchSequence(id)) return;
		editorSession.syncTimelineClock();
		onsequenceopen();
		editorSession.scheduleAutosave();
	}

	function placeSequence(sequence: SubComposition): void {
		mediaPlacement.begin(mediaDragData('composition', sequence.id, sequence.name));
	}

	function duplicateComposition(sequence: SubComposition): void {
		const duplicateId = duplicateSequence(
			sequence.id,
			m.video_editor_sequence_copy_name({ name: sequence.name })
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
			return m.video_editor_media_delete_title({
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
				<span class="sr-only">{m.video_editor_media_search()}</span>
				<ThemeIcon
					role="search"
					class="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
				/>
				<Input
					type="search"
					bind:value={query}
					placeholder={m.video_editor_media_search()}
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
						title={m.video_editor_import_media()}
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
									title={m.video_editor_media_add_menu()}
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
					title={m.video_editor_media_import_url()}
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
							title={m.video_editor_media_view()}
							data-media-view-options
						>
							<ThemeIcon role="settings" class="size-3.5" />
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content align="end" class="video-editor-theme w-56 space-y-2">
					<div class="space-y-1">
						<span class="block px-1 text-[10px] text-muted-foreground">
							{m.video_editor_media_filter()}
						</span>
						<Select.Root type="single" value={filter} onValueChange={changeFilter}>
							<Select.Trigger
								aria-label={m.video_editor_media_filter()}
								class="h-[25px]! w-full! rounded-md! border-field-border! bg-field! px-1.5! py-0! text-[10px]! text-field-foreground! shadow-none! hover:translate-y-0! hover:bg-field-hover! aria-expanded:translate-y-0!"
							>
								{filter === 'all'
									? m.video_editor_media_filter_all()
									: filter === 'video'
										? m.video_editor_media_filter_video()
										: filter === 'audio'
											? m.video_editor_media_filter_audio()
											: filter === 'image'
												? m.video_editor_media_filter_image()
												: m.video_editor_media_filter_lottie()}
							</Select.Trigger>
							<Select.Content
								class="video-editor-theme rounded-md! border-border! bg-popover! text-popover-foreground! shadow-lg!"
							>
								<Select.Item value="all">{m.video_editor_media_filter_all()}</Select.Item>
								<Select.Item value="video">{m.video_editor_media_filter_video()}</Select.Item>
								<Select.Item value="audio">{m.video_editor_media_filter_audio()}</Select.Item>
								<Select.Item value="image">{m.video_editor_media_filter_image()}</Select.Item>
								<Select.Item value="lottie">{m.video_editor_media_filter_lottie()}</Select.Item>
							</Select.Content>
						</Select.Root>
					</div>
					<div class="space-y-1">
						<span class="block px-1 text-[10px] text-muted-foreground">
							{m.video_editor_media_sort()}
						</span>
						<Select.Root type="single" value={sort} onValueChange={changeSort}>
							<Select.Trigger
								aria-label={m.video_editor_media_sort()}
								class="h-[25px]! w-full! rounded-md! border-field-border! bg-field! px-1.5! py-0! text-[10px]! text-field-foreground! shadow-none! hover:translate-y-0! hover:bg-field-hover! aria-expanded:translate-y-0!"
							>
								{sort === 'added'
									? m.video_editor_media_sort_added()
									: sort === 'name'
										? m.video_editor_media_sort_name()
										: sort === 'duration'
											? m.video_editor_media_sort_duration()
											: m.video_editor_media_sort_size()}
							</Select.Trigger>
							<Select.Content
								class="video-editor-theme rounded-md! border-border! bg-popover! text-popover-foreground! shadow-lg!"
							>
								<Select.Item value="added">{m.video_editor_media_sort_added()}</Select.Item>
								<Select.Item value="name">{m.video_editor_media_sort_name()}</Select.Item>
								<Select.Item value="duration">{m.video_editor_media_sort_duration()}</Select.Item>
								<Select.Item value="size">{m.video_editor_media_sort_size()}</Select.Item>
							</Select.Content>
						</Select.Root>
					</div>
					<div class="flex items-center justify-between gap-2" data-editor-shortcuts-disabled>
						<span class="px-1 text-[10px] text-muted-foreground">{m.video_editor_media_view()}</span
						>
						<div
							class="flex shrink-0 overflow-hidden rounded-md border border-border bg-muted"
							role="group"
							aria-label={m.video_editor_media_view()}
						>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! rounded-none! {assetViewMode === 'grid'
									? 'bg-selection text-selection-foreground'
									: ''}"
								aria-label={m.media_grid_view()}
								title={m.media_grid_view()}
								aria-pressed={assetViewMode === 'grid'}
								onclick={() => editorSettings.set('mediaLibraryViewMode', 'grid')}
							>
								<ThemeIcon role="layout" class="size-3.5" />
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								class="size-7! rounded-none! {assetViewMode === 'list'
									? 'bg-selection text-selection-foreground'
									: ''}"
								aria-label={m.media_compact_view()}
								title={m.media_compact_view()}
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
				class="flex items-center gap-1.5 rounded-md border border-border bg-muted px-1.5 py-1 text-[10px] text-muted-foreground"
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
			<button
				type="button"
				class="flex w-full items-center gap-1.5 rounded-md border border-warning/25 bg-warning/10 px-1.5 py-1 text-start text-[10px] text-warning-foreground hover:bg-warning/15 focus-visible:outline-2 focus-visible:outline-ring"
				title={m.video_editor_media_recovery_warning({ count: healthIssueTotal })}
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
		{/if}
		{#if selectedAssetCount > 0}
			<div
				class="flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted px-1.5 py-1"
				role="status"
				aria-label={m.video_editor_media_selected_count({ count: selectedAssetCount })}
			>
				<span class="min-w-0 flex-1 truncate text-[10px] font-medium tabular-nums">
					{m.video_editor_media_selected_count({ count: selectedAssetCount })}
				</span>
				{#if selectedProxyMedia.length > 0}
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						class="size-7! shrink-0"
						aria-label={m.video_editor_media_generate_selected_proxies({
							count: selectedProxyMedia.length
						})}
						title={m.video_editor_media_generate_selected_proxies({
							count: selectedProxyMedia.length
						})}
						onclick={() => void generateSelectedProxies()}
					>
						<ProtectedIcon icon="editor-speed" class="size-3.5" />
					</Button>
				{/if}
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					class="size-7! shrink-0 text-destructive hover:text-destructive"
					aria-label={m.video_editor_assets_delete_selected({ count: selectedAssetCount })}
					title={m.video_editor_assets_delete_selected({ count: selectedAssetCount })}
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
					title={m.video_editor_media_clear_selection()}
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
			<p class="min-w-0 flex-1 text-[10px]">
				{m.video_editor_media_recovery_warning({ count: mediaRecovery.issueCount })}
			</p>
			<Button
				size="sm"
				variant="ghost"
				class="h-[25px]! shrink-0 px-2! text-[10px]!"
				onclick={() => mediaRecovery.show()}
			>
				{m.video_editor_media_recovery_review()}
			</Button>
		</div>
	{/if}

	{#if sequenceStore.compositions.length > 0}
		<section class="mb-2" aria-labelledby="video-editor-sequences-heading">
			<h3
				id="video-editor-sequences-heading"
				class="px-1 py-1.5 text-[10px] font-medium tracking-wider text-muted-foreground uppercase"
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
									title={m.video_editor_media_drag_hint()}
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
											title={m.video_editor_sequence_open()}
											aria-label={`${m.video_editor_sequence_open()}: ${sequence.name}`}
											aria-pressed={selectedSequenceIds.has(sequence.id)}
											onclick={(event) => selectSequence(event, sequence)}
										>
											<span class="block truncate text-xs font-medium">{sequence.name}</span>
											<span class="block text-[10px] text-muted-foreground">
												{sequence.durationInFrames}f · {sequence.width}×{sequence.height}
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
												{m.video_editor_sequence_duplicate()}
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
							<ContextMenu.Item onclick={() => openSequence(sequence.id)}>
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
								{m.video_editor_sequence_duplicate()}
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
	{#each mediaGroups as group (group.kind)}
		<section aria-labelledby={`video-editor-media-${group.kind}`}>
			<h3
				id={`video-editor-media-${group.kind}`}
				class="flex items-center justify-between px-1 py-1.5 text-[10px] font-medium tracking-wider text-muted-foreground uppercase"
			>
				<span>{groupLabel(group.kind)}</span>
				<span class="tabular-nums">{group.media.length}</span>
			</h3>
			<ul
				class={assetViewMode === 'grid' ? 'grid gap-1.5' : 'flex flex-col gap-1'}
				style:grid-template-columns={assetViewMode === 'grid' ? assetGridTemplate : undefined}
				role="list"
				data-asset-group="media"
				data-view={assetViewMode}
			>
				{#each group.media as media (media.id)}
					{@const id = media.id}
					{@const entry = mediaPool.entry(id)}
					{@const issue = sourceIssue(id)}
					<ContextMenu.Root>
						<ContextMenu.Trigger disabled={entry?.status !== 'ready'}>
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
									draggable={entry?.status === 'ready' && !issue}
									ondragstart={(event) =>
										entry?.status === 'ready' && !issue && startMediaDrag(event, entry.media)}
									ondragend={clearActiveMediaDrag}
									style:content-visibility={group.media.length > LONG_MEDIA_LIST
										? 'auto'
										: undefined}
									style:contain-intrinsic-block-size={group.media.length > LONG_MEDIA_LIST
										? `auto ${assetViewMode === 'grid' ? 112 : 48}px`
										: undefined}
									title={issue
										? sourceIssueLabel(issue)
										: entry?.status === 'ready'
											? m.video_editor_media_drag_hint()
											: undefined}
									class="group gap-1 rounded-md p-1 hover:bg-card-hover {assetViewMode === 'grid'
										? 'grid min-w-0 grid-cols-3 content-start'
										: 'flex items-center'} {selectedMediaIds.has(id) ||
									assetMarqueePreviewSelected('media', id)
										? 'bg-selection text-selection-foreground ring-1 ring-selection'
										: ''} {entry?.status === 'ready' && !issue
										? 'cursor-grab active:cursor-grabbing'
										: ''} {issue ? 'bg-warning/8 ring-1 ring-warning/25' : ''}"
								>
									<button
										type="button"
										class="min-w-0 rounded p-0.5 text-start focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 {assetViewMode ===
										'grid'
											? 'col-span-3 grid w-full grid-cols-1 gap-1'
											: 'flex flex-1 items-center gap-2'}"
										disabled={entry?.status !== 'ready' || Boolean(issue)}
										aria-label={`${m.video_editor_source_monitor()}: ${entry?.media.fileName ?? ''}`}
										aria-pressed={selectedMediaIds.has(id)}
										onclick={(event) => entry && selectMedia(event, entry.media)}
										title={issue ? sourceIssueLabel(issue) : entry?.media.fileName}
									>
										<span
											class="flex shrink-0 items-center justify-center overflow-hidden rounded bg-[var(--canvas-pasteboard)] {assetViewMode ===
											'grid'
												? 'aspect-video w-full'
												: 'size-10'}"
										>
											{#if entry?.status === 'importing'}
												<ProtectedIcon
													icon="loading"
													class="size-4 animate-spin motion-reduce:animate-none"
												/>
											{:else if objectUrls[id] && !entry?.media.tags.includes('audio')}
												<img src={objectUrls[id]} alt="" class="size-full object-cover" />
											{:else if entry?.media.tags.includes('lottie')}
												<ThemeIcon role="sparkles" class="size-4" />
											{:else if entry?.media.tags.includes('audio')}
												<ProtectedIcon icon="media-audio" class="size-4" />
											{:else if entry?.status === 'failed'}
												<span class="text-xs text-destructive">!</span>
											{:else}
												<ProtectedIcon icon="media-video" class="size-4" />
											{/if}
										</span>
										<span class="min-w-0 flex-1">
											<span class="line-clamp-2 text-xs font-medium break-all"
												>{entry?.media.fileName}</span
											>
											{#if issue}
												<span class="flex items-center gap-1 text-[11px] text-warning-foreground">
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
											{:else if entry?.status === 'ready'}
												<span class="block text-[11px] text-muted-foreground">
													{formatMediaListSummary(entry.media)}
												</span>
											{/if}
										</span>
									</button>
									{#if entry}
										{#if assetViewMode === 'grid'}
											<div class="justify-self-center">
												<MediaInfoPopover media={entry.media} />
											</div>
										{:else}
											<MediaInfoPopover media={entry.media} />
										{/if}
									{/if}
									{#if entry?.status === 'ready'}
										<DropdownMenu.Root>
											<DropdownMenu.Trigger>
												{#snippet child({ props })}
													<Button
														{...props}
														variant="ghost"
														size="icon-xs"
														class="size-8! text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-accent hover:text-accent-foreground focus:opacity-100 sm:size-7! [@media(pointer:coarse)]:size-11! [@media(pointer:coarse)]:opacity-100 {assetViewMode ===
														'grid'
															? 'justify-self-center'
															: ''}"
														aria-label={m.video_editor_media_more_actions({
															name: entry.media.fileName
														})}
													>
														<ThemeIcon role="more-horizontal" class="size-3.5" />
													</Button>
												{/snippet}
											</DropdownMenu.Trigger>
											<DropdownMenu.Content class="video-editor-theme w-52" align="end">
												<DropdownMenu.Item
													disabled={Boolean(issue)}
													onclick={() => addMedia(entry.media, 'playhead')}
												>
													<ThemeIcon role="add" class="size-4" />
													{m.video_editor_stock_add_playhead()}
												</DropdownMenu.Item>
												<DropdownMenu.Item
													disabled={Boolean(issue)}
													onclick={() => addMedia(entry.media, 'end')}
												>
													<ThemeIcon role="add" class="size-4" />
													{m.video_editor_add_sequence_end()}
												</DropdownMenu.Item>
												{#if issue}
													{#if issue.kind === 'permission'}
														<DropdownMenu.Item
															disabled={recoveryBusyIds.has(id)}
															onclick={() => void grantSourceAccess(entry.media)}
														>
															<ThemeIcon role="link" class="size-4" />
															{m.video_editor_media_recovery_grant()}
														</DropdownMenu.Item>
													{/if}
													<DropdownMenu.Item
														disabled={recoveryBusyIds.has(id)}
														onclick={() => void locateSourceFile(entry.media)}
													>
														<ThemeIcon role="search" class="size-4" />
														{m.video_editor_media_recovery_locate()}
													</DropdownMenu.Item>
													<DropdownMenu.Separator />
												{/if}
												{#if canTranscribeSource(entry.media)}
													<DropdownMenu.Item
														disabled={Boolean(issue) ||
															sourceTranscriptTask(id)?.status === 'cancelling' ||
															transcriptionService.sourceTranscriptStatus(id) === 'loading' ||
															(!sourceTranscriptTask(id) && otherMediaProcessingForTranscript(id))}
														onclick={() => void runSourceTranscriptAction(entry.media)}
													>
														{#if sourceTranscriptTask(id)?.status === 'cancelling'}
															<ProtectedIcon
																icon="loading"
																class="size-4 animate-spin motion-reduce:animate-none"
															/>
														{:else if sourceTranscriptTask(id)}
															<ThemeIcon role="close" class="size-4" />
														{:else}
															<ProtectedIcon icon="editor-captions" class="size-4" />
														{/if}
														{sourceTranscriptActionLabel(id)}
													</DropdownMenu.Item>
													{#if transcriptionService.sourceTranscriptStatus(id) === 'ready' && !sourceTranscriptTask(id)}
														<DropdownMenu.Item
															class="text-destructive focus:text-destructive"
															onclick={() => void removeSourceTranscript(entry.media)}
														>
															<ThemeIcon role="delete" class="size-4" />
															{m.video_editor_source_transcript_delete()}
														</DropdownMenu.Item>
													{/if}
												{/if}
												{#if canExtractEmbeddedSubtitles(entry.media)}
													<DropdownMenu.Item
														disabled={Boolean(issue)}
														onclick={() => openSubtitlePicker(entry.media)}
													>
														<ProtectedIcon icon="editor-captions" class="size-4" />
														{m.video_editor_extract_embedded_subtitles()}
													</DropdownMenu.Item>
												{/if}
												{#if isSceneAnalyzableMedia(entry.media)}
													<DropdownMenu.Item
														disabled={Boolean(issue) ||
															(mediaProcessing(id) && !sceneBrowser.progress(id))}
														onclick={() => void analyzeMedia(entry.media)}
													>
														{#if sceneBrowser.progress(id)}
															<ThemeIcon role="close" class="size-4" />
														{:else}
															<ThemeIcon role="sparkles" class="size-4" />
														{/if}
														{sceneAnalysisLabel(entry.media)}
													</DropdownMenu.Item>
												{/if}
												{#if canGenerateProxy(entry.media)}
													<DropdownMenu.Item
														disabled={Boolean(issue) ||
															proxyTask(id)?.status === 'cancelling' ||
															(!proxyTask(id) && otherMediaProcessing(id))}
														onclick={() => runProxyAction(entry.media)}
													>
														{#if proxyTask(id)?.status === 'cancelling'}
															<ProtectedIcon
																icon="loading"
																class="size-4 animate-spin motion-reduce:animate-none"
															/>
														{:else if proxyTask(id)}
															<ThemeIcon role="close" class="size-4" />
														{:else if mediaProxy(id)}
															<ThemeIcon role="delete" class="size-4" />
														{:else}
															<ProtectedIcon icon="media-video" class="size-4" />
														{/if}
														{proxyActionLabel(entry.media)}
													</DropdownMenu.Item>
												{/if}
												{#if canTranscribeSource(entry.media) || canExtractEmbeddedSubtitles(entry.media) || isSceneAnalyzableMedia(entry.media) || canGenerateProxy(entry.media)}
													<DropdownMenu.Separator />
												{/if}
												<DropdownMenu.Sub>
													<DropdownMenu.SubTrigger
														disabled={Boolean(issue) ||
															!upscaleService.canUpscaleMedia(entry.media) ||
															mediaProcessing(id)}
														aria-label={upscaleActionLabel(entry.media)}
														title={upscaleActionLabel(entry.media)}
													>
														<ProtectedIcon icon="editor-upscale" class="size-4" />
														{m.video_editor_media_upscale()}
													</DropdownMenu.SubTrigger>
													<DropdownMenu.SubContent class="video-editor-theme w-44">
														<DropdownMenu.Item
															onclick={() => upscaleMedia(entry.media, 'liveAction')}
														>
															{m.video_editor_media_upscale_live_action()}
														</DropdownMenu.Item>
														<DropdownMenu.Item
															onclick={() => upscaleMedia(entry.media, 'animation')}
														>
															{m.video_editor_media_upscale_animation()}
														</DropdownMenu.Item>
														<DropdownMenu.Item onclick={() => upscaleMedia(entry.media, 'threeD')}>
															{m.video_editor_media_upscale_3d()}
														</DropdownMenu.Item>
													</DropdownMenu.SubContent>
												</DropdownMenu.Sub>
												<DropdownMenu.Sub>
													<DropdownMenu.SubTrigger
														disabled={Boolean(issue) ||
															!frameInterpolationService.canInterpolateMedia(entry.media) ||
															mediaProcessing(id)}
														aria-label={interpolationActionLabel(entry.media)}
														title={interpolationActionLabel(entry.media)}
													>
														<ProtectedIcon icon="editor-speed" class="size-4" />
														{m.video_editor_media_interpolate()}
													</DropdownMenu.SubTrigger>
													<DropdownMenu.SubContent class="video-editor-theme w-32">
														{#each SUPPORTED_INTERPOLATION_FACTORS as factor}
															<DropdownMenu.Item
																onclick={() => interpolateMedia(entry.media, factor)}
															>
																{factor}x
															</DropdownMenu.Item>
														{/each}
													</DropdownMenu.SubContent>
												</DropdownMenu.Sub>
												<DropdownMenu.Separator />
												<DropdownMenu.Item
													variant="destructive"
													disabled={mediaProcessing(id)}
													onclick={() =>
														selectedMediaIds.has(id) && selectedAssetCount > 1
															? confirmSelectedAssetDelete()
															: confirmMediaDelete(entry.media)}
												>
													<ThemeIcon role="delete" class="size-4" />
													{m.common_delete()}
												</DropdownMenu.Item>
											</DropdownMenu.Content>
										</DropdownMenu.Root>
									{/if}
									<button
										type="button"
										class="flex size-11 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-accent hover:text-accent-foreground focus:opacity-100 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-30 sm:size-7 [@media(pointer:coarse)]:opacity-100 {assetViewMode ===
										'grid'
											? 'justify-self-center'
											: ''}"
										disabled={entry?.status !== 'ready' || Boolean(issue)}
										aria-label={`${m.video_editor_media_place()}: ${entry?.media.fileName ?? ''}`}
										title={m.video_editor_media_place()}
										onclick={() => entry && placeMedia(entry.media)}
									>
										<ThemeIcon role="add" class="size-3.5" />
									</button>
								</li>
							{/snippet}
						</ContextMenu.Trigger>
						{#if entry?.status === 'ready'}
							<ContextMenu.Content class="video-editor-theme w-56">
								{#if issue}
									{#if issue.kind === 'permission'}
										<ContextMenu.Item
											disabled={recoveryBusyIds.has(id)}
											onclick={() => void grantSourceAccess(entry.media)}
										>
											<ThemeIcon role="link" class="size-4" />
											{m.video_editor_media_recovery_grant()}
										</ContextMenu.Item>
									{/if}
									<ContextMenu.Item
										disabled={recoveryBusyIds.has(id)}
										onclick={() => void locateSourceFile(entry.media)}
									>
										<ThemeIcon role="search" class="size-4" />
										{m.video_editor_media_recovery_locate()}
									</ContextMenu.Item>
									<ContextMenu.Separator />
								{/if}
								<ContextMenu.Item
									disabled={Boolean(issue)}
									onclick={() => addMedia(entry.media, 'playhead')}
								>
									<ThemeIcon role="add" class="size-4" />
									{m.video_editor_stock_add_playhead()}
								</ContextMenu.Item>
								<ContextMenu.Item
									disabled={Boolean(issue)}
									onclick={() => addMedia(entry.media, 'end')}
								>
									<ThemeIcon role="add" class="size-4" />
									{m.video_editor_add_sequence_end()}
								</ContextMenu.Item>
								<ContextMenu.Item disabled={Boolean(issue)} onclick={() => onsourceopen(id)}>
									<ProtectedIcon icon="media-video" class="size-4" />
									{m.video_editor_source_monitor()}
								</ContextMenu.Item>
								<ContextMenu.Item disabled={Boolean(issue)} onclick={() => placeMedia(entry.media)}>
									<ThemeIcon role="add" class="size-4" />
									{m.video_editor_media_place()}
								</ContextMenu.Item>
								{#if canTranscribeSource(entry.media)}
									<ContextMenu.Separator />
									<ContextMenu.Item
										disabled={Boolean(issue) ||
											sourceTranscriptTask(id)?.status === 'cancelling' ||
											transcriptionService.sourceTranscriptStatus(id) === 'loading' ||
											(!sourceTranscriptTask(id) && otherMediaProcessingForTranscript(id))}
										onclick={() => void runSourceTranscriptAction(entry.media)}
									>
										{#if sourceTranscriptTask(id)?.status === 'cancelling'}
											<ProtectedIcon
												icon="loading"
												class="size-4 animate-spin motion-reduce:animate-none"
											/>
										{:else if sourceTranscriptTask(id)}
											<ThemeIcon role="close" class="size-4" />
										{:else}
											<ProtectedIcon icon="editor-captions" class="size-4" />
										{/if}
										{sourceTranscriptActionLabel(id)}
									</ContextMenu.Item>
									{#if transcriptionService.sourceTranscriptStatus(id) === 'ready' && !sourceTranscriptTask(id)}
										<ContextMenu.Item
											variant="destructive"
											onclick={() => void removeSourceTranscript(entry.media)}
										>
											<ThemeIcon role="delete" class="size-4" />
											{m.video_editor_source_transcript_delete()}
										</ContextMenu.Item>
									{/if}
								{/if}
								{#if canExtractEmbeddedSubtitles(entry.media)}
									{#if !canTranscribeSource(entry.media)}
										<ContextMenu.Separator />
									{/if}
									<ContextMenu.Item
										disabled={Boolean(issue)}
										onclick={() => openSubtitlePicker(entry.media)}
									>
										<ProtectedIcon icon="editor-captions" class="size-4" />
										{m.video_editor_extract_embedded_subtitles()}
									</ContextMenu.Item>
								{/if}
								{#if isSceneAnalyzableMedia(entry.media)}
									<ContextMenu.Item
										disabled={Boolean(issue) || (mediaProcessing(id) && !sceneBrowser.progress(id))}
										onclick={() => void analyzeMedia(entry.media)}
									>
										{#if sceneBrowser.progress(id)}
											<ThemeIcon role="close" class="size-4" />
										{:else}
											<ThemeIcon role="sparkles" class="size-4" />
										{/if}
										{sceneAnalysisLabel(entry.media)}
									</ContextMenu.Item>
								{/if}
								{#if canGenerateProxy(entry.media)}
									<ContextMenu.Item
										disabled={Boolean(issue) ||
											proxyTask(id)?.status === 'cancelling' ||
											(!proxyTask(id) && otherMediaProcessing(id))}
										onclick={() => runProxyAction(entry.media)}
									>
										{#if proxyTask(id)?.status === 'cancelling'}
											<ProtectedIcon
												icon="loading"
												class="size-4 animate-spin motion-reduce:animate-none"
											/>
										{:else if proxyTask(id)}
											<ThemeIcon role="close" class="size-4" />
										{:else if mediaProxy(id)}
											<ThemeIcon role="delete" class="size-4" />
										{:else}
											<ProtectedIcon icon="media-video" class="size-4" />
										{/if}
										{proxyActionLabel(entry.media)}
									</ContextMenu.Item>
								{/if}
								<ContextMenu.Separator />
								<ContextMenu.Sub>
									<ContextMenu.SubTrigger
										disabled={Boolean(issue) ||
											!upscaleService.canUpscaleMedia(entry.media) ||
											mediaProcessing(id)}
										aria-label={upscaleActionLabel(entry.media)}
										title={upscaleActionLabel(entry.media)}
									>
										<ProtectedIcon icon="editor-upscale" class="size-4" />
										{m.video_editor_media_upscale()}
									</ContextMenu.SubTrigger>
									<ContextMenu.SubContent class="video-editor-theme w-44">
										<ContextMenu.Item onclick={() => upscaleMedia(entry.media, 'liveAction')}>
											{m.video_editor_media_upscale_live_action()}
										</ContextMenu.Item>
										<ContextMenu.Item onclick={() => upscaleMedia(entry.media, 'animation')}>
											{m.video_editor_media_upscale_animation()}
										</ContextMenu.Item>
										<ContextMenu.Item onclick={() => upscaleMedia(entry.media, 'threeD')}>
											{m.video_editor_media_upscale_3d()}
										</ContextMenu.Item>
									</ContextMenu.SubContent>
								</ContextMenu.Sub>
								<ContextMenu.Sub>
									<ContextMenu.SubTrigger
										disabled={Boolean(issue) ||
											!frameInterpolationService.canInterpolateMedia(entry.media) ||
											mediaProcessing(id)}
										aria-label={interpolationActionLabel(entry.media)}
										title={interpolationActionLabel(entry.media)}
									>
										<ProtectedIcon icon="editor-speed" class="size-4" />
										{m.video_editor_media_interpolate()}
									</ContextMenu.SubTrigger>
									<ContextMenu.SubContent class="video-editor-theme w-32">
										{#each SUPPORTED_INTERPOLATION_FACTORS as factor}
											<ContextMenu.Item onclick={() => interpolateMedia(entry.media, factor)}>
												{factor}x
											</ContextMenu.Item>
										{/each}
									</ContextMenu.SubContent>
								</ContextMenu.Sub>
								<ContextMenu.Separator />
								<ContextMenu.Item
									variant="destructive"
									disabled={mediaProcessing(id)}
									onclick={() =>
										selectedMediaIds.has(id) && selectedAssetCount > 1
											? confirmSelectedAssetDelete()
											: confirmMediaDelete(entry.media)}
								>
									<ThemeIcon role="delete" class="size-4" />
									{m.common_delete()}
								</ContextMenu.Item>
							</ContextMenu.Content>
						{/if}
					</ContextMenu.Root>
				{/each}
			</ul>
		</section>
	{/each}
	{#if mediaPool.order.length === 0}
		<div class="px-2 py-6 text-center text-xs text-muted-foreground">
			<ThemeIcon role="image-add" class="mx-auto mb-2 size-5" />
			{m.video_editor_media_empty()}
		</div>
	{:else if visibleMedia.length === 0}
		<p class="px-2 py-6 text-center text-xs text-muted-foreground">
			{m.video_editor_media_no_results()}
		</p>
	{/if}
</div>

<MediaUrlImportDialog bind:open={urlImportOpen} onimport={importUrl} />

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
		? m.video_editor_sequence_delete_title({ name: deleteTargets[0]?.name ?? '' })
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
