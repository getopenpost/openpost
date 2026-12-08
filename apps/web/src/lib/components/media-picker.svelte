<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { mergeProps } from 'bits-ui';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { MediaQuery } from 'svelte/reactivity';
	import { untrack, type Component } from 'svelte';
	import { fade } from 'svelte/transition';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import * as Sheet from '#lib/components/ui/sheet/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Tabs, TabsList, TabsTrigger } from '#lib/components/ui/tabs/index.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import MediaTagFilter from '#lib/components/media-tag-filter.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import MediaAcquisitionPanel from './media-acquisition-panel.svelte';
	import MediaThumbnail from './media-thumbnail.svelte';
	import type { MediaUploadResult } from '#lib/media-upload-client.ts';
	import type { MediaPickerVideoSelection } from '#lib/media-picker.ts';
	import { queryLibraryMedia, type LibraryMediaItem } from '#lib/query/media.ts';
	import { mediaQueryKeys } from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import { listMediaTags, type MediaTag } from '#lib/media-tags.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { listMemeTemplates, memeGeneratorAPI } from '#lib/meme-generator/api.ts';
	import type {
		MemeGeneratorAPI,
		MemeRenderResult,
		MemeSuggestionCandidate
	} from '#lib/meme-generator/types.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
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
			listMedia: queryLibraryMedia,
			listTags: listMediaTags,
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
		desktopSize?: 'default' | 'compact';
		presentation?: 'dialog' | 'sheet';
		initialMode?: 'library' | 'upload' | 'camera' | 'stock' | 'meme';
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
			listMedia: typeof queryLibraryMedia;
			listTags: typeof listMediaTags;
			listTemplates: typeof listMemeTemplates;
			memeAPI: MemeGeneratorAPI;
		};
	} = $props();

	/** The meme editor, loaded on demand so the composer does not bundle it. */
	let memeEditor: { flush: () => Promise<boolean> } | undefined = $state();
	async function changeOpen(next: boolean) {
		if (!next && !((await memeEditor?.flush()) ?? true)) return;
		open = next;
		handleOpenChange(next);
	}
	let media = $state<LibraryMediaItem[]>([]);
	let selectedIDs = $state.raw<string[]>([]);
	let search = $state('');
	let loading = $state(true);
	let actionLoading = $state(false);
	let error = $state('');
	let loadedForWorkspace = $state('');
	let pickerMode = $state<'library' | 'device' | 'camera' | 'stock' | 'meme'>('library');
	let pendingInitialMeme = $state(false);
	let memeAvailability = $state<'idle' | 'checking' | 'available' | 'unavailable' | 'degraded'>(
		'idle'
	);
	let memeAvailabilityController: AbortController | undefined;
	let tags = $state<MediaTag[]>([]);
	let selectedTagIDs = $state.raw<string[]>([]);
	let showUntagged = $state(false);
	let mediaType = $state<'all' | 'image' | 'video' | 'audio'>('all');
	const activeLibraryFilterCount = $derived(
		(mediaType === 'all' ? 0 : 1) + selectedTagIDs.length + (showUntagged ? 1 : 0)
	);
	let sort = $state<'newest' | 'oldest' | 'name' | 'size' | 'recently_used'>('newest');
	const canUseCamera = $derived(mimeTypeAllowed('image'));
	const canUseStock = $derived(mimeTypeAllowed('image') || mimeTypeAllowed('video'));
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
	const emptyTitle = $derived(search.trim() ? m.media_picker_no_match() : m.media_empty_title());
	const emptyBody = $derived(
		search.trim()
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

	function initializePicker(): () => void {
		untrack(() => {
			selectedIDs = [...currentSelection];
			error = '';
			const requestedMode =
				initialFiles.length > 0 ? 'device' : initialMode === 'upload' ? 'device' : initialMode;
			pendingInitialMeme = requestedMode === 'meme' && !canUseMeme;
			pickerMode = pendingInitialMeme ? 'library' : requestedMode;
			if (loadedForWorkspace !== workspaceId) {
				media = [];
				selectedTagIDs = [];
				showUntagged = false;
				mediaType = 'all';
			}
			void Promise.all([loadMedia(), loadTags()]);
			void probeMemeAvailability();
		});
		return cancelMemeAvailabilityProbe;
	}

	function handleOpenChange(nextOpen: boolean): void {
		if (nextOpen) {
			initializePicker();
			return;
		}
		cancelMemeAvailabilityProbe();
		pendingInitialMeme = false;
	}

	async function selectPickerMode(nextMode: typeof pickerMode): Promise<void> {
		if (!((await memeEditor?.flush()) ?? true)) return;
		pendingInitialMeme = false;
		pickerMode = nextMode;
		if (nextMode === 'library') void loadMedia();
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

	async function loadTags(): Promise<void> {
		if (!workspaceId) return;
		try {
			const result = await services.listTags(workspaceId);
			tags = result.tags;
			const validIDs = new Set(result.tags.map((tag) => tag.id));
			const nextSelected = selectedTagIDs.filter((id) => validIDs.has(id));
			if (nextSelected.length !== selectedTagIDs.length) {
				selectedTagIDs = nextSelected;
				void loadMedia();
			}
		} catch (cause) {
			error = toUserMessage(cause, m.media_picker_load_failed());
		}
	}

	function changeTagFilters(tagIDs: string[], untagged: boolean): void {
		selectedTagIDs = tagIDs;
		showUntagged = untagged;
		void loadMedia();
	}

	function uploadTagID(): string | undefined {
		if (!showUntagged && selectedTagIDs.length === 1) return selectedTagIDs[0];
		return undefined;
	}

	async function loadMedia(): Promise<void> {
		if (!workspaceId) return;
		loading = true;
		error = '';
		try {
			const allowsImages = accept.some((mime) => mime === 'image/*' || mime.startsWith('image/'));
			const allowsVideos = accept.some((mime) => mime === 'video/*' || mime.startsWith('video/'));
			const allowsAudio = accept.some((mime) => mime === 'audio/*' || mime.startsWith('audio/'));
			const allowedTypeCount = [allowsImages, allowsVideos, allowsAudio].filter(Boolean).length;
			const requestedType =
				mediaType !== 'all'
					? mediaType
					: allowedTypeCount !== 1
						? 'all'
						: allowsVideos
							? 'video'
							: allowsAudio
								? 'audio'
								: 'image';
			media = (
				await services.listMedia(workspaceId, search, requestedType, {
					tagIds: selectedTagIDs,
					untagged: showUntagged,
					sort
				})
			).filter((item) => mimeAllowed(item.mime_type));
			loadedForWorkspace = workspaceId;
		} catch (cause) {
			error = toUserMessage(cause, m.media_picker_load_failed());
		} finally {
			loading = false;
		}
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

	async function confirm(): Promise<void> {
		actionLoading = true;
		error = '';
		try {
			const confirmed = await onConfirm(
				selectedIDs,
				selectedIDs
					.map((id) => media.find((item) => item.id === id))
					.filter((item): item is LibraryMediaItem => Boolean(item))
			);
			if (confirmed === false) {
				error = m.media_picker_add_failed();
				return;
			}
			open = false;
		} catch (cause) {
			error = toUserMessage(cause, m.media_picker_add_failed());
		} finally {
			actionLoading = false;
		}
	}

	async function handleUploaded(results: MediaUploadResult[]): Promise<void> {
		await queryClient.invalidateQueries({ queryKey: mediaQueryKeys.lists(workspaceId) });
		await Promise.all([loadMedia(), loadTags()]);
		const uploadedIDs = results.map((item) => item.id).filter(Boolean);
		selectedIDs = multiple
			? [...new Set([...selectedIDs, ...uploadedIDs])].slice(0, maxSelection)
			: uploadedIDs.slice(0, 1);
		if (!autoConfirmUploads) {
			return;
		}
		const confirmed = await onConfirm(
			selectedIDs,
			selectedIDs
				.map((id) => media.find((item) => item.id === id))
				.filter((item): item is LibraryMediaItem => Boolean(item))
		);
		if (confirmed === false) {
			error = m.media_picker_add_failed();
			return;
		}
		open = false;
		return;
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
		if (confirmed === false) return false;
		selectedIDs = nextIDs;
		open = false;
		void queryClient.invalidateQueries({ queryKey: mediaQueryKeys.lists(workspaceId) });
		void Promise.all([loadMedia(), loadTags()]);
		return true;
	}

	async function createDesign(): Promise<void> {
		actionLoading = true;
		error = '';
		try {
			if (!((await memeEditor?.flush()) ?? true)) return;
			if (onCreate) {
				await onCreate();
				open = false;
				return;
			}
			await goto(
				resolveAppPath(
					`/image-editor/new?workspace=${encodeURIComponent(workspaceId)}&purpose=${encodeURIComponent(purpose)}`
				)
			);
			open = false;
		} catch (cause) {
			error = toUserMessage(cause, m.media_picker_image_editor_failed());
		} finally {
			actionLoading = false;
		}
	}

	async function createTemplate(): Promise<void> {
		if (actionLoading) return;
		actionLoading = true;
		error = '';
		try {
			if (!((await memeEditor?.flush()) ?? true)) return;
			if (onCreateTemplate) await onCreateTemplate();
			else await goto(resolveAppPath('/templates'));
			open = false;
		} catch (cause) {
			error = toUserMessage(cause, m.templates_load_failed());
		} finally {
			actionLoading = false;
		}
	}

	async function createVideo(): Promise<void> {
		if (!onCreateVideo || actionLoading) return;
		actionLoading = true;
		error = '';
		try {
			if (!((await memeEditor?.flush()) ?? true)) return;
			await onCreateVideo(selectedVideoForEditing);
			open = false;
		} catch (cause) {
			error = toUserMessage(cause, m.media_picker_video_editor_failed());
		} finally {
			actionLoading = false;
		}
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
				<TabsTrigger value="library" class="min-h-11 flex-none px-3 sm:min-h-0">
					<ThemeIcon role="media" />
					{m.media_picker_library()}
				</TabsTrigger>
				<TabsTrigger
					value="device"
					class="min-h-11 flex-none px-3 sm:min-h-0"
					disabled={actionLoading || selectedIDs.length >= maxSelection}
				>
					<ThemeIcon role="upload" />
					{m.media_upload_device()}
				</TabsTrigger>
				{#if !useCompactNavigation && canUseCamera}
					<TabsTrigger
						value="camera"
						class="min-h-11 flex-none px-3 sm:min-h-0"
						disabled={actionLoading || selectedIDs.length >= maxSelection}
					>
						<ThemeIcon role="camera" />
						{m.common_camera()}
					</TabsTrigger>
				{/if}
				{#if !useCompactNavigation && canUseStock}
					<TabsTrigger
						value="stock"
						class="min-h-11 flex-none px-3 sm:min-h-0"
						disabled={actionLoading || selectedIDs.length >= maxSelection}
					>
						<ThemeIcon role="image" />
						{m.stock_media()}
					</TabsTrigger>
				{/if}
				{#if !useCompactNavigation && canUseMeme}
					<TabsTrigger
						value="meme"
						class="min-h-11 flex-none px-3 sm:min-h-0"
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
				onclick={createTemplate}><ThemeIcon role="editors" />{m.common_templates()}</Button
			>
		{/if}
		{#if !useCompactNavigation && showCreate}
			<Button
				variant="ghost"
				size="sm"
				class="min-h-11 shrink-0 rounded-lg px-3 shadow-none sm:min-h-9"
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
				class="min-h-11 shrink-0 rounded-lg px-3 shadow-none sm:min-h-9"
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
						<Tip label={m.sidebar_more()}>
							{#snippet trigger(tipProps)}
								<Button
									{...mergeProps(tipProps, props)}
									variant="outline"
									size="icon"
									class="size-11 shrink-0 shadow-none sm:size-9"
									aria-label={m.sidebar_more()}
								>
									<ThemeIcon role="more-horizontal" />
								</Button>
							{/snippet}
						</Tip>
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
					{#if canUseMeme}
						<DropdownMenu.Item
							disabled={actionLoading || selectedIDs.length >= maxSelection}
							onclick={() => selectPickerMode('meme')}
						>
							<ProtectedIcon icon="editor-emoji" class="size-4" />
							{m.common_make_a_meme()}
						</DropdownMenu.Item>
					{/if}
					{#if (canUseCamera || canUseStock || canUseMeme) && (showCreate || onCreateVideo)}
						<DropdownMenu.Separator />
					{/if}
					{#if showCreate && mimeTypeAllowed('image')}
						<DropdownMenu.Item disabled={actionLoading} onclick={createTemplate}
							><ThemeIcon
								role="editors"
								class="size-4"
							/>{m.common_start_from_a_template()}</DropdownMenu.Item
						>
					{/if}
					{#if showCreate}
						<DropdownMenu.Item disabled={actionLoading} onclick={createDesign}>
							<ThemeIcon role="appearance" class="size-4" />
							{m.media_picker_create()}
						</DropdownMenu.Item>
					{/if}
					{#if onCreateVideo}
						<DropdownMenu.Item disabled={actionLoading} onclick={createVideo}>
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
		<div class="min-h-0 flex-1 overflow-y-auto px-4 py-3">
			<form
				class="mb-3 flex gap-2"
				onsubmit={(event) => {
					event.preventDefault();
					void loadMedia();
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
							<Button {...props} type="button" variant="outline" class="shrink-0 gap-1.5">
								<ThemeIcon role="filter" class="size-4" />
								<span class="hidden sm:inline">{m.common_filters()}</span>
								{#if activeLibraryFilterCount > 0}<span
										class="rounded-full bg-muted px-1.5 text-xs tabular-nums"
										>{activeLibraryFilterCount}</span
									>{/if}
							</Button>
						{/snippet}
					</Popover.Trigger>
					<Popover.Content align="end" class="w-80 space-y-4">
						{#if typeFilters.length > 1}
							<div class="space-y-1.5">
								<p class="text-sm font-medium">{m.media_type()}</p>
								<div class="flex flex-wrap gap-1" role="group" aria-label={m.media_type()}>
									{#each [{ value: 'all' as const, label: m.media_all_types() }, ...typeFilters] as typeFilter (typeFilter.value)}
										<Button
											variant={mediaType === typeFilter.value ? 'secondary' : 'ghost'}
											size="sm"
											class="min-w-11 shrink-0 rounded-full"
											aria-pressed={mediaType === typeFilter.value}
											onclick={() => {
												mediaType = typeFilter.value;
												void loadMedia();
											}}
										>
											{typeFilter.label}
										</Button>
									{/each}
								</div>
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
									void loadMedia();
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
			{:else if media.length === 0}
				<div
					class="flex min-h-48 flex-col items-center justify-center rounded-xl border border-dashed px-4 text-center"
				>
					<ThemeIcon role="image" class="mb-3 size-8 text-muted-foreground" />
					<p class="font-medium">{emptyTitle}</p>
					<p class="mt-1 text-sm text-muted-foreground">{emptyBody}</p>
				</div>
			{:else}
				<div class="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
					{#each media as item (item.id)}
						<button
							type="button"
							class="group relative aspect-square overflow-hidden rounded-lg border bg-muted text-start focus-visible:ring-2 focus-visible:ring-ring {selectedIDs.includes(
								item.id
							)
								? 'ring-2 ring-primary'
								: ''}"
							onclick={() => toggleMedia(item.id)}
							aria-pressed={selectedIDs.includes(item.id)}
							aria-label={m.media_select_item({ name: item.original_filename })}
						>
							{#if item.mime_type.startsWith('video/') || item.mime_type.startsWith('image/')}
								<MediaThumbnail
									{item}
									fallbackAlt={item.original_filename}
									still={item.mime_type.startsWith('image/')
										? `/media/${item.id}/thumb/md`
										: undefined}
									class="size-full object-cover transition-transform group-hover:scale-[1.02]"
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
								{#if item.mime_type.startsWith('video/')}
									<span
										class="absolute start-2 bottom-2 flex size-7 items-center justify-center rounded-full bg-background/90 shadow-sm"
										aria-hidden="true"
									>
										<ThemeIcon role="video" class="size-3.5" />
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
									class="absolute end-2 top-2 flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground shadow"
								>
									<ThemeIcon role="check" class="size-4" />
								</span>
								<span
									class="absolute end-2 bottom-2 rounded bg-background/90 px-2 py-1 text-xs font-medium"
								>
									{selectedIDs.indexOf(item.id) + 1}
								</span>
							{/if}
						</button>
					{/each}
				</div>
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
								<Button variant="outline" onclick={() => window.location.reload()}
									>{m.common_refresh()}</Button
								>
							{/snippet}
						</InlineNotice>
					</div>
				{/await}
			{/if}
		</div>
	{:else}
		<div
			class="min-h-0 flex-1 overflow-y-auto bg-gradient-to-b from-muted/5 to-transparent p-4 sm:p-5"
		>
			{#key pickerMode}
				<div transition:fade={{ duration: 150 }}>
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
		{#if error}
			<div
				class="mx-4 mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
				role="alert"
			>
				{error}
			</div>
		{/if}
		<div class="flex flex-col-reverse gap-2 border-t px-4 py-3 sm:flex-row sm:justify-end">
			<Button variant="ghost" onclick={() => (open = false)}>{m.common_cancel()}</Button>
			<Button onclick={confirm} disabled={actionLoading || selectedIDs.length === 0}>
				{#if actionLoading}<ProtectedIcon
						icon="loading"
						class="animate-spin motion-reduce:animate-none"
					/>{/if}
				{m.media_picker_add_media()}
			</Button>
		</div>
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
			<div class="media-picker-initializer contents" {@attach initializePicker}></div>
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
			<div class="media-picker-initializer contents" {@attach initializePicker}></div>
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

	.media-picker-initializer {
		display: contents;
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
