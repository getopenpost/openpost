<script lang="ts">
	import { onDestroy } from 'svelte';
	import { inspectImageEditorMediaAnimation } from '../media-ingestion';
	import { imageEditorErrorMessage } from '#lib/image-editor/animation-error-message.ts';
	import * as ContextMenu from '#lib/components/ui/context-menu/index.ts';
	import { useImageEditor } from '../editor.svelte';
	import { queryImageEditorBrandKit, queryImageEditorMedia } from '#lib/query/image-editor.ts';
	import { mediaQueryKeys } from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import { queryMediaMetadata } from '#lib/query/media.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { loadImageEditorBrandFonts } from '../fonts';
	import { listGuestImageEditorMedia, storeGuestImageEditorMedia } from '../local-persistence';
	import type { ImageEditorMediaItem } from '../types';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import MediaTagFilter from '#lib/components/media-tag-filter.svelte';
	import MediaPicker from '#lib/components/media-picker.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import CameraCapture from '#lib/components/camera-capture.svelte';
	import StockMediaBrowser from '#lib/components/stock-media-browser.svelte';
	import { uploadMediaFile } from '#lib/media-upload-client.ts';
	import { listMediaTags, type MediaTag } from '#lib/media-tags.ts';
	import type { StockAsset } from '#lib/stock-media.ts';
	import type { StockMediaProvenance } from '#lib/stock-media.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import IconTooltip from './icon-tooltip.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { writeImageEditorMediaDrag, type ImageEditorMediaDragPayload } from '../media-drag';
	import BrandAssetsSection from './brand-assets-section.svelte';

	let {
		guestMode = false,
		mode = 'dock',
		onclose
	}: {
		guestMode?: boolean;
	} & (
		| { mode?: 'dock'; onclose?: () => void }
		| { mode: 'overlay'; onclose: () => void }
	) = $props();
	const editor = useImageEditor();
	const SEARCH_DEBOUNCE_MS = 250;
	const ingestionAbort = new AbortController();
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	let searchSequence = 0;
	onDestroy(() => {
		clearTimeout(searchTimer);
		ingestionAbort.abort();
	});
	let media = $state<ImageEditorMediaItem[]>([]);
	let loading = $state(false);
	let error = $state('');
	let search = $state('');
	let pickerOpen = $state(false);
	let pickerInitialMode = $state<'library' | 'upload' | 'camera' | 'stock'>('upload');
	let guestSource = $state<'library' | 'stock' | 'camera'>('library');
	let stockMediaTarget: ReturnType<typeof captureMediaTarget> | undefined;
	let replaceMode = $state(false);
	let addedMessage = $state('');
	let loadedWorkspaceID = '';
	let dragPreview: HTMLElement | null = null;
	let guestFileInput = $state<HTMLInputElement | null>(null);
	let searchInput = $state<HTMLInputElement | null>(null);
	let overlayFocused = false;
	let tags = $state<MediaTag[]>([]);
	let selectedTagIDs = $state.raw<string[]>([]);
	let showUntagged = $state(false);
	let sort = $state<'newest' | 'oldest' | 'name' | 'size' | 'recently_used'>('newest');

	$effect(() => {
		if (mode === 'overlay' && !overlayFocused && searchInput) {
			overlayFocused = true;
			searchInput.focus({ preventScroll: true });
		}
	});

	function handleOverlayKeydown(event: KeyboardEvent): void {
		if (mode === 'overlay' && event.key === 'Escape') {
			event.stopPropagation();
			onclose?.();
		}
	}
	$effect(() => {
		const scopeID = guestMode ? editor.id : editor.workspaceID;
		const revision = editor.mediaLibraryRevision;
		if (!scopeID || (scopeID === loadedWorkspaceID && revision === 0)) return;
		loadedWorkspaceID = scopeID;
		void loadAll();
	});

	const emptyMediaMessage = $derived(
		search.trim()
			? m.image_editor_no_media_found()
			: selectedTagIDs.length > 0 || showUntagged
				? m.media_empty_filtered_body()
				: m.media_empty_library_body()
	);

	async function loadAll(): Promise<void> {
		loading = true;
		error = '';
		try {
			if (guestMode) {
				media = await listGuestImageEditorMedia(editor.id);
				editor.setBrandKit(null);
				return;
			}
			const [nextMedia, nextBrand, tagState] = await Promise.all([
				queryImageEditorMedia(editor.workspaceID, search, 'image', mediaListOptions()),
				queryImageEditorBrandKit(editor.workspaceID),
				listMediaTags(editor.workspaceID)
			]);
			media = nextMedia;
			tags = tagState.tags;
			editor.setBrandKit(nextBrand);
			await loadImageEditorBrandFonts(nextBrand);
		} catch (cause) {
			error = imageEditorErrorMessage(cause) ?? m.image_editor_load_assets_failed();
		} finally {
			loading = false;
		}
	}

	async function searchMedia(): Promise<void> {
		clearTimeout(searchTimer);
		const sequence = ++searchSequence;
		loading = true;
		error = '';
		try {
			const next = guestMode
				? await listGuestImageEditorMedia(editor.id, search)
				: await queryImageEditorMedia(editor.workspaceID, search, 'image', mediaListOptions());
			if (sequence === searchSequence) media = next;
		} catch (cause) {
			if (sequence === searchSequence)
				error = imageEditorErrorMessage(cause) ?? m.image_editor_search_failed();
		} finally {
			if (sequence === searchSequence) loading = false;
		}
	}

	function scheduleSearch(): void {
		clearTimeout(searchTimer);
		searchTimer = setTimeout(() => void searchMedia(), SEARCH_DEBOUNCE_MS);
	}

	function mediaListOptions() {
		return {
			tagIds: selectedTagIDs,
			untagged: showUntagged,
			sort
		};
	}

	function changeTagFilters(tagIDs: string[], untagged: boolean): void {
		selectedTagIDs = tagIDs;
		showUntagged = untagged;
		void searchMedia();
	}

	function uploadTagID(): string | undefined {
		if (!showUntagged && selectedTagIDs.length === 1) return selectedTagIDs[0];
		return undefined;
	}

	function captureMediaTarget(replace = replaceMode) {
		return {
			session: captureQueryMutationSession(),
			workspaceID: editor.workspaceID,
			designID: editor.id,
			pageID: editor.activePageID,
			selectedID: editor.selectedLayers[0]?.id,
			selectedMediaID: editor.selectedLayers[0]?.image?.media_id,
			background: editor.backgroundImagePickerActive,
			backgroundRevision: editor.backgroundImagePickerRevision,
			replace
		};
	}

	function mediaTargetIsCurrent(target: ReturnType<typeof captureMediaTarget>): boolean {
		return (
			!ingestionAbort.signal.aborted &&
			editor.workspaceID === target.workspaceID &&
			editor.id === target.designID &&
			editor.activePageID === target.pageID &&
			(guestMode || queryMutationSessionIsCurrent(target.session))
		);
	}

	function setBackgroundMedia(id: string, name: string): void {
		editor.setPageBackgroundImage(id);
		editor.backgroundImagePickerActive = false;
		addedMessage = m.image_editor_media_added({ name });
	}

	async function addMedia(
		item: Pick<ImageEditorMediaItem, 'id' | 'mime_type' | 'original_filename' | 'width' | 'height'>,
		replace = replaceMode,
		target = captureMediaTarget(replace)
	): Promise<void> {
		if (!mediaTargetIsCurrent(target)) return;
		if (target.background) {
			if (
				editor.backgroundImagePickerActive &&
				editor.backgroundImagePickerRevision === target.backgroundRevision
			)
				setBackgroundMedia(item.id, item.original_filename);
			return;
		}
		let animation: import('../types').ImageEditorAnimation | undefined;
		try {
			animation = await inspectImageEditorMediaAnimation(
				{ id: item.id, mime_type: item.mime_type, name: item.original_filename },
				ingestionAbort.signal
			);
		} catch (cause) {
			if (!ingestionAbort.signal.aborted && mediaTargetIsCurrent(target))
				error = imageEditorErrorMessage(cause) ?? m.image_editor_animation_failed();
			return;
		}
		if (!mediaTargetIsCurrent(target)) return;
		const selected = editor.activePage?.layers.find((layer) => layer.id === target.selectedID);
		if (target.replace && selected?.image?.media_id !== target.selectedMediaID) return;
		if (target.replace && selected?.image) {
			editor.updateLayer(selected.id, {
				name: item.original_filename || selected.name,
				image: {
					...selected.image,
					media_id: item.id,
					animation,
					source_width: item.width || selected.image.source_width,
					source_height: item.height || selected.image.source_height
				}
			});
			replaceMode = false;
			addedMessage = m.image_editor_media_added({ name: item.original_filename });
			return;
		}
		editor.addImage({
			id: item.id,
			animation,
			width: item.width,
			height: item.height,
			name: item.original_filename
		});
		addedMessage = m.image_editor_media_added({ name: item.original_filename });
	}

	function openPicker(mode: typeof pickerInitialMode): void {
		pickerInitialMode = mode;
		pickerOpen = true;
	}

	function startMediaDrag(
		event: DragEvent,
		payload: ImageEditorMediaDragPayload,
		previewURL: string
	): void {
		if (!event.dataTransfer || !editor.canEdit) return;
		writeImageEditorMediaDrag(event.dataTransfer, payload);
		const preview = document.createElement('div');
		preview.style.cssText =
			'position:fixed;left:-9999px;top:-9999px;display:grid;width:176px;overflow:hidden;border:1px solid rgb(255 255 255 / .22);border-radius:14px;background:#171717;color:white;box-shadow:0 18px 50px rgb(0 0 0 / .4);transform:rotate(2deg);font:600 12px system-ui;';
		const image = document.createElement('img');
		image.src = previewURL;
		image.alt = '';
		image.style.cssText = 'display:block;width:176px;height:112px;object-fit:cover;';
		const label = document.createElement('span');
		label.textContent = m.image_editor_drag_to_place();
		label.style.cssText = 'padding:9px 11px;border-top:1px solid rgb(255 255 255 / .12);';
		preview.append(image, label);
		document.body.append(preview);
		dragPreview = preview;
		event.dataTransfer.setDragImage(preview, 88, 72);
	}

	function finishMediaDrag(): void {
		dragPreview?.remove();
		dragPreview = null;
	}

	async function uploadGuestMedia(event: Event): Promise<void> {
		const input = event.currentTarget;
		if (!(input instanceof HTMLInputElement)) return;
		const files = Array.from(input.files ?? []);
		if (files.length === 0) return;
		const target = captureMediaTarget();
		loading = true;
		error = '';
		try {
			for (const file of files) {
				const item = await storeGuestImageEditorMedia(target.designID, file, {
					signal: ingestionAbort.signal
				});
				if (!mediaTargetIsCurrent(target)) return;
				media = [item, ...media];
			}
			if (files.length === 1) await addMedia(media[0], target.replace, target);
		} catch (cause) {
			error = imageEditorErrorMessage(cause) ?? m.image_editor_search_failed();
		} finally {
			loading = false;
			input.value = '';
		}
	}

	async function captureGuestPhoto(file: File): Promise<void> {
		const target = captureMediaTarget();
		loading = true;
		error = '';
		try {
			const item = await storeGuestImageEditorMedia(target.designID, file, {
				signal: ingestionAbort.signal
			});
			if (!mediaTargetIsCurrent(target)) return;
			media = [item, ...media];
			await addMedia(item, target.replace, target);
			guestSource = 'library';
		} catch (cause) {
			error = imageEditorErrorMessage(cause) ?? m.image_editor_search_failed();
		} finally {
			loading = false;
		}
	}

	function stockProvenance(asset: StockAsset): StockMediaProvenance {
		return {
			provider: asset.provider,
			external_id: asset.external_id,
			source_url: asset.source_url,
			creator_name: asset.creator_name,
			creator_url: asset.creator_url,
			license_name: asset.license_name,
			license_url: asset.license_url,
			attribution_text: asset.attribution_text
		};
	}

	async function addStockMedia(file: File, asset: StockAsset): Promise<void> {
		const target = stockMediaTarget;
		stockMediaTarget = undefined;
		if (!target || !mediaTargetIsCurrent(target)) return;
		loading = true;
		error = '';
		try {
			const provenance = stockProvenance(asset);
			if (guestMode) {
				const item = await storeGuestImageEditorMedia(target.designID, file, {
					provenance,
					signal: ingestionAbort.signal
				});
				if (!mediaTargetIsCurrent(target)) return;
				media = [item, ...media];
				await addMedia(item, target.replace, target);
			} else {
				const uploaded = await uploadMediaFile({
					workspaceId: target.workspaceID,
					file,
					source: 'stock_import',
					retentionClass: 'library',
					stockProvenance: provenance,
					tagId: uploadTagID(),
					prepareVideo: false
				});
				if (!mediaTargetIsCurrent(target)) return;
				await queryClient.invalidateQueries({
					queryKey: mediaQueryKeys.lists(target.workspaceID)
				});
				editor.refreshMediaLibrary();
				await loadAll();
				const item = media.find((entry) => entry.id === uploaded.id);
				if (item) await addMedia(item, target.replace, target);
				else
					await addMedia(
						{
							id: uploaded.id,
							original_filename: uploaded.original_filename,
							mime_type: file.type,
							width: 0,
							height: 0
						},
						target.replace,
						target
					);
			}
			guestSource = 'library';
		} catch (cause) {
			error = imageEditorErrorMessage(cause) ?? m.stock_media_download_failed();
		} finally {
			loading = false;
		}
	}
