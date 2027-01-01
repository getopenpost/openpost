<script lang="ts">
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { MediaQuery } from 'svelte/reactivity';
	import { untrack, type Component } from 'svelte';
	import type { Attachment as SvelteAttachment } from 'svelte/attachments';
	import { fade } from 'svelte/transition';
	import { createInfiniteQuery, createQuery } from '@tanstack/svelte-query';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Popover from '@openpost/ui/components/popover';
	import * as Sheet from '@openpost/ui/components/sheet';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Tabs, TabsList, TabsTrigger } from '@openpost/ui/components/tabs';
	import AppSelect from '#lib/components/app-select.svelte';
	import MediaTagFilter from '#lib/components/media-tag-filter.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import MediaAcquisitionPanel from './media-acquisition-panel.svelte';
	import { mediaGenerationConnectionQuery } from '#lib/query/media-generation.ts';
	import MediaThumbnail from './media-thumbnail.svelte';
	import { mediaThumbSizeForCSS, mediaThumbTierURL } from '#lib/media-thumbnail.ts';
	import { formatVideoDuration } from '#lib/media-presentation.ts';
	import type { MediaUploadResult } from '#lib/media-upload-client.ts';
	import type { MediaPickerVideoSelection } from '#lib/media-picker.ts';
	import { mediaQueryAPI, type LibraryMediaItem } from '#lib/query/media.ts';
	import {
		mediaListInfiniteQueryOptions,
		mediaQueryKeys,
		mediaTagsQueryOptions,
		type MediaQueryAPI
	} from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import type { MediaTag } from '#lib/media-tags.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { listMemeTemplates, memeGeneratorAPI } from '#lib/meme-generator/api.ts';
	import type {
		MemeGeneratorAPI,
		MemeRenderResult,
		MemeSuggestionCandidate
	} from '#lib/meme-generator/types.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import type { VideoConstraint } from '#lib/video/types.ts';

	let {
		open = $bindable(false),
		workspaceId,
		currentSelection = [],
		currentMediaMimeTypes = {},
		accept = ['image/*', 'video/*'],
		maxSelection = 4,
		multiple = true,
		title = m.media_picker_add_media(),
		purpose = 'media_library',
		showCreate = true,
		compactNavigation = false,
		loadMemeEditor,
		loadGeneratePanel,
		desktopSize = 'default',
		presentation = 'dialog',
		initialMode = 'library',
		memeInitialIdea = '',
		memeInitialCandidate,
		memeInitialPreview = '',
		initialFiles = [],
		autoConfirmUploads = false,
		videoConstraints = [],
		onConfirm,
		onInitialFilesConsumed,
		onCreate,
		onCreateTemplate,
		onCreateVideo,
		services = {
			listMedia: mediaQueryAPI.listMedia,
			listTags: mediaQueryAPI.listMediaTags,
			listTemplates: listMemeTemplates,
			memeAPI: memeGeneratorAPI
		}
	}: {
		open?: boolean;
		workspaceId: string;
		currentSelection?: string[];
		currentMediaMimeTypes?: Record<string, string>;
		accept?: string[];
		maxSelection?: number;
		multiple?: boolean;
		title?: string;
		purpose?: string;
		showCreate?: boolean;
		compactNavigation?: boolean;
		loadMemeEditor?: () => Promise<{
			default: Component<
				{
					workspaceId: string;
					api?: MemeGeneratorAPI;
					language?: string;
					initialIdea?: string;
					initialCandidate?: MemeSuggestionCandidate;
					initialPreview?: string;
					onAttach: (
						result: Pick<MemeRenderResult, 'media'>
					) => void | boolean | Promise<void | boolean>;
				},
				{ flush: () => Promise<boolean> }
			>;
		}>;
		/** Adds the Generate tab. The panel picks files with this window, so it is passed in. */
		loadGeneratePanel?: () => Promise<{
			default: Component<{
				workspaceId: string;
				accept?: readonly string[];
				onuse?: (mediaIds: string[]) => void | Promise<void>;
			}>;
		}>;
		desktopSize?: 'default' | 'compact';
		presentation?: 'dialog' | 'sheet';
		initialMode?: 'library' | 'upload' | 'camera' | 'stock' | 'generate' | 'meme';
		memeInitialIdea?: string;
		memeInitialCandidate?: MemeSuggestionCandidate;
		memeInitialPreview?: string;
		initialFiles?: File[];
		autoConfirmUploads?: boolean;
		videoConstraints?: VideoConstraint[];
		onConfirm: (
			mediaIDs: string[],
			media: LibraryMediaItem[]
		) => void | boolean | Promise<void | boolean>;
		onInitialFilesConsumed?: () => void;
		onCreate?: () => void | Promise<void>;
		onCreateTemplate?: () => void | Promise<void>;
		onCreateVideo?: (media?: MediaPickerVideoSelection) => void | Promise<void>;
		services?: {
			listMedia: MediaQueryAPI['listMedia'];
			listTags: MediaQueryAPI['listMediaTags'];
			listTemplates: typeof listMemeTemplates;
			memeAPI: MemeGeneratorAPI;
		};
	} = $props();

	const MEDIA_PICKER_PAGE_SIZE = 40;

	/** The meme editor, loaded on demand so the composer does not bundle it. */
	let memeEditor: { flush: () => Promise<boolean> } | undefined = $state();
	let scrollContainer = $state<HTMLElement>();
	let session = Symbol();
	async function changeOpen(next: boolean) {
		const origin = session;
		if (!next && memeEditor && !(await memeEditor.flush())) return;
		if (origin !== session) return;
		open = next;
	}
	let selectedIDs = $state.raw<string[]>([]);
	let search = $state('');
	let appliedSearch = $state('');
	let actionLoading = $state(false);
	let error = $state('');
	let loadedForWorkspace = $state('');
	let pickerMode = $state<'library' | 'device' | 'camera' | 'stock' | 'generate' | 'meme'>(
		'library'
	);
	let pendingInitialMeme = $state(false);
	let memeAvailability = $state<'idle' | 'checking' | 'available' | 'unavailable' | 'degraded'>(
		'idle'
	);
	let memeAvailabilityController: AbortController | undefined;
	let selectedTagIDs = $state.raw<string[]>([]);
	let showUntagged = $state(false);
	let mediaType = $state<'all' | 'image' | 'video' | 'audio'>('all');
	const activeLibraryFilterCount = $derived(
		(mediaType === 'all' ? 0 : 1) + selectedTagIDs.length + (showUntagged ? 1 : 0)
	);
	let sort = $state<'newest' | 'oldest' | 'name' | 'size' | 'recently_used'>('newest');
	const requestedType = $derived.by(() => {
		if (mediaType !== 'all') return mediaType;
		const allowsImages = mimeTypeAllowed('image');
		const allowsVideos = mimeTypeAllowed('video');
		const allowsAudio = mimeTypeAllowed('audio');
		const allowedTypeCount = [allowsImages, allowsVideos, allowsAudio].filter(Boolean).length;
		if (allowedTypeCount !== 1) return 'all';
		if (allowsVideos) return 'video';
		if (allowsAudio) return 'audio';
		return 'image';
	});
	const libraryFilters = $derived({
		search: appliedSearch,
		type: requestedType,
		assetKind: 'library',
		sort,
		tagIds: selectedTagIDs,
		untagged: showUntagged,
		limit: MEDIA_PICKER_PAGE_SIZE
	});
	const mediaQuery = createInfiniteQuery(() => ({
		...mediaListInfiniteQueryOptions(
			{ listMedia: services.listMedia },
			workspaceId,
			libraryFilters
		),
		enabled: open && Boolean(workspaceId) && pickerMode === 'library'
	}));
	const tagsQuery = createQuery(() => ({
		...mediaTagsQueryOptions({ listMediaTags: services.listTags }, workspaceId),
		enabled: open && Boolean(workspaceId)
	}));
	const tags = $derived<MediaTag[]>(tagsQuery.data?.tags ?? []);
	const media = $derived.by<LibraryMediaItem[]>(() => {
		const seen = new Set<string>();
		const items: LibraryMediaItem[] = [];
		for (const page of mediaQuery.data?.pages ?? []) {
			for (const item of page.media ?? []) {
				if (seen.has(item.id) || !mimeAllowed(item.mime_type)) continue;
				seen.add(item.id);
				items.push({ ...item, tags: item.tags ?? [] });
			}
		}
		return items;
	});
	const loading = $derived(
		Boolean(workspaceId) &&
			pickerMode === 'library' &&
			(mediaQuery.isPending || (mediaQuery.isFetching && !mediaQuery.isFetchingNextPage))
	);
	const loadingMore = $derived(mediaQuery.isFetchingNextPage);
	const loadError = $derived(
		mediaQuery.isError && !mediaQuery.isFetchNextPageError
			? toUserMessage(mediaQuery.error, m.media_picker_load_failed())
			: tagsQuery.isError && !tagsQuery.data
				? toUserMessage(tagsQuery.error, m.media_picker_load_failed())
				: ''
	);
	const pageError = $derived(
		mediaQuery.isFetchNextPageError
			? toUserMessage(mediaQuery.error, m.media_picker_load_failed())
			: ''
	);
	const visibleError = $derived(error || loadError);

	$effect(() => {
		if (!tagsQuery.data) return;
		const validIDs = new Set((tagsQuery.data.tags ?? []).map((tag) => tag.id));
		untrack(() => {
			const nextSelected = selectedTagIDs.filter((id) => validIDs.has(id));
			if (nextSelected.length !== selectedTagIDs.length) {
				selectedTagIDs = nextSelected;
			}
		});
	});

	const canUseCamera = $derived(mimeTypeAllowed('image'));
	const canUseStock = $derived(mimeTypeAllowed('image') || mimeTypeAllowed('video'));
	const generation = createQuery(() => ({
		...mediaGenerationConnectionQuery(workspaceId),
		enabled: open && Boolean(loadGeneratePanel) && Boolean(workspaceId)
	}));
	// Admins see the tab before there is a key, because they can add one there.
	const canGenerate = $derived(
		Boolean(loadGeneratePanel) &&
			Boolean(generation.data?.configured || generation.data?.can_manage)
	);
	const canProbeMeme = $derived(Boolean(loadMemeEditor) && mimeTypeAllowed('image'));
	const canUseMeme = $derived(
		canProbeMeme && (memeAvailability === 'available' || memeAvailability === 'degraded')
	);
	const desktopNavigation = new MediaQuery('min-width: 64rem');
	const useCompactNavigation = $derived(compactNavigation && !desktopNavigation.current);
	const typeFilters = $derived(
		[
			{ value: 'image' as const, label: m.common_images(), allowed: mimeTypeAllowed('image') },
			{ value: 'video' as const, label: m.common_videos(), allowed: mimeTypeAllowed('video') },
			{ value: 'audio' as const, label: m.common_audio(), allowed: mimeTypeAllowed('audio') }
		].filter((item) => item.allowed)
	);
	const emptyTitle = $derived(appliedSearch ? m.media_picker_no_match() : m.media_empty_title());
	const emptyBody = $derived(
		appliedSearch
			? m.media_picker_no_match_body()
			: selectedTagIDs.length > 0 || showUntagged || mediaType !== 'all'
				? m.media_empty_filtered_body()
				: m.media_empty_library_body()
	);
	const selectedVideoForEditing = $derived.by(() => {
		const selectedVideos = selectedIDs
			.map((id) => {
				const loaded = media.find((item) => item.id === id);
				if (loaded) return loaded;
				const mimeType = currentMediaMimeTypes[id] ?? '';
				if (!mimeType.startsWith('video/')) return undefined;
				return { id, mime_type: mimeType } satisfies MediaPickerVideoSelection;
			})
			.filter((item): item is MediaPickerVideoSelection =>
				Boolean(item?.mime_type.startsWith('video/'))
			);
		return selectedVideos.length === 1 ? selectedVideos[0] : undefined;
	});

	const observeMore: SvelteAttachment<HTMLElement> = (element) => {
		if (!('IntersectionObserver' in window)) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (
					entries.some((entry) => entry.isIntersecting) &&
					mediaQuery.hasNextPage &&
					!mediaQuery.isFetchingNextPage &&
					!mediaQuery.isFetchNextPageError
				) {
					void mediaQuery.fetchNextPage();
				}
			},
			{ root: scrollContainer, rootMargin: '200px 0px' }
		);
		observer.observe(element);
		return () => observer.disconnect();
	};

	// Documents are replaced when they save, often with the same workspace. Only another one
	// starts the picker over; otherwise a save would drop what was just picked.
	const pickerWorkspace = $derived(workspaceId);
	$effect(() => {
		if (!open) return;
		const workspace = pickerWorkspace;
		untrack(() => {
			actionLoading = false;
			selectedIDs = [...currentSelection];
			error = '';
			if (loadedForWorkspace !== workspace) {
				memeAvailability = 'idle';
				selectedTagIDs = [];
				showUntagged = false;
				mediaType = 'all';
				search = '';
				appliedSearch = '';
				loadedForWorkspace = workspace;
			}
			const requestedMode =
				initialFiles.length > 0 ? 'device' : initialMode === 'upload' ? 'device' : initialMode;
			pendingInitialMeme = requestedMode === 'meme' && !canUseMeme;
			pickerMode = pendingInitialMeme ? 'library' : requestedMode;
			void probeMemeAvailability();
		});
		return () => {
			session = Symbol();
			cancelMemeAvailabilityProbe();
		};
	});

	async function selectPickerMode(nextMode: typeof pickerMode): Promise<void> {
		const origin = session;
		if (memeEditor && !(await memeEditor.flush())) return;
		if (!open || origin !== session) return;
		pendingInitialMeme = false;
		pickerMode = nextMode;
	}

	async function probeMemeAvailability(): Promise<void> {
		cancelMemeAvailabilityProbe();
		if (!canProbeMeme || !workspaceId) {
			memeAvailability = 'unavailable';
			pendingInitialMeme = false;
			if (pickerMode === 'meme') pickerMode = 'library';
			return;
		}

		if (memeAvailability !== 'available' && memeAvailability !== 'degraded') {
			memeAvailability = 'checking';
		}
		const controller = new AbortController();
		memeAvailabilityController = controller;
		try {
			const result = await services.listTemplates({
				workspaceId,
				limit: 1,
				signal: controller.signal
			});
			if (controller.signal.aborted || memeAvailabilityController !== controller) return;
			memeAvailability = result.configured ? 'available' : 'unavailable';
			if (result.configured && pendingInitialMeme) pickerMode = 'meme';
			pendingInitialMeme = false;
			if (!result.configured && pickerMode === 'meme') pickerMode = 'library';
		} catch {
			if (controller.signal.aborted || memeAvailabilityController !== controller) return;
			memeAvailability = 'degraded';
			if (pendingInitialMeme) pickerMode = 'meme';
			pendingInitialMeme = false;
		} finally {
			if (memeAvailabilityController === controller) memeAvailabilityController = undefined;
		}
	}

	function cancelMemeAvailabilityProbe(): void {
		memeAvailabilityController?.abort();
		memeAvailabilityController = undefined;
	}

	function changeTagFilters(tagIDs: string[], untagged: boolean): void {
		selectedTagIDs = tagIDs;
		showUntagged = untagged;
	}

	function submitSearch(): void {
		const next = search.trim();
		if (next === appliedSearch) {
			void mediaQuery.refetch();
			return;
		}
		appliedSearch = next;
	}

	function uploadTagID(): string | undefined {
		if (!showUntagged && selectedTagIDs.length === 1) return selectedTagIDs[0];
		return undefined;
	}

	function mimeAllowed(mime: string): boolean {
		return accept.some((accepted) =>
			accepted.endsWith('/*') ? mime.startsWith(accepted.slice(0, -1)) : mime === accepted
		);
	}

	function mimeTypeAllowed(type: 'image' | 'video' | 'audio'): boolean {
		return accept.some((accepted) => accepted === `${type}/*` || accepted.startsWith(`${type}/`));
	}

	function toggleMedia(id: string): void {
		const candidate = media.find((item) => item.id === id);
		if (
			candidate?.mime_type.startsWith('video/') &&
			(candidate.processing_status !== 'ready' || candidate.analysis_status !== 'ready')
		) {
			error =
				candidate.analysis_error ||
				(candidate.analysis_status === 'failed'
					? m.media_video_processing_failed()
					: m.video_upload_processing());
			return;
		}
		if (selectedIDs.includes(id)) {
			selectedIDs = selectedIDs.filter((item) => item !== id);
			return;
		}
		if (!multiple) {
			selectedIDs = [id];
			return;
		}
		if (selectedIDs.length >= maxSelection) {
			error = m.media_picker_selection_limit({ maximum: maxSelection });
			return;
		}
		selectedIDs = [...selectedIDs, id];
	}

	async function confirmSelection(ids: string[], available: LibraryMediaItem[]): Promise<void> {
		if (!open || actionLoading || !ids.length) return;
		const origin = session;
		actionLoading = true;
		error = '';
		try {
			const confirmed = await onConfirm(
				ids,
				ids
					.map((id) => available.find((item) => item.id === id))
					.filter((item): item is LibraryMediaItem => Boolean(item))
			);
			if (origin !== session) return;
			if (confirmed === false) error = m.media_picker_add_failed();
			else open = false;
		} catch (cause) {
			if (origin === session) error = toUserMessage(cause, m.media_picker_add_failed());
		} finally {
			if (origin === session) actionLoading = false;
		}
	}

	function handleUploaded(results: MediaUploadResult[]): Promise<void> {
		return addSaved(
			results.map((item) => item.id),
			autoConfirmUploads
		);
	}

	/** Selects files that were just saved to Media and, when asked, adds them right away. */
	async function addSaved(savedIDs: string[], confirm: boolean): Promise<void> {
		if (!open) return;
		const origin = session;
		const uploadedIDs = savedIDs.filter(Boolean);
		selectedIDs = multiple
			? [...new Set([...selectedIDs, ...uploadedIDs])].slice(0, maxSelection)
			: uploadedIDs.slice(0, 1);
		const ids = selectedIDs;
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: mediaQueryKeys.lists(workspaceId) }),
			queryClient.invalidateQueries({ queryKey: mediaQueryKeys.tags(workspaceId) })
		]);
		if (!confirm || origin !== session || ids !== selectedIDs || !open) return;
		let available = media;
		if (selectedIDs.some((id) => !available.some((item) => item.id === id))) {
			const fetched = await queryClient.fetchInfiniteQuery(
				mediaListInfiniteQueryOptions(
					{ listMedia: services.listMedia },
					workspaceId,
					libraryFilters
				)
			);
			available = fetched.pages
				.flatMap((page) => page.media ?? [])
				.filter((item) => mimeAllowed(item.mime_type))
				.map((item) => ({ ...item, tags: item.tags ?? [] }));
		}
		if (origin === session && ids === selectedIDs) await confirmSelection(ids, available);
	}

	function memeMediaItem(result: MemeRenderResult['media']): LibraryMediaItem {
		return {
			id: result.id,
			workspace_id: workspaceId,
			mime_type: result.mime_type,
			size: result.size,
			original_filename: result.original_filename,
			width: 0,
			height: 0,
			alt_text: result.alt_text,
			is_favorite: false,
			created_at: new Date().toISOString(),
			url: result.url,
			thumbnail_url: result.url,
			usage_count: 0,
			can_delete: true,
			processing_status: result.processing_status,
			processing_progress: result.processing_progress,
			analysis_status: result.analysis_status,
			analysis_error: result.analysis_error,
			poster_thumbnail_url: result.poster_thumbnail_url,
			duration_ms: 0,
			frame_rate: 0,
			source: result.source,
			asset_kind: result.asset_kind,
			parent_media_id: result.parent_media_id,
			design_document_id: result.design_document_id,
			design_page_id: result.design_page_id,
			tags: []
		};
	}

	async function handleMemeAttached(result: Pick<MemeRenderResult, 'media'>): Promise<boolean> {
		const origin = session;
		const generated = memeMediaItem(result.media);
		if (multiple && selectedIDs.length >= maxSelection && !selectedIDs.includes(generated.id)) {
			error = m.media_picker_selection_limit({ maximum: maxSelection });
			return false;
		}
		const nextIDs = multiple
			? [...new Set([...selectedIDs, generated.id])].slice(0, maxSelection)
			: [generated.id];
		const selectedMedia = nextIDs
			.map((id) => (id === generated.id ? generated : media.find((item) => item.id === id)))
			.filter((item): item is LibraryMediaItem => Boolean(item));
		const confirmed = await onConfirm(nextIDs, selectedMedia);
		if (origin !== session || confirmed === false) return false;
		selectedIDs = nextIDs;
		open = false;
		void queryClient.invalidateQueries({ queryKey: mediaQueryKeys.lists(workspaceId) });
		void queryClient.invalidateQueries({ queryKey: mediaQueryKeys.tags(workspaceId) });
		return true;
	}

	async function openEditor(launch: () => void | Promise<void>, fallback: string) {
		if (!open || actionLoading) return;
		const origin = session;
		actionLoading = true;
		error = '';
		try {
			if (memeEditor && !(await memeEditor.flush())) return;
			if (origin !== session || !open) return;
			await launch();
			if (origin === session) open = false;
		} catch (cause) {
			if (origin === session) error = toUserMessage(cause, fallback);
		} finally {
			if (origin === session) actionLoading = false;
		}
	}

	function createDesign() {
		return openEditor(
			onCreate ??
				(() =>
					goto(
						resolveAppPath(
							`/image-editor/new?workspace=${encodeURIComponent(workspaceId)}&purpose=${encodeURIComponent(purpose)}`
						)
					)),
			m.media_picker_image_editor_failed()
		);
	}

	function createTemplate() {
		return openEditor(
			onCreateTemplate ?? (() => goto(resolveAppPath('/templates'))),
			m.templates_load_failed()
		);
	}

	function createVideo() {
		const launch = onCreateVideo;
		if (launch)
			return openEditor(
				() => launch(selectedVideoForEditing),
				m.media_picker_video_editor_failed()
			);
	}
