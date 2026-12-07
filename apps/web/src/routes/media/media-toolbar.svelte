<!--
	Media Library discovery row: search that filters as you type, one View menu
	(favorites, sort, layout, more filters) and Select. Below it, one chip row
	shows the tags to browse by and every active filter, each removable.
-->
<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import ListSearch from '#lib/components/list-search.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { cn } from '#lib/utils.ts';
	import { mediaSourceLabel } from '#lib/media-presentation.ts';
	import {
		defaultAdvancedFilters,
		type MediaAdvancedFilters,
		type MediaLibrary,
		type MediaSort
	} from './media-library.svelte';

	let {
		library,
		canSelect,
		canEdit,
		onMoreFilters,
		onManageTags
	}: {
		library: MediaLibrary;
		canSelect: boolean;
		canEdit: boolean;
		onMoreFilters: () => void;
		onManageTags: () => void;
	} = $props();

	const d = $derived(library.discovery);
	const sortOptions = $derived<{ value: MediaSort; label: string }[]>([
		{ value: 'newest', label: m.common_newest() },
		{ value: 'oldest', label: m.media_sort_oldest() },
		{ value: 'name', label: m.media_sort_name() },
		{ value: 'size', label: m.media_sort_size() },
		{ value: 'recently_used', label: m.media_recently_used() }
	]);
	const viewCount = $derived(
		library.advancedCount + (d.favoritesOnly && d.lifecycleView === 'library' ? 1 : 0)
	);

	interface ActiveChip {
		id: string;
		label: string;
		clear: () => void;
	}

	function advancedChip(key: keyof MediaAdvancedFilters, label: string): ActiveChip {
		return {
			id: key,
			label,
			clear: () => library.update({ [key]: defaultAdvancedFilters()[key] })
		};
	}

	const activeChips = $derived.by<ActiveChip[]>(() => {
		const chips: ActiveChip[] = [];
		if (d.favoritesOnly && d.lifecycleView === 'library') {
			chips.push({
				id: 'favorites',
				label: m.common_favorites(),
				clear: () => library.update({ favoritesOnly: false })
			});
		}
		if (d.usage === 'unused') chips.push(advancedChip('usage', m.media_filter_unused()));
		if (d.mediaType !== 'all') {
			const label =
				d.mediaType === 'image'
					? m.common_images()
					: d.mediaType === 'video'
						? m.common_videos()
						: m.common_audio();
			chips.push(advancedChip('mediaType', label));
		}
		if (d.source !== 'all') chips.push(advancedChip('source', mediaSourceLabel(d.source)));
		if (d.aspect !== 'all') {
			const label =
				d.aspect === 'square'
					? m.media_square()
					: d.aspect === 'portrait'
						? m.common_portrait()
						: m.common_landscape();
			chips.push(advancedChip('aspect', label));
		}
		if (d.minWidth || d.minHeight || d.maxWidth || d.maxHeight) {
			chips.push({
				id: 'dimensions',
				label: m.common_dimensions(),
				clear: () => library.update({ minWidth: 0, minHeight: 0, maxWidth: 0, maxHeight: 0 })
			});
		}
		if (d.dateFrom || d.dateTo) {
			chips.push({
				id: 'dates',
				label: m.media_created(),
				clear: () => library.update({ dateFrom: '', dateTo: '' })
			});
		}
		return chips;
	});
	const showChipRow = $derived(
		d.lifecycleView !== 'trash' && (library.tags.length > 0 || activeChips.length > 0 || canEdit)
	);
</script>