</script>

<div
	class={mode === 'overlay'
		? 'flex max-h-[70dvh] w-80 min-w-0 flex-col overflow-hidden rounded-xl border bg-popover shadow-xl'
		: 'flex h-full min-h-0 min-w-0 flex-col overflow-hidden'}
	role={mode === 'overlay' ? 'dialog' : undefined}
	aria-modal={mode === 'overlay' ? true : undefined}
	aria-label={mode === 'overlay' ? m.image_editor_add() : undefined}
	onkeydown={handleOverlayKeydown}
>
	<div class="flex min-h-8 items-center border-b px-3">
		<h2 class="min-w-0 flex-1 text-sm font-medium text-foreground">
			{m.image_editor_add()}
		</h2>
		<!-- The dock presentation lives in a sheet that owns its own close control. -->
		{#if mode === 'overlay'}
			<Tip label={m.common_close()}>
				{#snippet trigger(props)}
					<Button
						{...props}
						variant="ghost"
						size="icon-xs"
						aria-label={m.common_close()}
						onclick={() => onclose?.()}
					>
						<ThemeIcon role="close" class="size-3.5" />
					</Button>
				{/snippet}
			</Tip>
		{/if}
	</div>
	{#if error}
		<div class="m-2 rounded-md bg-destructive/10 p-2 text-xs text-destructive" role="alert">
			{error}
		</div>
	{/if}
	<div class="min-h-0 flex-1 overflow-y-auto p-2">
		<section class="mb-3">
			<div class="flex gap-1" role="toolbar" aria-label={m.image_editor_add()}>
				<IconTooltip label={m.image_editor_text()}>
					{#snippet trigger(props)}
						<Button
							{...props}
							variant="outline"
							size="icon-sm"
							aria-label={m.image_editor_text()}
							onclick={() => editor.addText(undefined, { edit: true })}
						>
							<ProtectedIcon icon="editor-text" />
						</Button>
					{/snippet}
				</IconTooltip>
				<IconTooltip label={m.image_editor_rectangle()}>
					{#snippet trigger(props)}
						<Button
							{...props}
							variant="outline"
							size="icon-sm"
							aria-label={m.image_editor_rectangle()}
							onclick={() => editor.addShape('rectangle')}
						>
							<ProtectedIcon icon="editor-shape-rectangle" />
						</Button>
					{/snippet}
				</IconTooltip>
				<IconTooltip label={m.image_editor_rounded_rectangle()}>
					{#snippet trigger(props)}
						<Button
							{...props}
							variant="outline"
							size="icon-sm"
							aria-label={m.image_editor_rounded_rectangle()}
							onclick={() => editor.addShape('rounded_rectangle')}
						>
							<ProtectedIcon icon="editor-shape-rounded-rectangle" />
						</Button>
					{/snippet}
				</IconTooltip>
				<IconTooltip label={m.image_editor_ellipse()}>
					{#snippet trigger(props)}
						<Button
							{...props}
							variant="outline"
							size="icon-sm"
							aria-label={m.image_editor_ellipse()}
							onclick={() => editor.addShape('ellipse')}
						>
							<ProtectedIcon icon="editor-shape-ellipse" />
						</Button>
					{/snippet}
				</IconTooltip>
				<IconTooltip label={m.image_editor_line()}>
					{#snippet trigger(props)}
						<Button
							{...props}
							variant="outline"
							size="icon-sm"
							aria-label={m.image_editor_line()}
							onclick={() => editor.addShape('line')}
						>
							<ThemeIcon role="remove" />
						</Button>
					{/snippet}
				</IconTooltip>
			</div>
		</section>
		{#if !guestMode}
			<BrandAssetsSection />
		{/if}
		<section class="mb-3 space-y-1.5">
			<div class="grid grid-cols-3 gap-1" role="group" aria-label={m.media_source()}>
				<Button
					variant={guestMode && guestSource === 'library' ? 'secondary' : 'outline'}
					size="xs"
					class="min-w-0 px-1"
					aria-pressed={guestMode ? guestSource === 'library' : undefined}
					onclick={() => {
						if (guestMode) {
							guestSource = 'library';
							guestFileInput?.click();
						} else openPicker('upload');
					}}
				>
					<ThemeIcon role="upload" />
					<span class="truncate">{m.media_picker_upload()}</span>
				</Button>
				<Button
					variant={guestMode && guestSource === 'stock' ? 'secondary' : 'outline'}
					size="xs"
					class="min-w-0 px-1"
					aria-pressed={guestMode ? guestSource === 'stock' : undefined}
					onclick={() => (guestMode ? (guestSource = 'stock') : openPicker('stock'))}
				>
					<ThemeIcon role="image" />
					<span class="truncate">{m.video_editor_stock_assets()}</span>
				</Button>
				<Button
					variant={guestMode && guestSource === 'camera' ? 'secondary' : 'outline'}
					size="xs"
					class="min-w-0 px-1"
					aria-pressed={guestMode ? guestSource === 'camera' : undefined}
					onclick={() => (guestMode ? (guestSource = 'camera') : openPicker('camera'))}
				>
					<ThemeIcon role="camera" />
					<span class="truncate">{m.media_camera()}</span>
				</Button>
			</div>
		</section>
		{#if addedMessage}
			<div
				class="mb-3 flex items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-2 text-xs"
				role="status"
				aria-live="polite"
			>
				<ThemeIcon role="check" class="size-3.5 text-success-foreground" />
				<span class="min-w-0 flex-1 truncate">{addedMessage}</span>
			</div>
		{/if}
		<!-- Device-only storage: a cloud design uploads through the MediaPicker so layers get workspace media IDs. -->
		{#if guestMode}
			<Input
				bind:ref={guestFileInput}
				type="file"
				accept="image/png,image/jpeg,image/webp,image/gif"
				multiple
				class="sr-only !size-px !p-0"
				tabindex={-1}
				onchange={uploadGuestMedia}
			/>
		{/if}
		{#if !guestMode || guestSource === 'library'}
			<form
				class="mb-2 flex gap-1"
				onsubmit={(event) => {
					event.preventDefault();
					void searchMedia();
				}}
			>
				<div class="relative min-w-0 flex-1">
					<ThemeIcon
						role="search"
						class="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						bind:ref={searchInput}
						bind:value={search}
						class="h-7 ps-7 text-xs"
						placeholder={m.image_editor_search_media()}
						aria-label={m.image_editor_search_media()}
						oninput={scheduleSearch}
					/>
				</div>
				{#if !guestMode}
					<AppSelect
						value={sort}
						onValueChange={(value) => {
							sort = value as typeof sort;
							void searchMedia();
						}}
						options={[
							{ value: 'newest', label: m.media_sort_newest() },
							{ value: 'oldest', label: m.media_sort_oldest() },
							{ value: 'name', label: m.media_sort_name() },
							{ value: 'size', label: m.media_sort_size() },
							{ value: 'recently_used', label: m.media_recently_used() }
						]}
						class="h-7 w-28 min-w-0 shrink-0 text-xs"
					/>
				{/if}
			</form>
			{#if !guestMode && tags.length > 0}
				<div class="mb-2 [&_button]:text-xs">
					<MediaTagFilter
						{tags}
						selectedIds={selectedTagIDs}
						untagged={showUntagged}
						onChange={changeTagFilters}
					/>
				</div>
			{/if}
		{/if}
		{#if guestMode && guestSource === 'stock'}
			<div class="mb-4 rounded-lg border bg-card p-2">
				<StockMediaBrowser
					accept="photo"
					compact
					onSelectStart={() => {
						stockMediaTarget = captureMediaTarget();
					}}
					onSelect={addStockMedia}
				/>
			</div>
		{:else if guestMode && guestSource === 'camera'}
			<div class="mb-4">
				<CameraCapture onCapture={captureGuestPhoto} />
			</div>
		{/if}
		{#if editor.backgroundImagePickerActive}
			<div
				class="mb-3 flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/8 p-2 text-xs"
			>
				<ProtectedIcon icon="editor-backgrounds" class="size-4 shrink-0 text-primary" />
				<span class="min-w-0 flex-1">{m.image_editor_choose_background_image()}</span>
				<Button
					variant="ghost"
					size="xs"
					onclick={() => (editor.backgroundImagePickerActive = false)}
				>
					{m.common_cancel()}
				</Button>
			</div>
		{/if}
		{#if editor.selectedLayers[0]?.image}
			<div class="mb-3 space-y-1">
				<Button
					variant={replaceMode ? 'secondary' : 'outline'}
					size="xs"
					class="w-full justify-start"
					aria-pressed={replaceMode}
					onclick={() => (replaceMode = !replaceMode)}
				>
					<ThemeIcon role={replaceMode ? 'check' : 'refresh'} />
					<span class="truncate">{m.image_editor_replace_image()}</span>
				</Button>
			</div>
		{/if}

		{#if (!guestMode || guestSource === 'library') && loading && media.length === 0}
			<PageLoading layout="gallery" label={m.common_loading()} items={6} />
		{:else if !guestMode || guestSource === 'library'}
			<section>
				<h3 class="mb-2 text-xs font-semibold">{m.image_editor_all_media()}</h3>
				{#if media.length > 0}
					<div class="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2">
						{#each media as item (item.id)}
							<ContextMenu.Root>
								<ContextMenu.Trigger disabled={!editor.canEdit}>
									{#snippet child({ props })}
										<button
											{...props}
											type="button"
											class="group overflow-hidden rounded-md border bg-muted text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
											onclick={() => addMedia(item)}
											draggable={editor.canEdit}
											ondragstart={(event) =>
												startMediaDrag(
													event,
													{
														id: item.id,
														name: item.original_filename,
														mime_type: item.mime_type,
														width: item.width,
														height: item.height
													},
													getAuthenticatedMediaURL(item.thumbnail_url || item.url)
												)}
											ondragend={finishMediaDrag}
											disabled={!editor.canEdit}
										>
											<MediaThumbnail
												{item}
												fallbackAlt={item.original_filename}
												class="aspect-square w-full object-cover transition-transform group-hover:scale-[1.02]"
											/>
											<span class="block truncate border-t px-1.5 py-1 text-xs"
												>{item.original_filename}</span
											>
										</button>
									{/snippet}
								</ContextMenu.Trigger>
								<ContextMenu.Portal>
									<ContextMenu.Content class="min-w-44">
										<ContextMenu.Item onclick={() => addMedia(item, false)}>
											<ThemeIcon role="add" class="size-4" />
											{m.image_editor_add_to_canvas()}
										</ContextMenu.Item>
										<ContextMenu.Item
											disabled={!editor.selectedLayers[0]?.image}
											onclick={() => addMedia(item, true)}
										>
											<ThemeIcon role="refresh" class="size-4" />
											{m.image_editor_replace_selected()}
										</ContextMenu.Item>
										<ContextMenu.Item onclick={() => editor.setPageBackgroundImage(item.id)}>
											<ProtectedIcon icon="editor-backgrounds" class="size-4" />
											{m.image_editor_set_page_background()}
										</ContextMenu.Item>
									</ContextMenu.Content>
								</ContextMenu.Portal>
							</ContextMenu.Root>
						{/each}
					</div>
				{:else}
					<EmptyState
						themeIconRole="media"
						title={emptyMediaMessage}
						variant="muted"
						size="sm"
						headingLevel={4}
					/>
				{/if}
			</section>
		{/if}
	</div>
</div>

{#if !guestMode}
	<MediaPicker
		bind:open={pickerOpen}
		workspaceId={editor.workspaceID}
		currentSelection={[]}
		accept={['image/*']}
		maxSelection={1}
		multiple={false}
		purpose="media_library"
		showCreate={false}
		presentation="dialog"
		desktopSize="default"
		initialMode={pickerInitialMode}
		autoConfirmUploads
		title={m.image_editor_add_image()}
		onConfirm={async (ids) => {
			const id = ids[0];
			if (!id) return;
			const target = captureMediaTarget();
			if (target.background) {
				setBackgroundMedia(id, m.image_editor_image());
			} else {
				try {
					const listed = media.find((entry) => entry.id === id);
					const item =
						listed ??
						(await queryMediaMetadata(target.workspaceID, [id])).media.find(
							(entry) => entry.id === id
						);
					if (!item) throw new Error(m.image_editor_export_missing_media());
					await addMedia(
						{
							id: item.id,
							mime_type: item.mime_type ?? '',
							original_filename: item.original_filename ?? m.image_editor_image(),
							width: item.width ?? 0,
							height: item.height ?? 0
						},
						target.replace,
						target
					);
				} catch (cause) {
					if (mediaTargetIsCurrent(target))
						error = imageEditorErrorMessage(cause) ?? m.image_editor_animation_failed();
				}
			}
			if (!mediaTargetIsCurrent(target)) return;
			editor.refreshMediaLibrary();
			await loadAll();
		}}
	/>
{/if}
