<script lang="ts">
	import { tick } from 'svelte';
	import { flip } from 'svelte/animate';
	import { prefersReducedMotion } from 'svelte/motion';
	import { mergeProps } from 'bits-ui';
	import { useImageEditor } from '../editor.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Tip } from '@openpost/ui/components/tooltip';
	import PageMenuItems from './page-menu-items.svelte';
	import TemplatePreview from './template-preview.svelte';
	import { isDefaultImageEditorPageName } from '../document';
	import { onFirstOpen } from '../on-first-open.svelte';
	import { imageEditorPageDimensions } from '../page-dimensions';
	import { m } from '#lib/paraglide/messages.js';
	import type { SelectionPoint } from '../selection';
	import type { ImageEditorPage } from '../types';
	import { containsExternalImageDrag, externalFiles } from '../media-drag';

	let {
		onExternalFiles,
		compact = false
	}: {
		compact?: boolean;
		onExternalFiles?: (
			files: File[],
			point: SelectionPoint,
			pageID: string
		) => void | Promise<void>;
	} = $props();

	const PAGE_DRAG_TYPE = 'application/x-openpost-image-editor-page';
	const editor = useImageEditor();
	const expanded = $derived(editor.pagesExpanded && !compact);
	let draggingID = $state('');
	let externalDropPageID = $state('');
	let keyboardDraggingID = $state('');
	let previewOrder = $state<string[] | null>(null);
	let previewDocument = $state.raw<typeof editor.document>(null);
	let reorderAnnouncement = $state('');
	let insertionPageID = $state('');
	let editingPageID = $state('');
	let pageNameDraft = $state('');
	let pageNameInput = $state<HTMLInputElement | null>(null);
	let resizePageOpen = $state(false);
	const resizePart = onFirstOpen(
		() => import('./image-editor-resize-dialog.svelte'),
		() => resizePageOpen,
		() => (resizePageOpen = false)
	);
	let strip = $state<HTMLDivElement>();
	function focusPage(id: string) {
		void tick().then(() =>
			strip?.querySelector<HTMLButtonElement>(`[data-page-id="${CSS.escape(id)}"]`)?.focus()
		);
	}
	const hintID = $props.id();
	const pages = $derived(editor.document?.pages ?? []);
	const activeIndex = $derived(pages.findIndex((page) => page.id === editor.activePageID));
	const activePageLabel = $derived(
		activeIndex >= 0
			? m.image_editor_page_label({
					number: activeIndex + 1,
					name: displayPageName(pages[activeIndex]?.name ?? '', activeIndex)
				})
			: m.image_editor_pages()
	);
	const displayPages = $derived(
		previewOrder ? previewOrder.flatMap((id) => pages.find((page) => page.id === id) ?? []) : pages
	);
	$effect(() => {
		if (previewDocument !== editor.document) cancelReorder();
	});
	function selectPage(page: ImageEditorPage): void {
		const changed = editor.activePageID !== page.id;
		if (changed) editor.clearPixelSelection();
		editor.activePageID = page.id;
		editor.selectedLayerIDs = [];
		if (changed) editor.fitZoom();
	}

	function beginPageDrag(event: DragEvent, page: ImageEditorPage): void {
		cancelReorder();
		draggingID = page.id;
		if (event.dataTransfer) {
			event.dataTransfer.clearData();
			event.dataTransfer.setData(PAGE_DRAG_TYPE, page.id);
			event.dataTransfer.effectAllowed = 'move';
		}
	}

	function endPageDrag(): void {
		draggingID = '';
		insertionPageID = '';
	}

	function cancelReorder() {
		endPageDrag();
		externalDropPageID = '';
		if (keyboardDraggingID) reorderAnnouncement = m.interaction_reorder_cancelled();
		keyboardDraggingID = '';
		previewOrder = null;
		previewDocument = editor.document;
	}

	function displayPageName(name: string, index: number): string {
		return isDefaultImageEditorPageName(name)
			? m.image_editor_default_page_name({ number: index + 1 })
			: name;
	}

	function beginRenamePage(): void {
		const page = pages.find((candidate) => candidate.id === editor.activePageID);
		if (!page || !editor.canEdit) return;
		editingPageID = page.id;
		pageNameDraft = displayPageName(page.name, activeIndex);
		void tick().then(() => {
			pageNameInput?.focus();
			pageNameInput?.select();
		});
	}

	/** A closing menu hands focus back to its button, which would end the rename it started. */
	function keepRenaming(event: Event): void {
		if (!editingPageID) return;
		event.preventDefault();
		pageNameInput?.focus();
		pageNameInput?.select();
	}

	function finishRenamePage(commit: boolean): void {
		const pageID = editingPageID;
		const name = pageNameDraft.trim();
		editingPageID = '';
		if (!commit || !pageID || !name) return;
		const page = pages.find((candidate) => candidate.id === pageID);
		if (!page || page.name === name) return;
		editor.mutate(m.image_editor_rename_page(), (document) => {
			const target = document.pages.find((candidate) => candidate.id === pageID);
			if (target) target.name = name;
		});
	}

	function commitPageMove(pageID: string, target: number, announcement: 'moved' | 'dropped'): void {
		const source = pages.findIndex((page) => page.id === pageID);
		if (source < 0 || target < 0 || target >= pages.length || source === target) return;
		const name = displayPageName(pages[source].name, source);
		editor.reorderPage(pageID, target);
		reorderAnnouncement =
			announcement === 'dropped'
				? m.interaction_reorder_dropped({ name, position: target + 1 })
				: m.interaction_reorder_moved({
						name,
						position: target + 1,
						total: pages.length
					});
		focusPage(pageID);
	}

	function moveActivePage(delta: -1 | 1): void {
		const source = pages.findIndex((page) => page.id === editor.activePageID);
		commitPageMove(editor.activePageID, source + delta, 'moved');
	}

	function reorderPageFromKeyboard(event: KeyboardEvent, pageID: string, index: number): void {
		if (!editor.canEdit) return;
		if (event.key === 'Tab') {
			cancelReorder();
			return;
		}
		const name = displayPageName(displayPages[index]?.name ?? '', index);
		if (event.key === ' ' || event.key === 'Enter') {
			event.preventDefault();
			event.stopPropagation();
			if (event.repeat) return;
			if (keyboardDraggingID === pageID) {
				const target = previewOrder?.indexOf(pageID) ?? index;
				cancelReorder();
				if (pages.findIndex((page) => page.id === pageID) !== target)
					editor.reorderPage(pageID, target);
				reorderAnnouncement = m.interaction_reorder_dropped({
					name,
					position: target + 1
				});
				focusPage(pageID);
			} else {
				previewDocument = editor.document;
				keyboardDraggingID = pageID;
				previewOrder = pages.map((page) => page.id);
				reorderAnnouncement = m.interaction_reorder_grabbed({
					name,
					position: index + 1,
					total: pages.length
				});
			}
			return;
		}
		if (event.key === 'Escape' && keyboardDraggingID) {
			event.preventDefault();
			event.stopPropagation();
			cancelReorder();
			reorderAnnouncement = m.interaction_reorder_cancelled();
			focusPage(pageID);
			return;
		}
		const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
		if (!delta || (!keyboardDraggingID && !event.altKey)) return;
		event.preventDefault();
		event.stopPropagation();
		const target = index + delta;
		if (target < 0 || target >= pages.length) return;
		if (!keyboardDraggingID) {
			commitPageMove(pageID, target, 'moved');
			return;
		}
		const next = [...(previewOrder ?? [])];
		next.splice(index, 1);
		next.splice(target, 0, pageID);
		previewOrder = next;
		focusPage(pageID);
		reorderAnnouncement = m.interaction_reorder_moved({
			name,
			position: target + 1,
			total: pages.length
		});
	}

	function handlePageDragOver(event: DragEvent, pageID: string): void {
		event.preventDefault();
		if (draggingID) {
			if (draggingID !== pageID) insertionPageID = pageID;
			if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
			return;
		}
		if (!containsExternalImageDrag(event.dataTransfer)) return;
		externalDropPageID = pageID;
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
	}

	function handlePageDrop(event: DragEvent, pageID: string, index: number): void {
		event.preventDefault();
		event.stopPropagation();
		externalDropPageID = '';
		insertionPageID = '';
		if (draggingID) {
			const pageToMove = draggingID;
			endPageDrag();
			commitPageMove(pageToMove, index, 'dropped');
			return;
		}
		const files = externalFiles(event.dataTransfer);
		if (files.length > 0 && editor.canEdit && editor.document) {
			const page = pages.find((candidate) => candidate.id === pageID);
			if (!page) return;
			selectPage(page);
			void onExternalFiles?.(
				files,
				{
					x: editor.activePageDimensions.width / 2,
					y: editor.activePageDimensions.height / 2
				},
				pageID
			);
			return;
		}
	}
