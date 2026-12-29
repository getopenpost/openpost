<!--
	Compact list view of the Media Library: one 44px row per item with the
	columns people compare (type, size, dimensions, tags, use, date). Name,
	size and date headers sort the list.
-->
<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import { mediaThumbSizeForCSS, mediaThumbTierURL } from '#lib/media-thumbnail.ts';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import { Button } from '@openpost/ui/components/button';
	import {
		formatSize,
		isAudio,
		isImage,
		isVideo,
		type MediaItem
	} from '#lib/media-presentation.ts';
	import type { MediaTag } from '#lib/media-tags.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { cn } from '#lib/utils.ts';
	import type { MediaSort } from './media-library.svelte';
	import { NO_VALUE } from '#lib/format-number.ts';

	let {
		items,
		tags,
		trash,
		selecting,
		selection,
		canEdit,
		sort,
		menuEntries,
		formatDate,
		onSort,
		onOpen,
		onSelect,
		onRestore
	}: {
		items: MediaItem[];
		tags: MediaTag[];
		trash: boolean;
		selecting: boolean;
		selection: ReadonlySet<string>;
		canEdit: boolean;
		sort: MediaSort;
		menuEntries: (media: MediaItem) => ObjectMenuEntry[];
		formatDate: (value: string) => string;
		onSort: (sort: MediaSort) => void;
		onOpen: (media: MediaItem) => void;
		onSelect: (media: MediaItem, range: boolean) => void;
		onRestore: (media: MediaItem) => void;
	} = $props();

	let openMenuID = $state('');

	function typeLabel(media: MediaItem): string {
		if (isVideo(media.mime_type)) return m.common_video();
		if (isAudio(media.mime_type)) return m.common_audio();
		if (isImage(media.mime_type)) return m.common_image();
		return media.mime_type;
	}

	const tagsById = $derived(new Map(tags.map((tag) => [tag.id, tag.name])));
	function tagNames(media: MediaItem): string[] {
		return media.tags.flatMap((id) => tagsById.get(id) ?? []);
	}

	function sortState(column: 'name' | 'size' | 'date'): 'ascending' | 'descending' | 'none' {
		if (column === 'name') return sort === 'name' ? 'ascending' : 'none';
		if (column === 'size') return sort === 'size' ? 'descending' : 'none';
		if (sort === 'newest') return 'descending';
		if (sort === 'oldest') return 'ascending';
		return 'none';
	}

	function activate(media: MediaItem, event: MouseEvent): void {
		if ((selecting || event.shiftKey || event.metaKey || event.ctrlKey) && canEdit) {
			onSelect(media, event.shiftKey);
			return;
		}
		onOpen(media);
	}

	function openMenuFromKeyboard(event: KeyboardEvent, media: MediaItem): void {
		if (selecting || trash) return;
		if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
		event.preventDefault();
		openMenuID = media.id;
	}
</script>

