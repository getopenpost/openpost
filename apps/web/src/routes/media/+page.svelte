<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onDestroy, onMount, tick } from 'svelte';
	import type { Snapshot } from '@sveltejs/kit';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import { Tabs, TabsList, TabsTrigger } from '@openpost/ui/components/tabs';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import RenameDialog from '#lib/components/rename-dialog.svelte';
	import MediaUploadDialog from '#lib/components/media-upload-dialog.svelte';
	import MediaInspectorDialog from '#lib/components/media-inspector-dialog.svelte';
	import MediaOrganizationDialog from '#lib/components/media-organization-dialog.svelte';
	import MediaTagPicker from '#lib/components/media-tag-picker.svelte';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { isImage, isVideo, type MediaItem } from '#lib/media-presentation.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { MediaLibrary, type MediaDiscoverySnapshot } from './media-library.svelte';
	import { MediaActions, MEDIA_POST_LIMIT } from './media-actions.svelte';
	import MediaToolbar from './media-toolbar.svelte';
	import MediaFilterDialog from './media-filter-dialog.svelte';
	import { showToast } from '#lib/toast.ts';
	import MediaTile from './media-tile.svelte';
	import MediaTable from './media-table.svelte';

	const actorID = $derived($auth.user?.id ?? '');
	const library = new MediaLibrary(() => ({
		actorID,
		workspaceID: workspaceCtx.currentWorkspace?.id ?? ''
	}));
	const mediaActions = new MediaActions(library);

	let workspaceLoading = $state(true);
	let workspaceError = $state('');

	let uploadOpen = $state(false);
	let droppedFiles = $state.raw<File[]>([]);
	let fileDragDepth = $state(0);
	let filtersOpen = $state(false);
	let tagsOpen = $state(false);
	let renameTarget = $state.raw<MediaItem | null>(null);
	let renameOpen = $state(false);

	/** The item open in details. Closes when the actor or Workspace changes. */
	let inspectedID = $derived.by(() => {
		void library.scopeKey;
		return '';
	});
	let deletionBlocked = $state(false);
	const inspected = $derived(library.items.find((item) => item.id === inspectedID) ?? null);
	const inspectedIndex = $derived(
		inspected ? library.items.findIndex((item) => item.id === inspected.id) : -1
	);

	const discovery = $derived(library.discovery);
	const trash = $derived(discovery.lifecycleView === 'trash');
	const canEdit = $derived(
		library.tagsQuery.data ? library.canEdit : Boolean(workspaceCtx.currentWorkspace?.can_edit)
	);
	const canUpload = $derived(canEdit && !trash);
	const timeZone = $derived(workspaceCtx.settings.timezone || 'UTC');
	const selectedItems = $derived(library.selectedItems());
	const selectedTagState = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const item of selectedItems) {
			for (const id of item.tags) counts.set(id, (counts.get(id) ?? 0) + 1);
		}
		const all: string[] = [];
		const some: string[] = [];
		for (const [id, count] of counts) (count === selectedItems.length ? all : some).push(id);
		return { all, some };
	});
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

	function formatDate(value: string): string {
		return new Date(value).toLocaleDateString(getLocaleTag(), {
			month: 'short',
			day: 'numeric',
			timeZone
		});
	}

	function openDetails(media: MediaItem): void {
		deletionBlocked = false;
		inspectedID = media.id;
	}

	function closeDetails(): void {
		inspectedID = '';
		deletionBlocked = false;
	}

	async function trashItems(items: MediaItem[]): Promise<void> {
		const blocked = await mediaActions.trash(items);
		if (blocked.length === 1 && items.length === 1) {
			inspectedID = blocked[0].id;
			deletionBlocked = true;
			return;
		}
		if (blocked.length < items.length) {
			if (items.some((item) => item.id === inspectedID)) closeDetails();
			await tick();
			focusHeadingIfFocusLost();
		}
		if (items.length > 1) library.stopSelecting();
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

	function openUpload(files: File[] = []): void {
		droppedFiles = files;
		uploadOpen = true;
	}

	function isFileDrag(event: DragEvent): boolean {
		return Array.from(event.dataTransfer?.types ?? []).includes('Files');
	}

	/** Files can be dropped anywhere on the page; the upload dialog takes over once open. */
	function onWindowDragEnter(event: DragEvent): void {
		if (!canUpload || uploadOpen || !isFileDrag(event)) return;
		event.preventDefault();
		fileDragDepth++;
	}

	function onWindowDragOver(event: DragEvent): void {
		if (!isFileDrag(event)) return;
		event.preventDefault();
		if (event.dataTransfer)
			event.dataTransfer.dropEffect = canUpload && !uploadOpen ? 'copy' : 'none';
	}

	function onWindowDragLeave(event: DragEvent): void {
		if (!isFileDrag(event) || fileDragDepth === 0) return;
		fileDragDepth = Math.max(0, fileDragDepth - 1);
	}

	function onWindowDrop(event: DragEvent): void {
		if (!isFileDrag(event)) return;
		event.preventDefault();
		const wasDragging = fileDragDepth > 0;
		fileDragDepth = 0;
		if (!wasDragging || !canUpload || uploadOpen) return;
		const files = Array.from(event.dataTransfer?.files ?? []);
		if (files.length > 0) openUpload(files);
	}

	function onWindowKeydown(event: KeyboardEvent): void {
		if (!library.selecting || inspectedID || uploadOpen || filtersOpen || tagsOpen || renameOpen)
			return;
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
			return;
		}
		if (requestedView) {
			const next = new URL(page.url.href);
			next.searchParams.delete('view');
			// SAFETY: The path comes from the current same-origin SvelteKit URL.
			goto(resolve(`${next.pathname}${next.search}` as '/'), { shallow: true, replace: true });
		}
		void loadWorkspaces();
	});

	onDestroy(() => {
		library.dispose();
		mediaActions.dispose();
	});
