<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import type { Snapshot } from '@sveltejs/kit';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { segments } from '@openpost/ui/motion';
	import { Tabs, TabsList, TabsTrigger } from '@openpost/ui/components/tabs';
	import FileDropOverlay from '#lib/components/file-drop-overlay.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyPicture from '#lib/components/empty-picture.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import RenameDialog from '#lib/components/rename-dialog.svelte';
	import MediaUploadDialog from '#lib/components/media-upload-dialog.svelte';
	import MediaInspectorDialog from '#lib/components/media-inspector-dialog.svelte';
	import MediaOrganizationDialog from '#lib/components/media-organization-dialog.svelte';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { isImage, isVideo, type MediaItem } from '#lib/media-presentation.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { MediaLibrary, type MediaDiscoverySnapshot } from './media-library.svelte';
	import { MediaActions } from './media-actions.svelte';
	import MediaToolbar from './media-toolbar.svelte';
	import MediaSelectionBar from './media-selection-bar.svelte';
	import MediaUploadTile from './media-upload-tile.svelte';
	import { MEDIA_WALL_UPLOAD_LIMIT, mediaUploads } from './media-uploads.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { soundPreferences } from '#lib/stores/sound-preferences.svelte.ts';
	import MediaTile from './media-tile.svelte';
	import MediaTable from './media-table.svelte';
	import { formatDate as formatShortDate } from '#lib/relative-time.ts';

	const actorID = $derived($auth.user?.id ?? '');
	const library = new MediaLibrary(() => ({
		actorID,
		workspaceID: workspaceCtx.currentWorkspace?.id ?? ''
	}));
	const mediaActions = new MediaActions(library);

	let workspaceLoading = $state(true);
	let workspaceError = $state('');

	let uploadOpen = $state(false);
	let dragScope = $state('');
	const draggingFiles = $derived(Boolean(dragScope) && dragScope === library.scopeKey);
	let dragExpiry: ReturnType<typeof setTimeout> | undefined;
	let tagsOpen = $state(false);
	let renameTarget = $state.raw<MediaItem | null>(null);
	let renameOpen = $state(false);

	/** The item open in details. Closes when the actor or Workspace changes. */
	let inspectedID = $derived.by(() => {
		void library.scopeKey;
		return '';
	});
	/** A file someone opened from a search. Its name brings it onto the first page. */
	let linked = $state.raw<{ id: string; name: string } | null>(null);
	let opening = $state.raw<{ id: string; name: string; scope: string } | null>(null);
	$effect(() => {
		if (!linked || !library.workspaceID || !actorID) return;
		const { id, name } = linked;
		linked = null;
		opening = { id, name, scope: library.scopeKey };
		untrack(() => library.update({ searchInput: name, appliedSearch: name }));
	});
	$effect(() => {
		if (!opening) return;
		if (opening.scope !== library.scopeKey || opening.name !== library.discovery.searchInput) {
			opening = null;
			return;
		}
		if (library.list.isPending) return;
		if (library.items.some((item) => item.id === opening?.id)) inspectedID = opening.id;
		opening = null;
	});
	let deletionBlocked = $state(false);
	const inspected = $derived(library.items.find((item) => item.id === inspectedID) ?? null);
	const inspectedIndex = $derived(
		inspected ? library.items.findIndex((item) => item.id === inspected.id) : -1
	);
	/** Files on their way in. They lead the first page until the list has them. */
	const visibleIDs = $derived(new Set(library.items.map((item) => item.id)));
	const scopedUploads = $derived(mediaUploads.forScope(library.scopeKey));
	const uploads = $derived(scopedUploads.filter((upload) => !visibleIDs.has(upload.mediaID)));
	const previews = $derived(
		new Map(
			scopedUploads
				.filter((upload) => upload.mediaID && upload.kind === 'image')
				.map((upload) => [upload.mediaID, upload.file])
		)
	);

	const discovery = $derived(library.discovery);
	let uploadStatus = $state('');
	const trash = $derived(discovery.lifecycleView === 'trash');
	const canEdit = $derived(
		library.tagsQuery.data ? library.canEdit : Boolean(workspaceCtx.currentWorkspace?.can_edit)
	);
	const canUpload = $derived(canEdit && !trash);
	const showUploads = $derived(
		uploads.length > 0 && discovery.lifecycleView === 'library' && library.page === 0
	);
	// Nothing uploaded yet: search, filters and layout have nothing to act on.
	const bare = $derived(
		library.items.length === 0 &&
			Boolean(library.list.data) &&
			!library.filtered &&
			library.total === 0 &&
			discovery.lifecycleView === 'library' &&
			!showUploads
	);
	const timeZone = $derived(workspaceCtx.settings.timezone || 'UTC');
	const listError = $derived(
		library.list.isError ? toUserMessage(library.list.error, m.media_load_failed()) : ''
	);
	const tagsError = $derived(
		library.tagsQuery.isError
			? toUserMessage(library.tagsQuery.error, m.media_hub_load_failed())
			: ''
	);
	const lifecycleNote = $derived(
		discovery.lifecycleView === 'temporary'
			? m.media_lifecycle_temporary_body()
			: trash
				? m.media_lifecycle_trash_body()
				: ''
	);
	const searchResults = $derived(
		discovery.appliedSearch && library.list.isSuccess && !library.list.isPlaceholderData
			? library.total === 1
				? m.media_search_result_one({ query: discovery.appliedSearch })
				: m.common_results_for({ count: library.total, query: discovery.appliedSearch })
			: ''
	);

	export const snapshot: Snapshot<MediaDiscoverySnapshot> = {
		capture: () => library.snapshot(actorID),
		restore: (saved) => {
			library.restore(saved, actorID);
		}
	};

	const formatDate = (value: string) => formatShortDate(value, timeZone);

	function openDetails(media: MediaItem): void {
		deletionBlocked = false;
		inspectedID = media.id;
	}

	function closeDetails(): void {
		inspectedID = '';
		deletionBlocked = false;
	}

	async function trashItems(items: MediaItem[]): Promise<void> {
		const selection = library.selection;
		const result = await mediaActions.trash(items);
		if (!result || selection !== library.selection) return;
		const { blocked, deleted } = result;
		if (blocked.length === 1 && items.length === 1) {
			inspectedID = blocked[0].id;
			deletionBlocked = true;
			return;
		}
		if (deleted.length) {
			if (deleted.includes(inspectedID)) closeDetails();
			for (const id of deleted) selection.delete(id);
			if (!selection.size) library.stopSelecting();
			await tick();
			focusHeadingIfFocusLost();
		}
	}

	/** Removed items take their focused control with them; keep focus on the page. */
	function focusHeadingIfFocusLost(): void {
		const active = document.activeElement;
		if (active && active !== document.body && active.isConnected) return;
		const heading = document.querySelector<HTMLElement>('main h1');
		if (!heading) return;
		heading.tabIndex = -1;
		heading.focus();
	}

	function requestRename(media: MediaItem): void {
		renameTarget = media;
		renameOpen = true;
	}

	async function replaceFile(media: MediaItem, file: File): Promise<void> {
		const replacement = await mediaActions.replace(media, file);
		if (replacement && inspectedID === media.id) inspectedID = replacement.id;
	}

	function menuEntries(media: MediaItem): ObjectMenuEntry[] {
		if (trash) return [];
		const entries: ObjectMenuEntry[] = [
			{
				kind: 'item',
				id: 'details',
				label: m.media_details(),
				icon: 'eye',
				run: () => openDetails(media)
			}
		];
		if (canEdit) {
			entries.push(
				{
					kind: 'item',
					id: 'use',
					label: m.media_use_in_post(),
					icon: 'compose',
					run: () => mediaActions.useInPost([media.id])
				},
				{
					kind: 'item',
					id: 'favorite',
					label: media.is_favorite ? m.media_unfavorite() : m.media_favorite(),
					icon: 'favorite',
					run: () => void mediaActions.toggleFavorite(media)
				},
				{ kind: 'separator', id: 'edit-separator' }
			);
			if (isImage(media.mime_type) && library.imageEditorEnabled) {
				entries.push(
					{
						kind: 'item',
						id: 'image-editor',
						label: m.media_edit_image_editor(),
						icon: 'image',
						run: () => mediaActions.openInImageEditor(media)
					},
					{
						kind: 'item',
						id: 'crop',
						label: m.image_editor_crop(),
						icon: 'edit',
						run: () => mediaActions.openInImageEditor(media, 'crop')
					},
					{
						kind: 'item',
						id: 'remove-background',
						label: m.common_remove_background(),
						icon: 'sparkles',
						run: () => mediaActions.openInImageEditor(media, 'remove-background')
					}
				);
			}
			if (isVideo(media.mime_type)) {
				entries.push({
					kind: 'item',
					id: 'video-editor',
					label: m.media_edit_video_editor(),
					icon: 'video',
					run: () => mediaActions.openInVideoEditor(media)
				});
			}
			entries.push(
				{
					kind: 'item',
					id: 'rename',
					label: m.common_rename(),
					icon: 'edit',
					run: () => requestRename(media)
				},
				{
					kind: 'item',
					id: 'duplicate',
					label: m.common_duplicate(),
					icon: 'copy',
					run: () => void mediaActions.duplicate(media)
				}
			);
		}
		entries.push({
			kind: 'item',
			id: 'download',
			label: m.common_download(),
			icon: 'download',
			run: () => void mediaActions.download(media)
		});
		if (canEdit) {
			entries.push(
				{ kind: 'separator', id: 'delete-separator' },
				{
					kind: 'item',
					id: 'delete',
					label: m.common_delete(),
					icon: 'delete',
					destructive: true,
					run: () => void trashItems([media])
				}
			);
		}
		return entries;
	}

	/** Files join the wall at once and upload from there. */
	function addFiles(files: File[]): void {
		if (files.length === 0 || !library.workspaceID) return;
		if (discovery.lifecycleView !== 'library') library.setLifecycle('library');
		else if (library.page > 0) library.goToPage(0);
		mediaUploads.add(files, {
			scopeKey: library.scopeKey,
			workspaceID: library.workspaceID,
			tagID: mediaActions.uploadTagID()
		});
		document.querySelector('main')?.scrollTo({ top: 0 });
	}

	/** Arriving tiles speak for themselves; a filter that hides them needs a word. */
	function uploadsFinished(mediaIDs: string[]): void {
		const message =
			mediaIDs.length === 1
				? m.media_uploaded_one()
				: m.media_uploaded_many({ count: mediaIDs.length });
		uploadStatus = message;
		if (!mediaIDs.every((id) => visibleIDs.has(id))) {
			showToast(message, 'success');
		}
		soundPreferences.play('success');
	}

	function isFileDrag(event: DragEvent): boolean {
		return Array.from(event.dataTransfer?.types ?? []).includes('Files');
	}

	function endFileDrag(): void {
		clearTimeout(dragExpiry);
		dragScope = '';
	}

	const dialogOpen = $derived(Boolean(uploadOpen || inspectedID || tagsOpen || renameOpen));
	const acceptsFiles = $derived(canUpload && !dialogOpen);

	/** Files can be dropped anywhere on the page; the upload dialog takes over once open. */
	function onWindowDragOver(event: DragEvent): void {
		if (!isFileDrag(event)) return;
		const accepts = acceptsFiles && !event.defaultPrevented;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = accepts ? 'copy' : 'none';
		if (!accepts) return endFileDrag();
		dragScope = library.scopeKey;
		// A cancelled native drag can stop sending dragover without a final dragleave.
		clearTimeout(dragExpiry);
		dragExpiry = setTimeout(endFileDrag, 1000);
	}

	function onWindowDrop(event: DragEvent): void {
		if (!isFileDrag(event)) return;
		const accepted = draggingFiles && acceptsFiles && !event.defaultPrevented;
		event.preventDefault();
		endFileDrag();
		if (accepted) addFiles(Array.from(event.dataTransfer?.files ?? []));
	}

	function onWindowPaste(event: ClipboardEvent): void {
		if (event.defaultPrevented || !acceptsFiles) return;
		const files = Array.from(event.clipboardData?.files ?? []);
		if (files.length === 0) return;
		event.preventDefault();
		addFiles(files);
	}

	function onWindowDragLeave(event: DragEvent): void {
		// Leaving the window has no element to go to; crossing elements inside it does.
		if (!event.relatedTarget) endFileDrag();
	}

	function warnBeforeUnload(event: BeforeUnloadEvent): void {
		if (mediaUploads.active) event.preventDefault();
	}

	function onWindowKeydown(event: KeyboardEvent): void {
		if (draggingFiles && event.key === 'Escape') return endFileDrag();
		if (event.defaultPrevented || !library.selecting || dialogOpen) return;
		const target = event.target instanceof Element ? event.target : null;
		if (
			target?.closest(
				'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]'
			)
		)
			return;
		if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a') {
			event.preventDefault();
			if (!library.allSelected) library.toggleAll();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			library.stopSelecting();
		}
	}

	async function loadWorkspaces(): Promise<void> {
		try {
			if (workspaceCtx.workspaces.length === 0 || !workspaceCtx.currentWorkspace) {
				await workspaceCtx.initialize();
			}
		} catch (cause) {
			workspaceError = toUserMessage(cause, m.media_load_failed());
		} finally {
			workspaceLoading = false;
		}
	}

	onMount(() => {
		const requestedView = page.url.searchParams.get('view');
		if (requestedView === 'brand') {
			void goto(resolveAppPath('/settings?tab=brand'), { replaceState: true });
			return undefined;
		}
		const item = page.url.searchParams.get('item');
		if (item) linked = { id: item, name: page.url.searchParams.get('name') ?? '' };
		if (requestedView || item) {
			const next = new URL(page.url.href);
			for (const used of ['view', 'item', 'name']) next.searchParams.delete(used);
			// SAFETY: The path comes from the current same-origin SvelteKit URL.
			goto(resolve(`${next.pathname}${next.search}` as '/'), { shallow: true, replace: true });
		}
		void loadWorkspaces();
	});

	$effect(() => {
		const scope = library.scopeKey;
		uploadOpen = tagsOpen = renameOpen = deletionBlocked = false;
		renameTarget = null;
		uploadStatus = '';
		endFileDrag();
		return mediaUploads.listen(scope, uploadsFinished);
	});

	onDestroy(() => {
		clearTimeout(dragExpiry);
		library.dispose();
		mediaActions.dispose();
	});
