<!--
	Media discovery in one row: search as you type, then type, tags, sort and the
	less common filters. Everything that narrows the wall shows below as a chip
	that takes it off again.
-->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import AppSelect from '#lib/components/app-select.svelte';
	import ListSearch from '#lib/components/list-search.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { cn } from '#lib/utils.ts';
	import { mediaSourceLabel } from '#lib/media-presentation.ts';
	import MediaFilterPopover from './media-filter-popover.svelte';
	import MediaTagMenu from './media-tag-menu.svelte';
	import {
		defaultAdvancedFilters,
		type MediaAdvancedFilters,
		type MediaLibrary,
		type MediaSort
	} from './media-library.svelte';

	let {
		library,
		canEdit,
		onManageTags
	}: { library: MediaLibrary; canEdit: boolean; onManageTags: () => void } = $props();

	const d = $derived(library.discovery);
	const control =
		'max-sm:order-3 h-11 w-auto shrink-0 gap-1.5 text-sm font-medium sm:h-9 [@media(pointer:coarse)]:h-11';
	const sortOptions = $derived<{ value: MediaSort; label: string }[]>([
		{ value: 'newest', label: m.common_newest() },
		{ value: 'oldest', label: m.media_sort_oldest() },
		{ value: 'name', label: m.media_sort_name() },
		{ value: 'size', label: m.media_sort_size() },
		{ value: 'recently_used', label: m.media_recently_used() }
	]);
	const filterCount = $derived(
		library.advancedCount -
			(d.mediaType === 'all' ? 0 : 1) +
			(d.favoritesOnly && d.lifecycleView === 'library' ? 1 : 0)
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
		const chips: ActiveChip[] = d.tagIDs.flatMap((id) => {
			const tag = library.tags.find((candidate) => candidate.id === id);
			return tag ? [{ id, label: tag.name, clear: () => library.toggleTag(id) }] : [];
		});
		if (d.untagged) {
			chips.push({
				id: 'untagged',
				label: m.media_untagged(),
				clear: () => library.setTagFilter([], false)
			});
		}
		if (d.favoritesOnly && d.lifecycleView === 'library') {
			chips.push({
				id: 'favorites',
				label: m.common_favorites(),
				clear: () => library.update({ favoritesOnly: false })
			});
		}
		if (d.usage === 'unused') chips.push(advancedChip('usage', m.media_filter_unused()));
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
</script>

<div class="flex flex-wrap items-center gap-2 pb-3" data-testid="media-filter-bar">
	<ListSearch
		bind:value={() => d.searchInput, (value) => library.setSearch(value)}
		label={m.media_search_filename_alt()}
		onclear={() => library.clearSearch()}
		clearLabel={m.posts_clear_search()}
		class="min-w-40 flex-1 max-sm:order-1 max-sm:basis-[calc(100%-3.25rem)] [&_input]:h-11 sm:[&_input]:h-9"
	/>
	<AppSelect
		value={d.mediaType}
		onValueChange={(mediaType) => library.update({ mediaType })}
		ariaLabel={m.media_type()}
		class={control}
		options={[
			{ value: 'all', label: m.media_all_types() },
			{ value: 'image', label: m.common_images() },
			{ value: 'video', label: m.common_videos() },
			{ value: 'audio', label: m.common_audio() }
		]}
	/>
	<MediaTagMenu {library} {canEdit} class={control} onManage={onManageTags} />
	<AppSelect
		value={d.sort}
		onValueChange={(sort) => library.update({ sort: sort as MediaSort })}
		ariaLabel={m.common_sort_by()}
		class={control}
		options={sortOptions}
	/>
	<MediaFilterPopover
		value={d}
		count={filterCount}
		showFavorites={d.lifecycleView === 'library'}
		class={cn(control, 'max-sm:order-2 max-sm:w-11 max-sm:px-0')}
		onChange={(patch) => library.update(patch)}
	/>
</div>

{#if activeChips.length > 0}
	<div
		class="flex flex-wrap items-center gap-1.5 pb-3"
		role="group"
		aria-label={m.common_filters()}
		data-testid="media-active-filters"
	>
		{#each activeChips as chip (chip.id)}
			<button
				type="button"
				class="inline-flex h-8 max-w-56 items-center gap-1.5 rounded-full bg-muted ps-3 pe-2 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:h-11"
				aria-label={m.media_remove_filter({ name: chip.label })}
				onclick={chip.clear}
			>
				<span class="truncate"><bdi>{chip.label}</bdi></span>
				<ThemeIcon role="close" class="size-3.5 shrink-0 text-muted-foreground" />
			</button>
		{/each}
		{#if activeChips.length > 1}
			<Button variant="ghost" size="sm" class="h-8" onclick={() => library.resetFilters()}>
				{m.common_clear_filters()}
			</Button>
		{/if}
	</div>
{/if}