</script>

<svelte:head>
	<title>{m.media_library_title()} - {appBranding.profile.display_name}</title>
</svelte:head>

<svelte:window
	ondragenter={onWindowDragEnter}
	ondragover={onWindowDragOver}
	ondragleave={onWindowDragLeave}
	ondrop={onWindowDrop}
	onkeydown={onWindowKeydown}
/>

{#if fileDragDepth > 0}
	<div
		class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-6"
		aria-hidden="true"
		data-testid="media-drop-overlay"
	>
		<div
			class="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-primary bg-card px-10 py-8 text-center shadow-lg"
		>
			<ThemeIcon role="upload" class="size-8 text-primary" />
			<p class="text-base font-semibold">{m.media_drop_to_upload()}</p>
		</div>
	</div>
{/if}

<PageContainer
	title={m.common_media()}
	themeIconRole="image"
	loading={workspaceLoading || library.initialLoading}
	loadingMessage={m.common_loading()}
	loadingLayout="gallery"
	headerActionLayout="inline"
>
	{#snippet actions()}
		{#if canUpload}
			<Button class="gap-2" onclick={() => openUpload()}>
				<ThemeIcon role="add" class="size-4" />
				{m.media_picker_add_media()}
			</Button>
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
		<MediaToolbar
			{library}
			{canEdit}
			canSelect={canEdit && !trash && library.items.length > 0}
			onMoreFilters={() => (filtersOpen = true)}
			onManageTags={() => (tagsOpen = true)}
		/>
	{/snippet}

	{#if library.list.isFetching && !library.initialLoading}
		<span class="sr-only" role="status">{m.common_loading()}</span>
	{/if}
	{#if workspaceError}
		<InlineNotice tone="error" message={workspaceError} />
	{/if}
	{#if tagsError}
		<InlineNotice tone="warning" message={tagsError}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => library.tagsQuery.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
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

	{#if library.selecting}
		<div
			class="fixed start-3 end-3 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] z-40 rounded-2xl bg-popover p-2 text-popover-foreground shadow-lg ring-1 ring-border md:sticky md:start-auto md:end-auto md:top-2 md:bottom-auto md:mb-3"
			role="toolbar"
			aria-label={m.media_selection_actions()}
		>
			<div class="flex flex-wrap items-center gap-1">
				<span class="min-w-0 flex-1 truncate px-2 text-sm font-semibold" role="status">
					{library.selection.size === 1
						? m.media_selected_one()
						: m.common_selected({ count: library.selection.size })}
				</span>
				<Button variant="ghost" size="sm" onclick={() => library.toggleAll()}>
					{library.allSelected ? m.media_deselect_all() : m.common_select_all()}
				</Button>
				<Button
					variant="ghost"
					size="icon-sm"
					onclick={() => library.stopSelecting()}
					aria-label={m.media_exit_selection()}
				>
					<ThemeIcon role="close" />
				</Button>
			</div>
			<div class="no-scrollbar flex gap-1 overflow-x-auto">
				<Tip
					label={selectedItems.length === 0
						? m.tip_select_media_first()
						: selectedItems.length > MEDIA_POST_LIMIT
							? m.media_use_in_post_limit({ count: MEDIA_POST_LIMIT })
							: ''}
				>
					{#snippet trigger(tipProps)}
						<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<span
							{...tipProps}
							tabindex={selectedItems.length === 0 || selectedItems.length > MEDIA_POST_LIMIT
								? 0
								: undefined}
							class="inline-flex"
						>
							<Button
								variant="ghost"
								size="sm"
								class="shrink-0"
								disabled={selectedItems.length === 0 || selectedItems.length > MEDIA_POST_LIMIT}
								onclick={() => mediaActions.useInPost(selectedItems.map((item) => item.id))}
							>
								<ThemeIcon role="compose" />
								{m.media_use_in_post()}
							</Button>
						</span>
					{/snippet}
				</Tip>
				{#if selectedItems.length > 0}
					<MediaTagPicker
						tags={library.tags}
						selectedIds={selectedTagState.all}
						mixedIds={selectedTagState.some}
						canEdit
						variant="ghost"
						label={m.common_tags()}
						class="h-8 shrink-0 rounded-md"
						onToggle={(tagID, selected) =>
							mediaActions.setTag(
								selectedItems.map((item) => item.id),
								tagID,
								selected
							)}
						onCreate={(name) =>
							mediaActions.createTag(
								name,
								selectedItems.map((item) => item.id)
							)}
					/>
				{/if}
				<Button
					variant="ghost"
					size="sm"
					class="shrink-0"
					disabled={selectedItems.length === 0}
					onclick={() =>
						mediaActions.setFavorite(
							selectedItems.map((item) => item.id),
							!selectedItems.every((item) => item.is_favorite)
						)}
				>
					<ThemeIcon role="favorite" />
					{selectedItems.length > 0 && selectedItems.every((item) => item.is_favorite)
						? m.media_unfavorite()
						: m.media_favorite()}
				</Button>
				<Button
					variant="ghost"
					size="sm"
					class="shrink-0 text-destructive hover:text-destructive"
					disabled={selectedItems.length === 0}
					onclick={() => void trashItems(selectedItems)}
				>
					<ThemeIcon role="delete" />
					{m.common_delete()}
				</Button>
			</div>
		</div>
	{/if}

	{#if listError && !library.list.data}
		<InlineNotice tone="error" message={listError} class="my-2">
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => library.list.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else if library.items.length === 0 && library.list.data}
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
				actionLabel={canUpload ? m.common_upload() : undefined}
				onAction={canUpload ? () => openUpload() : undefined}
				variant="dashed"
				size="lg"
			/>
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
			<InlineNotice tone="error" message={listError} class="mb-3">
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => library.list.refetch()}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if discovery.layout === 'list'}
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
			<div
				data-testid="media-library-grid"
				class="grid grid-cols-2 gap-3 @lg:grid-cols-3 @3xl:grid-cols-4 @5xl:grid-cols-5"
			>
				{#each library.items as media (media.id)}
					<MediaTile
						{media}
						tags={library.tags}
						{trash}
						selecting={library.selecting}
						selected={library.selection.has(media.id)}
						{canEdit}
						entries={menuEntries(media)}
						{formatDate}
						onOpen={openDetails}
						onSelect={(item, range) => library.toggleSelected(item.id, range)}
						onFavorite={(item) => void mediaActions.toggleFavorite(item)}
						onRestore={(item) => void mediaActions.restore([item.id])}
						onRetry={(item) => void mediaActions.retryAnalysis(item)}
						onFilterTag={(tagID) => library.toggleTag(tagID)}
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
					class="order-first w-full text-center text-sm text-muted-foreground sm:order-none sm:w-auto"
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
		{#if library.selecting}<div class="h-28 md:hidden"></div>{/if}
	{/if}
</PageContainer>

{#if filtersOpen}
	<MediaFilterDialog
		bind:open={filtersOpen}
		value={discovery}
		onApply={(filters) => library.setAdvanced(filters)}
	/>
{/if}

<MediaOrganizationDialog
	bind:open={tagsOpen}
	workspaceId={library.workspaceID}
	tags={library.tags}
	onChanged={async () => {
		await library.tagsQuery.refetch();
		library.pruneTagFilter();
	}}
	onNotify={(message, tone) => showToast(message, tone)}
/>

<MediaUploadDialog
	bind:open={uploadOpen}
	workspaceId={library.workspaceID}
	maxFiles={10}
	retentionClass="library"
	tagId={mediaActions.uploadTagID()}
	initialFiles={droppedFiles}
	onInitialFilesConsumed={() => (droppedFiles = [])}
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
	onPrevious={inspectedIndex > 0 ? () => openDetails(library.items[inspectedIndex - 1]) : undefined}
	onNext={inspectedIndex >= 0 && inspectedIndex < library.items.length - 1
		? () => openDetails(library.items[inspectedIndex + 1])
		: undefined}
	onUseInPost={(media) => mediaActions.useInPost([media.id])}
	onRetryAnalysis={(media) => void mediaActions.retryAnalysis(media)}
	onToggleTag={(mediaID, tagID, selected) => mediaActions.setTag([mediaID], tagID, selected)}
	onCreateTag={(mediaID, name) => mediaActions.createTag(name, [mediaID])}
	onSaveAlt={(media, altText) => mediaActions.saveAlt(media, altText)}
	onEditImage={(media, action) => mediaActions.openInImageEditor(media, action)}
	onEditVideo={(media) => mediaActions.openInVideoEditor(media)}
	onRename={(media) => {
		closeDetails();
		requestRename(media);
	}}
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