</script>

{#snippet uploadTiles()}
	{#each uploads as upload (upload.id)}
		<MediaUploadTile
			{upload}
			onRetry={(id) => mediaUploads.retry(id)}
			onRemove={(id) => mediaUploads.remove(id)}
		/>
	{/each}
{/snippet}

<svelte:head>
	<title>{m.media_library_title()} - {appBranding.profile.display_name}</title>
</svelte:head>

<svelte:window
	ondragover={onWindowDragOver}
	ondragleave={onWindowDragLeave}
	ondragend={endFileDrag}
	onblur={endFileDrag}
	ondrop={onWindowDrop}
	onpaste={onWindowPaste}
	onbeforeunload={warnBeforeUnload}
	onkeydown={onWindowKeydown}
/>

{#if draggingFiles}<FileDropOverlay label={m.media_drop_to_upload()} />{/if}

<PageContainer
	title={m.common_media()}
	width="wide"
	loading={workspaceLoading || library.initialLoading}
	loadingMessage={m.common_loading()}
	loadingLayout="gallery"
	headerActionLayout="inline"
>
	{#snippet actions()}
		{#if canEdit && library.items.length > 0 && !library.selecting}
			<Button variant="ghost" size="sm" class="gap-1.5" onclick={() => library.startSelecting()}>
				<ThemeIcon role="check" class="size-4" /><span class="max-sm:sr-only">
					{m.image_editor_select()}
				</span>
			</Button>
		{/if}
		{#if canUpload && !bare}
			<Button variant="outline" class="gap-2" onclick={() => (uploadOpen = true)}>
				<ThemeIcon role="add" class="size-4" />
				{m.media_picker_add_media()}
			</Button>
		{/if}
	{/snippet}

	{#snippet views()}
		{#if !bare}
			<div
				role="group"
				aria-label={m.media_layout()}
				class="segments inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5 max-sm:hidden"
				{@attach segments}
			>
				{#each [{ value: 'grid', icon: 'layout', label: m.media_grid_view() }, { value: 'list', icon: 'publications', label: m.common_list() }] as const as option (option.value)}
					<Tip label={option.label}>
						{#snippet trigger(tipProps)}
							<Button
								{...tipProps}
								variant="ghost"
								size="icon-sm"
								class={discovery.layout === option.value
									? 'text-foreground hover:bg-transparent'
									: 'text-muted-foreground'}
								aria-label={option.label}
								aria-pressed={discovery.layout === option.value}
								onclick={() => library.update({ layout: option.value })}
							>
								<ThemeIcon role={option.icon} class="size-4" />
							</Button>
						{/snippet}
					</Tip>
				{/each}
			</div>
		{/if}
	{/snippet}

	{#snippet navigation()}
		<Tabs
			value={discovery.lifecycleView}
			onValueChange={(value) => library.setLifecycle(value)}
			class="pb-3"
		>
			<TabsList
				class="no-scrollbar w-full justify-start overflow-x-auto overflow-y-hidden sm:w-auto"
				aria-label={m.media_lifecycle_navigation()}
				data-testid="media-lifecycle-tabs"
			>
				<TabsTrigger class="sm:px-3" value="library">{m.media_picker_library()}</TabsTrigger>
				<TabsTrigger class="sm:px-3" value="temporary">{m.media_lifecycle_temporary()}</TabsTrigger>
				<TabsTrigger class="sm:px-3" value="trash">{m.common_trash()}</TabsTrigger>
			</TabsList>
		</Tabs>
		{#if !bare}
			<MediaToolbar {library} {canEdit} onManageTags={() => (tagsOpen = true)} />
		{/if}
	{/snippet}

	{#if library.list.isFetching && !library.initialLoading}
		<span class="sr-only" role="status">{m.common_loading()}</span>
	{/if}
	{#if workspaceError}
		<InlineNotice tone="error" message={workspaceError} />
	{/if}
	{#if tagsError}
		<AppToast
			message={tagsError}
			tone="error"
			actionLabel={m.common_retry()}
			onAction={() => void library.tagsQuery.refetch()}
		/>
	{/if}

	{#if lifecycleNote}
		<p class="pb-3 text-sm text-muted-foreground">{lifecycleNote}</p>
	{/if}
	{#if searchResults && library.items.length > 0}
		<p
			class="pb-3 text-sm wrap-anywhere text-muted-foreground"
			role="status"
			data-testid="media-result-count"
		>
			{searchResults}
		</p>
	{/if}

	<p class="sr-only" role="status">{uploadStatus}</p>

	{#if listError && !library.list.data}
		<InlineNotice tone="error" message={listError} class="my-2">
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => library.list.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else if library.items.length === 0 && library.list.data && !showUploads}
		{#if library.filtered}
			<div
				class="wrap-anywhere"
				role="status"
				data-testid={searchResults ? 'media-result-count' : undefined}
			>
				<EmptyState
					themeIconRole="search"
					title={searchResults || m.media_empty_filtered_title()}
					actionLabel={m.common_clear_filters()}
					onAction={() => library.resetFilters()}
					variant="dashed"
					size="lg"
				/>
			</div>
		{:else if library.discovery.page > 0 && library.total > 0}
			<EmptyState
				themeIconRole="image"
				title={m.media_empty_page_title()}
				actionLabel={m.common_previous()}
				onAction={() => library.goToPage(Math.max(0, library.totalPages - 1))}
				variant="dashed"
				size="lg"
			/>
		{:else if discovery.lifecycleView === 'library'}
			<EmptyState
				themeIconRole="image"
				title={m.media_empty_title()}
				description={canUpload ? m.media_empty_body() : undefined}
				actionLabel={canUpload ? m.media_picker_add_media() : undefined}
				onAction={canUpload ? () => (uploadOpen = true) : undefined}
				variant="dashed"
				size="lg"
			>
				{#snippet picture()}<EmptyPicture of="media" />{/snippet}
			</EmptyState>
		{:else}
			<EmptyState
				themeIconRole={trash ? 'delete' : 'time'}
				title={trash ? m.common_trash_is_empty() : m.media_temporary_empty()}
				variant="dashed"
				size="lg"
			/>
		{/if}
	{:else if library.list.data}
		{#if listError}
			<AppToast
				message={listError}
				tone="error"
				actionLabel={m.common_retry()}
				onAction={() => void library.list.refetch()}
			/>
		{/if}
		{#if discovery.layout === 'list'}
			{#if showUploads}
				<div class="media-wall mb-4">{@render uploadTiles()}</div>
			{/if}
			<MediaTable
				items={library.items}
				tags={library.tags}
				{trash}
				selecting={library.selecting}
				selection={library.selection}
				{canEdit}
				sort={discovery.sort}
				{menuEntries}
				{formatDate}
				onSort={(sort) => library.update({ sort })}
				onOpen={openDetails}
				onSelect={(media, range) => library.toggleSelected(media.id, range)}
				onRestore={(media) => void mediaActions.restore([media.id])}
			/>
		{:else}
			<div data-testid="media-library-grid" class="media-wall">
				{#if showUploads}{@render uploadTiles()}{/if}
				{#each library.items as media (media.id)}
					<MediaTile
						{media}
						{trash}
						selecting={library.selecting}
						selected={library.selection.has(media.id)}
						{canEdit}
						entries={menuEntries(media)}
						previewFile={previews.get(media.id)}
						{formatDate}
						onOpen={openDetails}
						onSelect={(item, range) => library.toggleSelected(item.id, range)}
						onFavorite={(item) => void mediaActions.toggleFavorite(item)}
						onRestore={(item) => void mediaActions.restore([item.id])}
						onRetry={(item) => void mediaActions.retryAnalysis(item)}
					/>
				{/each}
			</div>
		{/if}

		{#if library.totalPages > 1}
			<nav
				class="mt-6 flex flex-wrap items-center justify-center gap-2 sm:gap-4"
				aria-label={m.media_pagination()}
			>
				<Button
					variant="outline"
					size="sm"
					onclick={() => library.goToPage(library.page - 1)}
					disabled={library.page === 0}
				>
					<ThemeIcon role="chevron-left" class="me-1 h-4 w-4" />
					{m.common_previous()}
				</Button>
				<span
					class="order-first w-full text-center text-sm text-muted-foreground tabular-nums sm:order-none sm:w-auto"
				>
					{m.common_page_of({ current: library.page + 1, total: library.totalPages })}
				</span>
				<Button
					variant="outline"
					size="sm"
					onclick={() => library.goToPage(library.page + 1)}
					disabled={library.page >= library.totalPages - 1}
				>
					{m.common_next()}
					<ThemeIcon role="chevron-right" class="ms-1 h-4 w-4" />
				</Button>
			</nav>
		{/if}
		{#if library.selecting}
			<MediaSelectionBar
				{library}
				actions={mediaActions}
				{trash}
				onTrash={(items) => void trashItems(items)}
			/>
		{/if}
	{/if}
</PageContainer>

{#key library.scopeKey}
	<MediaOrganizationDialog
		bind:open={tagsOpen}
		workspaceId={library.workspaceID}
		tags={library.tags}
		onChanged={async () => {
			const scope = library.scopeKey;
			const result = await library.tagsQuery.refetch();
			if (scope === library.scopeKey && result.isSuccess) library.pruneTagFilter();
		}}
		onNotify={(message, tone) => showToast(message, tone)}
	/>

	<MediaUploadDialog
		bind:open={uploadOpen}
		workspaceId={library.workspaceID}
		maxFiles={MEDIA_WALL_UPLOAD_LIMIT}
		retentionClass="library"
		tagId={mediaActions.uploadTagID()}
		onDeviceFiles={(files) => {
			uploadOpen = false;
			addFiles(files);
		}}
		onUploaded={(results) => mediaActions.uploaded(results.length)}
	/>

	<MediaInspectorDialog
		open={Boolean(inspected)}
		onOpenChange={(open) => {
			if (!open) closeDetails();
		}}
		media={inspected}
		workspaceId={library.workspaceID}
		{deletionBlocked}
		{canEdit}
		editorEnabled={library.imageEditorEnabled}
		{timeZone}
		{formatDate}
		tags={library.tags}
		position={inspected ? { index: inspectedIndex + 1, total: library.items.length } : null}
		previous={library.items[inspectedIndex - 1]}
		next={inspected ? library.items[inspectedIndex + 1] : undefined}
		onStep={openDetails}
		onUseInPost={(media) => mediaActions.useInPost([media.id])}
		onRetryAnalysis={(media) => void mediaActions.retryAnalysis(media)}
		onToggleTag={(mediaID, tagID, selected) => mediaActions.setTag([mediaID], tagID, selected)}
		onCreateTag={(mediaID, name) => mediaActions.createTag(name, [mediaID])}
		onSaveAlt={(media, altText) => mediaActions.saveAlt(media, altText)}
		onEditImage={(media, action) => mediaActions.openInImageEditor(media, action)}
		onEditVideo={(media) => mediaActions.openInVideoEditor(media)}
		onRename={(media, name) => mediaActions.rename(media, name)}
		onDuplicate={(media) => void mediaActions.duplicate(media)}
		onReplace={replaceFile}
		onDownload={(media) => void mediaActions.download(media)}
		onDelete={(media) => void trashItems([media])}
	/>

	<RenameDialog
		bind:open={renameOpen}
		title={m.media_rename()}
		description={m.media_rename_body()}
		label={m.media_filename()}
		initialValue={renameTarget?.original_filename ?? ''}
		onConfirm={async (filename) => {
			if (renameTarget) await mediaActions.rename(renameTarget, filename);
		}}
	/>
{/key}

<style>
	/* Phones get even squares, two across. */
	.media-wall {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.5rem;
	}
	.media-wall :global(.wall-tile) {
		aspect-ratio: 1;
	}
	/* With room, a wall of whole pictures: each takes width in proportion to its
	   shape, so a row shares one height. The last row keeps its natural size. */
	@container (min-width: 36rem) {
		.media-wall {
			--row: 11rem;
			display: flex;
			flex-wrap: wrap;
			align-items: flex-start;
			gap: 0.75rem;
		}
		.media-wall::after {
			content: '';
			flex: 1000 1 0;
		}
		.media-wall :global(.wall-tile) {
			flex: var(--ratio) 1 calc(var(--ratio) * var(--row));
			aspect-ratio: var(--ratio);
			min-width: 0;
			max-width: 100%;
		}
	}
	@container (min-width: 60rem) {
		.media-wall {
			--row: 13.5rem;
		}
	}
</style>