<div class="flex items-center gap-2 pb-3" data-testid="media-filter-bar">
	<ListSearch
		bind:value={() => d.searchInput, (value) => library.setSearch(value)}
		label={m.media_search_filename_alt()}
		onclear={() => library.clearSearch()}
		clearLabel={m.posts_clear_search()}
		class="min-w-0 flex-1 [&_input]:h-11 sm:[&_input]:h-9"
	/>
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					variant={viewCount > 0 ? 'secondary' : 'outline'}
					class="h-11 shrink-0 gap-1.5 sm:h-9"
					aria-label={viewCount > 0
						? m.media_view_options_active({ count: viewCount })
						: m.media_view_options()}
				>
					<ThemeIcon role="controls" />
					<span class="hidden sm:inline">{m.image_editor_view()}</span>
					{#if viewCount > 0}
						<span
							class="flex size-5 items-center justify-center rounded-full bg-background text-xs font-semibold tabular-nums"
							aria-hidden="true">{viewCount}</span
						>
					{/if}
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align="end" class="w-60">
			{#if d.lifecycleView === 'library'}
				<DropdownMenu.CheckboxItem
					checked={d.favoritesOnly}
					onCheckedChange={(checked) => library.update({ favoritesOnly: checked })}
				>
					{m.media_favorites_only()}
				</DropdownMenu.CheckboxItem>
				<DropdownMenu.Separator />
			{/if}
			<DropdownMenu.Group>
				<DropdownMenu.GroupHeading>{m.common_sort_by()}</DropdownMenu.GroupHeading>
				<DropdownMenu.RadioGroup
					value={d.sort}
					onValueChange={(value) => library.update({ sort: value as MediaSort })}
				>
					{#each sortOptions as option (option.value)}
						<DropdownMenu.RadioItem value={option.value}>{option.label}</DropdownMenu.RadioItem>
					{/each}
				</DropdownMenu.RadioGroup>
			</DropdownMenu.Group>
			<DropdownMenu.Separator />
			<DropdownMenu.Group>
				<DropdownMenu.GroupHeading>{m.media_layout()}</DropdownMenu.GroupHeading>
				<DropdownMenu.RadioGroup
					value={d.layout}
					onValueChange={(value) => library.update({ layout: value === 'list' ? 'list' : 'grid' })}
				>
					<DropdownMenu.RadioItem value="grid">{m.media_grid_view()}</DropdownMenu.RadioItem>
					<DropdownMenu.RadioItem value="list">{m.common_list()}</DropdownMenu.RadioItem>
				</DropdownMenu.RadioGroup>
			</DropdownMenu.Group>
			<DropdownMenu.Separator />
			<DropdownMenu.Item onSelect={onMoreFilters}>
				<ThemeIcon role="filter" class="size-4" />
				<span class="flex-1">{m.media_more_filters()}</span>
				{#if library.advancedCount > 0}
					<span class="text-xs text-muted-foreground tabular-nums">{library.advancedCount}</span>
				{/if}
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
	{#if canSelect}
		<Button
			variant={library.selecting ? 'secondary' : 'outline'}
			class="h-11 shrink-0 sm:h-9"
			aria-pressed={library.selecting}
			onclick={() => (library.selecting ? library.stopSelecting() : library.startSelecting())}
		>
			<span>{m.image_editor_select()}</span>
		</Button>
	{/if}
</div>

{#if showChipRow}
	<div
		class="flex flex-wrap items-center gap-1.5 pb-1"
		role="group"
		aria-label={m.media_filter_by_tag()}
		data-testid="media-tag-row"
	>
		{#each activeChips as chip (chip.id)}
			<span
				class="inline-flex h-8 shrink-0 items-center gap-0.5 rounded-full bg-secondary ps-3 pe-0.5 text-sm font-medium text-secondary-foreground"
			>
				{chip.label}
				<Tip label={m.media_remove_filter_short()}>
					{#snippet trigger(tipProps)}
						<Button
							{...tipProps}
							variant="ghost"
							size="icon-sm"
							class="size-7 rounded-full"
							aria-label={m.media_remove_filter({ name: chip.label })}
							onclick={chip.clear}
						>
							<ThemeIcon role="close" class="size-3.5" />
						</Button>
					{/snippet}
				</Tip>
			</span>
		{/each}
		{#if activeChips.length > 0 && library.tags.length > 0}
			<span class="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden="true"></span>
		{/if}
		{#each library.tags as tag (tag.id)}
			{@const active = d.tagIDs.includes(tag.id)}
			<Button
				variant={active ? 'secondary' : 'ghost'}
				size="sm"
				class={cn('h-8 max-w-56 shrink-0 rounded-full px-3', active && 'pe-2')}
				aria-pressed={active}
				onclick={() => library.toggleTag(tag.id)}
			>
				<ThemeIcon role="tag" class="size-3.5" />
				<span class="truncate"><bdi>{tag.name}</bdi></span>
				{#if tag.item_count > 0}
					<span class="text-xs text-muted-foreground tabular-nums">{tag.item_count}</span>
				{/if}
				{#if active}<ThemeIcon role="close" class="size-3.5" />{/if}
			</Button>
		{/each}
		{#if library.tags.length > 0}
			<Button
				variant={d.untagged ? 'secondary' : 'ghost'}
				size="sm"
				class="h-8 shrink-0 rounded-full px-3"
				aria-pressed={d.untagged}
				onclick={() => library.setTagFilter([], !d.untagged)}
			>
				{m.media_untagged()}
			</Button>
		{/if}
		{#if canEdit}
			<Button
				variant="ghost"
				size="sm"
				class="h-8 shrink-0 rounded-full px-3 text-muted-foreground"
				onclick={onManageTags}
			>
				<ThemeIcon role={library.tags.length > 0 ? 'settings' : 'add'} class="size-3.5" />
				{m.media_manage_tags()}
			</Button>
		{/if}
		{#if library.activeFilterCount > 1}
			<Button
				variant="ghost"
				size="sm"
				class="h-8 shrink-0 rounded-full px-3"
				onclick={() => library.resetFilters()}
			>
				{m.common_clear_filters()}
			</Button>
		{/if}
	</div>
{/if}