</script>

<svelte:window onblur={cancelReorder} oncontextmenu={cancelReorder} />
<svelte:document
	onvisibilitychange={() => {
		if (document.hidden) cancelReorder();
	}}
/>

<div class="flex size-full flex-col border-t bg-background" data-testid="image-editor-page-strip">
	{#snippet pageGrid()}
		{#if editor.document}
			{@const gridDocument = editor.document}
			{#each displayPages as page, index (page.id)}
				{@const pageSize = imageEditorPageDimensions(gridDocument, page)}
				{@const pageTitle = displayPageName(page.name, index)}
				<div class="shrink-0" animate:flip={{ duration: prefersReducedMotion.current ? 0 : 200 }}>
					<ContextMenu.Root>
						<ContextMenu.Trigger>
							{#snippet child({ props: ctxProps })}
								<Tip
									label={`${index + 1}. ${pageTitle}`}
									hint={`${pageSize.width} × ${pageSize.height} px`}
									side="top"
								>
									{#snippet trigger(tipProps)}
										<button
											{...mergeProps(ctxProps, tipProps, {
												onclick: () => selectPage(page),
												oncontextmenu: () => selectPage(page),
												onblur: (event: FocusEvent) => {
													if (event.relatedTarget && keyboardDraggingID === page.id)
														cancelReorder();
												}
											})}
											class:page-grabbed={keyboardDraggingID === page.id}
											class:page-insertion={insertionPageID === page.id}
											data-page-id={page.id}
											aria-describedby={hintID}
											type="button"
											draggable={editor.canEdit}
											class="flex h-16 w-24 shrink-0 flex-col overflow-hidden rounded-md border bg-card text-start sm:h-20 sm:w-28 {page.id ===
											editor.activePageID
												? 'ring-2 ring-primary'
												: ''} {externalDropPageID === page.id
												? 'bg-primary/10 ring-2 ring-primary'
												: ''}"
											ondragstart={(event) => beginPageDrag(event, page)}
											ondragend={endPageDrag}
											ondragover={(event) => handlePageDragOver(event, page.id)}
											ondragleave={() => (externalDropPageID = '')}
											ondrop={(event) => handlePageDrop(event, page.id, index)}
											onkeydown={(event) => reorderPageFromKeyboard(event, page.id, index)}
											data-external-drop={externalDropPageID === page.id ? 'active' : undefined}
											aria-label={`${m.image_editor_page_label({
												number: index + 1,
												name: pageTitle
											})}, ${pageSize.width} × ${pageSize.height} px`}
											aria-current={page.id === editor.activePageID ? 'page' : undefined}
											aria-keyshortcuts="Space Enter ArrowLeft ArrowRight Alt+ArrowLeft Alt+ArrowRight Escape"
										>
											<span class="page-thumb min-h-0 flex-1 overflow-hidden">
												<TemplatePreview
													document={gridDocument}
													{page}
													compact
													cached
													retainKey={page.id}
													deferUpdates={editor.colorPreviewActive || editor.effectPreviewActive}
													dimensionKey={`${pageSize.width}:${pageSize.height}`}
													label={pageTitle}
												/>
											</span>
											<span
												class="flex w-full shrink-0 items-center gap-1 border-t px-2 py-0.5 text-xs leading-4"
											>
												<span class="shrink-0 font-medium text-muted-foreground tabular-nums">
													{index + 1}
												</span>
												<span class="min-w-0 flex-1 truncate">{pageTitle}</span>
											</span>
										</button>
									{/snippet}
								</Tip>
							{/snippet}
						</ContextMenu.Trigger>
						<ContextMenu.Content class="w-56" onCloseAutoFocus={keepRenaming}>
							<PageMenuItems
								kind="context"
								pageID={page.id}
								onmove={(delta) => commitPageMove(page.id, index + delta, 'moved')}
								onrename={beginRenamePage}
								onresize={() => (resizePageOpen = true)}
							/>
						</ContextMenu.Content>
					</ContextMenu.Root>
				</div>
			{/each}
		{/if}
	{/snippet}
	{#snippet pageActions(buttonClass: string)}
		<Button
			variant="ghost"
			size="icon-xs"
			class={buttonClass}
			onclick={() => editor.addPage()}
			disabled={!editor.canEdit}
			aria-label={m.image_editor_add_page()}
		>
			<ThemeIcon role="add" />
		</Button>
		<Button
			variant="ghost"
			size="icon-xs"
			class={buttonClass}
			onclick={() => editor.duplicatePage()}
			disabled={!editor.canEdit}
			aria-label={m.image_editor_duplicate_page()}
		>
			<ThemeIcon role="copy" />
		</Button>
	{/snippet}
	{#if expanded}
		<div class="flex h-9 items-center gap-1.5 border-b px-2 [@media(pointer:coarse)]:h-11">
			<Button
				variant="ghost"
				size="icon-xs"
				class="size-8 md:size-8 lg:size-7 [@media(pointer:coarse)]:size-11"
				onclick={() => (editor.pagesExpanded = !editor.pagesExpanded)}
				aria-label={expanded ? m.image_editor_collapse_pages() : m.image_editor_expand_pages()}
			>
				<ThemeIcon role={expanded ? 'chevron-down' : 'chevron-up'} />
			</Button>
			<span class="text-sm font-semibold text-foreground">{m.image_editor_pages()}</span>
			<span class="text-xs text-muted-foreground tabular-nums">
				{editor.document?.pages.length ?? 0}
			</span>
			{#if editingPageID === editor.activePageID}
				<Input
					size="xs"
					bind:ref={pageNameInput}
					bind:value={pageNameDraft}
					class="ms-1 min-w-0 flex-1 sm:max-w-52 sm:min-w-28"
					aria-label={m.image_editor_page_name()}
					maxlength={120}
					onblur={() => finishRenamePage(true)}
					onkeydown={(event) => {
						event.stopPropagation();
						if (event.key === 'Enter') {
							event.preventDefault();
							finishRenamePage(true);
							focusPage(editor.activePageID);
						}
						if (event.key === 'Escape') {
							event.preventDefault();
							finishRenamePage(false);
							focusPage(editor.activePageID);
						}
					}}
				/>
			{/if}
			<div class="ms-auto flex items-center gap-1">
				{@render pageActions('size-8 lg:size-7 [@media(pointer:coarse)]:size-11')}
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								variant="ghost"
								size="icon-xs"
								class="size-8 lg:size-7 [@media(pointer:coarse)]:size-11"
								aria-label={m.common_more_actions()}
							>
								<ThemeIcon role="more-horizontal" />
							</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content align="end" class="w-56" onCloseAutoFocus={keepRenaming}>
						<PageMenuItems
							kind="dropdown"
							pageID={editor.activePageID}
							onmove={moveActivePage}
							onrename={beginRenamePage}
							onresize={() => (resizePageOpen = true)}
						/>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			</div>
		</div>
		{#if expanded && editor.document}
			<div
				bind:this={strip}
				class="no-scrollbar flex h-20 shrink-0 items-center gap-2 overflow-x-auto px-3 py-2 lg:h-auto lg:min-h-0 lg:flex-1"
			>
				{@render pageGrid()}
			</div>
		{/if}
	{:else}
		<div
			class="flex h-[26px] items-center gap-0.5 px-1 [@media(pointer:coarse)]:h-11"
			data-testid="page-status-row"
		>
			<span
				class="min-w-0 flex-1 truncate text-center font-mono text-xs text-muted-foreground tabular-nums"
				role="status"
			>
				{activeIndex + 1}/{pages.length}
			</span>
			{#if !compact}
				{@render pageActions('size-6 [@media(pointer:coarse)]:size-11')}
			{/if}
			<Button
				type="button"
				variant="ghost"
				size="icon-xs"
				class="size-6 [@media(pointer:coarse)]:size-11"
				hidden={compact}
				aria-label={m.image_editor_expand_pages()}
				onclick={() => (editor.pagesExpanded = true)}
			>
				<ThemeIcon role="chevron-up" />
			</Button>
		</div>
	{/if}
</div>

{#if resizePart.component}
	<resizePart.component bind:open={resizePageOpen} scope="page" />
{/if}

<span id={hintID} class="sr-only">{m.interaction_reorder_hint()}</span>
<span class="sr-only" role="status" aria-live="polite" aria-atomic="true">
	{reorderAnnouncement}
</span>

<style>
	.page-grabbed {
		outline: 2px solid var(--primary);
		outline-offset: 3px;
		background: var(--muted);
	}
	.page-insertion {
		box-shadow: -6px 0 0 -2px var(--primary);
	}
</style>
