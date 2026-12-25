<!--
	The one asset gallery for every rail browser: search, section chips and a
	favourites chip, one optional filter popover, poster cards with a single
	live preview, a favourite star and an optional "..." menu, grid keyboard
	navigation, rows rendered on demand past 200 items, and the loading,
	empty, no-results and error states. Callers own what a card does: click and
	Enter call `onactivate`, dragging calls `ondragstart`, and `hint` says which
	("Apply to talk-1080p" or "Add at 0:12").
-->
<script lang="ts" generics="T extends GalleryItem">
	import { tick, type Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale, getTextDirection } from '#lib/paraglide/runtime.js';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Popover from '@openpost/ui/components/popover';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { showToast } from '#lib/toast.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { videoLibrary } from '../../library/library-store.svelte';
	import {
		buildGalleryRows,
		countGalleryItems,
		DEFAULT_GALLERY_METRICS,
		filterGallerySections,
		GALLERY_VIRTUALIZE_THRESHOLD,
		navigateGallery,
		visibleGalleryRows,
		type GalleryNavigationKey
	} from './gallery-layout';
	import type { GalleryEmpty, GalleryItem, GallerySection } from './gallery-types';

	let {
		label,
		sections,
		searchPlaceholder,
		query = $bindable(''),
		section = $bindable(null),
		localSearch = true,
		chips = true,
		status = 'ready',
		error = '',
		onretry,
		empty,
		thumb,
		hint,
		onactivate,
		ondragstart,
		ondragend,
		menu,
		hasMenu,
		filter,
		filterActive = false,
		before,
		sectionFooter,
		footer,
		onreachend
	}: {
		/** Accessible name of the gallery, usually the panel or tab name. */
		label: string;
		sections: readonly GallerySection<T>[];
		searchPlaceholder: string;
		query?: string;
		/** The chosen section chip, or null for all sections. */
		section?: string | null;
		/** False when the caller searches remotely with `query`. */
		localSearch?: boolean;
		/** Shows the section chips and the favourites chip. */
		chips?: boolean;
		status?: 'loading' | 'ready' | 'error';
		error?: string;
		onretry?: () => void;
		/** Shown when the gallery has nothing at all (not for empty searches). */
		empty?: GalleryEmpty;
		thumb: Snippet<[T, boolean]>;
		hint?: (item: T) => string;
		onactivate: (item: T) => void | Promise<void>;
		ondragstart?: (item: T, event: DragEvent) => void;
		ondragend?: () => void;
		menu?: Snippet<[T]>;
		hasMenu?: (item: T) => boolean;
		/** Contents of the single filter popover. */
		filter?: Snippet;
		filterActive?: boolean;
		/** Content above the grid, inside the scroller (for example a primary card). */
		before?: Snippet;
		sectionFooter?: Snippet<[string]>;
		/** Contextual footer, such as a licence notice. */
		footer?: Snippet;
		onreachend?: () => void;
	} = $props();

	const metrics = DEFAULT_GALLERY_METRICS;
	const rtl = getTextDirection(getLocale()) === 'rtl';
	const hintId = `gallery-hint-${Math.random().toString(36).slice(2)}`;

	let scroller = $state<HTMLElement | null>(null);
	let width = $state(0);
	let viewportHeight = $state(0);
	let scrollTop = $state(0);
	let beforeHeight = $state(0);
	let favoritesOnly = $state(false);
	let focusId = $state<string | null>(null);
	let previewId = $state<string | null>(null);
	let previewFromPointer = false;
	let hintState = $state<{ id: string; text: string; x: number; y: number; below: boolean } | null>(
		null
	);
	let hintTimer = 0;
	let scrollFrame = 0;

	const favoriteIds = $derived(
		new Set(
			videoLibrary.entries
				.filter((entry) => entry.favorite)
				.map((entry) => entry.id.slice(videoLibrary.scope.length + 1))
		)
	);
	const supportsFavorites = $derived(
		sections.some((candidate) => candidate.items.some((item) => item.favorite))
	);
	const availableSections = $derived(
		sections.filter((candidate) => candidate.items.length > 0 || candidate.keepEmpty)
	);
	const showSectionChips = $derived(chips && availableSections.length > 1);
	// A chosen section that no longer has items falls back to all sections.
	const activeSection = $derived(
		section && availableSections.some((candidate) => candidate.id === section) ? section : null
	);
	const filtered = $derived(
		filterGallerySections(sections, {
			query: localSearch ? query : '',
			sectionId: activeSection,
			keep: favoritesOnly
				? (item: T) => Boolean(item.favorite && favoriteIds.has(item.favorite.catalogId))
				: undefined
		})
	);
	const totalItems = $derived(countGalleryItems(sections));
	const visibleItems = $derived(countGalleryItems(filtered));
	const layout = $derived(
		buildGalleryRows(
			filtered.map((candidate) => ({
				...candidate,
				hideHeading: candidate.hideHeading || (filtered.length === 1 && Boolean(activeSection)),
				footer: Boolean(sectionFooter) && candidate.footer
			})),
			{ ...metrics, width }
		)
	);
	const virtualized = $derived(visibleItems > GALLERY_VIRTUALIZE_THRESHOLD);
	const range = $derived<[number, number]>(
		virtualized
			? visibleGalleryRows(layout.rows, Math.max(0, scrollTop - beforeHeight), viewportHeight)
			: [0, layout.rows.length]
	);
	const renderedRows = $derived(layout.rows.slice(range[0], range[1]));
	const firstItemId = $derived.by(() => {
		for (const row of layout.rows) if (row.kind === 'items') return row.items[0]?.id ?? null;
		return null;
	});
	const tabStopId = $derived(
		focusId &&
			layout.rows.some(
				(row) => row.kind === 'items' && row.items.some((item) => item.id === focusId)
			)
			? focusId
			: firstItemId
	);

	function onscroll(): void {
		if (previewFromPointer && previewId) {
			previewId = null;
			hideHint();
		}
		if (!virtualized && !onreachend) return;
		if (scrollFrame) return;
		scrollFrame = requestAnimationFrame(() => {
			scrollFrame = 0;
			if (!scroller) return;
			scrollTop = scroller.scrollTop;
			if (onreachend && scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 320)
				onreachend();
		});
	}

	function itemById(id: string): T | undefined {
		for (const row of layout.rows)
			if (row.kind === 'items') {
				const item = row.items.find((candidate) => candidate.id === id);
				if (item) return item;
			}
		return undefined;
	}

	function hintText(item: T): string {
		return item.disabledReason ?? item.failure ?? hint?.(item) ?? '';
	}

	function showHint(item: T, element: HTMLElement, delay: number): void {
		window.clearTimeout(hintTimer);
		const text = hintText(item);
		if (!text) {
			hintState = null;
			return;
		}
		hintTimer = window.setTimeout(() => {
			if (!element.isConnected) return;
			const rect = element.getBoundingClientRect();
			const below = rect.top < 40;
			hintState = {
				id: item.id,
				text,
				x: rect.left + rect.width / 2,
				y: below ? rect.bottom + 6 : rect.top - 6,
				below
			};
		}, delay);
	}

	function hideHint(): void {
		window.clearTimeout(hintTimer);
		hintState = null;
	}

	function startPreview(item: T, event: PointerEvent | FocusEvent, element: HTMLElement): void {
		if (event instanceof PointerEvent) {
			if (event.pointerType === 'touch') return;
			previewFromPointer = true;
		} else previewFromPointer = false;
		previewId = item.id;
		showHint(item, element, event instanceof PointerEvent ? 450 : 0);
	}

	function stopPreview(item: T): void {
		if (previewId === item.id) previewId = null;
		if (hintState?.id === item.id || hintTimer) hideHint();
	}

	async function activate(item: T): Promise<void> {
		focusId = item.id;
		if (item.disabledReason || item.busy) return;
		hideHint();
		try {
			await onactivate(item);
		} catch (cause) {
			showToast(toUserMessage(cause, m.video_editor_library_apply_failed()), 'error');
		}
	}

	async function toggleFavorite(item: T): Promise<void> {
		if (!item.favorite) return;
		const id = `${videoLibrary.scope}:${item.favorite.catalogId}`;
		const entry = videoLibrary.entries.find((value) => value.id === id);
		try {
			if (entry) await videoLibrary.update(entry, { favorite: !entry.favorite });
			else await videoLibrary.save(item.label, $state.snapshot(item.favorite.recipe), '', true, id);
		} catch (cause) {
			showToast(toUserMessage(cause, m.video_editor_library_favorite_failed()), 'error');
		}
	}

	const NAVIGATION_KEYS: readonly GalleryNavigationKey[] = [
		'ArrowLeft',
		'ArrowRight',
		'ArrowUp',
		'ArrowDown',
		'Home',
		'End'
	];

	function navigationKey(key: string): GalleryNavigationKey | null {
		return NAVIGATION_KEYS.find((candidate) => candidate === key) ?? null;
	}

	async function onkeydown(event: KeyboardEvent): Promise<void> {
		const target = event.target instanceof HTMLElement ? event.target : null;
		const current = target?.closest<HTMLElement>('[data-gallery-item]')?.dataset.galleryItem;
		if (!current) return;
		if (
			(event.key === 'f' || event.key === 'F') &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.altKey
		) {
			const item = itemById(current);
			if (item?.favorite) {
				event.preventDefault();
				void toggleFavorite(item);
			}
			return;
		}
		const key = navigationKey(event.key);
		if (!key) return;
		event.preventDefault();
		const next = navigateGallery(layout.rows, current, key, rtl);
		if (!next || next === current) return;
		focusId = next;
		const row = layout.rows.find(
			(candidate) => candidate.kind === 'items' && candidate.items.some((item) => item.id === next)
		);
		if (row && scroller) {
			const top = row.top + beforeHeight;
			if (top < scroller.scrollTop) scroller.scrollTop = top - metrics.padding;
			else if (top + row.height > scroller.scrollTop + scroller.clientHeight)
				scroller.scrollTop = top + row.height - scroller.clientHeight + metrics.padding;
			scrollTop = scroller.scrollTop;
		}
		await tick();
		scroller
			?.querySelector<HTMLElement>(`[data-gallery-item="${CSS.escape(next)}"]`)
			?.focus({ preventScroll: true });
	}

	function chooseSection(sectionId: string | null): void {
		section = activeSection === sectionId ? null : sectionId;
		if (scroller) scroller.scrollTop = 0;
		scrollTop = 0;
	}

	function clearSearch(): void {
		query = '';
		favoritesOnly = false;
		section = null;
	}

	function isFavorite(item: T): boolean {
		return Boolean(item.favorite && favoriteIds.has(item.favorite.catalogId));
	}