{#snippet sortHeader(column: 'name' | 'size' | 'date', label: string, next: MediaSort)}
	<th scope="col" aria-sort={sortState(column)} class="px-2 py-2 text-start font-medium">
		<button
			type="button"
			class="inline-flex min-h-8 items-center gap-1 rounded-md px-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			onclick={() => onSort(next)}
		>
			{label}
			{#if sortState(column) !== 'none'}
				<ThemeIcon
					role={sortState(column) === 'ascending' ? 'arrow-up' : 'arrow-down'}
					class="size-3.5"
				/>
			{/if}
		</button>
	</th>
{/snippet}

<div class="overflow-x-auto rounded-xl border">
	<table class="w-full min-w-[59rem] table-fixed text-sm" data-testid="media-library-table">
		<colgroup>
			<col class="w-12" />
			<col />
			<col class="w-24" />
			<col class="w-24" />
			<col class="w-28" />
			<col class="w-40" />
			<col class="w-24" />
			<col class="w-24" />
			<col class="w-12" />
		</colgroup>
		<thead class="border-b bg-muted/30 text-xs text-muted-foreground">
			<tr>
				<th scope="col" class="px-2 py-2"><span class="sr-only">{m.compose_preview()}</span></th>
				{@render sortHeader('name', m.media_filename(), 'name')}
				<th scope="col" class="px-2 py-2 text-start font-medium">{m.media_type()}</th>
				{@render sortHeader('size', m.media_sort_size(), 'size')}
				<th scope="col" class="px-2 py-2 text-start font-medium">{m.common_dimensions()}</th>
				<th scope="col" class="px-2 py-2 text-start font-medium">{m.common_tags()}</th>
				<th scope="col" class="px-2 py-2 text-start font-medium">{m.media_used_by()}</th>
				{@render sortHeader('date', m.media_created(), sort === 'newest' ? 'oldest' : 'newest')}
				<th scope="col" class="px-2 py-2"><span class="sr-only">{m.common_actions()}</span></th>
			</tr>
		</thead>
		<tbody class="divide-y">
			{#each items as media (media.id)}
				{@const selected = selection.has(media.id)}
				{@const name = media.original_filename || media.alt_text || m.media_library_title()}
				{@const entries = trash ? [] : menuEntries(media)}
				<ContextMenu.Root>
					<ContextMenu.Trigger disabled={selecting || entries.length === 0}>
						{#snippet child({ props })}
							<tr
								{...props}
								data-selected={selected || undefined}
								class={cn(
									'group/row h-11 hover:bg-muted/40 has-focus-visible:bg-muted/40',
									selected && 'bg-primary/8'
								)}
								onkeydown={(event) => openMenuFromKeyboard(event, media)}
							>
								<td class="px-2">
									<div class="relative size-8 overflow-hidden rounded-md bg-muted">
										{#if !trash && (isImage(media.mime_type) || isVideo(media.mime_type))}
											<MediaThumbnail
												item={media}
												still={isImage(media.mime_type)
													? mediaThumbTierURL(media.id, mediaThumbSizeForCSS(32))
													: undefined}
												fallbackAlt={name}
												class="size-full object-cover"
											/>
										{:else if isAudio(media.mime_type)}
											<ProtectedIcon icon="media-audio" class="m-2 size-4 text-muted-foreground" />
										{:else}
											<ThemeIcon
												role={trash ? 'delete' : 'image'}
												class="m-2 size-4 text-muted-foreground"
											/>
										{/if}
										{#if selected}
											<span
												class="absolute inset-0 flex items-center justify-center bg-primary/70 text-primary-foreground"
											>
												<ThemeIcon role="check" class="size-4" />
											</span>
										{/if}
									</div>
								</td>
								<td class="px-2">
									<button
										type="button"
										class="block min-h-11 w-full min-w-0 rounded-sm text-start font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
										aria-label={selecting
											? selected
												? m.media_deselect_item({ name })
												: m.media_select_item({ name })
											: m.media_open_details({ name })}
										aria-pressed={selecting ? selected : undefined}
										onclick={(event) => activate(media, event)}
									>
										<TruncatedText text={name} />
									</button>
								</td>
								<td class="truncate px-2 text-muted-foreground tabular-nums">{typeLabel(media)}</td>
								<td class="truncate px-2 text-muted-foreground tabular-nums">
									<bdi>{formatSize(media.size)}</bdi>
								</td>
								<td class="truncate px-2 text-muted-foreground tabular-nums">
									{#if media.width && media.height}
										<bdi dir="ltr">{media.width} × {media.height}</bdi>
									{:else}
										-
									{/if}
								</td>
								<td class="truncate px-2 text-muted-foreground tabular-nums">
									{#each tagNames(media) as tagName, index (tagName)}
										{#if index > 0}
											,
										{/if}<bdi>{tagName}</bdi>
									{:else}
										-
									{/each}
								</td>
								<td class="truncate px-2 text-muted-foreground tabular-nums">
									{media.usage_count > 0
										? media.usage_count === 1
											? m.media_used_in_one()
											: m.media_used_in_many({ count: media.usage_count })
										: NO_VALUE}
								</td>
								<td class="truncate px-2 text-muted-foreground tabular-nums">
									<bdi>
										{formatDate(trash ? media.purge_after || media.created_at : media.created_at)}
									</bdi>
								</td>
								<td class="px-1 text-end">
									{#if trash && canEdit && !selecting}
										<Tip label={m.common_restore()}>
											{#snippet trigger(tipProps)}
												<Button
													{...tipProps}
													variant="ghost"
													size="icon-sm"
													aria-label={m.media_restore_named({ name })}
													onclick={() => onRestore(media)}
												>
													<ThemeIcon role="refresh" />
												</Button>
											{/snippet}
										</Tip>
									{:else if !selecting && entries.length > 0}
										<ObjectActionsMenu
											label={m.common_actions_for({ name })}
											{entries}
											bind:open={
												() => openMenuID === media.id, (next) => (openMenuID = next ? media.id : '')
											}
											class="opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100"
										/>
									{:else if canEdit && media.is_favorite}
										<ThemeIcon role="favorite" class="size-4 fill-primary text-primary" />
									{/if}
								</td>
							</tr>
						{/snippet}
					</ContextMenu.Trigger>
					{#if entries.length > 0 && !selecting}
						<ContextMenu.Content class="min-w-52">
							<ObjectMenuEntries kind="context" {entries} />
						</ContextMenu.Content>
					{/if}
				</ContextMenu.Root>
			{/each}
		</tbody>
	</table>
</div>