</script>

{#snippet pickerBody()}
	<div
		class="flex shrink-0 items-center gap-1 border-b bg-muted/10 px-3 py-2 sm:px-4"
		role="group"
		aria-label={m.media_source()}
	>
		<Tabs
			value={pickerMode}
			onValueChange={(value) => void selectPickerMode(value as typeof pickerMode)}
			class="min-w-0 flex-1"
		>
			<TabsList
				class="w-full min-w-0 justify-start gap-1 overflow-x-auto"
				aria-label={m.media_source()}
			>
				<TabsTrigger value="library" class="flex-none px-3 [@media(pointer:coarse)]:min-h-11">
					<ThemeIcon role="media" />
					{m.media_picker_library()}
				</TabsTrigger>
				<TabsTrigger
					value="device"
					class="flex-none px-3 [@media(pointer:coarse)]:min-h-11"
					disabled={actionLoading || selectedIDs.length >= maxSelection}
				>
					<ThemeIcon role="upload" />
					{m.media_upload_device()}
				</TabsTrigger>
				{#if !useCompactNavigation && canUseCamera}
					<TabsTrigger
						value="camera"
						class="flex-none px-3 [@media(pointer:coarse)]:min-h-11"
						disabled={actionLoading || selectedIDs.length >= maxSelection}
					>
						<ThemeIcon role="camera" />
						{m.common_camera()}
					</TabsTrigger>
				{/if}
				{#if !useCompactNavigation && canUseStock}
					<TabsTrigger
						value="stock"
						class="flex-none px-3 [@media(pointer:coarse)]:min-h-11"
						disabled={actionLoading || selectedIDs.length >= maxSelection}
					>
						<ThemeIcon role="image" />
						{m.stock_media()}
					</TabsTrigger>
				{/if}
				{#if !useCompactNavigation && canGenerate}
					<TabsTrigger
						value="generate"
						class="flex-none px-3 [@media(pointer:coarse)]:min-h-11"
						disabled={actionLoading || selectedIDs.length >= maxSelection}
					>
						<ThemeIcon role="sparkles" />
						{m.common_generate()}
					</TabsTrigger>
				{/if}
				{#if !useCompactNavigation && canUseMeme}
					<TabsTrigger
						value="meme"
						class="flex-none px-3 [@media(pointer:coarse)]:min-h-11"
						disabled={actionLoading || selectedIDs.length >= maxSelection}
					>
						<ProtectedIcon icon="editor-emoji" />
						{m.common_meme()}
					</TabsTrigger>
				{/if}
			</TabsList>
		</Tabs>
		{#if !useCompactNavigation && showCreate && mimeTypeAllowed('image')}
			<Button
				variant="ghost"
				size="sm"
				class="shrink-0"
				disabled={actionLoading}
				onclick={createTemplate}
			>
				<ThemeIcon role="editors" />{m.common_templates()}
			</Button>
		{/if}
		{#if !useCompactNavigation && showCreate}
			<Button
				variant="ghost"
				size="sm"
				class="min-h-9 shrink-0 rounded-lg px-3 shadow-none [@media(pointer:coarse)]:min-h-11"
				disabled={actionLoading}
				onclick={createDesign}
			>
				<ThemeIcon role="appearance" />
				{m.media_picker_create()}
			</Button>
		{/if}
		{#if !useCompactNavigation && onCreateVideo}
			<Button
				variant="ghost"
				size="sm"
				class="min-h-9 shrink-0 rounded-lg px-3 shadow-none [@media(pointer:coarse)]:min-h-11"
				disabled={actionLoading}
				onclick={createVideo}
			>
				<ThemeIcon role="video" />
				{selectedVideoForEditing ? m.media_edit_video_editor() : m.media_picker_create_video()}
			</Button>
		{/if}
		{#if useCompactNavigation}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="outline"
							size="icon"
							class="shrink-0 shadow-none [@media(pointer:coarse)]:size-11"
							aria-label={m.sidebar_more()}
						>
							<ThemeIcon role="more-horizontal" />
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content class="w-56" align="end">
					{#if canUseCamera}
						<DropdownMenu.Item
							disabled={actionLoading || selectedIDs.length >= maxSelection}
							onclick={() => selectPickerMode('camera')}
						>
							<ThemeIcon role="camera" class="size-4" />
							{m.common_take_photo()}
						</DropdownMenu.Item>
					{/if}
					{#if canUseStock}
						<DropdownMenu.Item
							disabled={actionLoading || selectedIDs.length >= maxSelection}
							onclick={() => selectPickerMode('stock')}
						>
							<ThemeIcon role="image" class="size-4" />
							{m.common_search_stock_media()}
						</DropdownMenu.Item>
					{/if}
					{#if canGenerate}
						<DropdownMenu.Item
							disabled={actionLoading || selectedIDs.length >= maxSelection}
							reason={selectedIDs.length >= maxSelection
								? m.media_picker_selection_limit({ maximum: maxSelection })
								: m.common_loading()}
							onclick={() => selectPickerMode('generate')}
						>
							<ThemeIcon role="sparkles" class="size-4" />
							{m.common_generate()}
						</DropdownMenu.Item>
					{/if}
					{#if canUseMeme}
						<DropdownMenu.Item
							disabled={actionLoading || selectedIDs.length >= maxSelection}
							onclick={() => selectPickerMode('meme')}
						>
							<ProtectedIcon icon="editor-emoji" class="size-4" />
							{m.common_make_a_meme()}
						</DropdownMenu.Item>
					{/if}
					{#if (canUseCamera || canUseStock || canGenerate || canUseMeme) && (showCreate || onCreateVideo)}
						<DropdownMenu.Separator />
					{/if}
					{#if showCreate && mimeTypeAllowed('image')}
						<DropdownMenu.Item disabled={actionLoading} onSelect={createTemplate}>
							<ThemeIcon role="editors" class="size-4" />{m.common_start_from_a_template()}
						</DropdownMenu.Item>
					{/if}
					{#if showCreate}
						<DropdownMenu.Item disabled={actionLoading} onSelect={createDesign}>
							<ThemeIcon role="appearance" class="size-4" />
							{m.media_picker_create()}
						</DropdownMenu.Item>
					{/if}
					{#if onCreateVideo}
						<DropdownMenu.Item disabled={actionLoading} onSelect={createVideo}>
							<ThemeIcon role="video" class="size-4" />
							{selectedVideoForEditing
								? m.media_edit_video_editor()
								: m.media_picker_create_video()}
						</DropdownMenu.Item>
					{/if}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
	</div>

	{#if pickerMode === 'library'}
		<div class="min-h-0 flex-1 overflow-y-auto px-4 py-3" bind:this={scrollContainer}>
			<form
				class="mb-3 flex gap-2"
				onsubmit={(event) => {
					event.preventDefault();
					submitSearch();
				}}
			>
				<div class="relative min-w-0 flex-1">
					{#if loading}
						<ProtectedIcon
							icon="loading"
							class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground motion-reduce:animate-none"
						/>
					{:else}
						<ThemeIcon
							role="search"
							class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
						/>
					{/if}
					<Input
						bind:value={search}
						oninput={() => {
							if (!search.trim() && appliedSearch) appliedSearch = '';
						}}
						type="search"
						enterkeyhint="search"
						class="ps-9"
						placeholder={m.image_editor_search_media()}
						aria-label={m.image_editor_search_media()}
					/>
				</div>
				<Popover.Root>
					<Popover.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								type="button"
								variant="outline"
								aria-label={m.common_filters()}
								class="shrink-0 gap-1.5"
							>
								<ThemeIcon role="filter" class="size-4" />
								<span class="hidden sm:inline">{m.common_filters()}</span>
								{#if activeLibraryFilterCount > 0}
									<span class="rounded-full bg-muted px-1.5 text-xs tabular-nums">
										{activeLibraryFilterCount}
									</span>
								{/if}
							</Button>
						{/snippet}
					</Popover.Trigger>
					<Popover.Content align="end" class="w-80 space-y-4">
						{#if typeFilters.length > 1}
							<div class="space-y-1.5">
								<p class="text-sm font-medium">{m.media_type()}</p>
								<SegmentedControl
									options={[{ value: 'all' as const, label: m.media_all_types() }, ...typeFilters]}
									value={mediaType}
									label={m.media_type()}
									onchange={(value) => {
										mediaType = value;
									}}
								/>
							</div>
						{/if}
						<div class="space-y-1.5">
							<p class="text-sm font-medium">{m.media_filter_by_tag()}</p>
							<MediaTagFilter
								{tags}
								selectedIds={selectedTagIDs}
								untagged={showUntagged}
								onChange={changeTagFilters}
							/>
						</div>
						<div class="space-y-1.5">
							<p class="text-sm font-medium">{m.common_sort_by()}</p>
							<AppSelect
								value={sort}
								ariaLabel={m.common_sort_by()}
								onValueChange={(value) => {
									sort = value as typeof sort;
								}}
								options={[
									{ value: 'newest', label: m.common_newest() },
									{ value: 'oldest', label: m.media_sort_oldest() },
									{ value: 'name', label: m.media_sort_name() },
									{ value: 'size', label: m.media_sort_size() },
									{ value: 'recently_used', label: m.media_recently_used() }
								]}
							/>
						</div>
					</Popover.Content>
				</Popover.Root>
			</form>
			{#if loading && media.length === 0}
				<PageLoading layout="gallery" label={m.media_picker_loading()} items={8} />
			{:else if loadError && media.length === 0}
				<InlineNotice tone="error" message={loadError}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={() => void mediaQuery.refetch()}>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{:else if media.length === 0}
				<div
					class="flex min-h-48 flex-col items-center justify-center rounded-xl border border-dashed px-4 text-center"
				>
					<ThemeIcon role="image" class="mb-3 size-8 text-muted-foreground" />
					<p class="font-medium">{emptyTitle}</p>
					<p class="mt-1 text-sm text-muted-foreground">{emptyBody}</p>
					{#if mediaQuery.hasNextPage}
						<Button
							type="button"
							variant="outline"
							size="sm"
							class="mt-3"
							disabled={loadingMore}
							onclick={() => void mediaQuery.fetchNextPage()}
						>
							{m.common_load_more()}
						</Button>
					{/if}
				</div>
			{:else}
				<div class="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
					{#each media as item (item.id)}
						<button
							type="button"
							class="relative aspect-square overflow-hidden rounded-lg bg-muted text-start outline-none focus-visible:ring-2 focus-visible:ring-ring {selectedIDs.includes(
								item.id
							)
								? 'ring-3 ring-primary ring-offset-1 ring-offset-background'
								: ''}"
							onclick={() => toggleMedia(item.id)}
							disabled={actionLoading}
							aria-pressed={selectedIDs.includes(item.id)}
							aria-label={m.media_select_item({ name: item.original_filename })}
						>
							{#if item.mime_type.startsWith('video/') || item.mime_type.startsWith('image/')}
								<MediaThumbnail
									{item}
									fallbackAlt={item.original_filename}
									still={item.mime_type.startsWith('image/')
										? mediaThumbTierURL(item.id, mediaThumbSizeForCSS(140))
										: undefined}
									class="size-full object-cover"
								>
									{#snippet noStill()}
										<div class="flex size-full items-center justify-center">
											{#if item.processing_status === 'processing'}
												<ProtectedIcon
													icon="loading"
													class="size-6 animate-spin text-muted-foreground motion-reduce:animate-none"
												/>
											{:else}
												<ThemeIcon role="video" class="size-7 text-muted-foreground" />
											{/if}
										</div>
									{/snippet}
								</MediaThumbnail>
								{#if item.mime_type.startsWith('video/') && item.duration_ms > 0}
									<span
										class="absolute end-1.5 bottom-1.5 rounded-md bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums"
									>
										<span class="sr-only">{m.common_duration()}</span>{formatVideoDuration(
											item.duration_ms
										)}
									</span>
								{/if}
							{:else}
								<div class="flex size-full flex-col items-center justify-center gap-2 p-2">
									<ProtectedIcon icon="media-audio" class="size-7 text-muted-foreground" />
									<span class="line-clamp-2 text-center text-xs text-muted-foreground">
										{item.original_filename}
									</span>
								</div>
							{/if}
							{#if selectedIDs.includes(item.id)}
								<span
									class="absolute start-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground tabular-nums shadow-sm"
								>
									{#if multiple && maxSelection > 1}
										{selectedIDs.indexOf(item.id) + 1}
									{:else}
										<ThemeIcon role="check" class="size-3.5" />
									{/if}
								</span>
							{/if}
						</button>
					{/each}
				</div>
				{#if pageError}
					<div class="mt-3">
						<InlineNotice tone="error" message={pageError}>
							{#snippet actions()}
								<Button
									type="button"
									variant="outline"
									size="sm"
									onclick={() => void mediaQuery.fetchNextPage()}
								>
									{m.common_retry()}
								</Button>
							{/snippet}
						</InlineNotice>
					</div>
				{:else if mediaQuery.hasNextPage}
					<div
						class="mt-3 flex justify-center py-2"
						data-testid="media-picker-load-more"
						{@attach observeMore}
					>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={loadingMore}
							onclick={() => void mediaQuery.fetchNextPage()}
						>
							{#if loadingMore}
								<ProtectedIcon
									icon="loading"
									class="size-3.5 animate-spin motion-reduce:animate-none"
								/>
							{/if}
							{loadingMore ? m.common_loading() : m.common_load_more()}
						</Button>
					</div>
				{/if}
			{/if}
		</div>
	{:else if pickerMode === 'meme'}
		<div class="meme-picker-body flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-0">
			{#if loadMemeEditor}
				{#await loadMemeEditor()}
					<PageLoading label={m.common_loading()} />
				{:then module}
					<module.default
						bind:this={memeEditor}
						{workspaceId}
						api={services.memeAPI}
						language={getLocaleTag()}
						initialIdea={memeInitialIdea}
						initialCandidate={memeInitialCandidate}
						initialPreview={memeInitialPreview}
						onAttach={handleMemeAttached}
					/>
				{:catch}
					<div class="p-4">
						<InlineNotice tone="error" message={m.media_picker_load_failed()}>
							{#snippet actions()}
								<Button variant="outline" onclick={() => window.location.reload()}>
									{m.common_refresh()}
								</Button>
							{/snippet}
						</InlineNotice>
					</div>
				{/await}
			{/if}
		</div>
	{:else if pickerMode === 'generate'}
		<div class="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
			{#if loadGeneratePanel}
				{#await loadGeneratePanel()}
					<PageLoading label={m.common_loading()} />
				{:then module}
					{#key workspaceId}
						<module.default {workspaceId} {accept} onuse={(ids) => addSaved(ids, true)} />
					{/key}
				{:catch}
					<InlineNotice tone="error" message={m.media_picker_load_failed()}>
						{#snippet actions()}
							<Button variant="outline" onclick={() => window.location.reload()}>
								{m.common_refresh()}
							</Button>
						{/snippet}
					</InlineNotice>
				{/await}
			{/if}
		</div>
	{:else if open}
		<div
			class="min-h-0 flex-1 overflow-y-auto bg-gradient-to-b from-muted/5 to-transparent p-4 sm:p-5"
		>
			{#key [workspaceId, pickerMode]}
				<div in:fade={{ duration: 150 }}>
					<MediaAcquisitionPanel
						mode={pickerMode}
						{workspaceId}
						{accept}
						maxFiles={Math.max(1, maxSelection - selectedIDs.length)}
						retentionClass={purpose === 'media_library' ? 'library' : 'temporary'}
						tagId={uploadTagID()}
						{videoConstraints}
						{initialFiles}
						{onInitialFilesConsumed}
						onUploaded={handleUploaded}
					/>
				</div>
			{/key}
		</div>
	{/if}
	{#if pickerMode !== 'meme' && (pickerMode === 'library' || selectedIDs.length > 0)}
		{#if visibleError && media.length > 0}
			<div
				class="mx-4 mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
				role="alert"
			>
				{visibleError}
			</div>
		{:else if error}
			<div
				class="mx-4 mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
				role="alert"
			>
				{error}
			</div>
		{/if}
		<Dialog.Footer class="border-t px-4 py-3">
			<Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
			<Button
				onclick={() => confirmSelection(selectedIDs, media)}
				disabled={actionLoading || selectedIDs.length === 0}
			>
				{#if actionLoading}
					<ProtectedIcon icon="loading" class="animate-spin motion-reduce:animate-none" />
				{/if}
				{m.media_picker_add_media()}
			</Button>
		</Dialog.Footer>
	{/if}
{/snippet}

{#if presentation === 'sheet'}
	<Sheet.Root bind:open={() => open, (value) => void changeOpen(value)}>
		<Sheet.Content
			side="right"
			class="flex h-dvh w-full flex-col gap-0 p-0 {pickerMode === 'meme'
				? 'sm:max-w-[90rem]!'
				: 'sm:max-w-2xl'}"
		>
			<Sheet.Header class="border-b px-4 py-3 pe-14 text-start">
				<Sheet.Title>{pickerMode === 'meme' ? m.common_make_a_meme() : title}</Sheet.Title>
				<Sheet.Description>
					{pickerMode === 'meme'
						? m.meme_generator_description()
						: m.media_picker_selected_count({
								selected: selectedIDs.length,
								maximum: maxSelection
							})}
				</Sheet.Description>
			</Sheet.Header>
			{@render pickerBody()}
		</Sheet.Content>
	</Sheet.Root>
{:else}
	<Dialog.Root bind:open={() => open, (value) => void changeOpen(value)}>
		<Dialog.Content
			mobileLayout="fullscreen"
			class="flex flex-col gap-0 p-0 {pickerMode === 'meme'
				? 'meme-picker-workbench overflow-hidden sm:w-[min(96vw,90rem)] sm:max-w-[90rem]'
				: desktopSize === 'compact'
					? 'sm:h-[min(640px,calc(100dvh-2rem))] sm:max-w-3xl'
					: 'sm:h-[min(760px,calc(100dvh-2rem))] sm:max-w-5xl'}"
		>
			<Dialog.Header class="border-b px-4 py-3 pe-14">
				<Dialog.Title>{pickerMode === 'meme' ? m.common_make_a_meme() : title}</Dialog.Title>
				<Dialog.Description>
					{pickerMode === 'meme'
						? m.meme_generator_description()
						: m.media_picker_selected_count({
								selected: selectedIDs.length,
								maximum: maxSelection
							})}
				</Dialog.Description>
			</Dialog.Header>
			{@render pickerBody()}
		</Dialog.Content>
	</Dialog.Root>
{/if}

<style>
	:global([data-slot='dialog-content'].meme-picker-workbench) {
		display: grid;
		height: 100dvh;
		max-height: 100dvh;
		grid-template-rows: auto auto minmax(0, 1fr);
		overflow: hidden;
	}

	:global([data-slot='dialog-content'].meme-picker-workbench > [data-slot='dialog-close']) {
		position: absolute;
	}

	.meme-picker-body {
		display: flex;
		min-height: 0;
		overflow: hidden;
	}

	@media (min-width: 40rem) {
		:global(.meme-picker-workbench) {
			height: min(56.25rem, calc(100dvh - 2rem));
			max-height: min(56.25rem, calc(100dvh - 2rem));
		}
	}
</style>