</script>

{#snippet card(item: T, thumbHeight: number)}
	{@const favorite = isFavorite(item)}
	{@const blocked = Boolean(item.disabledReason)}
	<div class="gallery-card group/gallery-card" data-busy={item.busy || undefined}>
		<button
			type="button"
			class="gallery-card-button"
			data-gallery-item={item.id}
			tabindex={tabStopId === item.id ? 0 : -1}
			draggable={ondragstart && !blocked ? 'true' : undefined}
			aria-label={item.label}
			aria-disabled={blocked || item.busy || undefined}
			aria-describedby={hintState?.id === item.id ? hintId : undefined}
			aria-keyshortcuts={item.favorite ? 'F' : undefined}
			onclick={() => void activate(item)}
			ondragstart={(event) => {
				hideHint();
				ondragstart?.(item, event);
			}}
			ondragend={() => ondragend?.()}
			onpointerenter={(event) => startPreview(item, event, event.currentTarget)}
			onpointerleave={() => stopPreview(item)}
			onfocus={(event) => {
				focusId = item.id;
				startPreview(item, event, event.currentTarget);
			}}
			onblur={() => stopPreview(item)}
		>
			<span class="gallery-thumb" style:height={`${thumbHeight}px`}>
				{@render thumb(item, previewId === item.id)}
				{#if item.busy}
					<span class="gallery-thumb-overlay" aria-hidden="true">
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					</span>
				{/if}
			</span>
			<span class="gallery-name" data-failed={item.failure ? true : undefined}>
				{item.failure ?? item.label}
			</span>
		</button>
		{#if item.favorite}
			<button
				type="button"
				class="gallery-star"
				data-on={favorite || undefined}
				tabindex="-1"
				aria-label={m.common_favorite({ name: item.label })}
				aria-pressed={favorite}
				onclick={() => void toggleFavorite(item)}
			>
				<ThemeIcon role="favorite" class="size-3" />
			</button>
		{/if}
		{#if menu && (hasMenu?.(item) ?? true)}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<button
							{...props}
							type="button"
							class="gallery-more"
							tabindex="-1"
							aria-label={m.video_editor_media_more_actions({ name: item.label })}
						>
							<ThemeIcon role="more-horizontal" class="size-3" />
						</button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="w-44">
					{@render menu(item)}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
	</div>
{/snippet}

<div class="gallery flex min-h-0 flex-1 flex-col" role="group" aria-label={label}>
	<div class="flex shrink-0 flex-col gap-1.5 px-2 pt-2 pb-1.5">
		<div class="flex items-center gap-1">
			<label class="relative block min-w-0 flex-1">
				<span class="sr-only">{searchPlaceholder}</span>
				<ThemeIcon
					role="search"
					class="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--video-editor-muted)]"
				/>
				<Input
					type="search"
					bind:value={query}
					placeholder={searchPlaceholder}
					data-gallery-search
					class="h-[var(--editor-26,26px)] w-full ps-7 text-xs [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:text-base"
				/>
			</label>
			{#if filter}
				<Popover.Root>
					<Popover.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								size="icon-sm"
								variant={filterActive ? 'secondary' : 'ghost'}
								aria-label={m.video_editor_gallery_filter()}
							>
								<ThemeIcon role="filter" />
							</Button>
						{/snippet}
					</Popover.Trigger>
					<Popover.Content align="end" class="w-60 p-2">
						{@render filter()}
					</Popover.Content>
				</Popover.Root>
			{/if}
		</div>
		{#if showSectionChips || supportsFavorites}
			<div
				class="flex flex-wrap gap-1.5"
				role="toolbar"
				aria-label={m.video_editor_gallery_sections()}
			>
				{#if supportsFavorites}
					<button
						type="button"
						class="gallery-chip"
						aria-pressed={favoritesOnly}
						aria-label={m.common_favorites()}
						onclick={() => (favoritesOnly = !favoritesOnly)}
					>
						<ThemeIcon role="favorite" class="size-3" />
					</button>
				{/if}
				{#if showSectionChips}
					<button
						type="button"
						class="gallery-chip"
						aria-pressed={activeSection === null}
						onclick={() => chooseSection(null)}>{m.common_all()}</button
					>
					{#each availableSections as candidate (candidate.id)}
						<button
							type="button"
							class="gallery-chip"
							aria-pressed={activeSection === candidate.id}
							onclick={() => chooseSection(candidate.id)}>{candidate.label}</button
						>
					{/each}
				{/if}
			</div>
		{/if}
	</div>

	<div
		bind:this={scroller}
		bind:clientWidth={width}
		bind:clientHeight={viewportHeight}
		class="gallery-scroller min-h-0 flex-1 overflow-y-auto overscroll-contain"
		{onscroll}
	>
		{#if before}
			<div bind:clientHeight={beforeHeight} class="px-2 pt-1">{@render before()}</div>
		{/if}
		{#if status === 'error'}
			<div class="p-2">
				<InlineNotice tone="error" size="compact" message={error}>
					{#snippet actions()}
						{#if onretry}
							<Button size="sm" variant="outline" onclick={onretry}>{m.common_retry()}</Button>
						{/if}
					{/snippet}
				</InlineNotice>
			</div>
		{:else if status === 'loading' && totalItems === 0}
			<div class="gallery-skeleton p-2" role="status" aria-label={m.common_loading()}>
				{#each Array.from({ length: 6 }, (_, index) => index) as index (index)}
					<div class="flex flex-col gap-1">
						<Skeleton class="aspect-video w-full rounded" />
						<Skeleton class="h-3 w-2/3 rounded" />
					</div>
				{/each}
			</div>
		{:else if totalItems === 0 && empty}
			<div class="p-2">
				<EmptyState
					themeIconRole="search"
					title={empty.title}
					description={empty.description}
					actionLabel={empty.actionLabel}
					onAction={empty.onAction}
					variant="muted"
					size="sm"
					headingLevel={3}
				/>
			</div>
		{:else if filtered.length === 0}
			<div
				class="flex flex-col items-start gap-2 p-3 text-xs text-[var(--video-editor-muted)]"
				role="status"
			>
				<p>
					{#if favoritesOnly && !query.trim()}
						{m.video_editor_gallery_no_favorites()}
					{:else}
						{m.video_editor_gallery_no_results({ query: query.trim() })}
					{/if}
				</p>
				<Button size="sm" variant="outline" onclick={clearSearch}
					>{m.video_editor_gallery_clear_filters()}</Button
				>
			</div>
		{:else}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="relative"
				style:height={`${layout.height}px`}
				class:opacity-60={status === 'loading'}
				{onkeydown}
			>
				{#each renderedRows as row (row.key)}
					{#if row.kind === 'header'}
						<h3
							class="gallery-heading"
							style:transform={`translateY(${row.top}px)`}
							style:height={`${row.height}px`}
						>
							{row.label}
						</h3>
					{:else if row.kind === 'footer'}
						<div
							class="gallery-row"
							style:transform={`translateY(${row.top}px)`}
							style:height={`${row.height}px`}
						>
							{@render sectionFooter?.(row.sectionId)}
						</div>
					{:else}
						<div
							class="gallery-row gallery-grid"
							style:transform={`translateY(${row.top}px)`}
							style:height={`${row.height - metrics.gap}px`}
							style:grid-template-columns={`repeat(${row.columns}, minmax(0, 1fr))`}
						>
							{#each row.items as item (item.id)}
								{@render card(item, row.thumbHeight)}
							{/each}
						</div>
					{/if}
				{/each}
			</div>
		{/if}
	</div>
	{#if footer}
		<div
			class="shrink-0 border-t border-[var(--video-editor-border)] px-2 py-1.5 text-[11px] leading-4 text-[var(--video-editor-muted)]"
		>
			{@render footer()}
		</div>
	{/if}
	{#if hintState}
		<div
			id={hintId}
			role="tooltip"
			class="gallery-hint"
			data-below={hintState.below || undefined}
			style:left={`${hintState.x}px`}
			style:top={`${hintState.y}px`}
		>
			{hintState.text}
		</div>
	{/if}
</div>

<style>
	.gallery-scroller {
		scrollbar-color: var(--video-editor-border) transparent;
		scrollbar-width: thin;
	}
	.gallery-skeleton {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.5rem;
	}
	.gallery-heading {
		position: absolute;
		inset-inline: 0.5rem;
		top: 0;
		display: flex;
		align-items: flex-end;
		margin: 0;
		padding-bottom: 5px;
		font-size: 12px;
		font-weight: 600;
		letter-spacing: -0.01em;
		color: var(--video-editor-text);
	}
	.gallery-row {
		position: absolute;
		inset-inline: 0.5rem;
		top: 0;
	}
	.gallery-grid {
		display: grid;
		gap: 8px;
		align-items: start;
	}
	.gallery-card {
		position: relative;
		min-width: 0;
	}
	.gallery-card-button {
		display: flex;
		width: 100%;
		min-width: 0;
		flex-direction: column;
		gap: 3px;
		border-radius: 6px;
		padding: 0;
		color: var(--video-editor-muted);
		text-align: start;
		cursor: grab;
	}
	.gallery-card-button[aria-disabled='true'] {
		cursor: not-allowed;
	}
	.gallery-card-button[aria-disabled='true'] .gallery-thumb {
		opacity: 0.5;
	}
	.gallery-card-button:active {
		cursor: grabbing;
	}
	.gallery-card-button:focus-visible {
		outline: none;
	}
	.gallery-thumb {
		position: relative;
		display: block;
		width: 100%;
		overflow: hidden;
		border: 1px solid var(--video-editor-border);
		border-radius: 6px;
		background: var(--video-editor-control);
	}
	.gallery-thumb > :global(*) {
		width: 100%;
		height: 100%;
	}
	.gallery-card-button:hover .gallery-thumb {
		border-color: var(--video-editor-focus-border);
	}
	.gallery-card-button:focus-visible .gallery-thumb {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	.gallery-thumb-overlay {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		background: var(--video-editor-overlay);
		color: var(--video-editor-overlay-text);
	}
	.gallery-name {
		display: block;
		overflow: hidden;
		padding-inline: 2px;
		font-size: 11.5px;
		line-height: 16px;
		color: color-mix(in oklch, var(--video-editor-text) 82%, var(--video-editor-muted));
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.gallery-card-button:hover .gallery-name,
	.gallery-card-button:focus-visible .gallery-name {
		color: var(--video-editor-text);
	}
	.gallery-name[data-failed] {
		color: var(--video-editor-danger-text, var(--video-editor-danger));
	}
	.gallery-star,
	.gallery-more {
		position: absolute;
		top: 4px;
		display: grid;
		width: 20px;
		height: 20px;
		place-items: center;
		border: 1px solid var(--video-editor-border);
		border-radius: 4px;
		background: var(--video-editor-panel);
		color: var(--video-editor-muted);
		opacity: 0;
	}
	.gallery-star {
		inset-inline-end: 4px;
	}
	.gallery-more {
		inset-inline-start: 4px;
	}
	.gallery-card:hover .gallery-star,
	.gallery-card:focus-within .gallery-star,
	.gallery-star[data-on],
	.gallery-card:hover .gallery-more,
	.gallery-card:focus-within .gallery-more,
	.gallery-more[data-state='open'] {
		opacity: 1;
	}
	.gallery-star[data-on] {
		color: var(--video-editor-focus);
	}
	.gallery-star[data-on] :global(svg) {
		fill: currentColor;
	}
	.gallery-star:hover,
	.gallery-more:hover {
		color: var(--video-editor-text);
	}
	@media (hover: none) {
		.gallery-star,
		.gallery-more {
			opacity: 1;
		}
	}
	.gallery-chip {
		display: inline-flex;
		height: 24px;
		align-items: center;
		justify-content: center;
		gap: 4px;
		border: 1px solid var(--video-editor-border);
		border-radius: 999px;
		padding-inline: 9px;
		font-size: 11.5px;
		font-weight: 500;
		color: var(--video-editor-muted);
		transition:
			background-color 140ms ease-out,
			color 140ms ease-out,
			border-color 140ms ease-out;
	}
	.gallery-chip:hover {
		background: var(--video-editor-control-hover);
		color: var(--video-editor-text);
	}
	.gallery-chip[aria-pressed='true'] {
		border-color: var(--video-editor-focus-border);
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text, var(--video-editor-text));
	}
	.gallery-chip[aria-pressed='true'] :global(svg) {
		fill: currentColor;
	}
	.gallery-chip:focus-visible,
	.gallery-star:focus-visible,
	.gallery-more:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	@media (pointer: coarse) {
		.gallery-chip {
			height: 32px;
		}
		/* The touch target is 44px, but only a small chip covers the preview. */
		.gallery-star,
		.gallery-more {
			top: 0;
			isolation: isolate;
			border: 0;
			background: none;
		}
		.gallery-star {
			inset-inline-end: 0;
		}
		.gallery-more {
			inset-inline-start: 0;
		}
		.gallery-star::before,
		.gallery-more::before {
			position: absolute;
			z-index: -1;
			width: 24px;
			height: 24px;
			border: 1px solid var(--video-editor-border);
			border-radius: 4px;
			background: var(--video-editor-panel);
			content: '';
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.gallery-chip {
			transition: none;
		}
	}
	.gallery-hint {
		position: fixed;
		z-index: 60;
		max-width: 240px;
		transform: translate(-50%, -100%);
		border: 1px solid var(--video-editor-overlay-border, var(--video-editor-border));
		border-radius: 4px;
		background: var(--video-editor-overlay);
		padding: 2px 6px;
		color: var(--video-editor-overlay-text);
		font-size: 11px;
		line-height: 16px;
		pointer-events: none;
		white-space: nowrap;
	}
	.gallery-hint[data-below] {
		transform: translate(-50%, 0);
	}
</style>
